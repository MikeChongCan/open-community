import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { schema, type Conn, type Db } from "@terminus/db";
import { admitMember } from "./access";
import { audit, notify } from "./audit";
import { ensureMember, mayClaimByEmail } from "./communities";
import { DomainError, type CoursePurchaseProvider, type Ctx } from "./context";
import { purchaseConfirmationEmail, purchaseRefundEmail } from "./email";
import { intlLocale, matchLocale } from "@terminus/i18n";
import { emailLanguage, type EmailLanguage } from "./email-language";
import type { DeliveryDeps } from "./notification-delivery";
import type { EventHandlers } from "./events";
import { absoluteWebLink } from "./web-links";

/**
 * Course purchases, the core side. A payment module (commerce-stripe) owns orders and the payment provider; it calls
 * these services to find or create the buyer's member, to grant and take back `purchase` enrollments and to record the
 * `course.purchased` / `course.refunded` domain events. Joining the community is free: only paid courses are sold.
 */

const { accounts, actors, communities, courseEnrollments, courseLessons, courseSections, courses, joinRequests, sessions, spaces, users } = schema;

type Actor = typeof actors.$inferSelect;

/** Emails compare trimmed and lowercased everywhere a payment meets an account. */
export const normalizePurchaseEmail = (email: string | null | undefined) => email?.trim().toLowerCase() || null;

/** A price for people: "$49.00", "CA$120.00", "¥199.00"; zero-decimal currencies (JPY) are not divided. */
export function formatPrice(amount: number, currency: string, language: EmailLanguage = "en") {
  const code = currency.toUpperCase();
  try {
    const format = new Intl.NumberFormat(intlLocale(language), { style: "currency", currency: code });
    const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
    return format.format(amount / 10 ** digits);
  } catch {
    return `${(amount / 100).toFixed(2)} ${code}`;
  }
}

/** A system context acting as the buyer (audit rows and outbox events name them). */
const buyerCtx = (db: Db | Conn, actor: { id: string; communityId: string }): Ctx => ({
  db: db as Db,
  viewer: { id: actor.id, communityId: actor.communityId, kind: "human", role: "member", status: "active" },
});

export type Purchaser =
  | {
      status: "ok";
      actor: Actor;
      /** The account the member belongs to; null for a pre-created member the payment was put on (see below). */
      userId: string | null;
      /** An account was made for the payment email by this call (the only case a guest may be signed in from the success page). */
      createdUser: boolean;
      createdMember: boolean;
      admitted: boolean;
    }
  | { status: "banned"; actor: Actor };

/**
 * The member a payment belongs to, by the payment's email (normalized). Stripe does not prove the payer owns that
 * email, so a payment never links an account to someone else's member:
 * - an unverified account someone else registered with this email (it has a sign-in method, an `accounts` row) first
 *   loses that sign-in method and its sessions, as email verification does: the purchase attaches to its member, and
 *   only whoever receives the email gets back in (a code or link, which verifies it);
 * - the email's account already has a member here: that member;
 * - a pre-created member (invited, imported, or the bootstrap admin) has the email, and no account that may claim it
 *   exists (see `mayClaimByEmail`): the purchase goes on that member as it is, with no account made or linked. Its
 *   owner gets the course by signing in with the email (a link or code), which claims the member as usual;
 * - else the email's account (made now, with no password, when there is none) and a new plain member. An account made
 *   here never claims a pre-created member.
 * Paying admits the member even when joining needs approval or an invite (recorded as joined through a purchase). A
 * banned member is returned as banned and nothing changes: the payment module then holds the order for review. A member
 * made here takes `language` (the checkout page's) as theirs.
 */
