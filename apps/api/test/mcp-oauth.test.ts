import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { createAuth } from "@terminus/auth";
import { SettingsStore } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/**
 * Issue #43: an MCP client connects with OAuth 2.1 (MCP authorization spec 2025-06-18) — discovery (RFC 9728, RFC 8414),
 * dynamic registration (RFC 7591), authorization code + PKCE S256, audience-bound tokens (RFC 8707), refresh rotation,
 * revocation — then lists and calls the settings tools.
 */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const BASE = "http://localhost:3999";
const RESOURCE = `${BASE}/mcp`;
const WEB = "http://localhost:5173";
const REDIRECT = "http://127.0.0.1:33418/callback";
let s: Awaited<ReturnType<typeof seed>>;
let app: ReturnType<typeof createApp>;
const settings = new SettingsStore(db, { env: { NODE_ENV: "test" }, ttlMs: 0 });

beforeAll(async () => {
  const slug = `mcp-oauth-${Date.now()}`;
  s = await seed(db, slug);
  const auth = createAuth({
    db,
    baseURL: BASE,
    secret: "test-secret-test-secret-test-secret",
    trustedOrigins: [WEB],
    communitySlug: slug,
    sendEmail: () => {},
    mcp: { resource: RESOURCE, loginPage: `${WEB}/oauth/login`, consentPage: `${WEB}/oauth/consent` },
  });
  app = createApp(db, [], { auth, corsOrigins: [WEB], communitySlug: slug, settings });
});

afterAll(async () => {
  await db.delete(schema.instanceSettings).where(eq(schema.instanceSettings.key, "payments.stripeSecretKey"));
});

const request = (path: string, init: RequestInit = {}) => app.fetch(new Request(path.startsWith("http") ? path : `${BASE}${path}`, init));
const cookieOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
const form = (body: Record<string, string>) => ({ method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString() });

async function signIn(email: string, password: string) {
  const res = await request("/api/auth/sign-in/email", { method: "POST", headers: { "content-type": "application/json", origin: WEB }, body: JSON.stringify({ email, password }) });
  expect(res.status).toBe(200);
  return cookieOf(res);
}

async function mcp(token: string, method: string, params: unknown = {}) {
  const res = await request("/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return { status: res.status, headers: res.headers, body: (await res.json().catch(() => null)) as any };
}

const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};

async function register(scope: string) {
  const res = await request("/api/auth/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Test MCP Client", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], scope }),
  });
  const body = (await res.json()) as { client_id: string; client_secret?: string };
  if (res.status >= 300) throw new Error(`registration failed: ${JSON.stringify(body)}`);
  return body;
}

/** Authorize with a session cookie; returns where the server sends the browser (consent page or the client's redirect). */
async function authorize(cookie: string, params: Record<string, string>) {
  const res = await request(`/api/auth/oauth2/authorize?${new URLSearchParams({ response_type: "code", redirect_uri: REDIRECT, state: "xyz", ...params })}`, { headers: { cookie }, redirect: "manual" });
  const body = res.status === 200 ? ((await res.json().catch(() => null)) as any) : null;
  return new URL(res.headers.get("location") ?? body?.url ?? body?.redirect_uri ?? "http://invalid/");
}

async function consent(cookie: string, consentUrl: URL, scope?: string) {
  const res = await request("/api/auth/oauth2/consent", {
    method: "POST",
    headers: { cookie, "content-type": "application/json", accept: "application/json", origin: WEB },
    body: JSON.stringify({ accept: true, oauth_query: consentUrl.search.slice(1), ...(scope ? { scope } : {}) }),
  });
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}

/** The whole browser part of the flow for one person: authorize → consent → code. */
async function obtainCode(cookie: string, clientId: string, scope: string, challenge: string, extra: Record<string, string> = { resource: RESOURCE }) {
  const consentUrl = await authorize(cookie, { client_id: clientId, scope, code_challenge: challenge, code_challenge_method: "S256", ...extra });
  // Consent already given for these scopes: straight back to the client.
  if (`${consentUrl.origin}${consentUrl.pathname}` === REDIRECT) return consentUrl.searchParams.get("code")!;
  expect(`${consentUrl.origin}${consentUrl.pathname}`).toBe(`${WEB}/oauth/consent`);
  const { status, body } = await consent(cookie, consentUrl);
  expect(status).toBe(200);
  const redirect = new URL(body.url ?? body.redirect_uri);
  expect(redirect.searchParams.get("state")).toBe("xyz");
  return redirect.searchParams.get("code")!;
}

