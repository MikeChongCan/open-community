import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { createAuth, EMAIL_NOT_SENT } from "@terminus/auth";
import { createMailer, type OutgoingEmail } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const origin = "http://localhost:5173";
const emails: { to: string; text: string }[] = [];
let s: Awaited<ReturnType<typeof seed>>;
let slug: string;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  slug = `auth-${Date.now()}`;
  s = await seed(db, slug);
  const auth = createAuth({
    db,
    baseURL: "http://test",
    secret: "test-secret-test-secret-test-secret",
    trustedOrigins: [origin],
    communitySlug: slug,
    sendEmail: (m) => void emails.push(m),
  });
  app = createApp(db, [], { auth, corsOrigins: [origin] });
});

const request = (path: string, init: RequestInit & { cookie?: string } = {}) =>
  app.fetch(
    new Request(`http://test${path}`, {
      ...init,
      headers: { "content-type": "application/json", origin, ...(init.cookie ? { cookie: init.cookie } : {}), ...init.headers },
    }),
  );
const cookieOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

async function signIn(email: string, password: string) {
  const res = await request("/api/auth/sign-in/email", { method: "POST", body: JSON.stringify({ email, password }) });
  expect(res.status).toBe(200);
  return cookieOf(res);
}

test("signing in with a seeded account claims the existing member", async () => {
  const cookie = await signIn(s.logins.member.email, s.logins.member.password);
  const me = (await (await request("/api/v1/me", { cookie })).json()) as any;
  expect(me.id).toBe(s.actors.member.id);
  expect(me.handle).toBe("mia");
});

test("sign-up creates a member who joins the open spaces", async () => {
  const res = await request("/api/auth/sign-up/email", {
    method: "POST",
    body: JSON.stringify({ email: `new-${Date.now()}@example.com`, password: "password123", name: "New Person" }),
  });
  expect(res.status).toBe(200);
  const cookie = cookieOf(res);
  const me = (await (await request("/api/v1/me", { cookie })).json()) as any;
  expect(me.displayName).toBe("New Person");
  expect(me.role).toBe("member");
  const sidebar = (await (await request("/api/v1/spaces", { cookie })).json()) as any;
  expect(sidebar.spaces.filter((x: any) => x.isMember).map((x: any) => x.slug).sort()).toEqual(["general", "introductions"]);
});

test("magic link signs the user in", async () => {
  const email = s.logins.admin.email;
  const res = await request("/api/auth/sign-in/magic-link", { method: "POST", body: JSON.stringify({ email, callbackURL: origin }) });
  expect(res.status).toBe(200);
  const url = emails.findLast((m) => m.to === email)!.text.match(/https?:\/\/\S+/)![0];
  const verify = await request(new URL(url).pathname + new URL(url).search, { redirect: "manual" });
  expect([200, 302]).toContain(verify.status);
  const me = (await (await request("/api/v1/me", { cookie: cookieOf(verify) })).json()) as any;
  expect(me.id).toBe(s.actors.admin.id);
  expect(me.role).toBe("admin");
});

test("sign-in mail goes through the mailer: branded HTML with the code, plain text kept", async () => {
  const sent: OutgoingEmail[] = [];
  const mailSlug = `auth-mail-${Date.now()}`;
  const seeded = await seed(db, mailSlug);
  await db.update(schema.communities).set({ brandColor: "#0F766E" }).where(eq(schema.communities.id, seeded.communityId));
  const sendEmail = createMailer({ db, transport: { name: "fake", send: async (m) => void sent.push(m) }, from: "社区 <noreply@test>", communitySlug: mailSlug });
  const auth = createAuth({ db, baseURL: "http://test", secret: "test-secret-test-secret-test-secret", trustedOrigins: [origin], communitySlug: mailSlug, sendEmail });
  const mailApp = createApp(db, [], { auth, corsOrigins: [origin] });
  const res = await mailApp.fetch(
    new Request("http://test/api/auth/email-otp/send-verification-otp", {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ email: seeded.logins.member.email, type: "sign-in" }),
    }),
  );
  expect(res.status).toBe(200);
  const otp = sent[0]!.subject.match(/\d{6}/)![0];
  expect(sent[0]).toMatchObject({ from: "社区 <noreply@test>", to: seeded.logins.member.email, headers: {} });
  expect(sent[0]!.text).toContain(otp);
  expect(sent[0]!.html).toContain("#0F766E");
  expect(sent[0]!.html).toMatch(new RegExp(`font-size:32px[^>]*>${otp}<`));
});