export async function ensurePurchaser(db: Db, input: { communityId: string; email: string; name?: string | null; language?: string | null }): Promise<Purchaser> {
  const email = normalizePurchaseEmail(input.email);
  if (!email || !/^[^\s@]+@[^\s@]+$/.test(email)) throw new DomainError("BAD_REQUEST", "A valid email is required");
  const [community] = await db.select().from(communities).where(eq(communities.id, input.communityId));
  if (!community) throw new DomainError("NOT_FOUND", "Community not found");
  const [existingUser] = await db.select().from(users).where(sql`lower(btrim(${users.email})) = ${email}`).orderBy(asc(users.createdAt)).limit(1);
  // A ban sticks to the email: on the member's profile, or on the account it belongs to.
  const [banned] = await db
    .select()
    .from(actors)
    .where(
      and(
        eq(actors.communityId, community.id),
        eq(actors.status, "banned"),
        or(sql`lower(btrim(${actors.email})) = ${email}`, existingUser ? eq(actors.userId, existingUser.id) : undefined),
      ),
    )
    .limit(1);
  if (banned) return { status: "banned", actor: banned };

  // An unverified account whose email someone else registered (a password or another sign-in method, see the
  // `accounts` row) is not the payer's: the same cleanup as email verification takes away its way in and its
  // sessions first, so the purchase cannot hand the buyer's access to whoever typed their email. The real owner
  // gets in by signing in with this email (a code or link), which verifies it. An account made by an earlier guest
  // purchase has no `accounts` row and keeps its session, and a verified account is left alone.
  if (existingUser && !existingUser.emailVerified) {
    await db.transaction(async (tx) => {
      const removed = await tx.delete(accounts).where(eq(accounts.userId, existingUser.id)).returning({ id: accounts.id });
      if (!removed.length) return;
      await tx.delete(sessions).where(eq(sessions.userId, existingUser.id));
    });
  }

  const [linked] = existingUser ? await db.select().from(actors).where(and(eq(actors.communityId, community.id), eq(actors.userId, existingUser.id))) : [];
  const [precreated] = linked
    ? []
    : await db
        .select()
        .from(actors)
        .where(and(eq(actors.communityId, community.id), isNull(actors.userId), sql`lower(btrim(${actors.email})) = ${email}`))
        .orderBy(asc(actors.createdAt))
        .limit(1);

  let actor: Actor;
  let user = existingUser;
  let createdUser = false;
  // Whether the member existed before this payment (linked, claimed or pre-created) or is made now.
  const before = !!linked || !!precreated;
  if (precreated && !(existingUser && (await mayClaimByEmail(db, existingUser.id)))) {
    // Someone else may own this member (an admin, an imported member): the payment is theirs, the member is not handed out.
    actor = precreated;
  } else {
    if (!user) {
      const name = input.name?.trim() || email.split("@")[0] || "member";
      [user] = await db.insert(users).values({ id: Bun.randomUUIDv7(), name, email, emailVerified: false }).onConflictDoNothing().returning();
      createdUser = !!user;
      user ??= (await db.select().from(users).where(eq(users.email, email)))[0];
      if (!user) throw new Error("Could not create the buyer's account");
    }
    const sessionUser = { id: user.id, name: user.name, email: user.email, image: user.image ?? null };
    // As if joining were open: a new member is active (and admitted) at once. An account made here claims nothing.
    actor = await ensureMember(db, sessionUser, { ...community, joinPolicy: "open" }, createdUser ? { claimByEmail: false } : {});
  }
  if (actor.status === "banned") return { status: "banned", actor };
  // A member made by this payment reads in the language of the page they bought on, until they choose one.
  const language = matchLocale(input.language);
  if (!before && language && !actor.language) {
    const [updated] = await db.update(actors).set({ language }).where(and(eq(actors.id, actor.id), isNull(actors.language))).returning();
    if (updated) actor = updated;
  }
  let admitted = false;
  if (actor.status === "pending" || actor.status === "deactivated") {
    const current = actor;
    await db.transaction(async (tx) => {
      const [updated] = await tx.update(actors).set({ status: "active" }).where(and(eq(actors.id, current.id), inArray(actors.status, ["pending", "deactivated"]))).returning();
      if (!updated) return;
      actor = updated;
      admitted = true;
      await tx
        .update(joinRequests)
        .set({ status: "approved", reviewNote: "purchase", reviewedAt: new Date() })
        .where(and(eq(joinRequests.actorId, updated.id), eq(joinRequests.status, "pending")));
      await admitMember(tx, updated);
      await audit(buyerCtx(tx, updated), tx, "members.joined_by_purchase", "actor", updated.id, { source: "purchase" });
    });
  } else if (!before) {
    // A new member: record how they got in.
    const created = actor;
    await db.transaction((tx) => audit(buyerCtx(tx, created), tx, "members.joined_by_purchase", "actor", created.id, { source: "purchase", createdUser }));
  }
  return { status: "ok", actor, userId: actor.userId, createdUser, createdMember: !before, admitted };
}

