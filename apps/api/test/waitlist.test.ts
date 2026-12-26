import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { CLIENT_IP_HEADER, createAuth } from "@terminus/auth";
import { DEFAULT_BRAND } from "@terminus/config/brand";
import { WAITLIST_REFERRAL_BOOST } from "@terminus/contract/waitlist";
import { drainOutboxUntilEmpty, pruneWaitlistAttempts, WAITLIST_SIGNUP_LIMIT, waitlistEventHandlers } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { redactPath } from "../src/observability";
import { seed } from "../src/seed";

/**
 * The site waitlist: the public sign-up (JSON and the no-JavaScript form), honeypot, rate limit and idempotency, double
 * opt-in, place in line with referrals, admin invitations bound to the email, sign-ups gated while in waitlist mode, and
 * opening the site.
 */

setDefaultTimeout(60_000);
const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const origin = "http://localhost:5173";
const dist = mkdtempSync(path.join(tmpdir(), "terminus-waitlist-web-"));
const slug = `waitlist-${Date.now()}`;
const brand = { ...DEFAULT_BRAND, name: "Acme", webUrl: "https://acme.test", defaultLocale: "en" as const };
const emails: { to: string; subject: string; text: string; language?: string }[] = [];
const handlers = waitlistEventHandlers({ sendEmail: (m) => void emails.push(m), webUrl: "https://acme.test" });

let app: ReturnType<typeof createApp>;
let auth: ReturnType<typeof createAuth>;
let s: Awaited<ReturnType<typeof seed>>;
let n = 0;
let ip = 0;

const address = (name: string) => `${name}-${Date.now()}-${n++}@example.com`;
// Client addresses unique to this run: the rate limit's attempts outlive a run by its window.
const run = Date.now().toString(16);
const nextIp = () => `2001:db8:${run.slice(-4)}:${run.slice(-8, -4)}::${(++ip).toString(16)}`;
const cookieOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
const raw = (p: string, init: RequestInit = {}) => app.fetch(new Request(`http://test${p}`, init));
async function call(key: string, method: string, p: string, body?: unknown) {
  const res = await raw(`/api/v1${p}`, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as any };
}
const join = (body: Record<string, unknown>, clientIp = nextIp()) =>
  raw("/api/public/waitlist", { method: "POST", headers: { "content-type": "application/json", [CLIENT_IP_HEADER]: clientIp }, body: JSON.stringify(body) });
const signUp = (email: string, cookie?: string) =>
  raw("/api/auth/sign-up/email", { method: "POST", headers: { "content-type": "application/json", origin, ...(cookie ? { cookie } : {}) }, body: JSON.stringify({ email, password: "password123", name: "Newcomer" }) });

/** Delivers queued waitlist emails (and anything else waiting in the outbox). */
async function deliver() {
  await drainOutboxUntilEmpty(db, handlers);
}
const lastEmailTo = (to: string) => emails.filter((m) => m.to === to).at(-1);
const tokenIn = (text: string, pattern: RegExp) => pattern.exec(text)?.[1];
const confirmToken = (to: string) => tokenIn(lastEmailTo(to)?.text ?? "", /\/api\/public\/waitlist\/confirm\/([A-Za-z0-9_-]+)/);
const entryOf = async (email: string) => (await db.select().from(schema.waitlistEntries).where(and(eq(schema.waitlistEntries.communityId, s.communityId), eq(schema.waitlistEntries.email, email))))[0];

/** Signs up and confirms; returns the entry. */
async function confirmed(email: string, extra: Record<string, unknown> = {}) {
  expect((await join({ email, ...extra })).status).toBe(202);
  await deliver();
  const token = confirmToken(email)!;
  expect(token).toBeDefined();
  const res = await raw(`/api/public/waitlist/confirm/${token}`, { method: "POST" });
  expect(res.status).toBe(303);
  return { entry: (await entryOf(email))!, token };
}
const setMode = (mode: "open" | "waitlist", notifyRemaining?: boolean) => call(s.keys.admin, "POST", "/waitlist/launch-mode", { mode, notifyRemaining });

beforeAll(async () => {
  writeFileSync(path.join(dist, "index.html"), "<!doctype html><html><head><title>App</title><!-- brand --></head><body><div id=root></div></body></html>");
  s = await seed(db, slug);
  auth = createAuth({ db, baseURL: "http://test", secret: "test-secret-test-secret-test-secret", trustedOrigins: [origin], communitySlug: slug, sendEmail: (m) => void emails.push(m) });
  app = createApp(db, [], { auth, corsOrigins: [origin], webDist: dist, communitySlug: slug, brand, webUrl: "https://acme.test" });
});

afterAll(async () => {
  // The launch mode is an instance setting: leave it as the other test files expect it.
  await setMode("open");
  rmSync(dist, { recursive: true, force: true });
  await db.$client.end();
});

