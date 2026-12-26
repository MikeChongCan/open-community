import { createHash, randomBytes } from "node:crypto";
import { and, count, desc, eq, gt, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { WAITLIST_CLIENT_FIELDS, WAITLIST_FOUND_VIA_VALUES, WAITLIST_REFERRAL_BOOST, type LaunchMode, type WaitlistFoundVia, type WaitlistStatus } from "@terminus/contract/waitlist";
import { schema, type Conn, type Db } from "@terminus/db";
import { isLocale, type Locale } from "@terminus/i18n";
import { translate } from "@terminus/i18n/server";
import { audit } from "./audit";
import { DomainError, type Ctx } from "./context";
import { actionLine, isEmailSuppressed, logTransport, type EmailMessage } from "./email";
import { isTimeZone } from "./event-calendar";
import type { EventHandlers } from "./events";
import { inviteProblem, newInviteToken } from "./invites";
import type { DeliveryDeps } from "./notification-delivery";
import { assertAdmin } from "./permissions";
import { assertSettingsAdmin, settingsStoreOf, writerOf, type SettingsStore } from "./settings";
import { absoluteWebLink } from "./web-links";

/**
 * The site waitlist (while `site.launchMode` is `waitlist`): visitors sign up with an email from the landing page or the
 * sign-in page, confirm it (double opt-in), get a place in line and a share link, and are invited by admins, in order or
 * by hand. An invitation is a single-use invite link bound to the person's email; the sign-up hook lets new accounts in
 * only with one (or as an already invited, imported or bootstrap member). Emails go out through the outbox.
 */

const { waitlistEntries, waitlistConfirmTokens, waitlistSignupAttempts, waitlistSurveys, inviteLinks, communities, outboxEvents } = schema;
type WaitlistSource = schema.WaitlistSource;
type WaitlistClient = schema.WaitlistClient;
type Entry = typeof waitlistEntries.$inferSelect;

/** Public sign-ups per client and window. */
export const WAITLIST_SIGNUP_LIMIT = { max: 10, windowMs: 10 * 60_000 };
/** A pending address gets at most one confirmation email per this long, however often the form is sent. */
const RESEND_AFTER_MS = 5 * 60_000;
/** ...and at most this many a day from the form (admins may still resend). */
export const WAITLIST_CONFIRMATIONS_PER_DAY = 3;
/** A confirmation link confirms while it is one of the newest few sent to the person and younger than a week. */
const CONFIRM_TOKENS_VALID = 3;
const CONFIRM_TOKEN_TTL_MS = 7 * 24 * 3600_000;
/** A survey page works for a day after the form is sent. */
const SURVEY_TTL_MS = 24 * 3600_000;
const FOUND_VIA = new Set<string>(WAITLIST_FOUND_VIA_VALUES);
const SURVEY_TOKEN = /^[A-Za-z0-9_-]{20,128}$/;
/** Older tokens are dropped beyond this many per entry (they would no longer confirm, nor be needed for the status page). */
const CONFIRM_TOKENS_KEPT = 5;
const EMAIL = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/;

export const normalizeWaitlistEmail = (value: string | null | undefined) => {
  const email = (value ?? "").trim().toLowerCase();
  return email.length <= 320 && EMAIL.test(email) ? email : null;
};
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
/**
 * The rate limit's key (hashed: addresses are not stored): the client's address (`CLIENT_IP_HEADER`, which the server
 * derives from the connection and the proxy's X-Forwarded-For, as for every other limit). Without one (an embedding that
 * does not set it) the key is the email address, so one shared bucket cannot lock everybody out.
 */
export const waitlistRateKey = (input: { ip: string | null | undefined; email: string }) =>
  sha256(input.ip ? `waitlist:ip:${input.ip}` : `waitlist:email:${input.email}`);

/** The site's launch mode (environment > settings center > `open`). */
export async function launchModeOf(store: Pick<SettingsStore, "get">): Promise<LaunchMode> {
  return (await store.get("site.launchMode")) === "waitlist" ? "waitlist" : "open";
}

/** Eight characters from an alphabet without look-alikes. */
function referralCode() {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  return [...randomBytes(8)].map((b) => alphabet[b % alphabet.length]).join("");
}

// --- The form ------------------------------------------------------------------------------------

export type WaitlistFormState = {
  /** After a no-JS post (`/?waitlist=…`): sent, or why it was refused. */
  state: "sent" | "invalid_email" | "rate_limited" | null;
  /** The share code the visitor arrived with (`?ref=`). */
  ref: string | null;
  /** The referring page and campaign parameters, kept with the sign-up. */
  source: WaitlistSource;
};

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const SOURCE_FIELDS = ["referrer", "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"] as const;

/** Where the visitor came from, from the landing page request: Referer (other sites only) and utm_* parameters. */
export function waitlistSourceOf(url: URL, referer: string | null | undefined): WaitlistSource {
  const source: WaitlistSource = {};
  for (const key of SOURCE_FIELDS.slice(1)) {
    const value = url.searchParams.get(key)?.trim();
    if (value) source[key] = value.slice(0, 200);
  }
  if (referer) {
    try {
      const ref = new URL(referer);
      if (ref.host !== url.host && (ref.protocol === "https:" || ref.protocol === "http:")) source.referrer = `${ref.origin}${ref.pathname}`.slice(0, 300);
    } catch {
      // not a URL: dropped
    }
  }
  return source;
}

const cleanTimezone = (value: string | null | undefined) => {
  const zone = value?.trim();
  return zone && zone.length <= 64 && isTimeZone(zone) ? zone : undefined;
};

/** Cloudflare's location headers: the country by default, the rest with its "Add visitor location headers" transform. */
const LOCATION_HEADERS = {
  country: "cf-ipcountry",
  region: "cf-region",
  regionCode: "cf-region-code",
  city: "cf-ipcity",
  postalCode: "cf-postal-code",
  continent: "cf-ipcontinent",
  latitude: "cf-iplatitude",
  longitude: "cf-iplongitude",
  metroCode: "cf-metro-code",
  ipTimezone: "cf-timezone",
  cfRay: "cf-ray",
} as const satisfies Partial<Record<keyof WaitlistClient, string>>;

/** Cloudflare sends UTF-8 ("Montréal"), which HTTP servers read as Latin-1. Text that is not UTF-8 underneath is kept. */
function headerText(value: string) {
  if (!/[\x80-\xff]/.test(value) || /[^\x00-\xff]/.test(value)) return value;
  const decoded = Buffer.from(value, "latin1").toString("utf8");
  return decoded.includes("\ufffd") ? value : decoded;
}

/**
 * The sign-up's browser and location, from its request headers. The form reports the rest: its time zone, and the page it
 * was on when a page in between hides it from the `Referer` header.
 */
export function waitlistClientOf(input: { ip?: string | null; header: (name: string) => string | undefined; timezone?: string | null; referer?: string | null }): WaitlistClient {
  const header = (name: string, max: number) => headerText(input.header(name)?.trim() ?? "").slice(0, max);
  const fields: WaitlistClient = {
    ip: input.ip?.trim().slice(0, 64),
    timezone: cleanTimezone(input.timezone),
    userAgent: header("user-agent", 500),
    acceptLanguage: header("accept-language", 200),
    referer: input.referer?.trim().slice(0, 500) || header("referer", 500),
  };
  for (const [key, name] of Object.entries(LOCATION_HEADERS) as [keyof typeof LOCATION_HEADERS, string][]) fields[key] = header(name, 100);
  // Cloudflare's "unknown".
  if (fields.country === "XX") delete fields.country;
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value));
}

