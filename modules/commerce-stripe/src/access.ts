import { and, eq, inArray } from "drizzle-orm";
import { addToAccessGroup, grantCoursePurchase, recordOwnAccessGroupChange, removeFromAccessGroup, revokeCoursePurchase } from "@terminus/core";
import { schema as core, type Conn, type Db } from "@terminus/db";
import { commerceStripeConfig, commerceStripeGroups, commerceStripeOrders, commerceStripePlans, commerceStripeSubscriptions, type OrderStatus } from "./schema";
import { keyLivemode } from "./service";

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** One-time orders in these statuses grant their course or group. */
export const GRANTING_ORDER_STATUSES: OrderStatus[] = ["paid", "partially_refunded"];

/**
 * Stripe statuses that still bill: a subscription the app cannot cancel, so stopping its plan, making the group free
 * or deleting the group leaves it charging until an admin cancels it in the Stripe Dashboard.
 */
export const CHARGING_STATUSES = ["active", "trialing", "past_due"] as const;

const DAY_MS = 86_400_000;

/** When a past-due subscription stops granting: the first time it was seen past due, plus the grace days. */
export function graceEndsAt(sub: { status: string; pastDueSince: Date | null }, graceDays: number) {
  return sub.status === "past_due" && sub.pastDueSince ? new Date(sub.pastDueSince.getTime() + graceDays * DAY_MS) : null;
}

/**
 * Whether a subscription gives access now, from Stripe's status: active and trialing do; past_due does until its grace
 * ends; canceled, unpaid, incomplete, incomplete_expired and paused do not. A subscription set to cancel at the period
 * end stays `active` in Stripe until then, so it keeps access to the end of what was paid.
 */
export function subscriptionEntitled(sub: { status: string; pastDueSince: Date | null }, graceDays: number, now = new Date()) {
  if (sub.status === "active" || sub.status === "trialing") return true;
  if (sub.status === "past_due") return (graceEndsAt(sub, graceDays)?.getTime() ?? 0) > now.getTime();
  return false;
}

export async function graceDaysOf(db: Conn, communityId: string) {
  const [row] = await db.select({ days: commerceStripeConfig.pastDueGraceDays }).from(commerceStripeConfig).where(eq(commerceStripeConfig.communityId, communityId));
  return row?.days ?? 7;
}

export type Target = { type: "group" | "course"; id: string };
export type AccessSync = { granted: Target[]; revoked: Target[] };

/**
 * Brings one member's bought access in line with what they paid for: every course and access group of this community
 * they hold a granting one-time order for, or an entitled subscription on one of its plans (archived plans included),
 * made in the configured key's mode (see `keyLivemode`).
 * Only what this module gives is touched: `purchase` enrollments and access-group rows with source `purchase`. A member
 * who also has the group or course another way (added by an admin, an invite, a free join) keeps it.
 * Idempotent; run it under the community lock after anything that can change a member's entitlement.
 */