test("while sign-ups are open there is no waitlist: the form sends people to sign up and emails nobody", async () => {
  expect(await (await raw("/api/public/site")).json()).toEqual({ launchMode: "open", newsletterSignup: false, turnstileSiteKey: null });
  const walkIn = address("walk-in-open");
  const closed = await join({ email: walkIn });
  expect(closed.status).toBe(404);
  expect(await closed.json()).toMatchObject({ code: "NOT_FOUND", data: { reason: "WAITLIST_CLOSED" } });
  const form = await raw("/api/public/waitlist", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", [CLIENT_IP_HEADER]: nextIp() }, body: new URLSearchParams({ email: walkIn, locale: "fr" }) });
  expect(form.status).toBe(303);
  expect(form.headers.get("location")).toBe("/login?mode=signUp&lang=fr");
  expect(await entryOf(walkIn)).toBeUndefined();
  await deliver();
  expect(emails.filter((m) => m.to === walkIn)).toHaveLength(0);

  // From here on the site is in waitlist mode.
  expect((await setMode("waitlist")).json).toEqual({ mode: "waitlist", notified: 0 });
});

test("joining: validation, the honeypot, idempotent repeats, and the no-JavaScript form", async () => {
  expect(await (await raw("/api/public/site")).json()).toEqual({ launchMode: "waitlist", newsletterSignup: false, turnstileSiteKey: null });

  // Not an object: a 400, not a crash.
  for (const body of ["null", "[]", "\"x\"", "{bad json"]) {
    const res = await raw("/api/public/waitlist", { method: "POST", headers: { "content-type": "application/json", [CLIENT_IP_HEADER]: nextIp() }, body });
    expect([body, res.status]).toEqual([body, 400]);
  }

  const bad = await join({ email: "not-an-email" });
  expect(bad.status).toBe(400);
  expect(await bad.json()).toMatchObject({ reason: "invalid_email" });

  // A filled honeypot gets the same answer, and nothing is stored or sent.
  const bot = address("bot");
  expect((await join({ email: bot, website: "https://spam.example" })).status).toBe(202);
  expect(await entryOf(bot)).toBeUndefined();

  const ann = address("Ann");
  expect((await join({ email: `  ${ann.toUpperCase()} `, name: "Ann", locale: "fr" })).status).toBe(202);
  expect((await join({ email: ann })).status).toBe(202);
  const entry = (await entryOf(ann.toLowerCase()))!;
  expect(entry).toMatchObject({ status: "pending", name: "Ann", locale: "fr" });
  await deliver();
  // One confirmation email for the burst, in the sign-up language.
  expect(emails.filter((m) => m.to === ann.toLowerCase())).toHaveLength(1);
  expect(lastEmailTo(ann.toLowerCase())!.language).toBe("fr");

  // The plain HTML form answers with a redirect back to the page, keeping the language and the referral.
  const form = await raw("/api/public/waitlist", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", [CLIENT_IP_HEADER]: nextIp() },
    body: new URLSearchParams({ email: address("form"), locale: "es", ref: entry.referralCode, utm_source: "newsletter" }),
  });
  expect(form.status).toBe(303);
  expect(form.headers.get("location")).toMatch(/^\/api\/public\/waitlist\/welcome\/[A-Za-z0-9_-]+$/);
  const invalidForm = await raw("/api/public/waitlist", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", [CLIENT_IP_HEADER]: nextIp() }, body: "email=nope" });
  expect(invalidForm.headers.get("location")).toBe("/?waitlist=invalid_email&lang=en");
  const fromForm = (await db.select().from(schema.waitlistEntries).where(eq(schema.waitlistEntries.referredById, entry.id)))[0]!;
  expect(fromForm).toMatchObject({ locale: "es", source: { utm_source: "newsletter" } });
});

test("a form post that fills the landing page's hidden name field is a bot: same answer, nothing stored or sent", async () => {
  const bot = address("trapped");
  const post = (body: Record<string, string>) =>
    raw("/api/public/waitlist", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", [CLIENT_IP_HEADER]: nextIp() }, body: new URLSearchParams(body) });
  const res = await post({ email: bot, name: "Myrna Pagac", newsletter: "1", locale: "en" });
  expect(res.status).toBe(303);
  expect(res.headers.get("location")).toMatch(/^\/api\/public\/waitlist\/welcome\/[A-Za-z0-9_-]+$/);
  expect(await entryOf(bot)).toBeUndefined();
  await deliver();
  expect(lastEmailTo(bot)).toBeUndefined();

  // A browser posts the field too, empty.
  const person = address("untrapped");
  await post({ email: person, name: "", website: "" });
  expect(await entryOf(person)).toMatchObject({ status: "pending", name: null });
});

test("admins see the browser a person signed up with, and the time zone the welcome page reports once", async () => {
  const email = address("browser");
  const clientIp = nextIp();
  const res = await raw("/api/public/waitlist", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", [CLIENT_IP_HEADER]: clientIp, "cf-ipcountry": "CA", "cf-ipcity": Buffer.from("Montréal").toString("latin1"), "cf-region": "Quebec", "cf-region-code": "QC", "cf-timezone": "America/Toronto", "cf-ray": "8f-YYZ", referer: "https://acme.test/?utm_source=x", "user-agent": "Mozilla/5.0 (Test)", "accept-language": "zh-CN,zh;q=0.9" },
    body: new URLSearchParams({ email }),
  });
  const welcome = res.headers.get("location")!;
  const report = (timezone: string) => raw(welcome, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ step: "timezone", timezone }) });
  const seen = async () => (await call(s.keys.admin, "GET", `/waitlist?q=${encodeURIComponent(email)}`)).json.items[0].client;
  const headers = { ip: clientIp, country: "CA", city: "Montréal", region: "Quebec", regionCode: "QC", ipTimezone: "America/Toronto", cfRay: "8f-YYZ", referer: "https://acme.test/?utm_source=x", userAgent: "Mozilla/5.0 (Test)", acceptLanguage: "zh-CN,zh;q=0.9" };
  expect(await seen()).toEqual(headers);
  expect((await report("Not/AZone")).status).toBe(204);
  expect(await seen()).toEqual(headers);
  expect((await report("America/Edmonton")).status).toBe(204);
  await report("Asia/Tokyo");
  expect(await seen()).toEqual({ ...headers, timezone: "America/Edmonton" });

  // The apps report it with the sign-up.
  const spa = address("spa");
  await join({ email: spa, timezone: "Europe/Paris" });
  expect((await entryOf(spa))!.client).toMatchObject({ timezone: "Europe/Paris" });

  const csv = (await call(s.keys.admin, "GET", "/waitlist/export")).json.csv as string;
  expect(csv.split("\r\n")[0]).toContain("ip,country,region,region_code,city,postal_code,continent,latitude,longitude,metro_code,ip_timezone,timezone,user_agent,accept_language,referer,cf_ray");
  expect(csv).toContain("America/Edmonton");
});