/** A `?ref=` share code as it may appear in the form. */
export const cleanReferralCode = (value: string | null | undefined) => (value && /^[a-z0-9]{4,16}$/i.test(value.trim()) ? value.trim().toLowerCase() : null);

/**
 * `{{waitlist_form}}`: a plain HTML form posting to /api/public/waitlist (works without JavaScript; a successful post
 * redirects to the two-question welcome page), or the confirmation after `?waitlist=sent`. When the site is open it is a
 * sign-up button instead. `name` is a trap, always hidden by `LANDING_DEFAULT_STYLES`: bots that fill every field give
 * themselves away, and the API drops a form post that has one. Class names are stable (`tm-waitlist-*`) so pages can style it.
 */
export function waitlistFormHtml(input: WaitlistFormState & { locale: Locale; launchMode: LaunchMode; newsletterSignup: boolean; signupUrl: string }) {
  const t = (descriptor: Parameters<typeof translate>[1]) => escapeHtml(translate(input.locale, descriptor));
  if (input.launchMode === "open") {
    return `<div class="tm-waitlist-form tm-waitlist-open"><a class="tm-button" href="${escapeHtml(input.signupUrl)}">${t(/* i18n */ { id: "Join now", comment: "Sign-up button the landing page's waitlist form becomes once the site is open" })}</a></div>`;
  }
  if (input.state === "sent") {
    return `<div class="tm-waitlist-form tm-waitlist-status" role="status">${t(/* i18n */ { id: "Almost there! Check your inbox and confirm your email to get your place in line." })}</div>`;
  }
  const error =
    input.state === "invalid_email"
      ? t(/* i18n */ { id: "Enter a valid email address." })
      : input.state === "rate_limited"
        ? t(/* i18n */ { id: "Too many attempts. Please try again in a few minutes." })
        : null;
  const hidden = [
    ["locale", input.locale],
    ...(input.ref ? [["ref", input.ref]] : []),
    ...SOURCE_FIELDS.filter((k) => input.source[k]).map((k) => [k, input.source[k]!]),
  ]
    .map(([name, value]) => `<input type="hidden" name="${name}" value="${escapeHtml(value!)}">`)
    .join("");
  return [
    `<form class="tm-waitlist-form" method="post" action="/api/public/waitlist">`,
    hidden,
    `<div class="tm-waitlist-fields">`,
    `<label class="tm-waitlist-label"><span class="tm-waitlist-label-text">${t(/* i18n */ { id: "Email", comment: "Waitlist form field" })}</span><input class="tm-waitlist-input" type="email" name="email" required maxlength="320" autocomplete="email" placeholder="${t(/* i18n */ { id: "you@example.com" })}"${error ? ' aria-invalid="true"' : ""}></label>`,
    `<label class="tm-waitlist-name" aria-hidden="true">Name <input type="text" name="name" tabindex="-1" maxlength="100" autocomplete="off"></label>`,
    `<button class="tm-waitlist-button" type="submit">${t(/* i18n */ { id: "Join the waitlist", comment: "Waitlist form button" })}</button>`,
    `</div>`,
    input.newsletterSignup ? `<label class="tm-waitlist-newsletter"><input type="checkbox" name="newsletter" value="1"> ${t(/* i18n */ { id: "Also send me the newsletter" })}</label>` : "",
    `<div class="tm-waitlist-hp" aria-hidden="true"><label>Website <input type="text" name="website" tabindex="-1" autocomplete="off"></label></div>`,
    error ? `<p class="tm-waitlist-error" role="alert">${error}</p>` : "",
    `</form>`,
  ].join("");
}

// --- Public sign-up ------------------------------------------------------------------------------