export async function syncActorAccess(tx: Tx, communityId: string, actorId: string, now = new Date()): Promise<AccessSync> {
  const out: AccessSync = { granted: [], revoked: [] };
  const [actor] = await tx.select({ id: core.actors.id }).from(core.actors).where(and(eq(core.actors.id, actorId), eq(core.actors.communityId, communityId)));
  if (!actor) return out;
  const grace = await graceDaysOf(tx, communityId);
  const livemode = await keyLivemode(tx, communityId);
  const [orders, subs] = await Promise.all([
    tx
      .select({ targetType: commerceStripeOrders.targetType, courseId: commerceStripeOrders.courseId, accessGroupId: commerceStripeOrders.accessGroupId })
      .from(commerceStripeOrders)
      .where(
        and(
          eq(commerceStripeOrders.communityId, communityId),
          eq(commerceStripeOrders.actorId, actorId),
          eq(commerceStripeOrders.mode, "payment"),
          inArray(commerceStripeOrders.status, GRANTING_ORDER_STATUSES),
          livemode === null ? undefined : eq(commerceStripeOrders.livemode, livemode),
        ),
      ),
    tx
      .select({ status: commerceStripeSubscriptions.status, pastDueSince: commerceStripeSubscriptions.pastDueSince, priceIds: commerceStripeSubscriptions.priceIds })
      .from(commerceStripeSubscriptions)
      .where(and(eq(commerceStripeSubscriptions.communityId, communityId), eq(commerceStripeSubscriptions.actorId, actorId), livemode === null ? undefined : eq(commerceStripeSubscriptions.livemode, livemode))),
  ]);
  const priceIds = [...new Set(subs.filter((s) => subscriptionEntitled(s, grace, now)).flatMap((s) => s.priceIds))];
  const plans = priceIds.length
    ? await tx
        .select({ accessGroupId: commerceStripePlans.accessGroupId, courseId: commerceStripePlans.courseId })
        .from(commerceStripePlans)
        .where(and(eq(commerceStripePlans.communityId, communityId), inArray(commerceStripePlans.stripePriceId, priceIds)))
    : [];
  const wantGroups = new Set<string>();
  const wantCourses = new Set<string>();
  for (const o of orders) {
    if (o.targetType === "group" && o.accessGroupId) wantGroups.add(o.accessGroupId);
    if (o.targetType === "course" && o.courseId) wantCourses.add(o.courseId);
  }
  for (const p of plans) {
    if (p.accessGroupId) wantGroups.add(p.accessGroupId);
    if (p.courseId) wantCourses.add(p.courseId);
  }

  // Access groups.
  const memberships = await tx
    .select({ accessGroupId: core.accessGroupMembers.accessGroupId, source: core.accessGroupMembers.source })
    .from(core.accessGroupMembers)
    .innerJoin(core.accessGroups, eq(core.accessGroups.id, core.accessGroupMembers.accessGroupId))
    .where(and(eq(core.accessGroupMembers.actorId, actorId), eq(core.accessGroups.communityId, communityId)));
  const held = new Map(memberships.map((m) => [m.accessGroupId, m.source]));
  const groupsHere = wantGroups.size
    ? new Set((await tx.select({ id: core.accessGroups.id }).from(core.accessGroups).where(and(eq(core.accessGroups.communityId, communityId), inArray(core.accessGroups.id, [...wantGroups])))).map((g) => g.id))
    : new Set<string>();
  const freeSelf = [...wantGroups].filter((id) => held.get(id) === "self");
  const free = freeSelf.length
    ? new Set(
        (
          await tx
            .select({ id: commerceStripeGroups.accessGroupId })
            .from(commerceStripeGroups)
            .where(and(eq(commerceStripeGroups.communityId, communityId), inArray(commerceStripeGroups.accessGroupId, freeSelf), eq(commerceStripeGroups.mode, "free")))
        ).map((g) => g.id),
      )
    : new Set<string>();
  for (const accessGroupId of [...wantGroups].sort()) {
    if (!groupsHere.has(accessGroupId)) continue;
    const before = held.get(accessGroupId);
    // A stronger grant already there stays as it is. A free join (`self`) becomes a purchase (see the core's source
    // rank), unless the group is free now: then it stays a free join, which the purchase ending must not remove.
    if (before && (before !== "self" || free.has(accessGroupId))) continue;
    const { gainedSpaceIds } = await addToAccessGroup(tx, { accessGroupId, actorId, source: "purchase" });
    out.granted.push({ type: "group", id: accessGroupId });
    await recordOwnAccessGroupChange(tx, { actorId, communityId, accessGroupId, joined: true, gained: gainedSpaceIds, lost: [], source: "purchase" });
  }
  for (const [accessGroupId, source] of [...held].sort()) {
    if (source !== "purchase" || wantGroups.has(accessGroupId)) continue;
    const { removedSpaceIds } = await removeFromAccessGroup(tx, { accessGroupId, actorId, source: "purchase" });
    out.revoked.push({ type: "group", id: accessGroupId });
    await recordOwnAccessGroupChange(tx, { actorId, communityId, accessGroupId, joined: false, gained: [], lost: removedSpaceIds, source: "purchase" });
  }

  // Courses.
  const bought = await tx
    .select({ courseId: core.courseEnrollments.courseId })
    .from(core.courseEnrollments)
    .innerJoin(core.spaces, eq(core.spaces.id, core.courseEnrollments.courseId))
    .where(and(eq(core.courseEnrollments.actorId, actorId), eq(core.courseEnrollments.source, "purchase"), eq(core.spaces.communityId, communityId)));
  const coursesHere = wantCourses.size
    ? new Set((await tx.select({ id: core.spaces.id }).from(core.spaces).where(and(eq(core.spaces.communityId, communityId), inArray(core.spaces.id, [...wantCourses])))).map((s) => s.id))
    : new Set<string>();
  for (const courseId of [...wantCourses].sort()) {
    if (!coursesHere.has(courseId)) continue;
    if ((await grantCoursePurchase(tx, { courseId, actorId })).granted) out.granted.push({ type: "course", id: courseId });
  }
  for (const { courseId } of bought) {
    if (wantCourses.has(courseId)) continue;
    if ((await revokeCoursePurchase(tx, { courseId, actorId })).revoked) out.revoked.push({ type: "course", id: courseId });
  }
  return out;
}