test("with Turnstile on, forms that send email need a human: the landing form through a page in between", async () => {
  const guarded = createApp(db, [], { auth, corsOrigins: [origin], communitySlug: slug, brand, webUrl: "https://acme.test", turnstile: { siteKey: "site-key", verify: async (token) => token === "human" } });
  const post = (p: string, body: Record<string, string>, headers: Record<string, string> = {}) =>
    guarded.fetch(new Request(`http://test${p}`, { method: "POST", headers: { "content-type": "application/json", origin, [CLIENT_IP_HEADER]: nextIp(), ...headers }, body: JSON.stringify(body) }));
  const form = (body: Record<string, string>, headers: Record<string, string> = {}) =>
    guarded.fetch(new Request("http://test/api/public/waitlist", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", [CLIENT_IP_HEADER]: nextIp(), ...headers }, body: new URLSearchParams(body) }));
  expect(await (await guarded.fetch(new Request("http://test/api/public/site"))).json()).toMatchObject({ turnstileSiteKey: "site-key" });

  const email = address("human");
  const challenge = await form({ email, name: "", utm_source: '"><b>' }, { referer: "https://acme.test/?lang=en" });
  expect(challenge.status).toBe(200);
  const html = await challenge.text();
  expect(html).toContain('data-sitekey="site-key"');
  expect(html).toContain(`name="email" value="${email}"`);
  expect(html).not.toContain("<b>");
  // The page in between sends no Referer, so it carries the landing page's.
  expect(html).toContain('name="referer" value="https://acme.test/?lang=en"');
  expect(await (await form({ email, "cf-turnstile-response": "robot" })).text()).not.toContain("data-sitekey");
  expect(await entryOf(email)).toBeUndefined();
  expect((await form({ email, "cf-turnstile-response": "human" })).status).toBe(303);
  expect(await entryOf(email)).toMatchObject({ status: "pending" });

  const human = { "x-captcha-response": "human" };
  const viaApp = address("human-app");
  expect(await (await post("/api/public/waitlist", { email: viaApp })).json()).toMatchObject({ reason: "captcha_failed" });
  expect((await post("/api/public/waitlist", { email: viaApp }, human)).status).toBe(202);

  const codeTo = address("code");
  const code = { email: codeTo, type: "sign-in" };
  for (const p of ["/api/auth/email-otp/send-verification-otp", "/api/auth//email-otp/send-verification-otp/", "/api/auth/sign-in/magic-link", "/api/auth/sign-in/email", "/api/auth/sign-up/email", "/api/public/newsletter/subscribe", "/api/public/events/x/rsvp"])
    expect([p, await (await post(p, code)).json()]).toEqual([p, expect.objectContaining({ code: "CAPTCHA_FAILED" })]);
  expect(lastEmailTo(codeTo)).toBeUndefined();
  expect((await post("/api/auth/email-otp/send-verification-otp", code, human)).status).toBe(200);
  expect(lastEmailTo(codeTo)).toBeDefined();
  // Typing the code back is not guarded: the code is the proof.
  expect(await (await post("/api/auth/sign-in/email-otp", { email: codeTo, otp: "000000" })).json()).toMatchObject({ code: "INVALID_OTP" });
});

test("sign-ups are rate-limited per client address", async () => {
  const client = nextIp();
  for (let i = 0; i < WAITLIST_SIGNUP_LIMIT.max; i++) expect((await join({ email: address("burst") }, client)).status).toBe(202);
  const limited = await join({ email: address("burst") }, client);
  expect(limited.status).toBe(429);
  expect(await limited.json()).toMatchObject({ reason: "rate_limited" });
  // Someone else is not affected.
  expect((await join({ email: address("other") })).status).toBe(202);

  // Without a client address (an embedding that does not set it) the limit is per email, not one bucket for everybody.
  const noIp = (email: string) => raw("/api/public/waitlist", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) });
  const same = address("no-ip");
  for (let i = 0; i < WAITLIST_SIGNUP_LIMIT.max; i++) expect((await noIp(same)).status).toBe(202);
  expect((await noIp(same)).status).toBe(429);
  expect((await noIp(address("no-ip-other"))).status).toBe(202);
});

