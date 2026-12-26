import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { createHash, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { eq } from "drizzle-orm";
import { createAuth } from "@terminus/auth";
import { SettingsStore, appleClientSecret, normalizePem, socialSignInConfig } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/**
 * Sign in with Google and Apple: buttons follow the settings (environment > settings center), and the Apple ID-token
 * path (the iOS app) runs for real against a stubbed Apple key set, so the claim rule is checked end to end: only an
 * email the provider reports as verified claims a pre-created profile.
 */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const origin = "http://localhost:5173";
const BUNDLE = "com.example.community";
// Settings read from this environment only (it wins over the database), so the shared settings table is untouched.
const env: Record<string, string | undefined> = {};
const settings = new SettingsStore(db, { env, ttlMs: 0 });
let s: Awaited<ReturnType<typeof seed>>;
let slug: string;
let app: ReturnType<typeof createApp>;

// Apple's signing key, as served at https://appleid.apple.com/auth/keys (stubbed below).
const appleKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const appleJwk = { ...(appleKey.publicKey.export({ format: "jwk" }) as object), kid: "test-kid", alg: "RS256", use: "sig" };
const realFetch = globalThis.fetch;

beforeAll(async () => {
  slug = `social-${Date.now()}`;
  s = await seed(db, slug);
  const auth = createAuth({ db, baseURL: "http://test", secret: "test-secret-test-secret-test-secret", trustedOrigins: [origin], communitySlug: slug, settings });
  app = createApp(db, [], { auth, corsOrigins: [origin], communitySlug: slug, settings });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === "https://appleid.apple.com/auth/keys") return Response.json({ keys: [appleJwk] });
    return realFetch(input as never, init);
  }) as typeof fetch;
});

afterAll(() => {
  globalThis.fetch = realFetch;
});

const request = (path: string, init: RequestInit = {}) =>
  app.fetch(new Request(`http://test${path}`, { ...init, headers: { "content-type": "application/json", origin, ...init.headers } }));
const providers = async () => (await (await request("/api/public/sign-in-providers")).json()) as { google: boolean; apple: boolean; appleNative: boolean };
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");