/** At most `WAITLIST_SIGNUP_LIMIT` sign-ups per client (hashed address) and window, counted under a per-client lock. */
export async function assertWaitlistSignupAllowed(db: Db, clientHash: string) {
  const ok = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('terminus.waitlist.signup'), hashtext(${clientHash}))`);
    const [row] = await tx
      .select({ n: count() })
      .from(waitlistSignupAttempts)
      .where(and(eq(waitlistSignupAttempts.clientHash, clientHash), gt(waitlistSignupAttempts.createdAt, new Date(Date.now() - WAITLIST_SIGNUP_LIMIT.windowMs))));
    if ((row?.n ?? 0) >= WAITLIST_SIGNUP_LIMIT.max) return false;
    await tx.insert(waitlistSignupAttempts).values({ clientHash });
    return true;
  });
  if (!ok) throw new DomainError("TOO_MANY_REQUESTS", "Too many sign-ups from here; try again in a few minutes");
}

/** Attempts older than the window, and surveys older than a day without an answer or an entry, are not needed (the worker prunes them hourly). */
export async function pruneWaitlistAttempts(db: Db) {
  await db.delete(waitlistSignupAttempts).where(sql`${waitlistSignupAttempts.createdAt} < now() - make_interval(secs => ${WAITLIST_SIGNUP_LIMIT.windowMs / 1000})`);
  await db.delete(waitlistSurveys).where(and(sql`(${waitlistSurveys.answeredAt} is null or ${waitlistSurveys.entryId} is null)`, sql`${waitlistSurveys.createdAt} < now() - make_interval(secs => ${SURVEY_TTL_MS / 1000})`));
}

const surveyToken = () => randomBytes(32).toString("base64url");

/**
 * A fresh survey page for an accepted sign-up. Pending and confirmed entries get one tied to them; every other
 * accepted path (suppressed, invited, joined, removed, or an address that lost the insert race) gets a row with no
 * entry, which behaves exactly the same (a difference would reveal the address's state) and is dropped after a day. The honeypot never comes here: it gets a token and no row.
 */
async function issueSurvey(db: Db, input: { entryId: string | null; locale: string }) {
  const token = surveyToken();
  await db.insert(waitlistSurveys).values({ entryId: input.entryId, tokenHash: sha256(token), locale: input.locale });
  return { surveyToken: token };
}

const emailEvent = (communityId: string, entryId: string, kind: "confirm" | "invite" | "launched") => ({
  type: "waitlist.email",
  payload: { communityId, subjectType: "waitlist_entry", subjectId: entryId, kind },
});

/**
 * Someone joins the waitlist. The answer is the same whatever the address's state, so the form reveals nothing: a new
 * address gets an entry and a confirmation email; a pending one another email (at most one every few minutes and
 * `WAITLIST_CONFIRMATIONS_PER_DAY` a day; earlier links keep working); confirmed, invited, joined, removed and suppressed
 * addresses get the same survey page and nothing else. Every accepted path returns a fresh survey token. Refused with `WAITLIST_CLOSED` (404) unless the site is in waitlist mode.
 */
export async function joinWaitlist(
  db: Db,
  settings: Pick<SettingsStore, "get">,
  input: {
    communityId: string;
    email: string;
    name?: string | null;
    locale: Locale;
    ref?: string | null;
    newsletter?: boolean;
    source?: WaitlistSource;
    client?: WaitlistClient;
    /** The public form's rate limit key (`waitlistRateKey`): checked once the request is otherwise acceptable. */
    rateKey?: string;
  },
): Promise<{ surveyToken: string }> {
  // Only while the site is in waitlist mode: otherwise there is nothing to wait for, and the public form must not send
  // emails to whatever addresses are posted to it.
  if ((await launchModeOf(settings)) !== "waitlist") throw new DomainError("NOT_FOUND", "There is no waitlist: sign-ups are open", "WAITLIST_CLOSED");
  const email = normalizeWaitlistEmail(input.email);
  if (!email) throw new DomainError("BAD_REQUEST", "Give a valid email address");
  if (input.rateKey) await assertWaitlistSignupAllowed(db, input.rateKey);
  if (await isEmailSuppressed(db, email)) return issueSurvey(db, { entryId: null, locale: input.locale });
  const [existing] = await db.select().from(waitlistEntries).where(and(eq(waitlistEntries.communityId, input.communityId), eq(waitlistEntries.email, email)));
  if (existing) {
    if (existing.status === "pending") {
      const recent = existing.confirmationSentAt && existing.confirmationSentAt.getTime() > Date.now() - RESEND_AFTER_MS;
      const [today] = await db
        .select({ n: count() })
        .from(waitlistConfirmTokens)
        .where(and(eq(waitlistConfirmTokens.entryId, existing.id), gt(waitlistConfirmTokens.createdAt, new Date(Date.now() - 24 * 3600_000))));
      const due = !recent && (today?.n ?? 0) < WAITLIST_CONFIRMATIONS_PER_DAY;
      await db.transaction(async (tx) => {
        if (input.newsletter && !existing.newsletter) await tx.update(waitlistEntries).set({ newsletter: true }).where(eq(waitlistEntries.id, existing.id));
        if (due) {
          // Claimed now, so a burst of submissions queues one email.
          await tx.update(waitlistEntries).set({ confirmationSentAt: new Date() }).where(eq(waitlistEntries.id, existing.id));
          await tx.insert(outboxEvents).values(emailEvent(input.communityId, existing.id, "confirm"));
        }
      });
    }
    const tied = existing.status === "pending" || existing.status === "confirmed";
    return issueSurvey(db, { entryId: tied ? existing.id : null, locale: input.locale });
  }
  const ref = cleanReferralCode(input.ref);
  const [referrer] = ref
    ? await db.select({ id: waitlistEntries.id }).from(waitlistEntries).where(and(eq(waitlistEntries.communityId, input.communityId), eq(waitlistEntries.referralCode, ref), ne(waitlistEntries.status, "removed")))
    : [];
  const entry = await db.transaction(async (tx) => {
    // The same address sent twice at once: the first insert wins, the second gets the same answer and sends nothing.
    const [entry] = await tx
      .insert(waitlistEntries)
      .values({
        communityId: input.communityId,
        email,
        name: input.name?.trim().slice(0, 100) || null,
        locale: input.locale,
        source: input.source ?? {},
        client: input.client ?? null,
        referralCode: referralCode(),
        referredById: referrer?.id ?? null,
        newsletter: !!input.newsletter,
        confirmationSentAt: new Date(),
      })
      .onConflictDoNothing({ target: [waitlistEntries.communityId, waitlistEntries.email] })
      .returning();
    if (entry) await tx.insert(outboxEvents).values(emailEvent(input.communityId, entry.id, "confirm"));
    return entry ?? null;
  });
  // A concurrent insert of the same address won: same page, and their answers stay on their own survey.
  return issueSurvey(db, { entryId: entry && (entry.status === "pending" || entry.status === "confirmed") ? entry.id : null, locale: input.locale });
}

export type WaitlistSurvey = { locale: string; foundVia: string | null; foundViaOther: string | null; goal: string | null };

/** The question page for a token, or null when it is unknown or older than a day. */
export async function waitlistSurvey(db: Db, token: string): Promise<WaitlistSurvey | null> {
  if (!SURVEY_TOKEN.test(token)) return null;
  const [row] = await db.select().from(waitlistSurveys).where(eq(waitlistSurveys.tokenHash, sha256(token)));
  if (!row || row.createdAt.getTime() < Date.now() - SURVEY_TTL_MS) return null;
  return { locale: row.locale, foundVia: row.foundVia, foundViaOther: row.foundViaOther, goal: row.goal };
}

/**
 * Saves one answer. `source` requires a known value ("Choose one, or skip" otherwise); `other` also requires a note,
 * and any other value clears an earlier note. An empty goal skips and stores nothing. Unknown or expired tokens
 * report `missing`. A survey without an entry is checked and prefilled like any other.
 */
export async function saveWaitlistSurvey(db: Db, token: string, input: { step: "source"; foundVia: string; foundViaOther?: string | null } | { step: "goal"; goal: string }): Promise<"ok" | "missing" | "invalid" | "other"> {
  if (!SURVEY_TOKEN.test(token)) return "missing";
  const [row] = await db.select().from(waitlistSurveys).where(eq(waitlistSurveys.tokenHash, sha256(token)));
  if (!row || row.createdAt.getTime() < Date.now() - SURVEY_TTL_MS) return "missing";
  if (input.step === "goal") {
    const goal = input.goal.trim().slice(0, 500);
    if (!goal) return "ok";
    await db.update(waitlistSurveys).set({ goal, answeredAt: new Date() }).where(eq(waitlistSurveys.id, row.id));
    return "ok";
  }
  if (!FOUND_VIA.has(input.foundVia)) return "invalid";
  const other = input.foundVia === "other" ? (input.foundViaOther ?? "").trim().slice(0, 100) : "";
  if (input.foundVia === "other" && !other) return "other";
  await db
    .update(waitlistSurveys)
    .set({ foundVia: input.foundVia as WaitlistFoundVia, foundViaOther: other || null, answeredAt: new Date() })
    .where(eq(waitlistSurveys.id, row.id));
  return "ok";
}

/**
 * The time zone the welcome page's script reports, kept with the sign-up the page followed. Only the first report counts,
 * so sending the form again for someone else's address cannot rewrite theirs.
 */
export async function saveWaitlistTimezone(db: Db, token: string, value: string) {
  const timezone = cleanTimezone(value);
  if (!timezone || !SURVEY_TOKEN.test(token)) return;
  const [row] = await db.select().from(waitlistSurveys).where(eq(waitlistSurveys.tokenHash, sha256(token)));
  if (!row?.entryId || row.createdAt.getTime() < Date.now() - SURVEY_TTL_MS) return;
  await db
    .update(waitlistEntries)
    .set({ client: sql`${waitlistEntries.client} || jsonb_build_object('timezone', ${timezone}::text)` })
    .where(and(eq(waitlistEntries.id, row.entryId), isNotNull(waitlistEntries.client), sql`${waitlistEntries.client} ->> 'timezone' is null`));
}

/**
 * The entry a confirmation link belongs to, and whether the link still confirms: one of the newest
 * `CONFIRM_TOKENS_VALID` sent to the person and younger than `CONFIRM_TOKEN_TTL_MS`.
 */
async function entryByToken(db: Conn, token: string) {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const [row] = await db
    .select({ entry: waitlistEntries, tokenId: waitlistConfirmTokens.id, createdAt: waitlistConfirmTokens.createdAt })
    .from(waitlistConfirmTokens)
    .innerJoin(waitlistEntries, eq(waitlistEntries.id, waitlistConfirmTokens.entryId))
    .where(eq(waitlistConfirmTokens.tokenHash, sha256(token)));
  if (!row) return null;
  const newest = await db
    .select({ id: waitlistConfirmTokens.id })
    .from(waitlistConfirmTokens)
    .where(eq(waitlistConfirmTokens.entryId, row.entry.id))
    .orderBy(desc(waitlistConfirmTokens.createdAt), desc(waitlistConfirmTokens.id))
    .limit(CONFIRM_TOKENS_VALID);
  const confirms = row.createdAt.getTime() > Date.now() - CONFIRM_TOKEN_TTL_MS && newest.some((t) => t.id === row.tokenId);
  return { entry: row.entry, confirms };
}

/**
 * Places in line of everyone confirmed and waiting: ordered by when they signed up, each confirmed referral moving them up
 * `WAITLIST_REFERRAL_BOOST` places (rank − boost × referrals; ties by signup time).
 */
const positionsSql = (communityId: string) => sql`
  select w.id, (row_number() over (order by w.base - ${WAITLIST_REFERRAL_BOOST} * w.refs, w.created_at, w.id))::int as position
  from (
    select e.id, e.created_at,
      row_number() over (order by e.created_at, e.id) as base,
      (select count(*) from waitlist_entries r where r.referred_by_id = e.id and r.confirmed_at is not null and r.status <> 'removed') as refs
    from waitlist_entries e
    where e.community_id = ${communityId} and e.status = 'confirmed'
  ) w`;

/** Confirmed people who signed up through each of these entries' share links. */
const referralsSql = (communityId: string) => sql`
  select referred_by_id as id, count(*)::int as n from waitlist_entries
  where community_id = ${communityId} and referred_by_id is not null and confirmed_at is not null and status <> 'removed'
  group by referred_by_id`;

/** A person's standing: place in line (while confirmed), how many are waiting, their referrals and share link. */
export async function waitlistStanding(db: Conn, entry: Entry) {
  const rows = (await db.execute(sql`
    with pos as (${positionsSql(entry.communityId)}), refs as (${referralsSql(entry.communityId)})
    select (select position from pos where id = ${entry.id}) as position,
           (select count(*)::int from pos) as waiting,
           coalesce((select n from refs where id = ${entry.id}), 0) as referrals`)) as unknown as { position: number | null; waiting: number; referrals: number }[];
  const row = rows[0]!;
  return { status: entry.status as WaitlistStatus, position: row.position === null ? null : Number(row.position), waiting: Number(row.waiting), referrals: Number(row.referrals), referralCode: entry.referralCode };
}

/** What the confirmation link opens (no change is made): the entry's state and standing. Null for an unknown link. */
export async function waitlistByToken(db: Db, token: string) {
  const found = await entryByToken(db, token);
  // A stale link of someone still pending is no use: their newest email has the working one.
  if (!found || (found.entry.status === "pending" && !found.confirms)) return null;
  const { entry } = found;
  const [community] = await db.select({ name: communities.name }).from(communities).where(eq(communities.id, entry.communityId));
  return { entry, community: community?.name ?? "", standing: await waitlistStanding(db, entry) };
}

/**
 * Confirms the address behind a confirmation link (the page's button, a POST: mail scanners that open links do not
 * confirm, or subscribe anyone to the newsletter). Modules hear `waitlist.confirmed` (the newsletter subscribes those
 * who asked). Confirming again changes nothing.
 */
export async function confirmWaitlist(db: Db, token: string) {
  const found = await entryByToken(db, token);
  if (!found) return null;
  const { entry } = found;
  if (entry.status === "pending") {
    if (!found.confirms) return null;
    await db.transaction(async (tx) => {
      const [confirmed] = await tx
        .update(waitlistEntries)
        .set({ status: "confirmed", confirmedAt: new Date() })
        .where(and(eq(waitlistEntries.id, entry.id), eq(waitlistEntries.status, "pending")))
        .returning();
      if (!confirmed) return;
      await tx.insert(outboxEvents).values({
        type: "waitlist.confirmed",
        payload: { communityId: entry.communityId, subjectType: "waitlist_entry", subjectId: entry.id, email: entry.email, locale: entry.locale, newsletter: entry.newsletter },
      });
    });
  }
  return waitlistByToken(db, token);
}

// --- Sign-up ---------------------------------------------------------------------------------------

/**
 * For the sign-up hook in waitlist mode: is this address invited off the waitlist, with its invite link still working?
 * Only while the entry is `invited`: once the person has joined (or was removed) the invitation admits nobody again.
 */
export async function hasWaitlistInvitation(db: Conn, communityId: string, email: string) {
  const [row] = await db
    .select({ link: inviteLinks })
    .from(waitlistEntries)
    .innerJoin(inviteLinks, eq(inviteLinks.id, waitlistEntries.inviteId))
    .where(and(eq(waitlistEntries.communityId, communityId), eq(waitlistEntries.email, email.trim().toLowerCase()), eq(waitlistEntries.status, "invited")));
  return !!row && !inviteProblem(row.link);
}

/**
 * After a new account signs up: its waitlist entry (by email) is marked joined, whether it came in through the
 * invitation or after the site opened.
 */
export async function markWaitlistJoined(db: Conn, input: { communityId: string; email: string; userId: string }) {
  await db
    .update(waitlistEntries)
    .set({ status: "joined", joinedAt: new Date(), userId: input.userId })
    .where(and(eq(waitlistEntries.communityId, input.communityId), eq(waitlistEntries.email, input.email.trim().toLowerCase()), inArray(waitlistEntries.status, ["pending", "confirmed", "invited"])));
}

// --- Admin -----------------------------------------------------------------------------------------

type ListRow = {
  id: string;
  email: string;
  name: string | null;
  locale: string;
  status: WaitlistStatus;
  referral_code: string;
  newsletter: boolean;
  source: WaitlistSource;
  client: WaitlistClient | null;
  found_via: string | null;
  found_via_other: string | null;
  goal: string | null;
  created_at: Date;
  confirmed_at: Date | null;
  invited_at: Date | null;
  joined_at: Date | null;
  referred_by_id: string | null;
  referred_by_email: string | null;
  position: number | null;
  referrals: number;
  total: string | number;
};

const asDate = (v: Date | string | null) => (v === null ? null : v instanceof Date ? v : new Date(v));

function presentRow(r: ListRow) {
  return {
    id: r.id,
    email: r.email,
    name: r.name,
    locale: r.locale,
    status: r.status,
    position: r.position === null ? null : Number(r.position),
    referralCode: r.referral_code,
    referrals: Number(r.referrals),
    referredBy: r.referred_by_id && r.referred_by_email ? { id: r.referred_by_id, email: r.referred_by_email } : null,
    newsletter: r.newsletter,
    source: Object.fromEntries(Object.entries(r.source ?? {}).filter(([, v]) => typeof v === "string")) as Record<string, string>,
    client: r.client,
    foundVia: r.found_via,
    foundViaOther: r.found_via_other,
    goal: r.goal,
    createdAt: asDate(r.created_at)!,
    confirmedAt: asDate(r.confirmed_at),
    invitedAt: asDate(r.invited_at),
    joinedAt: asDate(r.joined_at),
  };
}

async function queryEntries(db: Conn, communityId: string, input: { status?: WaitlistStatus; q?: string; order?: "position" | "date"; limit?: number; offset?: number }) {
  const q = input.q?.trim() ? `%${input.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const limit = input.limit === undefined ? null : Math.min(Math.max(input.limit, 1), 200);
  const rows = (await db.execute(sql`
    with pos as (${positionsSql(communityId)}), refs as (${referralsSql(communityId)})
    select e.id, e.email, e.name, e.locale, e.status, e.referral_code, e.newsletter, e.source, e.client, e.created_at, e.confirmed_at, e.invited_at, e.joined_at,
           e.referred_by_id, rb.email as referred_by_email, pos.position, coalesce(refs.n, 0) as referrals, sv.found_via, sv.found_via_other, sv.goal, count(*) over () as total
    from waitlist_entries e
    left join pos on pos.id = e.id
    left join refs on refs.id = e.id
    left join waitlist_entries rb on rb.id = e.referred_by_id
    left join lateral (
      select found_via, found_via_other, goal from waitlist_surveys
      where entry_id = e.id and (found_via is not null or goal is not null)
      order by created_at desc, id desc limit 1
    ) sv on true
    where e.community_id = ${communityId}
      ${input.status ? sql`and e.status = ${input.status}` : sql``}
      ${q ? sql`and (e.email ilike ${q} or e.name ilike ${q})` : sql``}
    order by ${input.order === "position" ? sql`pos.position asc nulls last, e.created_at desc` : sql`e.created_at desc, e.id desc`}
    ${limit === null ? sql`` : sql`limit ${limit} offset ${Math.max(input.offset ?? 0, 0)}`}`)) as unknown as ListRow[];
  return { items: rows.map(presentRow), total: rows[0] ? Number(rows[0].total) : 0 };
}