test("discovery: 401 challenge, protected resource and authorization server metadata", async () => {
  const unauth = await request("/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" });
  expect(unauth.status).toBe(401);
  const challenge = unauth.headers.get("www-authenticate")!;
  expect(challenge).toContain("Bearer");
  expect(challenge).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`);

  const prm = (await (await request("/.well-known/oauth-protected-resource/mcp")).json()) as any;
  expect(prm.resource).toBe(RESOURCE);
  expect(prm.authorization_servers).toEqual([`${BASE}/api/auth`]);
  expect(prm.scopes_supported).toContain("admin:write");
  expect(prm.scopes_supported).not.toContain("openid");

  for (const path of ["/.well-known/oauth-authorization-server/api/auth", "/.well-known/oauth-authorization-server"]) {
    const res = await request(path);
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const as = (await res.json()) as any;
    expect(as.issuer).toBe(`${BASE}/api/auth`);
    expect(as.registration_endpoint).toBe(`${BASE}/api/auth/oauth2/register`);
    expect(as.authorization_endpoint).toBe(`${BASE}/api/auth/oauth2/authorize`);
    expect(as.token_endpoint).toBe(`${BASE}/api/auth/oauth2/token`);
    expect(as.code_challenge_methods_supported).toEqual(["S256"]);
    expect(as.grant_types_supported).toContain("refresh_token");
  }
});

test("full flow: register → authorize with PKCE → token → tools/list and call → refresh → revoke", async () => {
  const client = await register("openid offline_access community:read admin:read admin:write");
  const admin = await signIn(s.logins.admin.email, s.logins.admin.password);
  const { verifier, challenge } = pkce();
  const code = await obtainCode(admin, client.client_id, "openid offline_access community:read admin:read admin:write", challenge);

  // A wrong verifier is refused; the right one gets an audience-bound JWT and a refresh token.
  const bad = await request("/api/auth/oauth2/token", form({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: client.client_id, code_verifier: pkce().verifier, resource: RESOURCE }));
  expect([400, 401]).toContain(bad.status);
  expect(((await bad.json()) as any).error).toMatch(/invalid_grant|invalid_request/);
  const code2 = await obtainCode(admin, client.client_id, "openid offline_access community:read admin:read admin:write", challenge);
  const tokenRes = await request("/api/auth/oauth2/token", form({ grant_type: "authorization_code", code: code2, redirect_uri: REDIRECT, client_id: client.client_id, code_verifier: verifier, resource: RESOURCE }));
  expect(tokenRes.status).toBe(200);
  const tokens = (await tokenRes.json()) as any;
  expect(tokens.token_type.toLowerCase()).toBe("bearer");
  expect(tokens.refresh_token).toBeTruthy();
  const claims = JSON.parse(Buffer.from(tokens.access_token.split(".")[1], "base64url").toString());
  expect(claims.aud === RESOURCE || claims.aud?.includes?.(RESOURCE)).toBe(true);
  expect(claims.iss).toBe(`${BASE}/api/auth`);

  // Tools follow the scopes: settings tools (admin) and reads, but no community writes.
  const list = await mcp(tokens.access_token, "tools/list");
  expect(list.status).toBe(200);
  const names: string[] = list.body.result.tools.map((t: any) => t.name);
  for (const name of ["settings_email_get", "settings_email_set", "settings_email_test", "settings_storage_test", "settings_payments_get", "settings_brand_set", "oauthApps_list", "spaces_list"]) expect(names).toContain(name);
  expect(names).not.toContain("posts_create");
  expect(names).not.toContain("comments_create");

  const got = await mcp(tokens.access_token, "tools/call", { name: "settings_email_get", arguments: {} });
  expect(got.body.result.isError).toBeFalsy();
  expect(JSON.parse(got.body.result.content[0].text).items.find((i: any) => i.key === "email.provider")).toBeTruthy();

  // Secrets go in, never come out; the change is audited with the OAuth client, without the value.
  const secret = `sk_test_${randomBytes(18).toString("hex")}`;
  const set = await mcp(tokens.access_token, "tools/call", { name: "settings_payments_set", arguments: { stripeSecretKey: secret } });
  expect(set.body.result.isError).toBeFalsy();
  expect(JSON.stringify(set.body)).not.toContain(secret);
  const item = JSON.parse(set.body.result.content[0].text).items.find((i: any) => i.key === "payments.stripeSecretKey");
  expect(item.source).toBe("db");
  expect(item.value).toBe(`••••${secret.slice(-4)}`);
  const [stored] = await db.select().from(schema.instanceSettings).where(eq(schema.instanceSettings.key, "payments.stripeSecretKey"));
  expect(stored!.encrypted).toBe(true);
  expect(stored!.value).not.toContain(secret);
  expect(await settings.get("payments.stripeSecretKey")).toBe(secret);
  const [audit] = await db.select().from(schema.instanceSettingsAudit).where(eq(schema.instanceSettingsAudit.clientId, client.client_id));
  expect(audit).toMatchObject({ key: "payments.stripeSecretKey", action: "set", via: "mcp", actorId: s.actors.admin.id });
  expect(JSON.stringify(audit)).not.toContain(secret);

  // The test send works over MCP with the development provider (log).
  const sent = await mcp(tokens.access_token, "tools/call", { name: "settings_email_test", arguments: { to: "someone@example.com" } });
  expect(JSON.parse(sent.body.result.content[0].text)).toMatchObject({ ok: true, provider: "log" });

  // Refresh rotates the refresh token and issues a new access token.
  const refreshed = (await (await request("/api/auth/oauth2/token", form({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id, resource: RESOURCE }))).json()) as any;
  expect(refreshed.access_token).toBeTruthy();
  expect(refreshed.refresh_token).toBeTruthy();
  expect(refreshed.refresh_token).not.toBe(tokens.refresh_token);
  expect((await mcp(refreshed.access_token, "tools/list")).status).toBe(200);

  // The admin's "connected apps" lists the grant; revoking it ends every token at once.
  const apps = (await (await request("/api/v1/connected-apps", { headers: { cookie: admin } })).json()) as any;
  const app1 = apps.items.find((a: any) => a.clientId === client.client_id);
  expect(app1.grants[0].userEmail).toBe(s.logins.admin.email);
  expect(app1.grants[0].scopes).toContain("admin:write");
  const revoked = await request(`/api/v1/connected-apps/${client.client_id}/revoke`, { method: "POST", headers: { cookie: admin, "content-type": "application/json" }, body: "{}" });
  expect(revoked.status).toBe(200);
  const after = await mcp(refreshed.access_token, "tools/list");
  expect(after.status).toBe(401);
  expect(after.headers.get("www-authenticate")).toContain("resource_metadata=");
  const reuse = await request("/api/auth/oauth2/token", form({ grant_type: "refresh_token", refresh_token: refreshed.refresh_token, client_id: client.client_id, resource: RESOURCE }));
  expect(reuse.status).toBe(400);
});

test("RFC 7009 revocation of the refresh token stops refreshing", async () => {
  const client = await register("offline_access community:read");
  const admin = await signIn(s.logins.admin.email, s.logins.admin.password);
  const { verifier, challenge } = pkce();
  const code = await obtainCode(admin, client.client_id, "offline_access community:read", challenge);
  const tokens = (await (await request("/api/auth/oauth2/token", form({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: client.client_id, code_verifier: verifier, resource: RESOURCE }))).json()) as any;
  const res = await request("/api/auth/oauth2/revoke", form({ token: tokens.refresh_token, token_type_hint: "refresh_token", client_id: client.client_id }));
  expect(res.status).toBe(200);
  const again = await request("/api/auth/oauth2/token", form({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id, resource: RESOURCE }));
  expect(again.status).toBe(400);
});

test("signed out: authorize sends the browser to the web login page, which resumes the same request after sign-in", async () => {
  const client = await register("community:read");
  const { challenge } = pkce();
  const params = { response_type: "code", client_id: client.client_id, redirect_uri: REDIRECT, scope: "community:read", state: "xyz", code_challenge: challenge, code_challenge_method: "S256", resource: RESOURCE };
  const res = await request(`/api/auth/oauth2/authorize?${new URLSearchParams(params)}`, { redirect: "manual" });
  const login = new URL(res.headers.get("location")!);
  expect(`${login.origin}${login.pathname}`).toBe(`${WEB}/oauth/login`);
  expect(login.searchParams.get("sig")).toBeTruthy();
  // What apps/web/src/routes/oauth/login.tsx does once signed in.
  const resumed = new URLSearchParams(login.search);
  for (const key of ["exp", "sig", "ba_iat", "ba_pl", "ba_param", "prompt"]) resumed.delete(key);
  const admin = await signIn(s.logins.admin.email, s.logins.admin.password);
  const next = await request(`/api/auth/oauth2/authorize?${resumed}`, { headers: { cookie: admin }, redirect: "manual" });
  const consentUrl = new URL(next.headers.get("location")!);
  expect(`${consentUrl.origin}${consentUrl.pathname}`).toBe(`${WEB}/oauth/consent`);
  expect(consentUrl.searchParams.get("client_id")).toBe(client.client_id);
});

test("an authorization request without PKCE is refused", async () => {
  const client = await register("community:read");
  const admin = await signIn(s.logins.admin.email, s.logins.admin.password);
  const target = await authorize(admin, { client_id: client.client_id, scope: "community:read", resource: RESOURCE });
  expect(`${target.origin}${target.pathname}`).toBe(REDIRECT);
  expect(target.searchParams.get("error")).toBe("invalid_request");
  expect(target.searchParams.get("code")).toBeNull();
  const plain = await authorize(admin, { client_id: client.client_id, scope: "community:read", resource: RESOURCE, code_challenge: "a".repeat(43), code_challenge_method: "plain" });
  expect(plain.searchParams.get("code")).toBeNull();
});

test("a token for another audience (or none) is refused by /mcp", async () => {
  const client = await register("community:read");
  const admin = await signIn(s.logins.admin.email, s.logins.admin.password);
  const { verifier, challenge } = pkce();
  // No resource indicator: the token is not bound to /mcp.
  const code = await obtainCode(admin, client.client_id, "community:read", challenge, {});
  const tokenRes = await request("/api/auth/oauth2/token", form({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: client.client_id, code_verifier: verifier }));
  expect(tokenRes.status).toBe(200);
  const tokens = (await tokenRes.json()) as any;
  expect((await mcp(tokens.access_token, "tools/list")).status).toBe(401);
  // A resource the server does not protect cannot be requested at all.
  const { challenge: c2 } = pkce();
  const other = await authorize(admin, { client_id: client.client_id, scope: "community:read", code_challenge: c2, code_challenge_method: "S256", resource: "https://evil.example.com/mcp" });
  expect(other.searchParams.get("code")).toBeNull();
  // A forged token signed with another key fails too.
  const forged = `${Buffer.from(JSON.stringify({ alg: "EdDSA", typ: "JWT" })).toString("base64url")}.${Buffer.from(JSON.stringify({ aud: RESOURCE, iss: `${BASE}/api/auth`, sub: "x", exp: 9999999999 })).toString("base64url")}.AAAA`;
  expect((await mcp(forged, "tools/list")).status).toBe(401);
});

test("a member cannot grant admin scopes, and gets no admin tools", async () => {
  const client = await register("community:read admin:read admin:write");
  const member = await signIn(s.logins.member.email, s.logins.member.password);
  const { challenge } = pkce();
  const consentUrl = await authorize(member, { client_id: client.client_id, scope: "community:read admin:read admin:write", code_challenge: challenge, code_challenge_method: "S256", resource: RESOURCE });
  const refused = await consent(member, consentUrl);
  expect(refused.status).toBe(403);
  expect(JSON.stringify(refused.body)).toContain("Only admins can grant admin scopes");
  // An empty scope means "everything requested": refused too.
  const res = await request("/api/auth/oauth2/consent", {
    method: "POST",
    headers: { cookie: member, "content-type": "application/json", accept: "application/json", origin: WEB },
    body: JSON.stringify({ accept: true, scope: "", oauth_query: consentUrl.search.slice(1) }),
  });
  expect(res.status).toBe(403);
  // Accepting only the community scope works.
  const ok = await consent(member, consentUrl, "community:read");
  expect(ok.status).toBe(200);
  expect(new URL(ok.body.url ?? ok.body.redirect_uri).searchParams.get("code")).toBeTruthy();
});

test("community:read community:write covers members' own actions only: no space or course administration, even for an admin", async () => {
  const scope = "community:read community:write";
  const client = await register(scope);
  const admin = await signIn(s.logins.admin.email, s.logins.admin.password);
  const { verifier, challenge } = pkce();
  const code = await obtainCode(admin, client.client_id, scope, challenge);
  const tokens = (await (await request("/api/auth/oauth2/token", form({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: client.client_id, code_verifier: verifier, resource: RESOURCE }))).json()) as any;
  expect(tokens.access_token).toBeTruthy();
  const names: string[] = (await mcp(tokens.access_token, "tools/list")).body.result.tools.map((t: any) => t.name);
  for (const name of ["posts_create", "comments_create", "reactions_toggle", "events_rsvp", "me_updateProfile", "spaces_list"]) expect(names).toContain(name);
  for (const name of ["spaces_delete", "spaces_update", "spaces_addMembers", "courses_create", "courses_update", "courses_addMembers", "courses_removeMember", "settings_email_set"]) expect(names).not.toContain(name);
  // Calling one anyway fails without touching the space.
  const del = await mcp(tokens.access_token, "tools/call", { name: "spaces_delete", arguments: { spaceId: s.spaces.general.id } });
  expect(del.body.error ?? del.body.result?.isError).toBeTruthy();
  const [space] = await db.select().from(schema.spaces).where(eq(schema.spaces.id, s.spaces.general.id));
  expect(space!.deletedAt).toBeNull();
});

test("API keys still work on /mcp", async () => {
  const list = await mcp(s.keys.agent, "tools/list");
  expect(list.status).toBe(200);
  expect(list.body.result.tools.length).toBeGreaterThan(50);
});