test("a sign-in code or magic link that cannot be sent is an error, not a silent success", async () => {
  const auth = createAuth({
    db,
    baseURL: "http://test",
    secret: "test-secret-test-secret-test-secret",
    trustedOrigins: [origin],
    communitySlug: slug,
    sendEmail: () => Promise.reject(new Error("provider down")),
  });
  const down = createApp(db, [], { auth, corsOrigins: [origin] });
  const post = (path: string, body: unknown) =>
    down.fetch(new Request(`http://test${path}`, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body) }));
  for (const res of [
    await post("/api/auth/email-otp/send-verification-otp", { email: s.logins.member.email, type: "sign-in" }),
    await post("/api/auth/sign-in/magic-link", { email: s.logins.member.email, callbackURL: origin }),
  ]) {
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual(EMAIL_NOT_SENT);
  }
  // Other auth requests are untouched.
  expect((await post("/api/auth/sign-in/email", { email: s.logins.member.email, password: s.logins.member.password })).status).toBe(200);
});

test("wrong password, no session and banned members are rejected", async () => {
  const bad = await request("/api/auth/sign-in/email", {
    method: "POST",
    body: JSON.stringify({ email: s.logins.member.email, password: "wrong-password" }),
  });
  expect(bad.status).toBe(401);
  expect((await request("/api/v1/me")).status).toBe(401);

  const cookie = await signIn(s.logins.member.email, s.logins.member.password);
  await db.update(schema.actors).set({ status: "banned" }).where(eq(schema.actors.id, s.actors.member.id));
  // Banned members are told so (403 BANNED) instead of being sent back to sign in.
  const banned = await request("/api/v1/me", { cookie });
  expect(banned.status).toBe(403);
  expect(((await banned.json()) as any).code).toBe("BANNED");
  await db.update(schema.actors).set({ status: "active" }).where(eq(schema.actors.id, s.actors.member.id));
});

test("credentialed CORS only for trusted origins", async () => {
  const ok = await request("/api/v1/me", { method: "OPTIONS", headers: { "access-control-request-method": "GET" } });
  expect(ok.headers.get("access-control-allow-origin")).toBe(origin);
  expect(ok.headers.get("access-control-allow-credentials")).toBe("true");
  const evil = await request("/api/v1/me", { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "GET" } });
  expect(evil.headers.get("access-control-allow-origin")).toBeNull();
});

test("the expo authorization proxy only redirects to Google or Apple (issue #52)", async () => {
  // A foreign host is refused before any state cookie is written, so the endpoint is no open redirect.
  for (const url of [
    "https://evil.example/login?state=abc",
    "https://accounts.google.com.evil.example/login?state=abc",
    "http://accounts.google.com/login?state=abc",
    "not a url",
  ]) {
    const res = await request(`/api/auth/expo-authorization-proxy?authorizationURL=${encodeURIComponent(url)}`, { redirect: "manual" });
    expect(res.status).toBe(400);
    expect(res.headers.get("set-cookie")).toBeNull();
  }
  // A missing URL is refused too.
  expect((await request("/api/auth/expo-authorization-proxy", { redirect: "manual" })).status).toBe(400);
  // Google's own authorization endpoint still goes through.
  const google = "https://accounts.google.com/o/oauth2/v2/auth?state=abc&client_id=x";
  const res = await request(`/api/auth/expo-authorization-proxy?authorizationURL=${encodeURIComponent(google)}`, { redirect: "manual" });
  expect(res.status).toBe(302);
  expect(res.headers.get("location")).toBe(google);
});

// Test files share one Postgres; give the connections back for the files after this one.
afterAll(() => db.$client.end());