export async function listWaitlist(ctx: Ctx, input: { status?: WaitlistStatus; q?: string; order?: "position" | "date"; limit?: number; offset?: number }) {
  assertAdmin(ctx, "waitlist.read");
  return queryEntries(ctx.db, ctx.viewer.communityId, { ...input, limit: input.limit ?? 50 });
}

export async function waitlistStats(ctx: Ctx) {
  assertAdmin(ctx, "waitlist.read");
  const e = waitlistEntries;
  const byStatus = await ctx.db.select({ status: e.status, n: count() }).from(e).where(eq(e.communityId, ctx.viewer.communityId)).groupBy(e.status);
  const n = (s: WaitlistStatus) => byStatus.find((r) => r.status === s)?.n ?? 0;
  const [invites] = await ctx.db
    .select({ invited: count(e.invitedAt), joined: sql<number>`count(*) filter (where ${e.status} = 'joined' and ${e.invitedAt} is not null)::int` })
    .from(e)
    .where(and(eq(e.communityId, ctx.viewer.communityId), isNotNull(e.invitedAt)));
  const top = (await ctx.db.execute(sql`
    with refs as (${referralsSql(ctx.viewer.communityId)})
    select e.id, e.email, refs.n as referrals from refs join waitlist_entries e on e.id = refs.id order by refs.n desc, e.created_at limit 5`)) as unknown as { id: string; email: string; referrals: number }[];
  const invited = Number(invites?.invited ?? 0);
  return {
    launchMode: await launchModeOf(settingsStoreOf(ctx)),
    total: byStatus.filter((r) => r.status !== "removed").reduce((sum, r) => sum + r.n, 0),
    pending: n("pending"),
    confirmed: n("confirmed"),
    invited: n("invited"),
    joined: n("joined"),
    conversion: invited ? Number(invites!.joined) / invited : 0,
    topReferrers: top.map((t) => ({ id: t.id, email: t.email, referrals: Number(t.referrals) })),
  };
}