/** The course rows a payment module needs (its own community's courses only). */
export async function purchasableCourse(db: Conn, communityId: string, courseId: string) {
  const [row] = await db
    .select({ course: courses, space: spaces })
    .from(courses)
    .innerJoin(spaces, eq(spaces.id, courses.spaceId))
    .where(and(eq(courses.spaceId, courseId), eq(spaces.communityId, communityId), eq(spaces.type, "course"), isNull(spaces.deletedAt)));
  return row ?? null;
}

/** By sales-page slug. */
export async function courseBySlug(db: Conn, communityId: string, slug: string) {
  const [row] = await db
    .select({ course: courses, space: spaces })
    .from(courses)
    .innerJoin(spaces, eq(spaces.id, courses.spaceId))
    .where(and(eq(courses.slug, slug.toLowerCase()), eq(spaces.communityId, communityId), eq(spaces.type, "course"), isNull(spaces.deletedAt)));
  return row ?? null;
}

/**
 * Grants a bought course: a `purchase` enrollment (idempotent). An enrollment the member already has (manual, run,
 * import...) is kept as it is, so a refund never takes away what was given by hand.
 */
export async function grantCoursePurchase(db: Conn, input: { courseId: string; actorId: string }) {
  const [row] = await db
    .insert(courseEnrollments)
    .values({ courseId: input.courseId, actorId: input.actorId, role: "student", source: "purchase" })
    .onConflictDoNothing()
    .returning();
  return { granted: !!row };
}

/** Takes a bought course back (full refund, dispute): only an enrollment whose source is `purchase`. Progress is kept. */
export async function revokeCoursePurchase(db: Conn, input: { courseId: string; actorId: string }) {
  const removed = await db
    .delete(courseEnrollments)
    .where(and(eq(courseEnrollments.courseId, input.courseId), eq(courseEnrollments.actorId, input.actorId), eq(courseEnrollments.source, "purchase")))
    .returning({ actorId: courseEnrollments.actorId });
  return { revoked: removed.length > 0 };
}

export type PurchaseEventInput = {
  communityId: string;
  courseId: string;
  actorId: string;
  orderId: string;
  amount: number;
  currency: string;
  /** The buyer's account was created at checkout (their email gets the sign-in link). */
  newAccount?: boolean;
  provider?: string;
};

/** Records a paid one-time course order as `course.purchased` (agents and integrations read it from the outbox). */
export async function recordCoursePurchased(db: Conn, input: PurchaseEventInput) {
  await db.insert(schema.outboxEvents).values({
    type: "course.purchased",
    payload: {
      subjectType: "course",
      subjectId: input.courseId,
      actorId: input.actorId,
      communityId: input.communityId,
      orderId: input.orderId,
      amount: input.amount,
      currency: input.currency,
      newAccount: !!input.newAccount,
      provider: input.provider ?? null,
    },
  });
}

/** Records a refund or dispute: the `course.refunded` domain event (`revoked`: the course was taken back). */
export async function recordCourseRefunded(db: Conn, input: PurchaseEventInput & { kind: "refund" | "partial_refund" | "dispute"; amountRefunded: number; revoked: boolean }) {
  await db.insert(schema.outboxEvents).values({
    type: "course.refunded",
    payload: {
      subjectType: "course",
      subjectId: input.courseId,
      actorId: input.actorId,
      communityId: input.communityId,
      orderId: input.orderId,
      amount: input.amount,
      amountRefunded: input.amountRefunded,
      currency: input.currency,
      kind: input.kind,
      revoked: input.revoked,
      provider: input.provider ?? null,
    },
  });
}