/** An Apple ID token, signed with the stubbed Apple key. */
function appleIdToken(claims: { email: string; email_verified: boolean; aud?: string; sub?: string; nonce?: string }) {
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64({ alg: "RS256", kid: "test-kid" })}.${b64({ iss: "https://appleid.apple.com", aud: BUNDLE, sub: `apple-${crypto.randomUUID()}`, iat: now, exp: now + 600, ...claims })}`;
  return `${unsigned}.${sign("sha256", Buffer.from(unsigned), appleKey.privateKey).toString("base64url")}`;
}
const sha256Hex = (value: string) => createHash("sha256").update(value).digest("hex");
const appleSignIn = (claims: { email: string; email_verified: boolean; aud?: string; sub?: string }, nonce = `nonce-${crypto.randomUUID()}`) => {
  const token = appleIdToken({ ...claims, nonce: sha256Hex(nonce) });
  return request("/api/auth/sign-in/social", { method: "POST", body: JSON.stringify({ provider: "apple", idToken: { token, nonce, user: { name: { firstName: "Ann", lastName: "Lee" } } }, callbackURL: origin }) });
};

test("no credentials: no buttons, and the providers do not exist", async () => {
  expect(await providers()).toEqual({ google: false, apple: false, appleNative: false });
  const res = await request("/api/auth/sign-in/social", { method: "POST", body: JSON.stringify({ provider: "google", callbackURL: origin }) });
  expect(res.status).toBe(404);
});

test("Google appears once its client ID and secret are both set, and goes away when cleared", async () => {
  env.GOOGLE_CLIENT_ID = "google-client.apps.googleusercontent.com";
  expect((await providers()).google).toBe(false);
  env.GOOGLE_CLIENT_SECRET = "google-secret";
  expect((await providers()).google).toBe(true);
  const res = await request("/api/auth/sign-in/social", { method: "POST", body: JSON.stringify({ provider: "google", callbackURL: origin }) });
  expect(res.status).toBe(200);
  const url = new URL(((await res.json()) as { url: string }).url);
  expect(url.origin).toBe("https://accounts.google.com");
  expect(url.searchParams.get("client_id")).toBe("google-client.apps.googleusercontent.com");
  expect(url.searchParams.get("redirect_uri")).toBe("http://test/api/auth/callback/google");

  delete env.GOOGLE_CLIENT_ID;
  delete env.GOOGLE_CLIENT_SECRET;
  expect((await providers()).google).toBe(false);
  const gone = await request("/api/auth/sign-in/social", { method: "POST", body: JSON.stringify({ provider: "google", callbackURL: origin }) });
  expect(gone.status).toBe(404);
});

test("Apple on the web: a client secret is minted from the .p8 key, even pasted onto one line", async () => {
  const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const pem = ec.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  Object.assign(env, { APPLE_CLIENT_ID: "com.example.community.web", APPLE_TEAM_ID: "TEAM123456", APPLE_KEY_ID: "KEY1234567", APPLE_PRIVATE_KEY: pem.replace(/\n/g, " ") });
  expect(await providers()).toEqual({ google: false, apple: true, appleNative: false });

  const res = await request("/api/auth/sign-in/social", { method: "POST", body: JSON.stringify({ provider: "apple", callbackURL: origin }) });
  expect(res.status).toBe(200);
  const url = new URL(((await res.json()) as { url: string }).url);
  expect(url.origin).toBe("https://appleid.apple.com");
  expect(url.searchParams.get("client_id")).toBe("com.example.community.web");

  const jwt = appleClientSecret({ clientId: "com.example.community.web", teamId: "TEAM123456", keyId: "KEY1234567", privateKey: pem });
  const [h, p, sig] = jwt.split(".");
  expect(JSON.parse(Buffer.from(h!, "base64url").toString())).toMatchObject({ alg: "ES256", kid: "KEY1234567" });
  const payload = JSON.parse(Buffer.from(p!, "base64url").toString());
  expect(payload).toMatchObject({ iss: "TEAM123456", sub: "com.example.community.web", aud: "https://appleid.apple.com" });
  expect(payload.exp - payload.iat).toBeLessThanOrEqual(180 * 86_400);
  expect(verify("sha256", Buffer.from(`${h}.${p}`), { key: createPublicKey(normalizePem(pem)), dsaEncoding: "ieee-p1363" }, Buffer.from(sig!, "base64url"))).toBe(true);
  // A broken key turns the web button off instead of failing at Apple.
  env.APPLE_PRIVATE_KEY = "not a key";
  expect((await providers()).apple).toBe(false);
  for (const k of ["APPLE_CLIENT_ID", "APPLE_TEAM_ID", "APPLE_KEY_ID", "APPLE_PRIVATE_KEY"]) delete env[k];
});

test("Apple in the iOS app: only the bundle ID is needed; a token for another app is refused", async () => {
  env.APPLE_APP_BUNDLE_ID = BUNDLE;
  expect(await providers()).toEqual({ google: false, apple: false, appleNative: true });
  const res = await appleSignIn({ email: `other-app-${Date.now()}@example.com`, email_verified: true, aud: "com.someone.else" });
  expect(res.status).toBe(401);
});

test("a new verified Apple email signs up and becomes a member", async () => {
  const email = `apple-new-${Date.now()}@example.com`;
  const res = await appleSignIn({ email, email_verified: true });
  expect(res.status).toBe(200);
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const me = (await (await request("/api/v1/me", { headers: { cookie } })).json()) as { displayName: string; role: string };
  expect(me).toMatchObject({ displayName: "Ann Lee", role: "member" });
});

test("a pre-created profile is claimed only by a verified provider email", async () => {
  const email = `imported-${Date.now()}@example.com`;
  const [waiting] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", handle: `imp${Date.now()}`, displayName: "Imported", email }).returning();

  const unverified = await appleSignIn({ email, email_verified: false });
  expect(unverified.status).toBe(403);
  expect(((await unverified.json()) as { code: string }).code).toBe("EMAIL_VERIFICATION_REQUIRED");
  expect(await db.select().from(schema.users).where(eq(schema.users.email, email))).toHaveLength(0);
  expect((await db.select().from(schema.actors).where(eq(schema.actors.id, waiting!.id)))[0]!.userId).toBeNull();

  const verified = await appleSignIn({ email, email_verified: true });
  expect(verified.status).toBe(200);
  const [user] = await db.select().from(schema.users).where(eq(schema.users.email, email));
  expect((await db.select().from(schema.actors).where(eq(schema.actors.id, waiting!.id)))[0]!.userId).toBe(user!.id);
});

test("an unverified password account with the same email is not taken over by an Apple sign-in", async () => {
  const email = `squatter-${Date.now()}@example.com`;
  const signUp = await request("/api/auth/sign-up/email", { method: "POST", body: JSON.stringify({ email, password: "password123", name: "Squatter" }) });
  expect(signUp.status).toBe(200);
  const res = await appleSignIn({ email, email_verified: true });
  expect(res.status).toBe(401);
  const [user] = await db.select().from(schema.users).where(eq(schema.users.email, email));
  expect(await db.select().from(schema.accounts).where(eq(schema.accounts.userId, user!.id))).toHaveLength(1);
  delete env.APPLE_APP_BUNDLE_ID;
});

test("ID-token sign-in: Google is rejected and Apple without a nonce is rejected (#55)", async () => {
  env.GOOGLE_CLIENT_ID = "google-client.apps.googleusercontent.com";
  env.GOOGLE_CLIENT_SECRET = "google-secret";
  env.APPLE_APP_BUNDLE_ID = BUNDLE;
  try {
    const googleRes = await request("/api/auth/sign-in/social", {
      method: "POST",
      body: JSON.stringify({ provider: "google", idToken: { token: "fake.google.token" }, callbackURL: origin }),
    });
    expect(googleRes.status).toBeGreaterThanOrEqual(400);
    expect(googleRes.status).toBeLessThan(500);

    const tokenNoNonce = appleIdToken({ email: `no-nonce-${Date.now()}@example.com`, email_verified: true });
    const appleRes = await request("/api/auth/sign-in/social", {
      method: "POST",
      body: JSON.stringify({ provider: "apple", idToken: { token: tokenNoNonce }, callbackURL: origin }),
    });
    expect(appleRes.status).toBeGreaterThanOrEqual(400);
    expect(appleRes.status).toBeLessThan(500);
  } finally {
    delete env.GOOGLE_CLIENT_ID;
    delete env.GOOGLE_CLIENT_SECRET;
    delete env.APPLE_APP_BUNDLE_ID;
  }
});

test("bad Apple private key: socialSignInConfig logs once per config and settings save rejects it (#55)", async () => {
  const spy = spyOn(console, "error").mockImplementation(() => {});
  Object.assign(env, { APPLE_CLIENT_ID: "com.example.community.web", APPLE_TEAM_ID: "TEAMBAD123", APPLE_KEY_ID: "KEYBAD1234", APPLE_PRIVATE_KEY: "definitely-not-a-valid-p8-key" });
  try {
    await socialSignInConfig(settings);
    await socialSignInConfig(settings);
    await socialSignInConfig(settings);
    const keyErrors = spy.mock.calls.filter((args) => String(args[0]).includes("Apple private key"));
    expect(keyErrors).toHaveLength(1);
  } finally {
    spy.mockRestore();
    for (const k of ["APPLE_CLIENT_ID", "APPLE_TEAM_ID", "APPLE_KEY_ID", "APPLE_PRIVATE_KEY"]) delete env[k];
  }

  const badSave = await request("/api/v1/settings/auth", {
    method: "PUT",
    headers: { authorization: `Bearer ${s.keys.admin}` },
    body: JSON.stringify({ applePrivateKey: "not-a-valid-key" }),
  });
  expect(badSave.status).toBe(400);
});

test("settings.auth.get returns the API's callbackBase from BETTER_AUTH_URL (#55)", async () => {
  env.BETTER_AUTH_URL = "https://api.example.test/";
  try {
    const res = await request("/api/v1/settings/auth", { headers: { authorization: `Bearer ${s.keys.admin}` } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { section: string; callbackBase: string };
    expect(body.section).toBe("auth");
    expect(body.callbackBase).toBe("https://api.example.test");
  } finally {
    delete env.BETTER_AUTH_URL;
  }
});