/** Spreadsheet-safe cell: quoted when needed, and a leading = + - @ cannot start a formula. */
const csvCell = (v: unknown) => {
  let s = v === null || v === undefined ? "" : v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export async function exportWaitlistCsv(ctx: Ctx, input: { status?: WaitlistStatus }) {
  assertAdmin(ctx, "waitlist.read");
  const { items } = await queryEntries(ctx.db, ctx.viewer.communityId, { status: input.status, order: "position" });
  const header = ["email", "name", "status", "position", "referrals", "referred_by", "referral_code", "locale", "newsletter", ...SOURCE_FIELDS, ...WAITLIST_CLIENT_FIELDS.map((k) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)), "found_via", "found_via_other", "goal", "created_at", "confirmed_at", "invited_at", "joined_at"];
  const lines = items.map((r) =>
    [r.email, r.name, r.status, r.position, r.referrals, r.referredBy?.email, r.referralCode, r.locale, r.newsletter, ...SOURCE_FIELDS.map((k) => r.source[k]), ...WAITLIST_CLIENT_FIELDS.map((k) => r.client?.[k]), r.foundVia, r.foundViaOther, r.goal, r.createdAt, r.confirmedAt, r.invitedAt, r.joinedAt].map(csvCell).join(","),
  );
  return { csv: `﻿${[header.join(","), ...lines].join("\r\n")}\r\n` };
}