/** One order of a payment module, as the core's purchase events and notices describe it. */
export type PurchaseRecord = {
  communityId: string;
  actorId: string;
  orderId: string;
  subjectType: "course" | "group";
  subjectId: string;
  mode: "payment" | "subscription";
  /** The course's or group's name (a snapshot: it may be deleted later). */
  name: string;
  /** Where the buyer finds it in the web app ("/courses/<id>", "/groups/<slug>"). */
  path: string;
  amount: number;
  currency: string;
  /** The payment email, used when the member has no email of their own. */
  email?: string | null;
  /** The sales page's language at checkout (emails use it until the member picks one). */
  locale?: string | null;
  provider?: string;
};

/** The address purchase mail goes to: the member's account email, else their profile email, else the payment email. */
async function buyerEmail(db: Conn, actorId: string, fallback: string | null | undefined) {
  const [row] = await db.select({ userEmail: users.email, actorEmail: actors.email }).from(actors).leftJoin(users, eq(users.id, actors.userId)).where(eq(actors.id, actorId));
  return normalizePurchaseEmail(row?.userEmail ?? row?.actorEmail ?? fallback);
}

const activeAdmins = (db: Conn, communityId: string) =>
  db
    .select({ id: actors.id })
    .from(actors)
    .where(and(eq(actors.communityId, communityId), eq(actors.role, "admin"), eq(actors.status, "active"), eq(actors.kind, "human")))
    .orderBy(asc(actors.createdAt));

/** The admin notice for a fulfilled order, by what was bought. */
const purchaseNoticeType = (r: Pick<PurchaseRecord, "subjectType" | "mode">) =>
  r.mode === "subscription" ? "subscription.started" : r.subjectType === "group" ? "group.purchased" : "course.purchased";

/**
 * A fulfilled order (a course or access group; a one-time payment, or the first paid invoice of a subscription): the
 * `purchase.completed` event, once per order (the worker sends the buyer's confirmation email from it; the newsletter
 * adds the buyer), and an in-app notice for admins.
 */
export async function recordPurchaseCompleted(db: Conn, input: PurchaseRecord & { newAccount: boolean; guest: boolean }) {
  const email = await buyerEmail(db, input.actorId, input.email);
  await db.insert(schema.outboxEvents).values({
    type: "purchase.completed",
    payload: {
      communityId: input.communityId,
      actorId: input.actorId,
      email,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      mode: input.mode,
      orderId: input.orderId,
      name: input.name,
      path: input.path,
      amount: input.amount,
      currency: input.currency,
      newAccount: input.newAccount,
      guest: input.guest,
      locale: matchLocale(input.locale),
      provider: input.provider ?? null,
    },
  });
  const admins = await activeAdmins(db, input.communityId);
  await notify(db as Parameters<typeof notify>[0], {
    recipientIds: admins.map((a) => a.id),
    actorId: input.actorId,
    type: purchaseNoticeType(input),
    subjectType: input.subjectType === "group" ? "access_group" : "course",
    subjectId: input.subjectId,
    data: { orderId: input.orderId, name: input.name, mode: input.mode, amount: input.amount, currency: input.currency, priceDisplay: formatPrice(input.amount, input.currency) },
    spaceId: input.subjectType === "course" ? input.subjectId : undefined,
  });
}

/** A fully refunded order: `purchase.refunded`, same shape as `purchase.completed` (the worker emails the buyer). */
export async function recordPurchaseRefunded(db: Conn, input: PurchaseRecord & { amountRefunded: number }) {
  await db.insert(schema.outboxEvents).values({
    type: "purchase.refunded",
    payload: {
      communityId: input.communityId,
      actorId: input.actorId,
      email: await buyerEmail(db, input.actorId, input.email),
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      mode: input.mode,
      orderId: input.orderId,
      name: input.name,
      amount: input.amount,
      amountRefunded: input.amountRefunded,
      currency: input.currency,
      locale: matchLocale(input.locale),
      provider: input.provider ?? null,
    },
  });
}