test("re-sending the form cannot break the link in someone's inbox, and sends at most a few emails a day", async () => {
  const pat = address("pat");
  expect((await join({ email: pat })).status).toBe(202);
  await deliver();
  const first = confirmToken(pat)!;
  // Pretend the last email went out long ago, so the form may send another; the first link keeps working.
  const age = async () => db.update(schema.waitlistEntries).set({ confirmationSentAt: new Date(Date.now() - 3_600_000) }).where(eq(schema.waitlistEntries.email, pat));
  await age();
  expect((await join({ email: pat })).status).toBe(202);
  await deliver();
  const second = confirmToken(pat)!;
  expect(second).not.toBe(first);
  expect((await raw(`/api/public/waitlist/confirm/${first}`)).status).toBe(200);
  // The daily cap: three confirmation emails from the form, then none however long one waits between tries.
  await age();
  await join({ email: pat });
  await deliver();
  await age();
  await join({ email: pat });
  await deliver();
  expect(emails.filter((m) => m.to === pat)).toHaveLength(3);
  // Past the newest three, the oldest link no longer confirms (the newest does).
  await db.update(schema.waitlistEntries).set({ confirmationSentAt: null }).where(eq(schema.waitlistEntries.email, pat));
  const entry = (await entryOf(pat))!;
  expect((await call(s.keys.admin, "POST", `/waitlist/${entry.id}/resend`)).status).toBe(200);
  await deliver();
  expect(emails.filter((m) => m.to === pat)).toHaveLength(4);
  expect((await raw(`/api/public/waitlist/confirm/${first}`)).status).toBe(404);
  expect((await raw(`/api/public/waitlist/confirm/${first}`, { method: "POST" })).status).toBe(404);
  expect((await entryOf(pat))!.status).toBe("pending");
  expect((await raw(`/api/public/waitlist/confirm/${second}`, { method: "POST" })).status).toBe(303);
  expect((await entryOf(pat))!.status).toBe("confirmed");
  // Once confirmed, any of the person's links opens their status page.
  expect((await raw(`/api/public/waitlist/confirm/${first}`)).status).toBe(200);
});