/**
 * Invites confirmed entries (by id, or the first `topN` in line): each gets a single-use invite link bound to their
 * email and an invitation email. Entries in any other state are skipped.
 */
export async function inviteFromWaitlist(ctx: Ctx, input: { ids: string[] } | { topN: number }) {
  assertAdmin(ctx, "waitlist.write");
  const communityId = ctx.viewer.communityId;
  const chosen =
    "ids" in input
      ? await ctx.db.select().from(waitlistEntries).where(and(eq(waitlistEntries.communityId, communityId), inArray(waitlistEntries.id, [...new Set(input.ids)])))
      : await (async () => {
          const top = (await ctx.db.execute(sql`select id from (${positionsSql(communityId)}) p order by position limit ${input.topN}`)) as unknown as { id: string }[];
          return top.length ? ctx.db.select().from(waitlistEntries).where(inArray(waitlistEntries.id, top.map((t) => t.id))) : [];
        })();
  const eligible = chosen.filter((e) => e.status === "confirmed");
  const requested = "ids" in input ? new Set(input.ids).size : eligible.length;
  if (!eligible.length) return { invited: 0, skipped: requested };
  await ctx.db.transaction(async (tx) => {
    for (const entry of eligible) {
      const [link] = await tx
        .insert(inviteLinks)
        .values({ communityId, token: newInviteToken(), label: `Waitlist: ${entry.email}`.slice(0, 100), email: entry.email, maxUses: 1, createdById: ctx.viewer.id })
        .returning();
      const [updated] = await tx
        .update(waitlistEntries)
        .set({ status: "invited", invitedAt: new Date(), inviteId: link!.id })
        .where(and(eq(waitlistEntries.id, entry.id), eq(waitlistEntries.status, "confirmed")))
        .returning({ id: waitlistEntries.id });
      if (!updated) throw new DomainError("CONFLICT", "The waitlist changed while inviting; try again");
      await tx.insert(outboxEvents).values(emailEvent(communityId, entry.id, "invite"));
    }
    await audit(ctx, tx, "waitlist.invite", "community", communityId, { count: eligible.length, entryIds: eligible.map((e) => e.id) });
  });
  return { invited: eligible.length, skipped: requested - eligible.length };
}