/**
 * Money arrived but nothing was granted (the payment email belongs to a banned member, no email, the course or group is
 * gone, a session at the wrong price): admins are told, so the buyer is not left waiting. The buyer is the actor when known.
 */
export async function recordOrderNeedsReview(db: Conn, input: { communityId: string; orderId: string; actorId: string | null; name: string; reason: string }) {
  const admins = await activeAdmins(db, input.communityId);
  await notify(db as Parameters<typeof notify>[0], {
    recipientIds: admins.map((a) => a.id),
    actorId: input.actorId,
    type: "order.needs_review",
    subjectType: "order",
    subjectId: input.orderId,
    data: { orderId: input.orderId, name: input.name, reason: input.reason },
  });
}

/**
 * A deleted member's subscription could not be cancelled in Stripe (the key may lack Subscriptions write), or nothing was
 * attempted because it may be someone else's: admins are told to act, with the subscription's Stripe link. `type`
 * separates a real refusal (cancel it in Stripe) from "check who pays for it first". The deleted member is the subject.
 */
export async function recordSubscriptionCancelFailed(
  db: Conn,
  input: { communityId: string; actorId: string; subscriptionId: string; link: string; type?: "subscription.cancel_failed" | "subscription.review_after_deletion" },
) {
  const admins = await activeAdmins(db, input.communityId);
  await notify(db as Parameters<typeof notify>[0], {
    recipientIds: admins.map((a) => a.id),
    actorId: null,
    type: input.type ?? "subscription.cancel_failed",
    subjectType: "actor",
    subjectId: input.actorId,
    data: { subscriptionId: input.subscriptionId, link: input.link },
  });
}

/**
 * A member lost what a subscription gave (it ended, or payment failed past its grace): an in-app notice, in the
 * community's voice (its first admin, or the next when that is the member), naming each course or group taken back.
 */
export async function recordPaidAccessEnded(db: Conn, input: { communityId: string; actorId: string; targets: { type: "course" | "group"; id: string }[] }) {
  if (!input.targets.length) return;
  const voice = (await activeAdmins(db, input.communityId)).find((a) => a.id !== input.actorId);
  const courseIds = input.targets.filter((t) => t.type === "course").map((t) => t.id);
  const groupIds = input.targets.filter((t) => t.type === "group").map((t) => t.id);
  const [courseNames, groupNames] = await Promise.all([
    courseIds.length ? db.select({ id: spaces.id, name: spaces.name }).from(spaces).where(inArray(spaces.id, courseIds)) : [],
    groupIds.length ? db.select({ id: schema.accessGroups.id, name: schema.accessGroups.name }).from(schema.accessGroups).where(inArray(schema.accessGroups.id, groupIds)) : [],
  ]);
  for (const t of input.targets) {
    const name = (t.type === "course" ? courseNames : groupNames).find((n) => n.id === t.id)?.name ?? "";
    await notify(db as Parameters<typeof notify>[0], {
      recipientIds: [input.actorId],
      actorId: voice?.id ?? null,
      type: "subscription.access_ended",
      subjectType: t.type === "group" ? "access_group" : "course",
      subjectId: t.id,
      data: { name },
      spaceId: t.type === "course" ? t.id : undefined,
    });
  }
}

/** The address of a course in the web app, for emails and redirects. */
export const courseWebPath = (courseId: string) => `/courses/${courseId}`;

/** The language purchase mail is written in: the member's own choice, else the checkout page's, else the community's. */
async function purchaseLanguage(db: Conn, actorId: string, checkoutLocale: unknown): Promise<EmailLanguage> {
  const [row] = await db.select({ own: actors.language, community: communities.defaultLanguage }).from(actors).innerJoin(communities, eq(communities.id, actors.communityId)).where(eq(actors.id, actorId));
  return emailLanguage(row?.own ?? (typeof checkoutLocale === "string" ? checkoutLocale : null) ?? row?.community);
}