test("double opt-in: the link shows a confirm button (GET changes nothing), confirming shows the place in line", async () => {
  const bob = address("bob");
  expect((await join({ email: bob })).status).toBe(202);
  await deliver();
  const mail = lastEmailTo(bob)!;
  expect(mail.subject).toBe("Confirm your spot on the Demo Community waitlist");
  const token = confirmToken(bob)!;

  const page = await raw(`/api/public/waitlist/confirm/${token}`);
  expect(page.status).toBe(200);
  expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
  const html = await page.text();
  expect(html).toContain(`<form method="post" action="/api/public/waitlist/confirm/${token}">`);
  expect((await entryOf(bob))!.status).toBe("pending");

  const done = await raw(`/api/public/waitlist/confirm/${token}`, { method: "POST" });
  expect(done.status).toBe(303);
  expect(done.headers.get("location")).toBe(`/api/public/waitlist/confirm/${token}`);
  const entry = (await entryOf(bob))!;
  expect(entry.status).toBe("confirmed");
  expect(entry.confirmedAt).not.toBeNull();
  const status = await (await raw(`/api/public/waitlist/confirm/${token}`)).text();
  expect(status).toMatch(/#\d+ of \d+/);
  expect(status).toContain(`https://acme.test/?ref=${entry.referralCode}`);

  // Confirming twice is harmless; a made-up token is a 404 page.
  expect((await raw(`/api/public/waitlist/confirm/${token}`, { method: "POST" })).status).toBe(303);
  expect((await raw("/api/public/waitlist/confirm/aaaaaaaaaaaaaaaaaaaaaaaa")).status).toBe(404);
  // Joining again once confirmed sends nothing.
  const before = emails.length;
  await join({ email: bob });
  await deliver();
  expect(emails.length).toBe(before);
});

test(`place in line: signup order, each confirmed referral moves a person up ${WAITLIST_REFERRAL_BOOST} places`, async () => {
  // A fresh community keeps this line to itself.
  const other = await seed(db, `waitlist-line-${Date.now()}`);
  const lineApp = createApp(db, [], { communitySlug: slug, brand });
  const listFor = async () => {
    const res = await lineApp.fetch(new Request("http://test/api/v1/waitlist?order=position&status=confirmed", { headers: { authorization: `Bearer ${other.keys.admin}` } }));
    return ((await res.json()) as any).items as { email: string; position: number; referrals: number }[];
  };
  const add = async (email: string, createdAt: Date, referredById: string | null = null, confirmedAt: Date | null = createdAt) => {
    const [row] = await db
      .insert(schema.waitlistEntries)
      .values({ communityId: other.communityId, email, locale: "en", referralCode: `r${n++}${Date.now().toString(36)}`.slice(0, 16), status: confirmedAt ? "confirmed" : "pending", confirmedAt, createdAt, referredById })
      .returning();
    return row!;
  };
  const t0 = Date.now() - 3_600_000;
  const at = (i: number) => new Date(t0 + i * 1000);
  const people: Awaited<ReturnType<typeof add>>[] = [];
  for (let i = 0; i < 8; i++) people.push(await add(`p${i}-${n++}@example.com`, at(i)));
  // p6 brings one confirmed friend (up 5 places), and one who never confirmed (no effect).
  const friend = await add(`friend-${n++}@example.com`, at(10), people[6]!.id);
  await add(`unconfirmed-${n++}@example.com`, at(11), people[6]!.id, null);

  const line = await listFor();
  const order = line.map((e) => e.email);
  // p6's rank 7 − 5 = 2 sorts after p0 (1) and ties with p1 (2), who signed up first.
  expect(order).toEqual([people[0]!.email, people[1]!.email, people[6]!.email, people[2]!.email, people[3]!.email, people[4]!.email, people[5]!.email, people[7]!.email, friend.email]);
  expect(line.map((e) => e.position)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  expect(line.find((e) => e.email === people[6]!.email)!.referrals).toBe(1);

  // Two more referrals take p7 (rank 8 − 15) to the front.
  await add(`f2-${n++}@example.com`, at(12), people[7]!.id);
  await add(`f3-${n++}@example.com`, at(13), people[7]!.id);
  await add(`f4-${n++}@example.com`, at(14), people[7]!.id);
  expect((await listFor())[0]!.email).toBe(people[7]!.email);
});

test("admins: stats, list, CSV, invite top N, remove, resend; members are refused", async () => {
  for (const [method, p, body] of [
    ["GET", "/waitlist/stats"],
    ["GET", "/waitlist"],
    ["GET", "/waitlist/export"],
    ["POST", "/waitlist/invite", { topN: 1 }],
    ["POST", "/waitlist/remove", { ids: [crypto.randomUUID()] }],
    ["POST", "/waitlist/launch-mode", { mode: "waitlist" }],
  ] as const) {
    expect([p, (await call(s.keys.member, method, p, body)).status]).toEqual([p, 403]);
  }

  const carol = address("carol");
  await confirmed(carol);
  const stats = (await call(s.keys.admin, "GET", "/waitlist/stats")).json;
  expect(stats.launchMode).toBe("waitlist");
  expect(stats.total).toBeGreaterThanOrEqual(stats.pending + stats.confirmed);
  expect(stats.confirmed).toBeGreaterThan(0);

  const search = (await call(s.keys.admin, "GET", `/waitlist?q=${encodeURIComponent(carol)}`)).json;
  expect(search.total).toBe(1);
  expect(search.items[0]).toMatchObject({ email: carol, status: "confirmed" });
  expect(search.items[0].position).toBeGreaterThan(0);

  const csv = (await call(s.keys.admin, "GET", "/waitlist/export?status=confirmed")).json.csv as string;
  expect(csv.charCodeAt(0)).toBe(0xfeff);
  expect(csv).toContain(carol);

  // Resend: only for pending entries; the earlier link keeps working.
  const dan = address("dan");
  await join({ email: dan });
  await deliver();
  const firstToken = confirmToken(dan);
  const danEntry = (await entryOf(dan))!;
  expect((await call(s.keys.admin, "POST", `/waitlist/${danEntry.id}/resend`)).status).toBe(200);
  await deliver();
  expect(confirmToken(dan)).not.toBe(firstToken);
  expect((await raw(`/api/public/waitlist/confirm/${firstToken}`)).status).toBe(200);
  expect((await call(s.keys.admin, "POST", `/waitlist/${search.items[0].id}/resend`)).status).toBe(400);

  // Inviting skips anyone not confirmed.
  const invited = (await call(s.keys.admin, "POST", "/waitlist/invite", { ids: [search.items[0].id, danEntry.id] })).json;
  expect(invited).toEqual({ invited: 1, skipped: 1 });
  await deliver();
  expect(lastEmailTo(carol)!.text).toMatch(/https:\/\/acme\.test\/invite\/[A-Za-z0-9_-]+/);
  expect((await entryOf(carol))!.status).toBe("invited");

  // Removing revokes the unused invitation.
  const removed = (await call(s.keys.admin, "POST", "/waitlist/remove", { ids: [search.items[0].id] })).json;
  expect(removed).toEqual({ removed: 1 });
  const link = (await db.select().from(schema.inviteLinks).where(eq(schema.inviteLinks.id, (await entryOf(carol))!.inviteId!)))[0]!;
  expect(link.revokedAt).not.toBeNull();
});

test("waitlist mode: only invited emails sign up; the invitation is bound to its email; members still sign in", async () => {
  expect((await setMode("waitlist")).json).toEqual({ mode: "waitlist", notified: 0 });
  expect(((await (await raw("/api/public/site")).json()) as { launchMode: string }).launchMode).toBe("waitlist");

  const stranger = await signUp(address("stranger"));
  expect(stranger.status).toBe(403);
  expect(await stranger.json()).toMatchObject({ code: "WAITLIST_ONLY" });

  // Existing members are never blocked.
  const signIn = await raw("/api/auth/sign-in/email", { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(s.logins.member) });
  expect(signIn.status).toBe(200);

  const erin = address("erin");
  const { entry } = await confirmed(erin);
  await call(s.keys.admin, "POST", "/waitlist/invite", { ids: [entry.id] });
  await deliver();
  const inviteToken = tokenIn(lastEmailTo(erin)!.text, /\/invite\/([A-Za-z0-9_-]+)/)!;

  // Someone else holding Erin's link (its cookie) cannot use it.
  const thief = address("thief");
  expect((await signUp(thief, `terminus_invite=${inviteToken}`)).status).toBe(403);
  const thiefInvite = await raw(`/api/public/invites/${inviteToken}`);
  expect(thiefInvite.status).toBe(200);

  // Without the link, a password sign-up proves nothing about the address: someone who only knows it is refused.
  expect((await signUp(erin)).status).toBe(403);
  // Erin signs up with the link from her email, and her entry is marked joined.
  const erinSignUp = await signUp(erin, `terminus_invite=${inviteToken}`);
  expect(erinSignUp.status).toBe(200);
  const joined = (await entryOf(erin))!;
  expect(joined.status).toBe("joined");
  expect(joined.userId).not.toBeNull();
  expect(joined.joinedAt).not.toBeNull();
  // Accepting the invite as someone else is refused.
  const other = await raw("/api/v1/invites/accept", {
    method: "POST",
    headers: { "content-type": "application/json", origin, cookie: cookieOf(signIn) },
    body: JSON.stringify({ token: inviteToken }),
  });
  expect(other.status).toBe(403);
  expect(await other.json()).toMatchObject({ data: { reason: "INVITE_LINK_OTHER_EMAIL" } });
  const accepted = await raw("/api/v1/invites/accept", {
    method: "POST",
    headers: { "content-type": "application/json", origin, cookie: cookieOf(erinSignUp) },
    body: JSON.stringify({ token: inviteToken }),
  });
  expect(accepted.status).toBe(200);

  // An invited person who signs in with a code sent to their email (a verified address) needs no link.
  const gina = address("gina");
  const ginaEntry = (await confirmed(gina)).entry;
  await call(s.keys.admin, "POST", "/waitlist/invite", { ids: [ginaEntry.id] });
  await deliver();
  const otpHeaders = { "content-type": "application/json", origin };
  expect((await raw("/api/auth/email-otp/send-verification-otp", { method: "POST", headers: otpHeaders, body: JSON.stringify({ email: gina, type: "sign-in" }) })).status).toBe(200);
  const otp = /\b(\d{6})\b/.exec(lastEmailTo(gina)!.text)![1];
  expect((await raw("/api/auth/sign-in/email-otp", { method: "POST", headers: otpHeaders, body: JSON.stringify({ email: gina, otp }) })).status).toBe(200);
  expect((await entryOf(gina))!.status).toBe("joined");
});

test("the landing page's {{waitlist_form}} is a plain form in waitlist mode and shows the result after the redirect", async () => {
  expect((await setMode("waitlist")).status).toBe(200);
  const saved = await call(s.keys.admin, "POST", "/landing/en/draft", { html: "<main>{{waitlist_form}}</main>" });
  await call(s.keys.admin, "POST", "/landing/en/publish", { versionId: saved.json.versionId });

  const html = await (await raw("/?ref=abcd1234&utm_campaign=spring")).text();
  expect(html).toContain('<form class="tm-waitlist-form" method="post" action="/api/public/waitlist"');
  expect(html).toContain('name="website"');
  expect(html).toContain('name="ref" value="abcd1234"');
  expect(html).toContain('name="utm_campaign" value="spring"');
  expect(html).not.toContain('name="newsletter"');
  expect(await (await raw("/?waitlist=sent")).text()).toContain("tm-waitlist-status");
  expect(await (await raw("/?waitlist=invalid_email")).text()).toContain("tm-waitlist-error");
  await call(s.keys.admin, "POST", "/landing/en/unpublish", {});
});

test("opening the site lets everyone sign up and tells the people still waiting", async () => {
  expect((await setMode("waitlist")).status).toBe(200);
  const frank = address("frank");
  await confirmed(frank);
  const waiting = (await db.select().from(schema.waitlistEntries).where(eq(schema.waitlistEntries.communityId, s.communityId))).filter((e) => e.status === "confirmed" || e.status === "invited").length;

  // Someone still pending when the site opens.
  const hal = address("hal");
  expect((await join({ email: hal })).status).toBe(202);
  await deliver();
  const halToken = confirmToken(hal)!;
  const frankToken = confirmToken(frank)!;

  const opened = (await setMode("open", true)).json;
  expect(opened).toEqual({ mode: "open", notified: waiting });
  await deliver();
  expect(lastEmailTo(frank)!.text).toContain("https://acme.test/login?mode=signUp");
  expect((await signUp(address("walk-in"))).status).toBe(200);
  // Confirmed people opening their link are sent to sign up; a pending person can still confirm (their newsletter
  // choice counts then), and is sent to sign up too.
  expect(await (await raw(`/api/public/waitlist/confirm/${frankToken}`)).text()).toContain("Sign-ups are open");
  expect((await raw(`/api/public/waitlist/confirm/${halToken}`, { method: "POST" })).status).toBe(303);
  expect((await entryOf(hal))!.status).toBe("confirmed");
  expect(await (await raw(`/api/public/waitlist/confirm/${halToken}`)).text()).toContain('href="/login?mode=signUp"');
});

const surveyHash = (token: string) => createHash("sha256").update(token).digest("hex");
const welcomeToken = (next: string) => {
  const token = /\/api\/public\/waitlist\/welcome\/([A-Za-z0-9_-]+)$/.exec(next)?.[1];
  if (!token) throw new Error(`not a welcome path: ${next}`);
  return token;
};

test("onboarding: the same welcome page for every accepted post, then the two questions", async () => {
  expect((await setMode("waitlist")).status).toBe(200);
  const shape = async (res: Response) => {
    expect(res.status).toBe(202);
    const json = (await res.json()) as { ok?: boolean; next?: string };
    expect(Object.keys(json).sort()).toEqual(["next", "ok"]);
    expect(json.ok).toBe(true);
    expect(json.next).toMatch(/^\/api\/public\/waitlist\/welcome\/[A-Za-z0-9_-]+$/);
    return json.next!;
  };

  const fresh = address("survey-new");
  const freshNext = await shape(await join({ email: fresh, locale: "en" }));
  const confirmedOne = await confirmed(address("survey-confirmed"));
  const confirmedNext = await shape(await join({ email: confirmedOne.entry.email, locale: "en" }));
  const joinedEmail = address("survey-joined");
  const joinedEntry = (await confirmed(joinedEmail)).entry;
  await db.update(schema.waitlistEntries).set({ status: "joined", joinedAt: new Date() }).where(eq(schema.waitlistEntries.id, joinedEntry.id));
  const joinedNext = await shape(await join({ email: joinedEmail }));
  const quiet = address("survey-suppressed");
  await db.insert(schema.emailSuppressions).values({ email: quiet, reason: "bounce", provider: "ses" });
  const suppressedNext = await shape(await join({ email: quiet }));
  const bot = address("survey-bot");
  const honeypotNext = await shape(await join({ email: bot, website: "https://spam.example" }));
  expect(new Set([freshNext, confirmedNext, joinedNext, suppressedNext, honeypotNext]).size).toBe(5);
  expect(await entryOf(bot)).toBeUndefined();
  expect(await entryOf(quiet)).toBeUndefined();

  const honeypotGone = await raw(honeypotNext);
  expect(honeypotGone.status).toBe(303);
  expect(honeypotGone.headers.get("location")).toBe("/?waitlist=sent");
  expect(await db.select().from(schema.waitlistSurveys).where(eq(schema.waitlistSurveys.tokenHash, surveyHash(welcomeToken(honeypotNext))))).toHaveLength(0);

  const token = welcomeToken(freshNext);
  const page = await raw(freshNext);
  expect(page.status).toBe(200);
  expect(page.headers.get("cache-control")).toBe("no-store");
  expect(page.headers.get("referrer-policy")).toBe("no-referrer");
  expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
  const html = await page.text();
  expect(html).toContain('name="robots" content="noindex, nofollow"');
  // One script, the time zone report, and the policy allows no other.
  const scripts = [...html.matchAll(/<script>(.*?)<\/script>/gs)].map((m) => m[1]!);
  expect(scripts).toHaveLength(1);
  expect(page.headers.get("content-security-policy")).toContain(`script-src 'sha256-${createHash("sha256").update(scripts[0]!).digest("base64")}'`);
  expect(html).not.toContain(fresh);
  expect(html).toContain("How did you hear about us?");
  expect(html).toContain("One more step: confirm your email");
  expect(html).toContain("If this address needs confirming, we sent you a link. Check your inbox.");
  expect(html.indexOf('value="youtube"')).toBeLessThan(html.indexOf('value="xiaohongshu"'));
  expect(html).toContain('href="/api/public/waitlist/welcome/');
  expect(html).toContain(">Skip<");
  const zhNext = await shape(await join({ email: address("survey-zh"), locale: "zh-CN" }));
  const zhHtml = await (await raw(zhNext)).text();
  expect(zhHtml.indexOf('value="xiaohongshu"')).toBeLessThan(zhHtml.indexOf('value="youtube"'));

  const unknown = await raw(freshNext, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ step: "source", foundVia: "carrier-pigeon" }) });
  expect(unknown.status).toBe(400);
  expect(await unknown.text()).toContain("Choose one, or skip");
  const missingOther = await raw(freshNext, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ step: "source", foundVia: "other", foundViaOther: "  " }),
  });
  expect(missingOther.status).toBe(400);
  const missingHtml = await missingOther.text();
  expect(missingHtml).toContain('role="alert"');
  expect(missingHtml).toContain("Please tell us where you heard about us.");
  expect(missingHtml).toContain('value="other" checked');

  const noted = await raw(freshNext, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ step: "source", foundVia: "other", foundViaOther: "a podcast" }),
  });
  expect(noted.status).toBe(303);
  const cleared = await raw(freshNext, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ step: "source", foundVia: "youtube" }) });
  expect(cleared.status).toBe(303);
  expect(cleared.headers.get("location")).toBe(`${freshNext}?step=goal`);
  const goal = `=<b>alert(1)</b>`;
  const savedGoal = await raw(freshNext, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ step: "goal", goal }) });
  expect(savedGoal.status).toBe(303);
  expect(savedGoal.headers.get("location")).toBe(`${freshNext}?step=done`);
  const back = await (await raw(freshNext)).text();
  expect(back).toContain('value="youtube" checked');
  expect(back).not.toContain("a podcast");
  const goalPage = await (await raw(`${freshNext}?step=goal`)).text();
  expect(goalPage).toContain("&lt;b&gt;alert(1)&lt;/b&gt;");
  expect(goalPage).not.toContain("<b>alert");
  const done = await (await raw(`${freshNext}?step=done`)).text();
  expect(done).toContain("Thanks");
  expect(done).toContain('href="/"');
  expect(done).not.toContain(fresh);
  expect(await (await raw(`${freshNext}?step=nope`)).text()).toContain("How did you hear about us?");

  const listed = (await call(s.keys.admin, "GET", `/waitlist?q=${encodeURIComponent(fresh)}`)).json;
  expect(listed.items[0]).toMatchObject({ foundVia: "youtube", foundViaOther: null, goal });
  const csv = (await call(s.keys.admin, "GET", "/waitlist/export")).json.csv as string;
  expect(csv.split("\r\n")[0]).toContain("found_via,found_via_other,goal");
  expect(csv).toContain(`'=${goal.slice(1)}`);

  const skippedEmail = address("survey-skip");
  const skippedNext = await shape(await join({ email: skippedEmail, locale: "fr" }));
  expect((await raw(`${skippedNext}?step=goal`)).status).toBe(200);
  const skippedRow = (await db.select().from(schema.waitlistSurveys).where(eq(schema.waitlistSurveys.tokenHash, surveyHash(welcomeToken(skippedNext)))))[0]!;
  expect(skippedRow).toMatchObject({ locale: "fr", foundVia: null, goal: null, answeredAt: null });
  const emptyGoal = await raw(skippedNext, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ step: "goal", goal: "   " }) });
  expect(emptyGoal.headers.get("location")).toBe(`${skippedNext}?step=done`);
  expect((await db.select().from(schema.waitlistSurveys).where(eq(schema.waitlistSurveys.id, skippedRow.id)))[0]!.goal).toBeNull();

  const joinedSurvey = (await db.select().from(schema.waitlistSurveys).where(eq(schema.waitlistSurveys.tokenHash, surveyHash(welcomeToken(joinedNext)))))[0]!;
  expect(joinedSurvey.entryId).toBeNull();
  await raw(joinedNext, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ step: "source", foundVia: "reddit" }) });
  // An address whose answers are not kept behaves the same: validation, prefill. Its row goes after a day, answered or not.
  expect(await (await raw(joinedNext)).text()).toContain('value="reddit" checked');
  expect((await raw(joinedNext, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ step: "source", foundVia: "nope" }) })).status).toBe(400);
  expect((await call(s.keys.admin, "GET", `/waitlist?q=${encodeURIComponent(joinedEmail)}`)).json.items[0].foundVia).toBeNull();
  await db.update(schema.waitlistSurveys).set({ createdAt: new Date(Date.now() - 25 * 3600_000) }).where(eq(schema.waitlistSurveys.id, joinedSurvey.id));
  const tied = (await db.select().from(schema.waitlistSurveys).where(eq(schema.waitlistSurveys.tokenHash, surveyHash(welcomeToken(confirmedNext)))))[0]!;
  expect(tied.entryId).toBe(confirmedOne.entry.id);

  const older = address("survey-older");
  const firstNext = await shape(await join({ email: older }));
  await raw(firstNext, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ step: "source", foundVia: "friend" }) });
  const secondNext = await shape(await join({ email: older }));
  expect((await call(s.keys.admin, "GET", `/waitlist?q=${encodeURIComponent(older)}`)).json.items[0].foundVia).toBe("friend");
  await raw(secondNext, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ step: "goal", goal: "ship the course" }) });
  expect((await call(s.keys.admin, "GET", `/waitlist?q=${encodeURIComponent(older)}`)).json.items[0]).toMatchObject({ foundVia: null, goal: "ship the course" });

  await db.update(schema.waitlistSurveys).set({ createdAt: new Date(Date.now() - 25 * 3600_000) }).where(eq(schema.waitlistSurveys.id, skippedRow.id));
  const expired = await raw(skippedNext);
  expect(expired.status).toBe(303);
  expect(expired.headers.get("location")).toBe("/?waitlist=sent");
  const kept = (await db.select().from(schema.waitlistSurveys).where(eq(schema.waitlistSurveys.tokenHash, surveyHash(token))))[0]!;
  await db.update(schema.waitlistSurveys).set({ createdAt: new Date(Date.now() - 25 * 3600_000) }).where(eq(schema.waitlistSurveys.id, kept.id));
  await db.update(schema.waitlistSurveys).set({ createdAt: new Date(Date.now() - 25 * 3600_000), answeredAt: null, foundVia: null, goal: null }).where(eq(schema.waitlistSurveys.id, skippedRow.id));
  await pruneWaitlistAttempts(db);
  expect(await db.select().from(schema.waitlistSurveys).where(eq(schema.waitlistSurveys.id, skippedRow.id))).toHaveLength(0);
  expect(await db.select().from(schema.waitlistSurveys).where(eq(schema.waitlistSurveys.id, kept.id))).toHaveLength(1);
  expect(await db.select().from(schema.waitlistSurveys).where(eq(schema.waitlistSurveys.id, joinedSurvey.id))).toHaveLength(0);
  expect(redactPath(freshNext)).toBe("/api/public/waitlist/welcome/:token");
});