/** Takes entries off the list (joined ones stay); an invitation they have not used stops working. */
export async function removeFromWaitlist(ctx: Ctx, input: { ids: string[] }) {
  assertAdmin(ctx, "waitlist.write");
  return ctx.db.transaction(async (tx) => {
    const removed = await tx
      .update(waitlistEntries)
      .set({ status: "removed" })
      .where(and(eq(waitlistEntries.communityId, ctx.viewer.communityId), inArray(waitlistEntries.id, [...new Set(input.ids)]), inArray(waitlistEntries.status, ["pending", "confirmed", "invited"])))
      .returning({ id: waitlistEntries.id, inviteId: waitlistEntries.inviteId });
    const invites = removed.map((r) => r.inviteId).filter((id): id is string => !!id);
    if (invites.length) await tx.update(inviteLinks).set({ revokedAt: new Date() }).where(and(inArray(inviteLinks.id, invites), eq(inviteLinks.useCount, 0), sql`${inviteLinks.revokedAt} is null`));
    if (removed.length) await audit(ctx, tx, "waitlist.remove", "community", ctx.viewer.communityId, { count: removed.length, entryIds: removed.map((r) => r.id) });
    return { removed: removed.length };
  });
}

export async function resendWaitlistConfirmation(ctx: Ctx, input: { id: string }) {
  assertAdmin(ctx, "waitlist.write");
  const [entry] = await ctx.db.select().from(waitlistEntries).where(and(eq(waitlistEntries.id, input.id), eq(waitlistEntries.communityId, ctx.viewer.communityId)));
  if (!entry) throw new DomainError("NOT_FOUND", "Waitlist entry not found", "WAITLIST_ENTRY_NOT_FOUND");
  if (entry.status !== "pending") throw new DomainError("BAD_REQUEST", "Only entries waiting for confirmation can get a new confirmation email", "WAITLIST_ENTRY_NOT_PENDING");
  await ctx.db.transaction(async (tx) => {
    await tx.update(waitlistEntries).set({ confirmationSentAt: new Date() }).where(eq(waitlistEntries.id, entry.id));
    await tx.insert(outboxEvents).values(emailEvent(entry.communityId, entry.id, "confirm"));
    await audit(ctx, tx, "waitlist.resendConfirmation", "waitlist_entry", entry.id);
  });
  return { ok: true as const };
}

/**
 * Switches the site between waitlist and open (the `site.launchMode` setting; instance admins). Opening with
 * `notifyRemaining` emails everyone confirmed or invited who has not joined that they can sign up now.
 */
export async function setLaunchMode(ctx: Ctx, input: { mode: LaunchMode; notifyRemaining?: boolean }) {
  await assertSettingsAdmin(ctx, "settings.write");
  await settingsStoreOf(ctx).set({ "site.launchMode": input.mode }, writerOf(ctx));
  let notified = 0;
  if (input.mode === "open" && input.notifyRemaining) {
    const waiting = await ctx.db
      .select({ id: waitlistEntries.id })
      .from(waitlistEntries)
      .where(and(eq(waitlistEntries.communityId, ctx.viewer.communityId), inArray(waitlistEntries.status, ["confirmed", "invited"])));
    await ctx.db.transaction(async (tx) => {
      for (let i = 0; i < waiting.length; i += 500) {
        await tx.insert(outboxEvents).values(waiting.slice(i, i + 500).map((w) => emailEvent(ctx.viewer.communityId, w.id, "launched")));
      }
      await audit(ctx, tx, "waitlist.launch", "community", ctx.viewer.communityId, { notified: waiting.length });
    });
    notified = waiting.length;
  }
  return { mode: input.mode, notified };
}