/**
 * Worker: the buyer's mail for each `purchase.completed` (confirmation; guests also get how to sign in) and
 * `purchase.refunded` (refund notice). Transactional: sent whatever the member's marketing preferences.
 */
export function purchaseEventHandlers(deps: DeliveryDeps): EventHandlers {
  return {
    "purchase.completed": [
      async (event, { db }) => {
        const p = event.payload;
        const to = typeof p.email === "string" ? p.email : null;
        if (!deps.sendEmail || !to) return;
        const language = await purchaseLanguage(db, event.actorId, p.locale);
        const path = String(p.path ?? courseWebPath(event.subjectId));
        const link = (to: string) => absoluteWebLink(deps.webUrl, to) ?? to;
        await deps.sendEmail(
          purchaseConfirmationEmail({
            to,
            language,
            communityId: event.communityId,
            kind: event.subjectType === "group" ? "group" : "course",
            subscription: p.mode === "subscription",
            name: String(p.name ?? ""),
            priceDisplay: formatPrice(Number(p.amount ?? 0), String(p.currency ?? "usd"), language),
            url: link(path),
            signIn: p.guest ? { url: link(`/login?email=${encodeURIComponent(to)}`), newAccount: !!p.newAccount } : undefined,
            manageUrl: p.mode === "subscription" ? link("/settings/purchases") : undefined,
          }),
        );
      },
    ],
    "purchase.refunded": [
      async (event, { db }) => {
        const p = event.payload;
        const to = typeof p.email === "string" ? p.email : null;
        if (!deps.sendEmail || !to) return;
        const language = await purchaseLanguage(db, event.actorId, p.locale);
        await deps.sendEmail(
          purchaseRefundEmail({ to, language, communityId: event.communityId, name: String(p.name ?? ""), refundDisplay: formatPrice(Number(p.amountRefunded ?? 0), String(p.currency ?? "usd"), language) }),
        );
      },
    ],
  };
}

// --- Public sales pages ------------------------------------------------------------------------------

type PublicCourseRow = { course: typeof courses.$inferSelect; space: typeof spaces.$inferSelect };

/** Courses visitors may see: sales page on, a slug, the space not secret and not deleted. */
const publicCourseWhere = (communityId: string) =>
  and(eq(spaces.communityId, communityId), eq(spaces.type, "course"), isNull(spaces.deletedAt), eq(courses.publicSalesPage, true), sql`${spaces.visibility} <> 'secret'`, sql`${courses.slug} is not null`);

async function publishedOutline(db: Conn, courseIds: string[]) {
  if (!courseIds.length) return { sections: [], lessons: [] };
  const [sections, lessons] = await Promise.all([
    db.select().from(courseSections).where(inArray(courseSections.courseId, courseIds)).orderBy(asc(courseSections.position), asc(courseSections.createdAt)),
    db
      .select({
        id: courseLessons.id,
        courseId: courseLessons.courseId,
        sectionId: courseLessons.sectionId,
        title: courseLessons.title,
        isPreview: courseLessons.isPreview,
        durationSeconds: courseLessons.durationSeconds,
        // Only the facts the outline shows, computed in SQL: the blocks (bodies, video URLs) never leave the database.
        videoSeconds: sql<number>`coalesce((select sum(coalesce((b->>'durationSeconds')::int, 0)) from jsonb_array_elements(${courseLessons.blocks}) b where b->>'type' = 'video'), 0)::int`,
        hasVideo: sql<boolean>`exists (select 1 from jsonb_array_elements(${courseLessons.blocks}) b where b->>'type' = 'video')`,
      })
      .from(courseLessons)
      .where(and(inArray(courseLessons.courseId, courseIds), eq(courseLessons.status, "published")))
      .orderBy(asc(courseLessons.position), asc(courseLessons.createdAt)),
  ]);
  return { sections, lessons };
}

