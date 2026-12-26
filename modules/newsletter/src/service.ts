import { and, asc, count, desc, eq, ilike, inArray, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import {
  absoluteWebLink,
  deletedMemberHandle,
  DomainError,
  emailAddresses,
  emailAddressOf,
  emailBrand,
  emailLanguage,
  EmailSendError,
  isEmailSuppressed,
  newsletterConfirmationEmail,
  newsletterFooter,
  readSignedToken,
  renderEmailHtml,
  signedToken,
  type EmailLanguage,
  type EmailMessage,
  type SendEmail,
} from "@terminus/core";
import { schema as core, type Conn, type Db } from "@terminus/db";
import type { Audience } from "./contract";
import {
  newsletterBroadcastRecipients as recipients,
  newsletterBroadcasts as broadcasts,
  newsletterErased as erased,
  newsletterPurchases as purchases,
  newsletterSettings as settingsTable,
  newsletterSignupAttempts as attempts,
  newsletterSubscribers as subscribers,
} from "./schema";

type Source = (typeof subscribers.$inferSelect)["source"];
type Subscriber = typeof subscribers.$inferSelect;
type Broadcast = typeof broadcasts.$inferSelect;

const EMAIL = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;

/** The address as stored and compared: trimmed, lowercased; null when it is not an address. */
export function normalizeEmail(value: string | null | undefined) {
  if (!value) return null;
  const email = emailAddressOf(value);
  return email.length <= 320 && EMAIL.test(email) ? email : null;
}

// --- Subscribers ---------------------------------------------------------------------------------

const fingerprintOf = (communityId: string, email: string) => sha256(`${communityId}${email}`);

async function wasErased(db: Conn, communityId: string, emails: string[]) {
  if (!emails.length) return new Set<string>();
  const prints = new Map(emails.map((e) => [fingerprintOf(communityId, e), e]));
  const rows = await db
    .select({ fingerprint: erased.fingerprint })
    .from(erased)
    .where(and(eq(erased.communityId, communityId), inArray(erased.fingerprint, [...prints.keys()])));
  return new Set(rows.map((r) => prints.get(r.fingerprint)!));
}

/**
 * Puts an address on the list as confirmed, for people who gave consent another way (a member joining, a buyer, an
 * admin import). Never brings back an address that unsubscribed or is suppressed; a pending sign-up becomes confirmed.
 */
export async function addConfirmed(db: Conn, input: { communityId: string; email: string | null | undefined; actorId?: string | null; source: Source }) {
  const email = normalizeEmail(input.email);
  if (!email) return "skipped" as const;
  if (await isEmailSuppressed(db as Db, email)) return "skipped" as const;
  if ((await wasErased(db, input.communityId, [email])).size) return "skipped" as const;
  const [before] = await db.select({ status: subscribers.status }).from(subscribers).where(and(eq(subscribers.communityId, input.communityId), eq(subscribers.email, email)));
  if (before?.status === "unsubscribed") return "skipped" as const;
  const now = new Date();
  await db
    .insert(subscribers)
    .values({ communityId: input.communityId, email, actorId: input.actorId ?? null, status: "confirmed", source: input.source, confirmedAt: now })
    .onConflictDoUpdate({
      target: [subscribers.communityId, subscribers.email],
      set: {
        actorId: sql`coalesce(${subscribers.actorId}, excluded.actor_id)`,
        confirmedAt: sql`case when ${subscribers.status} = 'pending' then excluded.confirmed_at else ${subscribers.confirmedAt} end`,
        confirmationRequestedAt: sql`case when ${subscribers.status} = 'pending' then null else ${subscribers.confirmationRequestedAt} end`,
        status: sql`case when ${subscribers.status} = 'pending' then 'confirmed'::newsletter_subscriber_status else ${subscribers.status} end`,
        updatedAt: now,
      },
    });
  return before?.status === "confirmed" ? ("already_subscribed" as const) : ("added" as const);
}

export async function memberEmailOf(db: Conn, actorId: string) {
  return normalizeEmail((await emailAddresses(db as Db, [actorId])).get(actorId));
}

/**
 * Runs `write` unless the actor's account was deleted. The actor row is held while it runs, so an account deletion in
 * flight commits first and is seen here; one that starts later runs `actor.deleted` after this commits.
 */
export async function unlessDeleted(db: Db, actorId: string | null, write: (tx: Conn) => Promise<void>) {
  await db.transaction(async (tx) => {
    if (actorId) {
      const [actor] = await tx.select({ handle: core.actors.handle }).from(core.actors).where(eq(core.actors.id, actorId)).for("share");
      if (!actor || actor.handle === deletedMemberHandle(actorId)) return;
    }
    await write(tx);
  });
}

const ofMember = (communityId: string, actorId: string, email: string | null) =>
  and(eq(subscribers.communityId, communityId), email ? or(eq(subscribers.actorId, actorId), eq(subscribers.email, email)) : eq(subscribers.actorId, actorId));

export async function memberSubscribed(db: Db, communityId: string, actorId: string) {
  const rows = await db.select({ status: subscribers.status }).from(subscribers).where(ofMember(communityId, actorId, await memberEmailOf(db, actorId)));
  return rows.some((r) => r.status === "confirmed");
}

/**
 * A member's own switch: an explicit choice, so it also brings back an address they unsubscribed earlier. Off is kept
 * even before the address is on the list, so a later join or purchase does not add it.
 */
export async function setMemberSubscription(db: Db, communityId: string, actorId: string, on: boolean) {
  const email = await memberEmailOf(db, actorId);
  const now = new Date();
  if (!on) {
    await db
      .update(subscribers)
      .set({ status: "unsubscribed", unsubscribedAt: now, confirmationRequestedAt: null, updatedAt: now })
      .where(and(ofMember(communityId, actorId, email), sql`${subscribers.status} <> 'unsubscribed'`));
    if (email) await db.insert(subscribers).values({ communityId, email, actorId, status: "unsubscribed", source: "member", unsubscribedAt: now }).onConflictDoNothing();
    return;
  }
  if (!email) throw new DomainError("BAD_REQUEST", "Your account has no email address to send the newsletter to");
  await db
    .insert(subscribers)
    .values({ communityId, email, actorId, status: "confirmed", source: "member", confirmedAt: now })
    .onConflictDoUpdate({
      target: [subscribers.communityId, subscribers.email],
      set: { actorId, status: "confirmed", confirmedAt: now, unsubscribedAt: null, confirmationRequestedAt: null, updatedAt: now },
    });
}

/** Account deletion: the address and its consent record go, along with what we kept about its purchases. */
export async function forgetPerson(db: Conn, communityId: string, actorId: string | undefined, email: string | null) {
  const who = (t: { actorId: typeof subscribers.actorId; email: typeof subscribers.email } | { actorId: typeof purchases.actorId; email: typeof purchases.email }) =>
    or(...[actorId ? eq(t.actorId, actorId) : undefined, email ? eq(t.email, email) : undefined].filter((c) => c !== undefined));
  if (!actorId && !email) return;
  await db.delete(subscribers).where(and(eq(subscribers.communityId, communityId), who(subscribers)));
  await db.delete(purchases).where(and(eq(purchases.communityId, communityId), who(purchases)));
}

export type Purchase = { orderId: string; communityId: string; actorId: string | null; email: string | null; subjectType: "course" | "group"; subjectId: string };

export async function recordPurchase(db: Conn, input: Purchase) {
  await db.insert(purchases).values(input).onConflictDoNothing();
}

/** Also when the refund is heard before its purchase: the purchase that follows keeps the refund. */
export async function recordRefund(db: Conn, input: Purchase) {
  await db
    .insert(purchases)
    .values({ ...input, refundedAt: new Date() })
    .onConflictDoUpdate({ target: purchases.orderId, set: { refundedAt: sql`coalesce(${purchases.refundedAt}, excluded.refunded_at)` } });
}

// --- Public sign-up (double opt-in) --------------------------------------------------------------

export const SIGNUP_LIMIT = { max: 10, windowMs: 10 * 60_000 };
/** A pending address gets at most one confirmation email per this long, however often the form is sent. */
const RESEND_AFTER_MS = 10 * 60_000;
const CONFIRM_LINK_TTL_MS = 7 * 24 * 3_600_000;

export const sha256 = (value: string) => new Bun.CryptoHasher("sha256").update(value).digest("hex");

/** The count and the insert run under a lock on the client, so a burst of concurrent requests is counted one by one. */
export async function assertSignupAllowed(db: Db, clientHash: string) {
  const ok = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('terminus.newsletter.signup'), hashtext(${clientHash}))`);
    const [row] = await tx
      .select({ n: count() })
      .from(attempts)
      .where(and(eq(attempts.clientHash, clientHash), sql`${attempts.createdAt} > now() - make_interval(secs => ${SIGNUP_LIMIT.windowMs / 1000})`));
    if ((row?.n ?? 0) >= SIGNUP_LIMIT.max) return false;
    await tx.insert(attempts).values({ clientHash });
    return true;
  });
  if (!ok) throw new DomainError("TOO_MANY_REQUESTS", "Too many sign-ups from here; try again in a few minutes");
}

/**
 * The public form. Whatever the address's state, the caller answers the same way: a new or pending address is owed a
 * confirmation email (sent by the worker, so the response time does not depend on it either); a confirmed or suppressed
 * one gets nothing; one that unsubscribed stays unsubscribed and is owed a confirmation email with a new link, so only
 * that click brings it back.
 */
export async function requestSubscription(db: Db, input: { communityId: string; email: string; ip: string | null }) {
  const email = normalizeEmail(input.email);
  if (!email) throw new DomainError("BAD_REQUEST", "Give a valid email address");
  if (await isEmailSuppressed(db, email)) return;
  const now = new Date();
  // The database clock, which the worker compares against `confirmation_sent_at`.
  const owed = { requestedAt: sql`now()`, requestIp: input.ip, confirmationRequestedAt: sql`now()`, updatedAt: now };
  const [existing] = await db.select().from(subscribers).where(and(eq(subscribers.communityId, input.communityId), eq(subscribers.email, email)));
  if (!existing) {
    await db.insert(subscribers).values({ communityId: input.communityId, email, status: "pending", source: "form", ...owed }).onConflictDoNothing();
    return;
  }
  if (existing.status === "confirmed") return;
  const owedAlready = !!existing.confirmationRequestedAt;
  if (owedAlready && existing.confirmationSentAt && now.getTime() - existing.confirmationSentAt.getTime() < RESEND_AFTER_MS) return;
  const newLink = existing.status === "unsubscribed" && !owedAlready ? { confirmNonce: sql`gen_random_uuid()` } : {};
  await db
    .update(subscribers)
    .set({ ...owed, ...newLink, confirmationAttempts: 0, confirmationRetryAt: null })
    .where(and(eq(subscribers.id, existing.id), eq(subscribers.status, existing.status)));
}

const CONFIRM = "newsletter-confirm";
const UNSUBSCRIBE = "newsletter-unsubscribe";

export const confirmToken = (secret: string, subscriberId: string, nonce: string, now = Date.now()) =>
  signedToken(secret, CONFIRM, `${subscriberId}.${now + CONFIRM_LINK_TTL_MS}.${nonce}`);
export const unsubscribeToken = (secret: string, subscriberId: string) => signedToken(secret, UNSUBSCRIBE, subscriberId);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function confirmTokenSubscriber(secret: string, token: string) {
  const payload = readSignedToken(secret, CONFIRM, token);
  const [id, expires, nonce] = payload?.split(".") ?? [];
  if (!id || !UUID.test(id) || !nonce || !(Number(expires) > Date.now())) return null;
  return { id, nonce };
}

/** What a confirmation link can still do: a link from before the address unsubscribed (another nonce) cannot confirm it. */
function linkStatus(row: Subscriber, nonce: string): "confirmed" | "pending" | "unsubscribed" {
  if (row.status === "confirmed") return "confirmed";
  if (row.confirmNonce !== nonce) return "unsubscribed";
  return row.status === "pending" || row.confirmationRequestedAt ? "pending" : "unsubscribed";
}

function unsubscribeTokenSubscriber(secret: string, token: string) {
  const id = readSignedToken(secret, UNSUBSCRIBE, token);
  return id && UUID.test(id) ? id : null;
}

async function communityName(db: Conn, communityId: string) {
  const [c] = await db.select({ name: core.communities.name }).from(core.communities).where(eq(core.communities.id, communityId));
  return c?.name ?? "";
}

export type ConfirmResult = { status: "confirmed" | "unsubscribed"; communityName: string } | null;

/** The link in the confirmation email. Idempotent; refuses an address that unsubscribed after the link was sent. */
export async function confirmSubscription(db: Db, secret: string, token: string, ip: string | null): Promise<ConfirmResult> {
  const link = confirmTokenSubscriber(secret, token);
  if (!link) return null;
  const { id, nonce } = link;
  const now = new Date();
  await db
    .update(subscribers)
    .set({ status: "confirmed", confirmedAt: now, confirmIp: ip, unsubscribedAt: null, confirmationRequestedAt: null, updatedAt: now })
    .where(
      and(
        eq(subscribers.id, id),
        eq(subscribers.confirmNonce, nonce),
        or(eq(subscribers.status, "pending"), and(eq(subscribers.status, "unsubscribed"), sql`${subscribers.confirmationRequestedAt} is not null`)),
      ),
    );
  const [row] = await db.select({ status: subscribers.status, communityId: subscribers.communityId, email: subscribers.email }).from(subscribers).where(eq(subscribers.id, id));
  if (!row) return null;
  if (row.status === "confirmed") await db.delete(erased).where(and(eq(erased.communityId, row.communityId), eq(erased.fingerprint, fingerprintOf(row.communityId, row.email))));
  return { status: row.status === "confirmed" ? "confirmed" : "unsubscribed", communityName: await communityName(db, row.communityId) };
}

const maskEmail = (email: string) => {
  const [local = "", domain = ""] = email.split("@");
  return `${local.slice(0, 1)}***@${domain}`;
};

/** What the confirmation link would confirm, without confirming it: mail scanners open links, only a person clicks the button. */
export async function previewConfirmation(db: Db, secret: string, token: string) {
  const link = confirmTokenSubscriber(secret, token);
  if (!link) return null;
  const [row] = await db.select().from(subscribers).where(eq(subscribers.id, link.id));
  if (!row) return null;
  return { communityName: await communityName(db, row.communityId), email: maskEmail(row.email), status: linkStatus(row, link.nonce) };
}

export async function previewUnsubscribe(db: Db, secret: string, token: string) {
  const id = unsubscribeTokenSubscriber(secret, token);
  if (!id) return null;
  const [row] = await db.select().from(subscribers).where(eq(subscribers.id, id));
  if (!row) return null;
  return { communityName: await communityName(db, row.communityId), email: maskEmail(row.email), status: row.status };
}

/** One-click unsubscribe (the email link and the List-Unsubscribe POST). Idempotent; a deleted subscriber is already off the list. */
export async function unsubscribeByToken(db: Db, secret: string, token: string) {
  const id = unsubscribeTokenSubscriber(secret, token);
  if (!id) return null;
  const now = new Date();
  await db
    .update(subscribers)
    .set({ status: "unsubscribed", unsubscribedAt: now, confirmationRequestedAt: null, updatedAt: now })
    .where(and(eq(subscribers.id, id), sql`(${subscribers.status} <> 'unsubscribed' or ${subscribers.confirmationRequestedAt} is not null)`));
  const [row] = await db.select({ communityId: subscribers.communityId }).from(subscribers).where(eq(subscribers.id, id));
  return { status: "unsubscribed" as const, communityName: row ? await communityName(db, row.communityId) : "" };
}

export type MailDeps = { db: Db; sendEmail?: SendEmail; webUrl?: string; secret?: string };

async function communityLanguageOf(db: Conn, communityId: string): Promise<EmailLanguage> {
  const [c] = await db.select({ language: core.communities.defaultLanguage }).from(core.communities).where(eq(core.communities.id, communityId));
  return emailLanguage(c?.language);
}

const CONFIRMATION_ATTEMPTS = 5;

/**
 * Sends the confirmation emails owed (worker). Each is marked sent before it goes out. One the provider refused before
 * accepting it is put back and retried later (backing off, up to five tries) without holding up the others; any other
 * failure may have gone out, so it is not sent again. Requests older than an hour are left alone.
 */
export async function sendConfirmations(deps: MailDeps, limit = 50) {
  const { db, sendEmail, webUrl, secret } = deps;
  if (!sendEmail || !webUrl || !secret) return { sent: 0 };
  const claimed = await db.execute<{ id: string; email: string; community_id: string; confirm_nonce: string; confirmation_attempts: number; previous: Date | null }>(sql`
    with owed as (
      select id, confirmation_sent_at from newsletter_subscribers
      where status in ('pending', 'unsubscribed') and confirmation_requested_at is not null
        and confirmation_requested_at > now() - interval '1 hour'
        and (confirmation_sent_at is null or confirmation_sent_at < confirmation_requested_at)
        and (confirmation_retry_at is null or confirmation_retry_at <= now())
      order by confirmation_requested_at limit ${limit} for update skip locked
    )
    update newsletter_subscribers s set confirmation_sent_at = now() from owed where s.id = owed.id
    returning s.id, s.email, s.community_id, s.confirm_nonce, s.confirmation_attempts, owed.confirmation_sent_at as previous`);
  let sent = 0;
  const failures: unknown[] = [];
  for (const row of claimed) {
    const language = await communityLanguageOf(db, row.community_id);
    const confirmUrl = absoluteWebLink(webUrl, `/subscribe/confirm/${confirmToken(secret, row.id, row.confirm_nonce)}`)!;
    try {
      await sendEmail({ to: row.email, language, communityId: row.community_id, ...newsletterConfirmationEmail(language, { community: await communityName(db, row.community_id), confirmUrl }) });
      sent++;
    } catch (error) {
      const tries = row.confirmation_attempts + 1;
      if (refusedBeforeAccepting(error) && tries < CONFIRMATION_ATTEMPTS) {
        await db
          .update(subscribers)
          .set({ confirmationSentAt: row.previous, confirmationAttempts: tries, confirmationRetryAt: sql`now() + make_interval(mins => ${2 ** tries})` })
          .where(eq(subscribers.id, row.id));
      }
      failures.push(error);
    }
  }
  if (failures.length) throw new AggregateError(failures, `${failures.length} confirmation email(s) failed; retried on the next run`);
  return { sent };
}

// --- Admin: list, import, export ------------------------------------------------------------------

export async function subscriberCounts(db: Db, communityId: string) {
  const rows = await db.select({ status: subscribers.status, n: count() }).from(subscribers).where(eq(subscribers.communityId, communityId)).groupBy(subscribers.status);
  const by = Object.fromEntries(rows.map((r) => [r.status, r.n])) as Partial<Record<Subscriber["status"], number>>;
  const confirmed = by.confirmed ?? 0;
  const pending = by.pending ?? 0;
  const unsubscribed = by.unsubscribed ?? 0;
  return { confirmed, pending, unsubscribed, total: confirmed + pending + unsubscribed };
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export async function listSubscribers(db: Db, communityId: string, input: { q?: string; status?: Subscriber["status"]; limit: number; offset: number }) {
  const where = and(eq(subscribers.communityId, communityId), input.status ? eq(subscribers.status, input.status) : undefined, input.q ? ilike(subscribers.email, `%${escapeLike(input.q)}%`) : undefined);
  const [items, [total]] = await Promise.all([
    db.select().from(subscribers).where(where).orderBy(desc(subscribers.createdAt), asc(subscribers.id)).limit(input.limit).offset(input.offset),
    db.select({ n: count() }).from(subscribers).where(where),
  ]);
  return { items: items.map(subscriberOut), total: total?.n ?? 0 };
}

export const subscriberOut = (s: Subscriber) => ({
  id: s.id,
  email: s.email,
  status: s.status,
  source: s.source,
  actorId: s.actorId,
  createdAt: s.createdAt,
  confirmedAt: s.confirmedAt,
  unsubscribedAt: s.unsubscribedAt,
});

const csvCell = (value: unknown) => {
  const s = value instanceof Date ? value.toISOString() : value == null ? "" : String(value);
  // A leading =, +, - or @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export async function exportSubscribers(db: Db, communityId: string, status?: Subscriber["status"]) {
  const rows = await db
    .select()
    .from(subscribers)
    .where(and(eq(subscribers.communityId, communityId), status ? eq(subscribers.status, status) : undefined))
    .orderBy(asc(subscribers.createdAt));
  const header = ["email", "status", "source", "created_at", "confirmed_at", "confirm_ip", "requested_at", "request_ip", "unsubscribed_at"];
  const lines = rows.map((r) => [r.email, r.status, r.source, r.createdAt, r.confirmedAt, r.confirmIp, r.requestedAt, r.requestIp, r.unsubscribedAt].map(csvCell).join(","));
  return [header.join(","), ...lines].join("\n") + "\n";
}

/** Splits one CSV line into cells (quoted cells may hold commas and doubled quotes). */
function csvCells(line: string) {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === "," || c === ";" || c === "\t") cells.push(cell), (cell = "");
    else cell += c;
  }
  cells.push(cell);
  return cells.map((c) => c.trim());
}

/** The addresses in an uploaded CSV: its `email` column when the first line names one, else the first cell of each line. */
export function parseEmailCsv(csv: string) {
  const lines = csv.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
  const first = csvCells(lines[0] ?? "").map((c) => c.toLowerCase());
  const column = first.findIndex((c) => c === "email" || c === "email address" || c === "e-mail");
  const rows = column >= 0 ? lines.slice(1) : lines;
  const at = Math.max(column, 0);
  return rows.map((l) => csvCells(l)[at] ?? "");
}

/** Admin import with attested consent: new addresses become confirmed; unsubscribed and suppressed ones are left out. */
export async function importSubscribers(db: Db, communityId: string, csv: string, source: Source = "import") {
  const cells = parseEmailCsv(csv);
  const valid = [...new Set(cells.map(normalizeEmail).filter((e): e is string => !!e))];
  const result = { added: 0, alreadySubscribed: 0, skipped: 0, invalid: cells.length - cells.filter((c) => normalizeEmail(c)).length };
  for (let i = 0; i < valid.length; i += 500) {
    const chunk = valid.slice(i, i + 500);
    const [existing, suppressed, forgotten] = await Promise.all([
      db.select({ email: subscribers.email, status: subscribers.status }).from(subscribers).where(and(eq(subscribers.communityId, communityId), inArray(subscribers.email, chunk))),
      db.select({ email: core.emailSuppressions.email }).from(core.emailSuppressions).where(inArray(core.emailSuppressions.email, chunk)),
      wasErased(db, communityId, chunk),
    ]);
    const known = new Map(existing.map((r) => [r.email, r.status]));
    const blocked = new Set([...suppressed.map((r) => r.email), ...forgotten]);
    const now = new Date();
    const fresh = chunk.filter((e) => !known.has(e) && !blocked.has(e));
    const pending = chunk.filter((e) => known.get(e) === "pending" && !blocked.has(e));
    if (fresh.length) {
      const inserted = await db
        .insert(subscribers)
        .values(fresh.map((email) => ({ communityId, email, status: "confirmed" as const, source, confirmedAt: now })))
        .onConflictDoNothing()
        .returning({ id: subscribers.id });
      result.added += inserted.length;
      result.skipped += fresh.length - inserted.length;
    }
    if (pending.length) {
      await db
        .update(subscribers)
        .set({ status: "confirmed", confirmedAt: now, confirmationRequestedAt: null, updatedAt: now })
        .where(and(eq(subscribers.communityId, communityId), inArray(subscribers.email, pending), eq(subscribers.status, "pending")));
      result.added += pending.length;
    }
    result.alreadySubscribed += chunk.filter((e) => known.get(e) === "confirmed").length;
    result.skipped += chunk.filter((e) => known.get(e) === "unsubscribed" || (blocked.has(e) && known.get(e) !== "confirmed")).length;
  }
  return result;
}

export async function subscriberByEmail(db: Db, communityId: string, email: string) {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  const [row] = await db.select().from(subscribers).where(and(eq(subscribers.communityId, communityId), eq(subscribers.email, normalized)));
  return row ? subscriberOut(row) : null;
}

/**
 * An admin taking someone off the list. The row stays: it is the opt-out record, and deleting it would let a later
 * join, purchase or import put the address back. Idempotent.
 */
export async function removeSubscriber(db: Db, communityId: string, id: string) {
  const rows = await db
    .update(subscribers)
    .set({ status: "unsubscribed", unsubscribedAt: sql`coalesce(${subscribers.unsubscribedAt}, now())`, confirmationRequestedAt: null, updatedAt: sql`now()` })
    .where(and(eq(subscribers.communityId, communityId), eq(subscribers.id, id)))
    .returning({ id: subscribers.id });
  if (!rows.length) throw new DomainError("NOT_FOUND", "Subscriber not found");
}

/**
 * An admin erasing an address (a person's request to be forgotten): the row, its delivery history and its purchase
 * records go; only a one-way fingerprint stays so automatic additions skip it until the person confirms a public sign-up.
 */
export async function eraseSubscriber(db: Db, communityId: string, id: string) {
  await db.transaction(async (tx) => {
    const [row] = await tx.delete(subscribers).where(and(eq(subscribers.communityId, communityId), eq(subscribers.id, id))).returning({ email: subscribers.email });
    if (!row) throw new DomainError("NOT_FOUND", "Subscriber not found");
    await tx.insert(erased).values({ communityId, fingerprint: fingerprintOf(communityId, row.email) }).onConflictDoNothing();
    await tx.delete(purchases).where(and(eq(purchases.communityId, communityId), eq(purchases.email, row.email)));
  });
}

// --- Settings -------------------------------------------------------------------------------------

export async function getSettings(db: Conn, communityId: string) {
  const [row] = await db.select().from(settingsTable).where(eq(settingsTable.communityId, communityId));
  return { postalAddress: row?.postalAddress ?? "", sendRatePerMinute: row?.sendRatePerMinute ?? 120 };
}

export async function updateSettings(db: Db, communityId: string, input: { postalAddress?: string; sendRatePerMinute?: number }) {
  const next = { ...(await getSettings(db, communityId)), ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) };
  await db
    .insert(settingsTable)
    .values({ communityId, ...next })
    .onConflictDoUpdate({ target: settingsTable.communityId, set: { ...next, updatedAt: new Date() } });
  return next;
}

// --- Audiences ------------------------------------------------------------------------------------

/** Subscriber rows (alias `s` columns via the table) who bought the course or group and were not refunded. */
function boughtCondition(a: Extract<Audience, { kind: "buyers" | "not_buyers" }>): SQL {
  const enrolled =
    a.subjectType === "course"
      ? sql`exists (select 1 from course_enrollments ce where ce.course_id = ${a.subjectId} and ce.source = 'purchase' and ce.actor_id = ${subscribers.actorId})`
      : sql`exists (select 1 from access_group_members gm where gm.access_group_id = ${a.subjectId} and gm.source = 'purchase' and gm.actor_id = ${subscribers.actorId})`;
  return sql`(exists (
    select 1 from newsletter_purchases p
    where p.community_id = ${subscribers.communityId} and p.subject_type = ${a.subjectType} and p.subject_id = ${a.subjectId} and p.refunded_at is null
      and (p.actor_id = ${subscribers.actorId} or p.email = ${subscribers.email})
  ) or ${enrolled})`;
}

/** Confirmed, not suppressed, and in the audience. */
export function audienceWhere(communityId: string, audience: Audience): SQL {
  const base = and(
    eq(subscribers.communityId, communityId),
    eq(subscribers.status, "confirmed"),
    sql`not exists (select 1 from email_suppressions es where es.email = ${subscribers.email})`,
  )!;
  switch (audience.kind) {
    case "all":
      return base;
    case "members":
      return and(
        base,
        sql`exists (select 1 from actors a where a.id = ${subscribers.actorId} and a.community_id = ${communityId} and a.kind = 'human' and a.status = 'active')`,
      )!;
    case "buyers":
      return and(base, boughtCondition(audience))!;
    case "not_buyers":
      return and(base, sql`not ${boughtCondition(audience)}`)!;
  }
}

export async function audienceSize(db: Db, communityId: string, audience: Audience) {
  const [row] = await db.select({ n: count() }).from(subscribers).where(audienceWhere(communityId, audience));
  return row?.n ?? 0;
}

export async function assertAudienceSubject(db: Db, communityId: string, audience: Audience) {
  if (audience.kind !== "buyers" && audience.kind !== "not_buyers") return;
  const found =
    audience.subjectType === "course"
      ? await db
          .select({ id: core.courses.spaceId })
          .from(core.courses)
          .innerJoin(core.spaces, eq(core.spaces.id, core.courses.spaceId))
          .where(and(eq(core.courses.spaceId, audience.subjectId), eq(core.spaces.communityId, communityId)))
      : await db.select({ id: core.accessGroups.id }).from(core.accessGroups).where(and(eq(core.accessGroups.id, audience.subjectId), eq(core.accessGroups.communityId, communityId)));
  if (!found.length) throw new DomainError("NOT_FOUND", audience.subjectType === "course" ? "Course not found" : "Group not found");
}

export async function audienceOptions(db: Db, communityId: string) {
  const [courses, groups] = await Promise.all([
    db
      .select({ id: core.courses.spaceId, name: core.spaces.name })
      .from(core.courses)
      .innerJoin(core.spaces, eq(core.spaces.id, core.courses.spaceId))
      .where(and(eq(core.spaces.communityId, communityId), isNull(core.spaces.deletedAt)))
      .orderBy(asc(core.spaces.name)),
    db.select({ id: core.accessGroups.id, name: core.accessGroups.name }).from(core.accessGroups).where(eq(core.accessGroups.communityId, communityId)).orderBy(asc(core.accessGroups.name)),
  ]);
  return { courses, groups };
}

// --- Broadcasts -----------------------------------------------------------------------------------

const EMPTY_STATS = { recipients: 0, queued: 0, sent: 0, failed: 0, bounced: 0, complained: 0, skipped: 0 };

async function statsOf(db: Db, ids: string[]) {
  const out = new Map<string, typeof EMPTY_STATS>();
  if (!ids.length) return out;
  const rows = await db
    .select({ id: recipients.broadcastId, status: recipients.status, n: count() })
    .from(recipients)
    .where(inArray(recipients.broadcastId, ids))
    .groupBy(recipients.broadcastId, recipients.status);
  for (const r of rows) {
    const s = out.get(r.id) ?? { ...EMPTY_STATS };
    s.recipients += r.n;
    // A claimed row still being sent counts as queued: it has not settled.
    const key = r.status === "sending" ? "queued" : r.status;
    s[key] += r.n;
    out.set(r.id, s);
  }
  return out;
}

const broadcastOut = (b: Broadcast, stats = EMPTY_STATS) => ({
  id: b.id,
  subject: b.subject,
  body: b.body,
  audience: b.audience,
  status: b.status,
  scheduledAt: b.scheduledAt,
  startedAt: b.startedAt,
  finishedAt: b.finishedAt,
  createdAt: b.createdAt,
  updatedAt: b.updatedAt,
  stats,
});

export async function listBroadcasts(db: Db, communityId: string) {
  const rows = await db.select().from(broadcasts).where(eq(broadcasts.communityId, communityId)).orderBy(desc(broadcasts.createdAt)).limit(200);
  const stats = await statsOf(
    db,
    rows.map((r) => r.id),
  );
  return rows.map((r) => broadcastOut(r, stats.get(r.id)));
}

async function broadcastRow(db: Conn, communityId: string, id: string) {
  const [row] = await db.select().from(broadcasts).where(and(eq(broadcasts.communityId, communityId), eq(broadcasts.id, id)));
  if (!row) throw new DomainError("NOT_FOUND", "Broadcast not found");
  return row;
}

export async function getBroadcast(db: Db, communityId: string, id: string) {
  const row = await broadcastRow(db, communityId, id);
  return broadcastOut(row, (await statsOf(db, [id])).get(id));
}

export async function createBroadcast(db: Db, communityId: string, createdBy: string, input: { subject: string; body: string; audience: Audience }) {
  await assertAudienceSubject(db, communityId, input.audience);
  const [row] = await db.insert(broadcasts).values({ communityId, createdBy, ...input }).returning();
  return broadcastOut(row!);
}

const EDITABLE: Broadcast["status"][] = ["draft", "scheduled"];

export async function updateBroadcast(db: Db, communityId: string, input: { id: string; subject?: string; body?: string; audience?: Audience }) {
  const { id, ...changes } = input;
  if (changes.audience) await assertAudienceSubject(db, communityId, changes.audience);
  const [row] = await db
    .update(broadcasts)
    .set({ ...changes, updatedAt: new Date() })
    .where(and(eq(broadcasts.communityId, communityId), eq(broadcasts.id, id), inArray(broadcasts.status, EDITABLE)))
    .returning();
  if (!row) {
    await broadcastRow(db, communityId, id);
    throw new DomainError("CONFLICT", "Only a draft or scheduled broadcast can be changed");
  }
  return broadcastOut(row);
}

export async function deleteBroadcast(db: Db, communityId: string, id: string) {
  const rows = await db
    .delete(broadcasts)
    .where(and(eq(broadcasts.communityId, communityId), eq(broadcasts.id, id), inArray(broadcasts.status, EDITABLE)))
    .returning({ id: broadcasts.id });
  if (!rows.length) {
    await broadcastRow(db, communityId, id);
    throw new DomainError("CONFLICT", "Only a draft or scheduled broadcast can be deleted");
  }
}

/** Markdown to email HTML. Raw HTML is escaped, and links and images keep only web and mail addresses. */
export function renderMarkdown(body: string) {
  const html = Bun.markdown.html(body, { noHtmlBlocks: true, noHtmlSpans: true, autolinks: true });
  return html
    .replace(/(<a\s[^>]*?href=")([^"]*)"/g, (_, open: string, href: string) => `${open}${/^(?:https?:|mailto:)/i.test(href) ? href : "#"}"`)
    .replace(/(<img\s[^>]*?src=")([^"]*)"/g, (_, open: string, src: string) => `${open}${/^https:/i.test(src) ? src : ""}" style="max-width:100%;height:auto"`);
}

/** One broadcast email for one address. `unsubscribeToken` absent: a test or preview, whose links lead nowhere. */
async function broadcastEmail(db: Conn, b: Broadcast, input: { to: string; webUrl?: string; unsubscribeToken?: string; language?: EmailLanguage }) {
  const language = input.language ?? (await communityLanguageOf(db, b.communityId));
  const [name, postalAddress] = await Promise.all([communityName(db, b.communityId), b.postalAddress ?? getSettings(db, b.communityId).then((s) => s.postalAddress)]);
  const token = input.unsubscribeToken ?? "preview";
  const pageUrl = absoluteWebLink(input.webUrl, `/newsletter/unsubscribe/${token}`) ?? `/newsletter/unsubscribe/${token}`;
  const oneClick = input.unsubscribeToken ? absoluteWebLink(input.webUrl, `/api/public/newsletter/unsubscribe/${token}`) : undefined;
  const footer = newsletterFooter(language, { community: name, unsubscribeUrl: pageUrl, postalAddress });
  const message: EmailMessage = {
    to: input.to,
    language,
    communityId: b.communityId,
    subject: b.subject,
    text: [b.body, "", ...footer].join("\n"),
    bodyHtml: renderMarkdown(b.body),
    unsubscribeUrl: oneClick,
  };
  return message;
}

export async function previewBroadcast(db: Db, communityId: string, id: string, webUrl?: string) {
  const b = await broadcastRow(db, communityId, id);
  const message = await broadcastEmail(db, b, { to: "", webUrl });
  const html = renderEmailHtml(message, await emailBrand(db, communityId));
  return { subject: b.subject, html, text: message.text, audienceSize: await audienceSize(db, communityId, b.audience) };
}

export async function testBroadcast(deps: MailDeps & { communityId: string; actorId: string }, id: string) {
  const { db, communityId } = deps;
  const b = await broadcastRow(db, communityId, id);
  const to = await memberEmailOf(db, deps.actorId);
  if (!to) throw new DomainError("BAD_REQUEST", "Your account has no email address to send the test to");
  if (!deps.sendEmail) throw new DomainError("BAD_REQUEST", "Email is not configured");
  const message = await broadcastEmail(db, b, { to, webUrl: deps.webUrl });
  await deps.sendEmail({ ...message, subject: `[Test] ${message.subject}` });
  return { sentTo: to };
}

/**
 * Starts a broadcast: snapshots its audience into recipient rows, and the footer's postal address, in the same
 * transaction that marks it sending, so a crash leaves either nothing or the full list. Later subscribers do not join
 * a broadcast that already started. Without a postal address it does not start.
 */
export async function startBroadcast(db: Db, communityId: string, id: string) {
  return db.transaction(async (tx) => {
    const postalAddress = (await getSettings(tx, communityId)).postalAddress.trim();
    if (!postalAddress) return null;
    const [row] = await tx
      .update(broadcasts)
      .set({ status: "sending", startedAt: new Date(), updatedAt: new Date(), postalAddress })
      .where(and(eq(broadcasts.communityId, communityId), eq(broadcasts.id, id), inArray(broadcasts.status, EDITABLE)))
      .returning();
    if (!row) return null;
    await tx.execute(sql`
      insert into newsletter_broadcast_recipients (broadcast_id, subscriber_id, email)
      select ${id}, ${subscribers.id}, ${subscribers.email} from ${subscribers} where ${audienceWhere(communityId, row.audience)}
      on conflict do nothing`);
    return row;
  });
}

export async function sendBroadcast(db: Db, communityId: string, input: { id: string; scheduledAt?: Date }) {
  const b = await broadcastRow(db, communityId, input.id);
  if (!EDITABLE.includes(b.status)) throw new DomainError("CONFLICT", "This broadcast was already sent");
  if (!(await getSettings(db, communityId)).postalAddress.trim()) {
    throw new DomainError("BAD_REQUEST", "Set the postal address shown in the newsletter footer before sending (required by anti-spam law)");
  }
  if (input.scheduledAt) {
    if (input.scheduledAt.getTime() <= Date.now() + 30_000) throw new DomainError("BAD_REQUEST", "Pick a time in the future");
    await db
      .update(broadcasts)
      .set({ status: "scheduled", scheduledAt: input.scheduledAt, updatedAt: new Date() })
      .where(and(eq(broadcasts.id, b.id), inArray(broadcasts.status, EDITABLE)));
  } else await startBroadcast(db, communityId, b.id);
  return getBroadcast(db, communityId, b.id);
}

export async function cancelBroadcast(db: Db, communityId: string, id: string) {
  const b = await broadcastRow(db, communityId, id);
  const now = new Date();
  if (b.status === "scheduled") {
    await db.update(broadcasts).set({ status: "draft", scheduledAt: null, updatedAt: now }).where(and(eq(broadcasts.id, id), eq(broadcasts.status, "scheduled")));
  } else if (b.status === "sending") {
    await db.transaction(async (tx) => {
      await tx.update(broadcasts).set({ status: "canceled", finishedAt: now, updatedAt: now }).where(and(eq(broadcasts.id, id), eq(broadcasts.status, "sending")));
      await tx.update(recipients).set({ status: "skipped", error: "canceled" }).where(and(eq(recipients.broadcastId, id), eq(recipients.status, "queued")));
    });
  } else throw new DomainError("CONFLICT", b.status === "draft" ? "This broadcast is not scheduled" : "This broadcast already finished");
  return getBroadcast(db, communityId, id);
}

// --- Delivery (worker) ----------------------------------------------------------------------------

/** A claimed recipient older than this was being sent when a worker died: its outcome is unknown, so it is not retried. */
export const STALE_CLAIM_MS = 10 * 60_000;
const MAX_ATTEMPTS = 5;
const BATCH = 50;

/**
 * One pass of the broadcast sender (the worker runs it every few seconds, one worker at a time):
 * 1. due scheduled broadcasts start; 2. claims left by a crashed worker are settled as failed (never re-sent);
 * 3. per community, up to its per-minute rate (minus what went out in the last minute) of queued recipients are claimed,
 *    sent and settled; a send the provider refused goes back to the queue, tried again after 2, 4, 8, 16 minutes (each try
 *    counts against the rate); 4. broadcasts with nothing left
 *    finish; 5. bounces and complaints the provider webhooks recorded since a send are copied onto its recipient row
 *    (a complaint also unsubscribes the address).
 */
export async function deliverBroadcasts(deps: MailDeps) {
  const { db } = deps;
  const due = await db
    .select({ id: broadcasts.id, communityId: broadcasts.communityId })
    .from(broadcasts)
    .where(and(eq(broadcasts.status, "scheduled"), sql`${broadcasts.scheduledAt} <= now()`));
  // A broadcast scheduled before the footer's postal address was cleared does not start; it waits until it is set again.
  for (const b of due) await startBroadcast(db, b.communityId, b.id);

  await db
    .update(recipients)
    .set({ status: "failed", error: "interrupted while sending; not retried to avoid a duplicate" })
    .where(and(eq(recipients.status, "sending"), lt(recipients.claimedAt, new Date(Date.now() - STALE_CLAIM_MS))));

  let sent = 0;
  if (deps.sendEmail && deps.webUrl && deps.secret) {
    const communities = await db.selectDistinct({ communityId: broadcasts.communityId }).from(broadcasts).where(eq(broadcasts.status, "sending"));
    for (const { communityId } of communities) sent += await sendBatch(deps as Required<MailDeps>, communityId);
  }

  await db.execute(sql`
    update newsletter_broadcasts b set status = 'sent', finished_at = now(), updated_at = now()
    where b.status = 'sending' and not exists (
      select 1 from newsletter_broadcast_recipients r where r.broadcast_id = b.id and r.status in ('queued', 'sending'))`);

  await db.execute(sql`
    update newsletter_broadcast_recipients r
    set status = case when es.reason = 'complaint' then 'complained'::newsletter_recipient_status else 'bounced'::newsletter_recipient_status end
    from email_suppressions es
    where es.email = r.email and r.status = 'sent' and r.sent_at > now() - interval '30 days'
      and es.created_at >= r.sent_at and es.created_at < r.sent_at + interval '3 days'`);
  await db.execute(sql`
    update newsletter_subscribers s set status = 'unsubscribed', unsubscribed_at = now(), updated_at = now()
    from email_suppressions es
    where es.email = s.email and es.reason = 'complaint' and s.status = 'confirmed'`);

  await db.delete(attempts).where(sql`${attempts.createdAt} < now() - interval '1 day'`);
  // Sign-ups never confirmed are often someone else's address: their email and IP are not kept.
  await db.delete(subscribers).where(sql`${subscribers.status} = 'pending' and ${subscribers.requestedAt} < now() - interval '30 days'`);
  return { started: due.length, sent };
}

/** Provider errors that mean the message was not accepted, so another attempt cannot duplicate it. Anything else (a timeout, a 5xx) may have gone out. */
const refusedBeforeAccepting = (error: unknown) =>
  error instanceof EmailSendError && ["throttled", "auth", "unverified_sender", "sandbox"].includes(error.code);

async function sendBatch(deps: Required<MailDeps>, communityId: string) {
  const { db } = deps;
  const { sendRatePerMinute } = await getSettings(db, communityId);
  const [recent] = await db.execute<{ n: number }>(sql`
    select count(*)::int as n from newsletter_broadcast_recipients r join newsletter_broadcasts b on b.id = r.broadcast_id
    where b.community_id = ${communityId} and r.claimed_at > now() - interval '1 minute'`);
  const budget = Math.min(BATCH, sendRatePerMinute - (recent?.n ?? 0));
  if (budget <= 0) return 0;
  const claimed = await db.execute<{ broadcast_id: string; subscriber_id: string; email: string; attempts: number }>(sql`
    with next as (
      select r.broadcast_id, r.subscriber_id from newsletter_broadcast_recipients r
      join newsletter_broadcasts b on b.id = r.broadcast_id
      where b.community_id = ${communityId} and b.status = 'sending' and r.status = 'queued'
        and (r.claimed_at is null or r.claimed_at < now() - make_interval(mins => power(2, r.attempts)::int))
      order by b.started_at, r.subscriber_id limit ${budget} for update of r skip locked
    )
    update newsletter_broadcast_recipients r set status = 'sending', claimed_at = now(), attempts = r.attempts + 1
    from next where r.broadcast_id = next.broadcast_id and r.subscriber_id = next.subscriber_id
    returning r.broadcast_id, r.subscriber_id, r.email, r.attempts`);
  if (!claimed.length) return 0;
  const ids = [...new Set(claimed.map((c) => c.broadcast_id))];
  const rows = new Map((await db.select().from(broadcasts).where(inArray(broadcasts.id, ids))).map((b) => [b.id, b]));
  const language = await communityLanguageOf(db, communityId);
  const settle = (c: (typeof claimed)[number], set: Partial<typeof recipients.$inferInsert>) =>
    db.update(recipients).set(set).where(and(eq(recipients.broadcastId, c.broadcast_id), eq(recipients.subscriberId, c.subscriber_id), eq(recipients.status, "sending")));
  let sent = 0;
  for (const c of claimed) {
    const b = rows.get(c.broadcast_id)!;
    const [live] = await db.select({ status: broadcasts.status }).from(broadcasts).where(eq(broadcasts.id, b.id));
    if (live?.status !== "sending") {
      await settle(c, { status: "skipped", error: "canceled" });
      continue;
    }
    const [current] = await db.select({ status: subscribers.status }).from(subscribers).where(eq(subscribers.id, c.subscriber_id));
    if (current?.status !== "confirmed" || (await isEmailSuppressed(db, c.email))) {
      await settle(c, { status: "skipped", error: "unsubscribed or suppressed before sending" });
      continue;
    }
    const message = await broadcastEmail(db, b, { to: c.email, webUrl: deps.webUrl, unsubscribeToken: unsubscribeToken(deps.secret, c.subscriber_id), language });
    try {
      await deps.sendEmail(message);
    } catch (error) {
      const reason = (error instanceof Error ? error.message : String(error)).slice(0, 500);
      await settle(c, refusedBeforeAccepting(error) && c.attempts < MAX_ATTEMPTS ? { status: "queued", error: reason } : { status: "failed", error: reason });
      continue;
    }
    // Outside the try: if recording fails, the row stays claimed and later settles as failed, never re-sent.
    await settle(c, { status: "sent", sentAt: new Date(), error: null });
    sent++;
  }
  return sent;
}