// --- Emails ----------------------------------------------------------------------------------------

/** Double opt-in: the email right after signing up. */
export function waitlistConfirmationEmail(language: Locale, input: { community: string; confirmUrl: string }) {
  return {
    subject: translate(language, /* i18n */ { id: "Confirm your spot on the {community} waitlist" }, input),
    text: [
      translate(language, /* i18n */ { id: "Thanks for joining the {community} waitlist. Confirm your email to get your place in line and your personal share link." }, input),
      "",
      actionLine(language, translate(language, /* i18n */ { id: "Confirm my spot", comment: "Email button" }), input.confirmUrl),
      "",
      translate(language, /* i18n */ { id: "If this wasn't you, ignore this email and you won't hear from us." }),
    ].join("\n"),
  };
}

/** The invitation: a link that lets this email sign up while the site is still in waitlist mode. */
export function waitlistInviteEmail(language: Locale, input: { community: string; inviteUrl: string }) {
  return {
    subject: translate(language, /* i18n */ { id: "Your invitation to {community} is here" }, input),
    text: [
      translate(language, /* i18n */ { id: "Good news: it's your turn. You can now join {community}." }, input),
      "",
      actionLine(language, translate(language, /* i18n */ { id: "Accept invitation", comment: "Email button" }), input.inviteUrl),
      "",
      translate(language, /* i18n */ { id: "Sign up with this email address. The invitation works once and only for you." }),
    ].join("\n"),
  };
}

/** "We've launched": the site is open, sent to those still waiting when admins open it. */
export function waitlistLaunchedEmail(language: Locale, input: { community: string; signupUrl: string }) {
  return {
    subject: translate(language, /* i18n */ { id: "{community} is open: join now" }, input),
    text: [
      translate(language, /* i18n */ { id: "Thanks for waiting. {community} is now open to everyone, and you can create your account right away." }, input),
      "",
      actionLine(language, translate(language, /* i18n */ { id: "Join now", comment: "Email button" }), input.signupUrl),
      "",
      translate(language, /* i18n */ { id: "You're getting this because you joined the waitlist." }),
    ].join("\n"),
  };
}

/**
 * Sends one waitlist email (an outbox `waitlist.email` event). The confirmation link's token is made here and only its
 * hash is stored, so a retry sends a fresh link and the previous one stops working.
 */
export async function sendWaitlistEmail(db: Db, deps: DeliveryDeps, input: { entryId: string; kind: "confirm" | "invite" | "launched" }) {
  const [entry] = await db.select().from(waitlistEntries).where(eq(waitlistEntries.id, input.entryId));
  if (!entry) return false;
  const wanted = { confirm: ["pending"], invite: ["invited"], launched: ["confirmed", "invited"] }[input.kind];
  if (!wanted.includes(entry.status)) return false;
  const [community] = await db.select({ name: communities.name }).from(communities).where(eq(communities.id, entry.communityId));
  const language: Locale = isLocale(entry.locale) ? entry.locale : "en";
  const name = community?.name ?? "";
  let content: { subject: string; text: string };
  if (input.kind === "confirm") {
    const token = randomBytes(24).toString("base64url");
    // A new link joins the earlier ones (they keep working: see entryByToken); the oldest beyond a few are dropped.
    await db.transaction(async (tx) => {
      await tx.insert(waitlistConfirmTokens).values({ entryId: entry.id, tokenHash: sha256(token) });
      await tx.update(waitlistEntries).set({ confirmationSentAt: new Date() }).where(eq(waitlistEntries.id, entry.id));
      await tx.execute(sql`
        delete from waitlist_confirm_tokens where entry_id = ${entry.id} and id not in (
          select id from waitlist_confirm_tokens where entry_id = ${entry.id} order by created_at desc, id desc limit ${CONFIRM_TOKENS_KEPT})`);
    });
    const confirmUrl = absoluteWebLink(deps.webUrl, `/api/public/waitlist/confirm/${token}`);
    if (!confirmUrl) throw new Error("WEB_URL is needed for waitlist confirmation links");
    content = waitlistConfirmationEmail(language, { community: name, confirmUrl });
  } else if (input.kind === "invite") {
    const [link] = entry.inviteId ? await db.select({ token: inviteLinks.token }).from(inviteLinks).where(eq(inviteLinks.id, entry.inviteId)) : [];
    const inviteUrl = link && absoluteWebLink(deps.webUrl, `/invite/${link.token}`);
    if (!inviteUrl) return false;
    content = waitlistInviteEmail(language, { community: name, inviteUrl });
  } else {
    const signupUrl = absoluteWebLink(deps.webUrl, "/login?mode=signUp");
    if (!signupUrl) return false;
    content = waitlistLaunchedEmail(language, { community: name, signupUrl });
  }
  const send = deps.sendEmail ?? ((m: EmailMessage) => logTransport.send({ ...m, from: "", html: "", headers: {} }));
  await send({ to: entry.email, language, communityId: entry.communityId, ...content });
  return true;
}

/** Outbox handlers: waitlist emails (confirmation, invitation, launch). */
export function waitlistEventHandlers(deps: DeliveryDeps = {}): EventHandlers {
  return {
    "waitlist.email": [
      async (e, { db }) => {
        const kind = e.payload.kind;
        if (kind === "confirm" || kind === "invite" || kind === "launched") await sendWaitlistEmail(db, deps, { entryId: e.subjectId, kind });
      },
    ],
  };
}