const lessonSeconds = (l: { durationSeconds: number | null; videoSeconds: number }) => l.durationSeconds ?? (l.videoSeconds || null);

async function offersFor(db: Db, communityId: string, rows: PublicCourseRow[], provider?: CoursePurchaseProvider) {
  const paid = rows.filter((r) => r.course.access === "paid").map((r) => r.course.spaceId);
  return paid.length && provider ? provider(db, { communityId, courseIds: paid }) : new Map();
}

function publicCard(row: PublicCourseRow, lessons: { courseId: string; durationSeconds: number | null; videoSeconds: number }[], offer: ReturnType<Map<string, import("./context").CoursePurchaseOffer>["get"]>) {
  const own = lessons.filter((l) => l.courseId === row.course.spaceId);
  return {
    id: row.space.id,
    slug: row.course.slug!,
    name: row.space.name,
    emoji: row.space.emoji,
    subtitle: row.course.subtitle,
    description: row.space.description,
    coverUrl: row.course.coverUrl,
    access: row.course.access,
    lessonCount: own.length,
    totalDurationSeconds: own.reduce((sum, l) => sum + (lessonSeconds(l) ?? 0), 0),
    offer:
      row.course.access === "paid" && offer
        ? {
            priceDisplay: offer.priceDisplay,
            amount: offer.amount,
            currency: offer.currency,
            purchasable: offer.purchasable,
            options: offer.options ?? [{ planId: null, interval: "one_time" as const, amount: offer.amount, currency: offer.currency, priceDisplay: offer.priceDisplay }],
          }
        : null,
  };
}

/** The public course catalog (no sign-in): courses whose sales page is on, never in secret spaces. */
export async function publicCourses(db: Db, input: { communityId: string; provider?: CoursePurchaseProvider }) {
  const rows = await db
    .select({ course: courses, space: spaces })
    .from(courses)
    .innerJoin(spaces, eq(spaces.id, courses.spaceId))
    .where(publicCourseWhere(input.communityId))
    .orderBy(asc(spaces.position), asc(spaces.createdAt));
  const { lessons } = await publishedOutline(db, rows.map((r) => r.course.spaceId));
  const offers = await offersFor(db, input.communityId, rows, input.provider);
  return { items: rows.map((r) => publicCard(r, lessons, offers.get(r.course.spaceId))) };
}

/**
 * A course's public sales page by slug: card, sales fields, price, and the outline as section and lesson titles with
 * lengths. Lesson bodies, resources, attachments and video URLs are never part of it.
 */
export async function publicCourse(db: Db, input: { communityId: string; slug: string; provider?: CoursePurchaseProvider }) {
  const [row] = await db
    .select({ course: courses, space: spaces, community: { slug: communities.slug, name: communities.name } })
    .from(courses)
    .innerJoin(spaces, eq(spaces.id, courses.spaceId))
    .innerJoin(communities, eq(communities.id, spaces.communityId))
    .where(and(publicCourseWhere(input.communityId), eq(courses.slug, input.slug.toLowerCase())));
  if (!row) throw new DomainError("NOT_FOUND", "Course not found", "COURSE_NOT_FOUND");
  const { sections, lessons } = await publishedOutline(db, [row.course.spaceId]);
  const offers = await offersFor(db, input.communityId, [row], input.provider);
  return {
    ...publicCard(row, lessons, offers.get(row.course.spaceId)),
    previewVideoUrl: row.course.previewVideoUrl,
    outcomes: row.course.outcomes,
    instructorBio: row.course.instructorBio,
    faq: row.course.faq,
    community: row.community,
    sections: sections
      .map((s) => ({
        title: s.title,
        lessons: lessons.filter((l) => l.sectionId === s.id).map((l) => ({ title: l.title, durationSeconds: lessonSeconds(l), isPreview: l.isPreview, hasVideo: l.hasVideo })),
      }))
      .filter((s) => s.lessons.length > 0),
  };
}
