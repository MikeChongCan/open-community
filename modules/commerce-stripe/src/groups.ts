import { and, asc, count, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type Stripe from "stripe";
import { accessGroupSpaceIds, addToAccessGroup, deletedMemberHandle, DomainError, formatPrice, purchasableCourse, recordOwnAccessGroupChange, recordPaidAccessEnded, recordSubscriptionCancelFailed, removeFromAccessGroup, type Ctx } from "@terminus/core";
import { schema as core, type Conn, type Db } from "@terminus/db";
import { CHARGING_STATUSES, GRANTING_ORDER_STATUSES, graceDaysOf, graceEndsAt, subscriptionEntitled, syncActorAccess, type Tx } from "./access";
import {
  ACCEPTED_KEY,
  claimEvent,
  clearCheckoutAttempts,
  eventSeen,
  getConfig,
  keyLivemode,
  resolveClient,
  stripeCall,
  stripeSecretKey,
  withCommunityLock,
} from "./service";
import type { CommerceStripeClient, SubscriptionFacts } from "./stripe";
import {
  commerceStripeConfig,
  commerceStripeCustomers,
  commerceStripeGroups,
  commerceStripeOrders,
  commerceStripePlans,
  commerceStripeProducts,
  commerceStripeSubscriptions,
  type GroupMode,
  type PlanInterval,
} from "./schema";

type Plan = typeof commerceStripePlans.$inferSelect;
type Listing = typeof commerceStripeGroups.$inferSelect;
type SubscriptionRow = typeof commerceStripeSubscriptions.$inferSelect;

const { accessGroups, accessGroupMembers, actors, communities, spaces, users } = core;

// --- Plans -----------------------------------------------------------------------------------------

const presentPlan = (p: Plan) => ({ id: p.id, interval: p.interval, amount: p.amount, currency: p.currency, priceDisplay: formatPrice(p.amount, p.currency) });

/** Plans of the given groups or courses (archived included when `all`), with how many subscriptions they grant now. */
async function plansOf(db: Conn, communityId: string, target: { accessGroupIds?: string[]; courseIds?: string[] }, all = true) {
  const groupIds = target.accessGroupIds ?? [];
  const courseIds = target.courseIds ?? [];
  if (!groupIds.length && !courseIds.length) return [];
  return db
    .select()
    .from(commerceStripePlans)
    .where(
      and(
        eq(commerceStripePlans.communityId, communityId),
        or(groupIds.length ? inArray(commerceStripePlans.accessGroupId, groupIds) : undefined, courseIds.length ? inArray(commerceStripePlans.courseId, courseIds) : undefined),
        all ? undefined : eq(commerceStripePlans.active, true),
      ),
    )
    .orderBy(desc(commerceStripePlans.active), asc(commerceStripePlans.interval), desc(commerceStripePlans.createdAt));
}

const INTERVAL_ORDER: Record<PlanInterval, number> = { month: 0, year: 1, one_time: 2 };
const byInterval = <T extends { interval: PlanInterval }>(plans: T[]) => [...plans].sort((a, b) => INTERVAL_ORDER[a.interval] - INTERVAL_ORDER[b.interval]);

async function adminPlans(db: Conn, communityId: string, plans: Plan[]) {
  const grace = await graceDaysOf(db, communityId);
  const priceIds = plans.map((p) => p.stripePriceId);
  const subs = priceIds.length
    ? await db
        .select({ status: commerceStripeSubscriptions.status, pastDueSince: commerceStripeSubscriptions.pastDueSince, priceIds: commerceStripeSubscriptions.priceIds })
        .from(commerceStripeSubscriptions)
        .where(and(eq(commerceStripeSubscriptions.communityId, communityId), sql`${commerceStripeSubscriptions.priceIds} ?| ${sql.raw(`array[${priceIds.map((p) => `'${p.replaceAll("'", "''")}'`).join(",")}]`)}`))
    : [];
  return plans.map((p) => ({
    ...presentPlan(p),
    active: p.active,
    adopted: p.adopted,
    stripePriceId: p.stripePriceId,
    stripeProductId: p.stripeProductId,
    subscribers: subs.filter((s) => s.priceIds.includes(p.stripePriceId) && subscriptionEntitled(s, grace)).length,
  }));
}

export async function coursePlans(db: Conn, communityId: string, courseId: string) {
  return adminPlans(db, communityId, byInterval(await plansOf(db, communityId, { courseIds: [courseId] })));
}

/** The Stripe Product a group's or course's plans hang on: reused when known, else created (named after the target). */
async function productFor(tx: Tx, client: CommerceStripeClient, communityId: string, target: { accessGroupId?: string; courseId?: string; name: string; description: string | null }) {
  const [plan] = await tx
    .select({ productId: commerceStripePlans.stripeProductId })
    .from(commerceStripePlans)
    .where(and(eq(commerceStripePlans.communityId, communityId), target.accessGroupId ? eq(commerceStripePlans.accessGroupId, target.accessGroupId) : eq(commerceStripePlans.courseId, target.courseId!), eq(commerceStripePlans.adopted, false), sql`${commerceStripePlans.stripeProductId} is not null`))
    .orderBy(desc(commerceStripePlans.createdAt))
    .limit(1);
  let productId = plan?.productId ?? null;
  if (!productId && target.accessGroupId) {
    const [listing] = await tx.select({ productId: commerceStripeGroups.stripeProductId }).from(commerceStripeGroups).where(eq(commerceStripeGroups.accessGroupId, target.accessGroupId));
    productId = listing?.productId ?? null;
  }
  if (!productId && target.courseId) {
    const [product] = await tx.select({ productId: commerceStripeProducts.stripeProductId }).from(commerceStripeProducts).where(eq(commerceStripeProducts.courseId, target.courseId));
    productId = product?.productId ?? null;
  }
  const metadata = { community_id: communityId, ...(target.accessGroupId ? { group_id: target.accessGroupId } : { course_id: target.courseId! }) };
  if (!productId) {
    // Same target, same key: a retried request gets the same Product back from Stripe.
    productId = (await stripeCall(() => client.createProduct({ name: target.name, description: target.description, metadata, idempotencyKey: `terminus-product-${target.accessGroupId ?? target.courseId}` }))).id;
  } else {
    await stripeCall(() => client.updateProduct(productId!, { name: target.name, active: true })).catch(() => undefined);
  }
  if (target.accessGroupId) await tx.update(commerceStripeGroups).set({ stripeProductId: productId }).where(and(eq(commerceStripeGroups.accessGroupId, target.accessGroupId), isNull(commerceStripeGroups.stripeProductId)));
  return productId;
}

async function planTarget(db: Conn, communityId: string, input: { accessGroupId?: string; courseId?: string }) {
  if (input.accessGroupId) {
    const [group] = await db.select().from(accessGroups).where(and(eq(accessGroups.id, input.accessGroupId), eq(accessGroups.communityId, communityId)));
    if (!group) throw new DomainError("NOT_FOUND", "Group not found", "GROUP_NOT_FOUND");
    return { accessGroupId: group.id, name: group.name, description: group.description };
  }
  const found = await purchasableCourse(db, communityId, input.courseId!);
  if (!found) throw new DomainError("NOT_FOUND", "Course not found", "COURSE_NOT_FOUND");
  return { courseId: found.space.id, name: found.space.name, description: found.course.subtitle ?? found.space.description };
}

/**
 * Sets the price of a group or course for one interval (month, year, one_time). Idempotent: the same amount returns the
 * current plan, an amount the target had before re-lists that plan, a new amount creates a Stripe Price (recurring for
 * month/year; the request's idempotency key is derived from it) and archives the previous plan, whose subscribers keep
 * their access. An existing Price can be adopted instead (`priceId`), so subscriptions made outside the app map here.
 */
export async function setPlan(
  db: Db,
  communityId: string,
  input: { accessGroupId?: string; courseId?: string; interval: PlanInterval; amount?: number; priceId?: string },
  injected?: CommerceStripeClient,
  mainSlug?: string,
) {
  if (input.courseId && input.interval === "one_time") throw new DomainError("BAD_REQUEST", "A course's one-time price is set with setPrice", "PLAN_INTERVAL_MISMATCH");
  const target = await planTarget(db, communityId, input);
  const config = await getConfig(db, communityId);
  const client = await resolveClient(db, communityId, injected, mainSlug);
  const currency = config?.currency ?? "usd";
  const targetWhere = target.accessGroupId ? eq(commerceStripePlans.accessGroupId, target.accessGroupId) : eq(commerceStripePlans.courseId, target.courseId!);
  const plan = await withCommunityLock(db, communityId, async (tx) => {
    const [current] = await tx.select().from(commerceStripePlans).where(and(eq(commerceStripePlans.communityId, communityId), targetWhere, eq(commerceStripePlans.interval, input.interval), eq(commerceStripePlans.active, true)));
    const retire = async (keep: string) => {
      if (!current || current.id === keep) return;
      await tx.update(commerceStripePlans).set({ active: false, updatedAt: new Date() }).where(eq(commerceStripePlans.id, current.id));
      // Archiving a Price only stops new checkouts; existing subscriptions on it go on (and keep granting).
      if (!current.adopted) await stripeCall(() => client.archivePrice(current.stripePriceId)).catch(() => undefined);
    };
    if (input.priceId) {
      const price = await stripeCall(() => client.retrievePrice(input.priceId!));
      const recurring = input.interval !== "one_time";
      const fits = price.active && price.unitAmount !== null && (recurring ? price.type === "recurring" && price.recurringInterval === input.interval && (price.recurringIntervalCount ?? 1) === 1 : price.type === "one_time");
      if (!fits) throw new DomainError("BAD_REQUEST", "Use an active Stripe Price with a fixed amount: recurring every month or year for those plans, one-time otherwise", "PLAN_INTERVAL_MISMATCH");
      const [taken] = await tx.select().from(commerceStripePlans).where(and(eq(commerceStripePlans.communityId, communityId), eq(commerceStripePlans.stripePriceId, price.id)));
      if (taken && (taken.accessGroupId !== (target.accessGroupId ?? null) || taken.courseId !== (target.courseId ?? null) || taken.interval !== input.interval)) {
        throw new DomainError("CONFLICT", "This Stripe Price already sells something else here", "PLAN_INTERVAL_MISMATCH");
      }
      if (taken?.active) return taken;
      await retire(taken?.id ?? "");
      if (taken) {
        const [row] = await tx.update(commerceStripePlans).set({ active: true, updatedAt: new Date() }).where(eq(commerceStripePlans.id, taken.id)).returning();
        return row!;
      }
      const [row] = await tx
        .insert(commerceStripePlans)
        .values({ communityId, accessGroupId: target.accessGroupId ?? null, courseId: target.courseId ?? null, interval: input.interval, stripeProductId: price.productId, stripePriceId: price.id, amount: price.unitAmount!, currency: price.currency, adopted: true })
        .returning();
      return row!;
    }
    const amount = input.amount!;
    if (current && current.amount === amount && current.currency === currency) return current;
    const productId = await productFor(tx, client, communityId, target);
    // An amount this target sold before: list that plan (and its Stripe Price) again.
    const [before] = await tx
      .select()
      .from(commerceStripePlans)
      .where(and(eq(commerceStripePlans.communityId, communityId), targetWhere, eq(commerceStripePlans.interval, input.interval), eq(commerceStripePlans.amount, amount), eq(commerceStripePlans.currency, currency), eq(commerceStripePlans.adopted, false), eq(commerceStripePlans.active, false), eq(commerceStripePlans.stripeProductId, productId)))
      .orderBy(desc(commerceStripePlans.createdAt))
      .limit(1);
    await retire(before?.id ?? "");
    if (before) {
      if (client.activatePrice) await stripeCall(() => client.activatePrice!(before.stripePriceId));
      const [row] = await tx.update(commerceStripePlans).set({ active: true, updatedAt: new Date() }).where(eq(commerceStripePlans.id, before.id)).returning();
      return row!;
    }
    const targetId = target.accessGroupId ?? target.courseId!;
    const metadata = { community_id: communityId, ...(target.accessGroupId ? { group_id: targetId } : { course_id: targetId }), interval: input.interval };
    const price = await stripeCall(() =>
      client.createPrice({
        productId,
        unitAmount: amount,
        currency,
        metadata,
        ...(input.interval === "one_time" ? {} : { recurring: { interval: input.interval as "month" | "year" } }),
        idempotencyKey: `terminus-plan-${targetId}-${input.interval}-${amount}-${currency}-${productId}`,
      }),
    );
    const [existing] = await tx.select().from(commerceStripePlans).where(and(eq(commerceStripePlans.communityId, communityId), eq(commerceStripePlans.stripePriceId, price.id)));
    if (existing) {
      const [row] = await tx.update(commerceStripePlans).set({ active: true, updatedAt: new Date() }).where(eq(commerceStripePlans.id, existing.id)).returning();
      return row!;
    }
    const [row] = await tx
      .insert(commerceStripePlans)
      .values({ communityId, accessGroupId: target.accessGroupId ?? null, courseId: target.courseId ?? null, interval: input.interval, stripeProductId: productId, stripePriceId: price.id, amount, currency })
      .returning();
    return row!;
  });
  return (await adminPlans(db, communityId, [plan]))[0]!;
}

/** Stops selling a plan: archived here (and in Stripe, unless adopted). Its subscribers keep access while their subscription lasts. */
export async function removePlan(db: Db, communityId: string, planId: string, injected?: CommerceStripeClient, mainSlug?: string) {
  const [plan] = await db.select().from(commerceStripePlans).where(and(eq(commerceStripePlans.id, planId), eq(commerceStripePlans.communityId, communityId)));
  if (!plan) throw new DomainError("NOT_FOUND", "Plan not found", "PLAN_NOT_FOUND");
  await db.update(commerceStripePlans).set({ active: false, updatedAt: new Date() }).where(eq(commerceStripePlans.id, plan.id));
  if (plan.active && !plan.adopted) {
    const client = await resolveClient(db, communityId, injected, mainSlug).catch(() => null);
    if (client) await stripeCall(() => client.archivePrice(plan.stripePriceId)).catch(() => undefined);
  }
}

// --- Listings --------------------------------------------------------------------------------------

async function groupSpaces(db: Conn, accessGroupIds: string[]) {
  const out = new Map<string, { id: string; name: string; emoji: string | null; type: string; visibility: "open" | "private" | "secret"; position: number }[]>();
  for (const id of accessGroupIds) {
    const ids = await accessGroupSpaceIds(db, [id]);
    const rows = ids.length
      ? await db
          .select({ id: spaces.id, name: spaces.name, emoji: spaces.emoji, type: spaces.type, visibility: spaces.visibility, position: spaces.position })
          .from(spaces)
          .where(and(inArray(spaces.id, ids), isNull(spaces.deletedAt)))
          .orderBy(asc(spaces.position), asc(spaces.createdAt))
      : [];
    out.set(id, rows);
  }
  return out;
}

const presentListing = (l: Listing) => ({
  mode: l.mode,
  slug: l.slug,
  publicSalesPage: l.publicSalesPage,
  subtitle: l.subtitle,
  highlights: l.highlights,
  active: l.active,
  allowPromotionCodes: l.allowPromotionCodes,
});

export async function adminGroups(db: Conn, communityId: string, only?: string) {
  const groups = await db
    .select()
    .from(accessGroups)
    .where(and(eq(accessGroups.communityId, communityId), only ? eq(accessGroups.id, only) : undefined))
    .orderBy(asc(accessGroups.name));
  const ids = groups.map((g) => g.id);
  if (!ids.length) return [];
  const [listings, plans, counts, spaceMap] = await Promise.all([
    db.select().from(commerceStripeGroups).where(inArray(commerceStripeGroups.accessGroupId, ids)),
    plansOf(db, communityId, { accessGroupIds: ids }),
    db.select({ id: accessGroupMembers.accessGroupId, n: count() }).from(accessGroupMembers).where(inArray(accessGroupMembers.accessGroupId, ids)).groupBy(accessGroupMembers.accessGroupId),
    groupSpaces(db, ids),
  ]);
  const charging = await chargingCounts(db, communityId, ids, plans);
  const presented = await adminPlans(db, communityId, plans);
  return groups.map((g) => {
    const listing = listings.find((l) => l.accessGroupId === g.id);
    const groupSpaceRows = spaceMap.get(g.id) ?? [];
    return {
      accessGroupId: g.id,
      name: g.name,
      description: g.description,
      memberCount: counts.find((c) => c.id === g.id)?.n ?? 0,
      spaces: groupSpaceRows.map(({ position: _position, ...s }) => s),
      openSpaceCount: groupSpaceRows.filter((s) => s.visibility === "open").length,
      listing: listing ? presentListing(listing) : null,
      plans: byInterval(presented.filter((p) => plans.find((x) => x.id === p.id)?.accessGroupId === g.id)),
      /** Subscriptions still charging for this group's plans; the app never cancels them (see the README). */
      chargingSubscriptions: charging.get(g.id) ?? 0,
    };
  });
}

/** How many still-charging subscriptions each of these groups' plans has, so admins see what stopping them leaves. */
async function chargingCounts(db: Conn, communityId: string, accessGroupIds: string[], plans: Plan[]) {
  const priceIds = plans.map((p) => p.stripePriceId);
  if (!priceIds.length) return new Map<string, number>();
  const rows = await db
    .select({ priceIds: commerceStripeSubscriptions.priceIds })
    .from(commerceStripeSubscriptions)
    .where(and(eq(commerceStripeSubscriptions.communityId, communityId), inArray(commerceStripeSubscriptions.status, [...CHARGING_STATUSES])));
  const byPrice = new Map<string, number>();
  for (const r of rows) for (const price of r.priceIds) byPrice.set(price, (byPrice.get(price) ?? 0) + 1);
  const out = new Map<string, number>();
  for (const id of accessGroupIds) {
    const groupPrices = plans.filter((p) => p.accessGroupId === id).map((p) => p.stripePriceId);
    out.set(id, groupPrices.reduce((n, price) => n + (byPrice.get(price) ?? 0), 0));
  }
  return out;
}

/** Lists (or changes the listing of) an access group: its access mode and sales page. Slugs are unique per community. */
export async function setGroupListing(
  db: Db,
  communityId: string,
  input: { accessGroupId: string; mode: GroupMode; slug: string; publicSalesPage: boolean; subtitle?: string | null; highlights: string[]; active: boolean; allowPromotionCodes: boolean },
) {
  const [group] = await db.select({ id: accessGroups.id }).from(accessGroups).where(and(eq(accessGroups.id, input.accessGroupId), eq(accessGroups.communityId, communityId)));
  if (!group) throw new DomainError("NOT_FOUND", "Group not found", "GROUP_NOT_FOUND");
  const [taken] = await db.select({ id: commerceStripeGroups.accessGroupId }).from(commerceStripeGroups).where(and(eq(commerceStripeGroups.communityId, communityId), eq(commerceStripeGroups.slug, input.slug)));
  if (taken && taken.id !== input.accessGroupId) throw new DomainError("CONFLICT", `Another group already uses the link "${input.slug}"`, "GROUP_SLUG_TAKEN", { slug: input.slug });
  const values = {
    mode: input.mode,
    slug: input.slug,
    publicSalesPage: input.publicSalesPage,
    subtitle: input.subtitle?.trim() || null,
    highlights: input.highlights,
    active: input.active,
    allowPromotionCodes: input.allowPromotionCodes,
    updatedAt: new Date(),
  };
  await db
    .insert(commerceStripeGroups)
    .values({ accessGroupId: input.accessGroupId, communityId, ...values })
    .onConflictDoUpdate({ target: commerceStripeGroups.accessGroupId, set: values });
  return (await adminGroups(db, communityId, input.accessGroupId))[0]!;
}

// --- Catalog (members and visitors) ----------------------------------------------------------------

/** Whether this community can take payments now (a usable key, or an injected client in tests). */
export async function sellable(db: Conn, communityId: string, injected?: CommerceStripeClient, mainSlug?: string) {
  if (injected) return true;
  return ACCEPTED_KEY.test((await stripeSecretKey(db, await getConfig(db, communityId), mainSlug)) ?? "");
}

type ListingRow = { listing: Listing; name: string; description: string | null };

async function listingRows(db: Conn, communityId: string, where?: ReturnType<typeof and>) {
  return db
    .select({ listing: commerceStripeGroups, name: accessGroups.name, description: accessGroups.description })
    .from(commerceStripeGroups)
    .innerJoin(accessGroups, eq(accessGroups.id, commerceStripeGroups.accessGroupId))
    .where(and(eq(commerceStripeGroups.communityId, communityId), where))
    .orderBy(asc(accessGroups.name));
}

/** Listed groups as visitors and members see them: active plans (none for free groups) and spaces that are not secret. */
async function presentGroups(db: Conn, communityId: string, rows: ListingRow[], canSell: boolean) {
  const ids = rows.map((r) => r.listing.accessGroupId);
  const [plans, spaceMap, [community]] = await Promise.all([
    plansOf(db, communityId, { accessGroupIds: ids }, false),
    groupSpaces(db, ids),
    db.select({ slug: communities.slug, name: communities.name }).from(communities).where(eq(communities.id, communityId)),
  ]);
  return rows.map((r) => {
    const l = r.listing;
    const wanted: PlanInterval[] = l.mode === "subscription" ? ["month", "year"] : l.mode === "one_time" ? ["one_time"] : [];
    return {
      accessGroupId: l.accessGroupId,
      slug: l.slug,
      name: r.name,
      description: r.description,
      subtitle: l.subtitle,
      highlights: l.highlights,
      mode: l.mode,
      plans: byInterval(plans.filter((p) => p.accessGroupId === l.accessGroupId && wanted.includes(p.interval)).map(presentPlan)),
      purchasable: l.mode !== "free" && canSell,
      spaces: (spaceMap.get(l.accessGroupId) ?? []).filter((s) => s.visibility !== "secret").map((s) => ({ id: s.id, name: s.name, emoji: s.emoji, type: s.type })),
      community: community ?? { slug: "", name: "" },
      publicSalesPage: l.publicSalesPage,
    };
  });
}

export type PublicGroupShape = Awaited<ReturnType<typeof presentGroups>>[number];

/** Groups on public sales pages (listed, active, page on). */
export async function publicGroups(db: Conn, communityId: string, injected?: CommerceStripeClient, mainSlug?: string) {
  const rows = await listingRows(db, communityId, and(eq(commerceStripeGroups.active, true), eq(commerceStripeGroups.publicSalesPage, true)));
  return presentGroups(db, communityId, rows, await sellable(db, communityId, injected, mainSlug));
}

export async function publicGroup(db: Conn, communityId: string, slug: string, injected?: CommerceStripeClient, mainSlug?: string) {
  const rows = await listingRows(db, communityId, and(eq(commerceStripeGroups.slug, slug.toLowerCase()), eq(commerceStripeGroups.active, true), eq(commerceStripeGroups.publicSalesPage, true)));
  if (!rows.length) throw new DomainError("NOT_FOUND", "Group not found", "GROUP_NOT_FOUND");
  return (await presentGroups(db, communityId, rows, await sellable(db, communityId, injected, mainSlug)))[0]!;
}

/** What the viewer has of each group: membership (and how), and the subscription behind it. */
async function accessFor(db: Conn, communityId: string, actorId: string, groupIds: string[]) {
  const out = new Map<string, { member: boolean; source: "self" | "purchase" | "given" | null; subscription: { status: string; currentPeriodEnd: Date | null; cancelAtPeriodEnd: boolean; graceEndsAt: Date | null } | null }>();
  if (!groupIds.length) return out;
  const livemode = await keyLivemode(db, communityId);
  const [memberships, subs, plans, grace] = await Promise.all([
    db.select().from(accessGroupMembers).where(and(eq(accessGroupMembers.actorId, actorId), inArray(accessGroupMembers.accessGroupId, groupIds))),
    db.select().from(commerceStripeSubscriptions).where(and(eq(commerceStripeSubscriptions.communityId, communityId), eq(commerceStripeSubscriptions.actorId, actorId), livemode === null ? undefined : eq(commerceStripeSubscriptions.livemode, livemode))),
    plansOf(db, communityId, { accessGroupIds: groupIds }),
    graceDaysOf(db, communityId),
  ]);
  for (const id of groupIds) {
    const m = memberships.find((r) => r.accessGroupId === id);
    const prices = new Set(plans.filter((p) => p.accessGroupId === id).map((p) => p.stripePriceId));
    const mine = subs.filter((s) => s.priceIds.some((p) => prices.has(p)) && s.status !== "incomplete_expired");
    const sub = mine.find((s) => subscriptionEntitled(s, grace)) ?? mine.sort((a, b) => b.syncedAt.getTime() - a.syncedAt.getTime())[0];
    out.set(id, {
      member: !!m,
      source: m ? (m.source === "self" ? "self" : m.source === "purchase" ? "purchase" : "given") : null,
      subscription: sub ? { status: sub.status, currentPeriodEnd: sub.currentPeriodEnd ? new Date(sub.currentPeriodEnd * 1000) : null, cancelAtPeriodEnd: sub.cancelAtPeriodEnd, graceEndsAt: graceEndsAt(sub, grace) } : null,
    });
  }
  return out;
}

async function withAccess(ctx: Ctx, groups: PublicGroupShape[]) {
  const access = await accessFor(ctx.db, ctx.viewer.communityId, ctx.viewer.id, groups.map((g) => g.accessGroupId));
  return groups.map((g) => ({ ...g, access: access.get(g.accessGroupId) ?? { member: false, source: null, subscription: null } }));
}

/** Listed, active groups for members (public sales page or not). */
export async function memberCatalog(ctx: Ctx, injected?: CommerceStripeClient) {
  const rows = await listingRows(ctx.db, ctx.viewer.communityId, eq(commerceStripeGroups.active, true));
  return withAccess(ctx, await presentGroups(ctx.db, ctx.viewer.communityId, rows, await sellable(ctx.db, ctx.viewer.communityId, injected, ctx.communitySlug)));
}

/** A listed group by slug: active ones, or one the viewer is in (so members still see a group that stopped selling). */
export async function memberGroup(ctx: Ctx, where: { slug?: string; accessGroupId?: string }, injected?: CommerceStripeClient) {
  const rows = await listingRows(ctx.db, ctx.viewer.communityId, where.slug ? eq(commerceStripeGroups.slug, where.slug.toLowerCase()) : eq(commerceStripeGroups.accessGroupId, where.accessGroupId!));
  const [group] = rows.length ? await withAccess(ctx, await presentGroups(ctx.db, ctx.viewer.communityId, rows, await sellable(ctx.db, ctx.viewer.communityId, injected, ctx.communitySlug))) : [];
  if (!group || (!rows[0]!.listing.active && !group.access.member)) throw new DomainError("NOT_FOUND", "Group not found", "GROUP_NOT_FOUND");
  return group;
}

/**
 * Listed, active groups that would open a space, for its lock screen. A secret space the viewer is not in is not found
 * (as everywhere): its offers would reveal it.
 */
export async function spaceOffers(ctx: Ctx, spaceId: string, injected?: CommerceStripeClient) {
  const communityId = ctx.viewer.communityId;
  const [space] = await ctx.db
    .select({ id: spaces.id, visibility: spaces.visibility, groupId: spaces.groupId })
    .from(spaces)
    .where(and(eq(spaces.id, spaceId), eq(spaces.communityId, communityId), isNull(spaces.deletedAt)));
  const [membership] = space ? await ctx.db.select({ spaceId: core.spaceMembers.spaceId }).from(core.spaceMembers).where(and(eq(core.spaceMembers.spaceId, spaceId), eq(core.spaceMembers.actorId, ctx.viewer.id))) : [];
  if (!space || (space.visibility === "secret" && !membership)) throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
  const covering = await ctx.db
    .select({ id: core.accessGroupSpaces.accessGroupId })
    .from(core.accessGroupSpaces)
    .where(or(eq(core.accessGroupSpaces.spaceId, spaceId), space.groupId ? eq(core.accessGroupSpaces.spaceGroupId, space.groupId) : undefined));
  const ids = [...new Set(covering.map((c) => c.id))];
  if (!ids.length) return [];
  const rows = await listingRows(ctx.db, communityId, and(eq(commerceStripeGroups.active, true), inArray(commerceStripeGroups.accessGroupId, ids)));
  const groups = await withAccess(ctx, await presentGroups(ctx.db, communityId, rows, await sellable(ctx.db, communityId, injected, ctx.communitySlug)));
  // Only offers someone can act on: free groups, and paid groups with something on sale.
  return groups.filter((g) => g.mode === "free" || g.plans.length > 0);
}

function assertPerson(ctx: Ctx) {
  if (ctx.viewer.kind !== "human") throw new DomainError("FORBIDDEN", "Only people can join groups", "PEOPLE_JOIN_GROUPS");
  if (ctx.viewer.status === "pending") throw new DomainError("FORBIDDEN", "Your membership is awaiting approval", "MEMBERSHIP_AWAITING_APPROVAL");
}

/** Joins a free group: the member is added (source `self`) and gets its spaces. Joining twice is a no-op. */
export async function joinFreeGroup(ctx: Ctx, accessGroupId: string, injected?: CommerceStripeClient) {
  assertPerson(ctx);
  const [listing] = await ctx.db.select().from(commerceStripeGroups).where(and(eq(commerceStripeGroups.accessGroupId, accessGroupId), eq(commerceStripeGroups.communityId, ctx.viewer.communityId)));
  if (!listing || !listing.active) throw new DomainError("NOT_FOUND", "Group not found", "GROUP_NOT_FOUND");
  if (listing.mode !== "free") throw new DomainError("BAD_REQUEST", "This group can't be joined for free", "GROUP_NOT_FREE");
  await ctx.db.transaction(async (tx) => {
    const [held] = await tx.select().from(accessGroupMembers).where(and(eq(accessGroupMembers.accessGroupId, accessGroupId), eq(accessGroupMembers.actorId, ctx.viewer.id)));
    if (held) return;
    const { gainedSpaceIds } = await addToAccessGroup(tx, { accessGroupId, actorId: ctx.viewer.id, source: "self" });
    await recordOwnAccessGroupChange(tx, { actorId: ctx.viewer.id, communityId: ctx.viewer.communityId, accessGroupId, joined: true, gained: gainedSpaceIds, lost: [], source: "self" });
  });
  return memberGroup(ctx, { accessGroupId }, injected);
}

/** Leaves a group joined for free (only a `self` membership; bought or given access is not left this way). */
export async function leaveFreeGroup(ctx: Ctx, accessGroupId: string, injected?: CommerceStripeClient) {
  assertPerson(ctx);
  const [listing] = await ctx.db.select({ id: commerceStripeGroups.accessGroupId }).from(commerceStripeGroups).where(and(eq(commerceStripeGroups.accessGroupId, accessGroupId), eq(commerceStripeGroups.communityId, ctx.viewer.communityId)));
  if (!listing) throw new DomainError("NOT_FOUND", "Group not found", "GROUP_NOT_FOUND");
  await ctx.db.transaction(async (tx) => {
    // Only a row whose source is `self` is left this way (the same rows `removeFromAccessGroup` deletes). A member who
    // never joined has nothing to remove, so nothing is recorded either.
    const [self] = await tx
      .select({ actorId: accessGroupMembers.actorId })
      .from(accessGroupMembers)
      .where(and(eq(accessGroupMembers.accessGroupId, accessGroupId), eq(accessGroupMembers.actorId, ctx.viewer.id), eq(accessGroupMembers.source, "self")));
    if (!self) return;
    const { removedSpaceIds } = await removeFromAccessGroup(tx, { accessGroupId, actorId: ctx.viewer.id, source: "self" });
    await recordOwnAccessGroupChange(tx, { actorId: ctx.viewer.id, communityId: ctx.viewer.communityId, accessGroupId, joined: false, gained: [], lost: removedSpaceIds, source: "self" });
  });
  return memberGroup(ctx, { accessGroupId }, injected);
}

// --- Subscriptions ---------------------------------------------------------------------------------

/**
 * Remembers a member's Stripe Customer in its mode (first link per mode wins; a customer never moves to another
 * member). Test and live Customers are separate: one of the other mode is unknown to the configured key.
 */
export async function linkCustomer(tx: Conn, communityId: string, actorId: string, customerId: string | null | undefined, livemode: boolean) {
  if (!customerId) return;
  await tx.insert(commerceStripeCustomers).values({ communityId, actorId, customerId, livemode }).onConflictDoNothing();
}

type Hints = { actorId?: string | null; checkoutSessionId?: string | null; linkCustomer?: boolean };

/**
 * Who a subscription belongs to, most trusted first: the member it was already matched to; the member a checkout of
 * ours resolved (hint); the member linked to the Stripe Customer; an order of ours for it; else the one member whose
 * account has this email VERIFIED (a payment email is not proven to be the payer's, and an unverified account could have
 * been made with someone else's address). No account is created here.
 *
 * `link` says the Customer may become this member's billing portal: only for the member a signed-in checkout of ours
 * resolved (hint), a linked Customer, or a guest order that created the account. An email-only match, a pre-created
 * member and a guest order that rode on someone else's existing account grant access but never the portal.
 */
async function resolveSubscriber(
  tx: Conn,
  communityId: string,
  facts: SubscriptionFacts,
  previous: SubscriptionRow | undefined,
  hints: Hints,
): Promise<{ actorId: string | null; link: boolean }> {
  const inCommunity = async (id: string | null | undefined) =>
    id ? ((await tx.select({ id: actors.id }).from(actors).where(and(eq(actors.id, id), eq(actors.communityId, communityId))))[0]?.id ?? null) : null;
  const hinted = await inCommunity(hints.actorId);
  const known = (await inCommunity(previous?.actorId)) ?? hinted;
  // Kept from a previous read: it stays linkless unless a checkout of ours (hint) or a linked Customer confirms it.
  if (known) return { actorId: known, link: known !== hinted ? await customerLinked(tx, communityId, known, facts.customerId) : hints.linkCustomer !== false };
  const [customer] = await tx.select({ actorId: commerceStripeCustomers.actorId }).from(commerceStripeCustomers).where(and(eq(commerceStripeCustomers.communityId, communityId), eq(commerceStripeCustomers.customerId, facts.customerId)));
  if (customer) return { actorId: customer.actorId, link: true };
  const [order] = await tx
    .select({ actorId: commerceStripeOrders.actorId, guest: commerceStripeOrders.guest, accountCreated: commerceStripeOrders.accountCreated })
    .from(commerceStripeOrders)
    .where(and(eq(commerceStripeOrders.communityId, communityId), eq(commerceStripeOrders.subscriptionId, facts.id), sql`${commerceStripeOrders.actorId} is not null`, inArray(commerceStripeOrders.status, ["paid", "partially_refunded"])));
  if (order?.actorId) return { actorId: order.actorId, link: !order.guest || order.accountCreated };
  if (!facts.email) return { actorId: null, link: false };
  const matches = await tx
    .select({ id: actors.id })
    .from(actors)
    .innerJoin(users, eq(users.id, actors.userId))
    .where(and(eq(actors.communityId, communityId), eq(actors.kind, "human"), eq(users.emailVerified, true), sql`lower(btrim(${users.email})) = ${facts.email}`))
    .limit(2);
  return matches.length === 1 ? { actorId: matches[0]!.id, link: false } : { actorId: null, link: false };
}

async function customerLinked(tx: Conn, communityId: string, actorId: string, customerId: string) {
  const [row] = await tx
    .select({ actorId: commerceStripeCustomers.actorId })
    .from(commerceStripeCustomers)
    .where(and(eq(commerceStripeCustomers.communityId, communityId), eq(commerceStripeCustomers.actorId, actorId), eq(commerceStripeCustomers.customerId, customerId)));
  return !!row;
}

/** Whether a subscription is this community's business: it says so in its metadata, or it is on one of our plans. */
async function relevant(tx: Conn, communityId: string, facts: SubscriptionFacts, previous: SubscriptionRow | undefined) {
  if (previous || facts.metadata.community_id === communityId) return true;
  if (facts.metadata.community_id && facts.metadata.community_id !== communityId) return false;
  if (!facts.priceIds.length) return false;
  const [plan] = await tx.select({ id: commerceStripePlans.id }).from(commerceStripePlans).where(and(eq(commerceStripePlans.communityId, communityId), inArray(commerceStripePlans.stripePriceId, facts.priceIds))).limit(1);
  return !!plan;
}

/**
 * Stores Stripe's current facts for a subscription and syncs the access of its member (and of a previous one).
 *
 * `syncedAt` is the time the Stripe read began, so it means "this is the state as of that moment". A read that began
 * before the row was last written is stale: its facts are not written (a later read already stored newer ones), but its
 * hints still apply, because a checkout's binding (the member it resolved, the Customer it may link, the access it
 * grants) is knowledge the stored facts do not carry on their own.
 */
async function storeFacts(tx: Tx, communityId: string, facts: SubscriptionFacts, hints: Hints, now = new Date(), readStartedAt?: Date) {
  const [previous] = await tx.select().from(commerceStripeSubscriptions).where(and(eq(commerceStripeSubscriptions.communityId, communityId), eq(commerceStripeSubscriptions.subscriptionId, facts.id)));
  const stale = !!readStartedAt && !!previous && previous.syncedAt.getTime() > readStartedAt.getTime();
  if (stale) return applyHints(tx, communityId, previous!, hints, now);
  if (!(await relevant(tx, communityId, facts, previous))) return { stored: false as const, actorId: null };
  const { actorId, link } = await resolveSubscriber(tx, communityId, facts, previous, hints);
  const values = {
    customerId: facts.customerId,
    actorId,
    // A deleted account's email was scrubbed (see the module's `actor.deleted`); Stripe still has it, we do not keep it.
    email: actorId && (await isDeletedMember(tx, actorId)) ? null : facts.email,
    status: facts.status,
    priceIds: facts.priceIds,
    currentPeriodEnd: facts.currentPeriodEnd,
    cancelAtPeriodEnd: facts.cancelAtPeriodEnd,
    pastDueSince: facts.status === "past_due" ? (previous?.status === "past_due" && previous.pastDueSince ? previous.pastDueSince : now) : null,
    canceledAt: facts.canceledAt ? new Date(facts.canceledAt * 1000) : null,
    livemode: facts.livemode,
    checkoutSessionId: previous?.checkoutSessionId ?? hints.checkoutSessionId ?? null,
    syncedAt: readStartedAt ?? now,
  };
  await tx
    .insert(commerceStripeSubscriptions)
    .values({ communityId, subscriptionId: facts.id, ...values })
    .onConflictDoUpdate({ target: [commerceStripeSubscriptions.communityId, commerceStripeSubscriptions.subscriptionId], set: values });
  if (actorId) {
    // The Customer becomes this member's billing portal only when a checkout of theirs made it (see `resolveSubscriber`).
    if (link) await linkCustomer(tx, communityId, actorId, facts.customerId, facts.livemode);
    await warnDuplicateSubscriptions(tx, communityId, actorId, facts, now);
    await syncSubscriber(tx, communityId, actorId, now);
  }
  if (previous?.actorId && previous.actorId !== actorId) await syncSubscriber(tx, communityId, previous.actorId, now);
  return { stored: true as const, actorId };
}

export async function isDeletedMember(tx: Conn, actorId: string) {
  const [row] = await tx.select({ handle: actors.handle }).from(actors).where(eq(actors.id, actorId));
  return row?.handle === deletedMemberHandle(actorId);
}

/** A key that lacks a permission, or is wrong or revoked, fails the same way on every retry; anything else may pass. */
const permanentStripeError = (error: unknown) => ["StripePermissionError", "StripeAuthenticationError"].includes((error as { type?: string } | null)?.type ?? "");

const CANCEL_FAILED = "commerce_stripe.subscription_cancel_failed";

/** Admins hear once per subscription that Stripe will not cancel it, or that it must be reviewed first (audit entry + in-app notice). */
async function recordCancelFailure(
  db: Db,
  communityId: string,
  actorId: string,
  subscriptionId: string,
  error: unknown,
  notice: "subscription.cancel_failed" | "subscription.review_after_deletion" = "subscription.cancel_failed",
) {
  await withCommunityLock(db, communityId, async (tx) => {
    const [known] = await tx
      .select({ id: core.auditLog.id })
      .from(core.auditLog)
      .where(and(eq(core.auditLog.communityId, communityId), eq(core.auditLog.action, CANCEL_FAILED), sql`${core.auditLog.payload}->>'subscriptionId' = ${subscriptionId}`))
      .limit(1);
    if (known) return;
    const [row] = await tx.select({ livemode: commerceStripeSubscriptions.livemode }).from(commerceStripeSubscriptions).where(and(eq(commerceStripeSubscriptions.communityId, communityId), eq(commerceStripeSubscriptions.subscriptionId, subscriptionId)));
    const link = `https://dashboard.stripe.com/${row?.livemode === false ? "test/" : ""}subscriptions/${subscriptionId}`;
    await tx.insert(core.auditLog).values({
      communityId,
      actorId,
      action: CANCEL_FAILED,
      subjectType: "actor",
      subjectId: actorId,
      payload: { subscriptionId, reason: "account_deleted", error: String(error instanceof Error ? error.message : error).slice(0, 300) },
    });
    await recordSubscriptionCancelFailed(tx, { communityId, actorId, subscriptionId, link, type: notice });
  });
}

/**
 * Cancels one subscription of a deleted member in Stripe, with no prorated credit or final invoice, and stores it as
 * Stripe returns it (access ends with it); the audit log records it. One Stripe no longer knows is ended here too. A
 * permanent Stripe refusal (the key lacks the permission) is made visible to admins and returns false; any other
 * failure throws.
 */
async function cancelOne(db: Db, communityId: string, actorId: string, id: string, client: CommerceStripeClient) {
  let facts: SubscriptionFacts | null;
  try {
    facts = await client.cancelSubscription(id);
  } catch (error) {
    if (!permanentStripeError(error)) throw error;
    await recordCancelFailure(db, communityId, actorId, id, error);
    return false;
  }
  return withCommunityLock(db, communityId, async (tx) => {
    const now = new Date();
    const ended = facts ? (await storeFacts(tx, communityId, facts, {}, now)).stored : !!(await endMissing(tx, communityId, id, now));
    if (!ended) return false;
    await tx.insert(core.auditLog).values({ communityId, actorId, action: "commerce_stripe.subscription_canceled", subjectType: "actor", subjectId: actorId, payload: { subscriptionId: id, reason: "account_deleted" } });
    return true;
  });
}

const liveOf = (communityId: string) => and(eq(commerceStripeSubscriptions.communityId, communityId), sql`${commerceStripeSubscriptions.status} not in ('canceled', 'incomplete_expired')`);

/** The member's own billing: their linked Customer pays for the subscription (the rule the billing portal uses). */
const billedTo = sql`exists (select 1 from ${commerceStripeCustomers} where ${commerceStripeCustomers.communityId} = ${commerceStripeSubscriptions.communityId} and ${commerceStripeCustomers.actorId} = ${commerceStripeSubscriptions.actorId} and ${commerceStripeCustomers.customerId} = ${commerceStripeSubscriptions.customerId})`;

/**
 * Account deletion: each of the member's subscriptions that has not ended is cancelled in Stripe at once (see
 * `cancelOne`), when the member is its payer (their linked Customer) and it was made in the configured key's mode.
 * Any other one (matched by email alone, so maybe someone else's card; or invisible to this key) is left to admins,
 * told once. A transient Stripe failure throws after the others were tried, so the outbox retries the event; the sweep
 * also retries (see `cancelDeletedMembersLive`).
 */
export async function cancelDeletedMemberSubscriptions(db: Db, communityId: string, actorId: string, injected?: CommerceStripeClient) {
  const subs = await db
    .select({ id: commerceStripeSubscriptions.subscriptionId, livemode: commerceStripeSubscriptions.livemode, billed: sql<boolean>`${billedTo}` })
    .from(commerceStripeSubscriptions)
    .where(and(liveOf(communityId), eq(commerceStripeSubscriptions.actorId, actorId)));
  if (!subs.length) return;
  const keyMode = await keyLivemode(db, communityId);
  const live: typeof subs = [];
  for (const sub of subs) {
    if (!sub.billed) await recordCancelFailure(db, communityId, actorId, sub.id, "Matched to the member by email only; check who pays for it before cancelling", "subscription.review_after_deletion");
    else if (keyMode !== null && keyMode !== sub.livemode) await recordCancelFailure(db, communityId, actorId, sub.id, "Made in the other Stripe mode than the configured key", "subscription.review_after_deletion");
    else live.push(sub);
  }
  if (!live.length) return;
  let client: CommerceStripeClient;
  try {
    client = await resolveClient(db, communityId, injected);
  } catch (error) {
    for (const { id } of live) await recordCancelFailure(db, communityId, actorId, id, error);
    return;
  }
  let transient: unknown;
  for (const { id } of live) {
    try {
      await cancelOne(db, communityId, actorId, id, client);
    } catch (error) {
      transient ??= error;
    }
  }
  if (transient) throw transient;
}

/**
 * The sweep's retry: live subscriptions of deleted accounts that deletion may cancel (see
 * `cancelDeletedMemberSubscriptions`), after a key fixed since or an outbox that gave up. Least recently tried first; one
 * that is not cancelled goes to the back, so refusals never fill the batch.
 */
async function cancelDeletedMembersLive(db: Db, communityId: string, injected: CommerceStripeClient | undefined, deadline: number) {
  const keyMode = await keyLivemode(db, communityId);
  const live = await db
    .select({ id: commerceStripeSubscriptions.subscriptionId, actorId: commerceStripeSubscriptions.actorId })
    .from(commerceStripeSubscriptions)
    .innerJoin(core.actors, eq(core.actors.id, commerceStripeSubscriptions.actorId))
    .where(
      and(
        liveOf(communityId),
        eq(core.actors.communityId, communityId),
        sql`${core.actors.handle} = ${deletedMemberHandle("")} || ${core.actors.id}::text`,
        billedTo,
        keyMode === null ? undefined : eq(commerceStripeSubscriptions.livemode, keyMode),
      ),
    )
    .orderBy(asc(commerceStripeSubscriptions.syncedAt))
    .limit(SWEEP_BATCH);
  if (!live.length) return 0;
  let client: CommerceStripeClient;
  try {
    client = await resolveClient(db, communityId, injected);
  } catch {
    return 0;
  }
  let cancelled = 0;
  for (const { id, actorId } of live) {
    if (Date.now() > deadline) break;
    const done = await cancelOne(db, communityId, actorId!, id, client).catch(() => false);
    if (done) cancelled++;
    else await db.update(commerceStripeSubscriptions).set({ syncedAt: new Date() }).where(and(eq(commerceStripeSubscriptions.communityId, communityId), eq(commerceStripeSubscriptions.subscriptionId, id)));
  }
  return cancelled;
}

/** Syncs a subscriber's access; whatever it takes away (the subscription ended or went unpaid) the member is told about. */
async function syncSubscriber(tx: Tx, communityId: string, actorId: string, now: Date) {
  const sync = await syncActorAccess(tx, communityId, actorId, now);
  await recordPaidAccessEnded(tx, { communityId, actorId, targets: sync.revoked });
  return sync;
}

/**
 * Stripe says the subscription does not exist. A stored one made in the configured key's mode was deleted in Stripe:
 * it is ended, so it stops granting. One of the other mode is only invisible to this key (a test subscription after the
 * switch to live, or a live one while a test key is set by mistake): it is left as it is, and it does not grant while
 * the modes differ (see `syncActorAccess`), so switching the key back restores it. One we never stored is ignored.
 */
async function endMissing(tx: Tx, communityId: string, subscriptionId: string, now: Date) {
  const mine = and(eq(commerceStripeSubscriptions.communityId, communityId), eq(commerceStripeSubscriptions.subscriptionId, subscriptionId));
  const [previous] = await tx.select().from(commerceStripeSubscriptions).where(mine);
  if (!previous) return null;
  const livemode = await keyLivemode(tx, communityId);
  if (livemode !== null && livemode !== previous.livemode) {
    await tx.update(commerceStripeSubscriptions).set({ syncedAt: now }).where(mine);
    return null;
  }
  await tx
    .update(commerceStripeSubscriptions)
    .set({ status: "canceled", pastDueSince: null, canceledAt: previous.canceledAt ?? now, cancelAtPeriodEnd: false, syncedAt: now })
    .where(mine);
  if (previous.actorId) await syncSubscriber(tx, communityId, previous.actorId, now);
  return previous;
}

/**
 * A checkout of ours binding a subscription whose stored facts are newer than this read: the membership hint is the
 * only new information, so it is written (when the row has no member yet) and its access synced, while the facts from
 * the older read are dropped. The Customer is linked only when the checkout's own rules allow it (see `Hints`).
 */
async function applyHints(tx: Tx, communityId: string, previous: SubscriptionRow, hints: Hints, now: Date) {
  const hinted = hints.actorId ? (await tx.select({ id: actors.id }).from(actors).where(and(eq(actors.id, hints.actorId), eq(actors.communityId, communityId))))[0]?.id ?? null : null;
  const actorId = previous.actorId ?? hinted;
  if (!actorId) return { stored: false as const, actorId: null };
  if (!previous.actorId && hinted) {
    await tx.update(commerceStripeSubscriptions).set({ actorId: hinted, checkoutSessionId: previous.checkoutSessionId ?? hints.checkoutSessionId ?? null }).where(and(eq(commerceStripeSubscriptions.communityId, communityId), eq(commerceStripeSubscriptions.subscriptionId, previous.subscriptionId)));
    if (hints.linkCustomer !== false) await linkCustomer(tx, communityId, hinted, previous.customerId, previous.livemode);
    await syncActorAccess(tx, communityId, hinted, now);
  }
  return { stored: true as const, actorId };
}

/**
 * A member should hold one granting subscription per access group. Two mean they were charged twice (an old checkout
 * session, two tabs, a guest buy of their own email); the app never cancels a subscription, so admins are told. This is
 * the backstop for whatever slipped past the checkout-time check.
 */
async function warnDuplicateSubscriptions(tx: Tx, communityId: string, actorId: string, facts: SubscriptionFacts, now: Date) {
  if (!facts.priceIds.length) return;
  const grace = await graceDaysOf(tx, communityId);
  const [groups, mine] = await Promise.all([
    tx
      .selectDistinct({ accessGroupId: commerceStripePlans.accessGroupId })
      .from(commerceStripePlans)
      .where(and(eq(commerceStripePlans.communityId, communityId), inArray(commerceStripePlans.stripePriceId, facts.priceIds), sql`${commerceStripePlans.accessGroupId} is not null`)),
    tx
      .select({ subscriptionId: commerceStripeSubscriptions.subscriptionId, status: commerceStripeSubscriptions.status, pastDueSince: commerceStripeSubscriptions.pastDueSince, priceIds: commerceStripeSubscriptions.priceIds })
      .from(commerceStripeSubscriptions)
      .where(and(eq(commerceStripeSubscriptions.communityId, communityId), eq(commerceStripeSubscriptions.actorId, actorId), sql`${commerceStripeSubscriptions.subscriptionId} <> ${facts.id}`)),
  ]);
  const groupIds = new Set(groups.flatMap((g) => (g.accessGroupId ? [g.accessGroupId] : [])));
  if (!groupIds.size || !mine.length) return;
  const prices = await tx.select({ accessGroupId: commerceStripePlans.accessGroupId, stripePriceId: commerceStripePlans.stripePriceId }).from(commerceStripePlans).where(and(eq(commerceStripePlans.communityId, communityId), inArray(commerceStripePlans.stripePriceId, [...new Set(mine.flatMap((s) => s.priceIds))])));
  const shared = new Set<string>();
  for (const s of mine) {
    if (!subscriptionEntitled(s, grace, now)) continue;
    for (const p of prices) if (p.accessGroupId && groupIds.has(p.accessGroupId) && s.priceIds.includes(p.stripePriceId)) shared.add(s.subscriptionId);
  }
  if (!shared.size) return;
  console.warn(`commerce-stripe: duplicate subscription for community ${communityId}, actor ${actorId}: ${facts.id} alongside ${[...shared].join(", ")}`);
}

export type SubscriptionEventResult = { duplicate?: boolean; ignored?: boolean; subscriptionId?: string; status?: string; actorId?: string | null };

/**
 * What a subscription event already says about a subscription, before Stripe is read: its metadata and the price ids
 * on its items. Older API versions keep items on the subscription and `price` on the plan; newer ones on `items`.
 */
function eventSubscriptionHints(event: Stripe.Event): { metadata: Record<string, string>; priceIds: string[] } {
  const sub = event.data.object as Stripe.Subscription & { plan?: { id?: string } | null; items?: { data?: { price?: { id?: string } }[] } };
  const priceIds = [...new Set([...(sub.items?.data ?? []).flatMap((i) => (i.price?.id ? [i.price.id] : [])), ...(sub.plan?.id ? [sub.plan.id] : [])])];
  return { metadata: (sub.metadata ?? {}) as Record<string, string>, priceIds };
}

/**
 * Whether this community could own the subscription, from the event and local rows alone, so an event for a
 * subscription on someone else's price is answered without a Stripe read (and without taking the community lock).
 * True when we already store the subscription, the event's metadata names this community, or one of its price ids is
 * one of this community's plans (archived plans included).
 */
async function couldBeOurs(db: Conn, communityId: string, subscriptionId: string, event: Stripe.Event | undefined) {
  const [known] = await db
    .select({ id: commerceStripeSubscriptions.subscriptionId })
    .from(commerceStripeSubscriptions)
    .where(and(eq(commerceStripeSubscriptions.communityId, communityId), eq(commerceStripeSubscriptions.subscriptionId, subscriptionId)));
  if (known) return true;
  if (!event) return true; // no payload to judge from (import, sweep, a checkout of ours): read Stripe and decide after
  const { metadata, priceIds } = eventSubscriptionHints(event);
  if (metadata.community_id === communityId) return true;
  if (metadata.community_id) return false;
  if (!priceIds.length) return false;
  const [plan] = await db
    .select({ id: commerceStripePlans.id })
    .from(commerceStripePlans)
    .where(and(eq(commerceStripePlans.communityId, communityId), inArray(commerceStripePlans.stripePriceId, priceIds)))
    .limit(1);
  return !!plan;
}

/**
 * Re-reads a subscription from Stripe and applies it: the status Stripe reports now decides, whatever the order the
 * events came in (or a replayed one). Stripe is read outside the community lock (a slow call must not hold a database
 * connection while a whole community's webhooks wait); only the write and the access sync are under it. `syncedAt`
 * records when the read began, so a read that began before the row was last written never overwrites those newer facts
 * (its hints still apply, see `storeFacts`). `event` is recorded as applied in the same transaction.
 */
export async function syncSubscription(
  db: Db,
  communityId: string,
  subscriptionId: string,
  opts: { event?: Stripe.Event; hints?: Hints; injected?: CommerceStripeClient; mainSlug?: string; now?: Date } = {},
): Promise<SubscriptionEventResult> {
  if (opts.event && (await eventSeen(db, communityId, opts.event.id))) return { duplicate: true };
  if (!(await couldBeOurs(db, communityId, subscriptionId, opts.event))) return { ignored: true, subscriptionId };
  const client = await resolveClient(db, communityId, opts.injected, opts.mainSlug);
  const readStartedAt = opts.now ?? new Date();
  const facts = await stripeCall(() => client.retrieveSubscription(subscriptionId));
  return withCommunityLock(db, communityId, async (tx) => {
    if (opts.event && !(await claimEvent(tx, communityId, opts.event))) return { duplicate: true };
    if (!facts) {
      const ended = await endMissing(tx, communityId, subscriptionId, opts.now ?? new Date());
      return ended ? { subscriptionId, status: "canceled", actorId: ended.actorId } : { ignored: true, subscriptionId };
    }
    const result = await storeFacts(tx, communityId, facts, opts.hints ?? {}, opts.now, readStartedAt);
    if (!result.stored) return { ignored: true, subscriptionId };
    return { subscriptionId, status: facts.status, actorId: result.actorId };
  });
}

/** The subscription an invoice belongs to (older API versions: `invoice.subscription`; newer: `parent.subscription_details`). */
export function invoiceSubscriptionId(invoice: Stripe.Invoice & { subscription?: string | { id: string } | null }) {
  const candidates = [invoice.subscription, invoice.parent?.subscription_details?.subscription];
  for (const c of candidates) {
    const id = typeof c === "string" ? c : c?.id;
    if (id) return id;
  }
  return null;
}

async function targetsOf(db: Conn, communityId: string, priceIds: string[]) {
  if (!priceIds.length) return { plans: [] as Plan[], targets: [] as { type: "group" | "course"; id: string; name: string; slug: string | null }[] };
  const plans = await db.select().from(commerceStripePlans).where(and(eq(commerceStripePlans.communityId, communityId), inArray(commerceStripePlans.stripePriceId, priceIds)));
  const groupIds = [...new Set(plans.flatMap((p) => (p.accessGroupId ? [p.accessGroupId] : [])))];
  const courseIds = [...new Set(plans.flatMap((p) => (p.courseId ? [p.courseId] : [])))];
  const [groups, courses] = await Promise.all([
    groupIds.length
      ? db.select({ id: accessGroups.id, name: accessGroups.name, slug: commerceStripeGroups.slug }).from(accessGroups).leftJoin(commerceStripeGroups, eq(commerceStripeGroups.accessGroupId, accessGroups.id)).where(inArray(accessGroups.id, groupIds))
      : [],
    courseIds.length ? db.select({ id: spaces.id, name: spaces.name, slug: core.courses.slug }).from(spaces).innerJoin(core.courses, eq(core.courses.spaceId, spaces.id)).where(inArray(spaces.id, courseIds)) : [],
  ]);
  return {
    plans,
    targets: [...groups.map((g) => ({ type: "group" as const, id: g.id, name: g.name, slug: g.slug ?? null })), ...courses.map((c) => ({ type: "course" as const, id: c.id, name: c.name, slug: c.slug }))],
  };
}

async function presentSubscriptions(db: Conn, communityId: string, rows: SubscriptionRow[], now = new Date()) {
  const grace = await graceDaysOf(db, communityId);
  const { plans, targets } = await targetsOf(db, communityId, [...new Set(rows.flatMap((r) => r.priceIds))]);
  return rows.map((r) => {
    const mine = plans.filter((p) => r.priceIds.includes(p.stripePriceId));
    const plan = mine[0];
    return {
      subscriptionId: r.subscriptionId,
      status: r.status,
      entitled: subscriptionEntitled(r, grace, now),
      targets: targets.filter((t) => mine.some((p) => (t.type === "group" ? p.accessGroupId : p.courseId) === t.id)),
      interval: plan?.interval ?? null,
      priceDisplay: plan ? formatPrice(plan.amount, plan.currency) : null,
      currentPeriodEnd: r.currentPeriodEnd ? new Date(r.currentPeriodEnd * 1000) : null,
      cancelAtPeriodEnd: r.cancelAtPeriodEnd,
      graceEndsAt: graceEndsAt(r, grace),
    };
  });
}

/** The member's subscriptions (abandoned checkouts, `incomplete_expired`, left out), newest first. */
export async function mySubscriptions(db: Conn, communityId: string, actorId: string, injected?: CommerceStripeClient, mainSlug?: string) {
  const livemode = await keyLivemode(db, communityId, mainSlug);
  const rows = await db
    .select()
    .from(commerceStripeSubscriptions)
    .where(
      and(
        eq(commerceStripeSubscriptions.communityId, communityId),
        eq(commerceStripeSubscriptions.actorId, actorId),
        sql`${commerceStripeSubscriptions.status} <> 'incomplete_expired'`,
        livemode === null ? undefined : eq(commerceStripeSubscriptions.livemode, livemode),
      ),
    )
    .orderBy(desc(commerceStripeSubscriptions.createdAt));
  const customer = await customerOf(db, communityId, actorId);
  return { items: await presentSubscriptions(db, communityId, rows), canManageBilling: !!customer && (await sellable(db, communityId, injected, mainSlug)) };
}

/**
 * The member's Stripe Customer: only one this member's own checkout linked (or a guest checkout that created their
 * account). Never the customer on a subscription matched by email alone: anyone can type a member's address at
 * checkout, and the portal would show them the payer's card and invoices.
 */
async function customerOf(db: Conn, communityId: string, actorId: string) {
  const livemode = await keyLivemode(db, communityId);
  const [linked] = await db
    .select({ customerId: commerceStripeCustomers.customerId })
    .from(commerceStripeCustomers)
    .where(and(eq(commerceStripeCustomers.communityId, communityId), eq(commerceStripeCustomers.actorId, actorId), livemode === null ? undefined : eq(commerceStripeCustomers.livemode, livemode)));
  return linked?.customerId ?? null;
}

/** A Customer Portal session for the member's own Stripe Customer (cancel, change card, invoices). */
export async function billingPortal(db: Db, communityId: string, actorId: string, webUrl: string, returnPath: string | undefined, injected?: CommerceStripeClient, mainSlug?: string) {
  const customerId = await customerOf(db, communityId, actorId);
  if (!customerId) throw new DomainError("BAD_REQUEST", "There is no subscription to manage yet", "BILLING_NOT_AVAILABLE");
  const client = await resolveClient(db, communityId, injected, mainSlug);
  const returnUrl = `${webUrl.replace(/\/$/, "")}${returnPath ?? "/settings/purchases"}`;
  return stripeCall(() => client.createBillingPortalSession({ customerId, returnUrl }));
}

export async function adminSubscriptions(db: Conn, communityId: string, f: { status?: string; limit: number; offset: number }) {
  const where = and(eq(commerceStripeSubscriptions.communityId, communityId), f.status ? eq(commerceStripeSubscriptions.status, f.status) : undefined);
  const [rows, [total]] = await Promise.all([
    db
      .select({ sub: commerceStripeSubscriptions, displayName: actors.displayName, actorEmail: actors.email })
      .from(commerceStripeSubscriptions)
      .leftJoin(actors, eq(actors.id, commerceStripeSubscriptions.actorId))
      .where(where)
      .orderBy(desc(commerceStripeSubscriptions.createdAt), desc(commerceStripeSubscriptions.subscriptionId))
      .limit(f.limit)
      .offset(f.offset),
    db.select({ n: count() }).from(commerceStripeSubscriptions).where(where),
  ]);
  const presented = await presentSubscriptions(db, communityId, rows.map((r) => r.sub));
  return {
    items: rows.map((r, i) => ({
      ...presented[i]!,
      member: { actorId: r.sub.actorId, displayName: r.displayName, email: r.sub.email ?? r.actorEmail },
      customerId: r.sub.customerId,
      livemode: r.sub.livemode,
      stripeUrl: `https://dashboard.stripe.com/${r.sub.livemode ? "" : "test/"}subscriptions/${r.sub.subscriptionId}`,
      syncedAt: r.sub.syncedAt,
    })),
    total: total?.n ?? 0,
  };
}

/**
 * The subscriptions still charging for one access group's plans (active, trialing, past_due). The app never cancels a
 * subscription, so an admin who stops the plans, makes the group free or deletes it must cancel these in Stripe.
 */
export async function adminGroupSubscriptions(db: Conn, communityId: string, accessGroupId: string) {
  const plans = await db
    .select({ stripePriceId: commerceStripePlans.stripePriceId })
    .from(commerceStripePlans)
    .where(and(eq(commerceStripePlans.communityId, communityId), eq(commerceStripePlans.accessGroupId, accessGroupId)));
  const priceIds = plans.map((p) => p.stripePriceId);
  if (!priceIds.length) return { items: [], total: 0 };
  const rows = await db
    .select({ sub: commerceStripeSubscriptions, displayName: actors.displayName, actorEmail: actors.email })
    .from(commerceStripeSubscriptions)
    .leftJoin(actors, eq(actors.id, commerceStripeSubscriptions.actorId))
    .where(and(eq(commerceStripeSubscriptions.communityId, communityId), inArray(commerceStripeSubscriptions.status, [...CHARGING_STATUSES])));
  const mine = rows.filter((r) => r.sub.priceIds.some((p) => priceIds.includes(p)));
  return {
    items: mine.map((r) => ({
      subscriptionId: r.sub.subscriptionId,
      member: { actorId: r.sub.actorId, displayName: r.displayName, email: r.sub.email ?? r.actorEmail },
      status: r.sub.status,
      currentPeriodEnd: r.sub.currentPeriodEnd ? new Date(r.sub.currentPeriodEnd * 1000) : null,
      stripeUrl: `https://dashboard.stripe.com/${r.sub.livemode ? "" : "test/"}subscriptions/${r.sub.subscriptionId}`,
    })),
    total: mine.length,
  };
}

/**
 * Takes over existing subscriptions: every subscription on the account whose price is one of this community's plans
 * (adopted Dashboard prices included) is stored and its member granted, matched only through a linked Customer or a
 * verified email (see `resolveSubscriber`). Unmatched ones are kept (listed for admins) and match later, e.g. once the
 * member's Customer is linked by a checkout or the subscription is re-read.
 */
export async function importSubscriptions(db: Db, communityId: string, injected?: CommerceStripeClient, mainSlug?: string) {
  const client = await resolveClient(db, communityId, injected, mainSlug);
  const prices = new Set((await db.select({ id: commerceStripePlans.stripePriceId }).from(commerceStripePlans).where(eq(commerceStripePlans.communityId, communityId))).map((p) => p.id));
  const found: SubscriptionFacts[] = [];
  let checked = 0;
  await stripeCall(async () => {
    for await (const facts of client.listSubscriptions()) {
      checked++;
      if (facts.metadata.community_id === communityId || facts.priceIds.some((p) => prices.has(p))) found.push(facts);
    }
  });
  let imported = 0;
  let unmatched = 0;
  // The list is only a selection: each subscription is re-read under the lock (as webhooks do), so one changed by a
  // webhook since the list was read is never stored with its older status.
  for (const facts of found) {
    const result = await syncSubscription(db, communityId, facts.id, { injected: client });
    if (result.ignored || result.duplicate) continue;
    imported++;
    if (!result.actorId) unmatched++;
  }
  return { checked, imported, unmatched };
}

/**
 * After the switch to a live key, test-mode purchases stop granting (see `syncActorAccess`); this takes back what they
 * gave from members who still hold it, so the cutover needs no event of theirs. Only under a live key: a test key set
 * by mistake never takes live buyers' access away.
 */
async function revokeTestModeGrants(db: Db, communityId: string, now: Date) {
  if ((await keyLivemode(db, communityId)) !== true) return 0;
  const o = commerceStripeOrders;
  const s = commerceStripeSubscriptions;
  const affected = await db
    .select({ id: actors.id })
    .from(actors)
    .where(
      and(
        eq(actors.communityId, communityId),
        or(
          sql`exists (select 1 from ${o} where ${o.communityId} = ${communityId} and ${o.actorId} = ${actors.id} and ${o.livemode} = false and ${inArray(o.status, GRANTING_ORDER_STATUSES)})`,
          sql`exists (select 1 from ${s} where ${s.communityId} = ${communityId} and ${s.actorId} = ${actors.id} and ${s.livemode} = false)`,
        ),
        or(
          sql`exists (select 1 from ${core.courseEnrollments} join ${spaces} on ${spaces.id} = ${core.courseEnrollments.courseId} where ${core.courseEnrollments.actorId} = ${actors.id} and ${core.courseEnrollments.source} = 'purchase' and ${spaces.communityId} = ${communityId})`,
          sql`exists (select 1 from ${accessGroupMembers} join ${accessGroups} on ${accessGroups.id} = ${accessGroupMembers.accessGroupId} where ${accessGroupMembers.actorId} = ${actors.id} and ${accessGroupMembers.source} = 'purchase' and ${accessGroups.communityId} = ${communityId})`,
        ),
      ),
    );
  let revoked = 0;
  for (const { id } of affected) {
    const sync = await withCommunityLock(db, communityId, (tx) => syncSubscriber(tx, communityId, id, now));
    revoked += sync.revoked.length;
  }
  return revoked;
}

const SWEEP_BATCH = 50;
/** The sweep stops starting Stripe reads after this long (the worker runs it inline with its other jobs). */
const SWEEP_BUDGET_MS = 60_000;

/**
 * The worker's sweep (every few minutes): past-due subscriptions whose grace ran out lose access (no Stripe call), and
 * subscriptions that may have changed without a webhook reaching us are re-read from Stripe: those set to cancel whose
 * period ended, and any still-live one not read for a day. Errors for one community never stop the others.
 */
export async function sweepSubscriptions(db: Db, injected?: CommerceStripeClient, now = new Date()) {
  const result = { expired: 0, refreshed: 0, failed: 0, cancelled: 0, testModeRevoked: 0 };
  const started = Date.now();
  await clearCheckoutAttempts(db, now);
  for (const { communityId } of await db.select({ communityId: commerceStripeConfig.communityId }).from(commerceStripeConfig)) {
    result.testModeRevoked += await revokeTestModeGrants(db, communityId, now).catch(() => 0);
  }
  const communitiesWithSubs = await db.selectDistinct({ id: commerceStripeSubscriptions.communityId }).from(commerceStripeSubscriptions);
  for (const { id: communityId } of communitiesWithSubs) {
    const grace = await graceDaysOf(db, communityId);
    const pastDue = await db
      .select()
      .from(commerceStripeSubscriptions)
      .where(and(eq(commerceStripeSubscriptions.communityId, communityId), eq(commerceStripeSubscriptions.status, "past_due"), sql`${commerceStripeSubscriptions.actorId} is not null`));
    for (const sub of pastDue) {
      if (subscriptionEntitled(sub, grace, now)) continue;
      const changed = await withCommunityLock(db, communityId, (tx) => syncSubscriber(tx, communityId, sub.actorId!, now));
      if (changed.revoked.length) result.expired++;
    }
    if (Date.now() - started <= SWEEP_BUDGET_MS) result.cancelled += await cancelDeletedMembersLive(db, communityId, injected, started + SWEEP_BUDGET_MS);
    const stale = await db
      .select({ id: commerceStripeSubscriptions.subscriptionId })
      .from(commerceStripeSubscriptions)
      .where(
        and(
          eq(commerceStripeSubscriptions.communityId, communityId),
          sql`${commerceStripeSubscriptions.status} not in ('canceled', 'incomplete_expired')`,
          or(
            and(eq(commerceStripeSubscriptions.cancelAtPeriodEnd, true), lt(commerceStripeSubscriptions.currentPeriodEnd, Math.floor(now.getTime() / 1000))),
            lt(commerceStripeSubscriptions.syncedAt, new Date(now.getTime() - 86_400_000)),
          ),
        ),
      )
      .orderBy(asc(commerceStripeSubscriptions.syncedAt))
      .limit(SWEEP_BATCH);
    if (!stale.length || Date.now() - started > SWEEP_BUDGET_MS) continue;
    let client: CommerceStripeClient;
    try {
      client = await resolveClient(db, communityId, injected);
    } catch {
      result.failed += stale.length; // no usable Stripe key for this community: skip it, not row by row
      continue;
    }
    for (const { id } of stale) {
      if (Date.now() - started > SWEEP_BUDGET_MS) break;
      try {
        await syncSubscription(db, communityId, id, { injected: client, now });
        result.refreshed++;
      } catch {
        result.failed++;
        // Sent to the back of the queue (ordered by syncedAt), so a subscription whose read keeps failing never starves
        // the others; it is tried again on a later sweep. (One Stripe reports as gone is ended instead, see endMissing.)
        await db
          .update(commerceStripeSubscriptions)
          .set({ syncedAt: now })
          .where(and(eq(commerceStripeSubscriptions.communityId, communityId), eq(commerceStripeSubscriptions.subscriptionId, id)));
      }
    }
  }
  return result;
}
