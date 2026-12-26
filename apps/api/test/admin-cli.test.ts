import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { createAuth, type Auth } from "@terminus/auth";
import { DEFAULT_BRAND } from "@terminus/config/brand";
import { bootstrapCommunity, type EmailMessage } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { adminCli, type AdminEnv } from "../src/admin-cli";
import { createApp } from "../src/app";
import { procedureContext } from "../src/procedures";

/**
 * The operator's admin CLI: accounts made as a sign-up makes them (and signed in to with an emailed code), roles,
 * procedures called through the router with its permission checks, and landing pages pushed and published from a shell.
 */

setDefaultTimeout(60_000);
const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const origin = "http://localhost:5173";
const slug = `admincli-${Date.now()}`;
const dist = mkdtempSync(path.join(tmpdir(), "terminus-admincli-web-"));
const SPA = "<!doctype html><html><head><title>App</title><!-- brand --></head><body><div id=root></div></body></html>";
const boss = `Boss@${slug}.test`;
const mia = `mia@${slug}.test`;
const mails: EmailMessage[] = [];

let auth: Auth;
let app: ReturnType<typeof createApp>;
let env: AdminEnv;
let communityId: string;

/** Runs the CLI with `stdin` and captured output. */
async function cli(argv: string[], { stdin = "", files = {} as Record<string, string>, as: e = env } = {}) {
  let out = "";
  let err = "";
  const code = await adminCli(e, argv, {
    out: async (t) => void (out += t),
    err: async (t) => void (err += t),
    readStdin: async () => stdin,
    readFile: async (p) => {
      if (!(p in files)) throw new Error(`ENOENT: ${p}`);
      return files[p]!;
    },
  });
  return { code, out, err, json: () => JSON.parse(out) };
}

const request = (p: string, init: { method?: string; body?: unknown; cookie?: string } = {}) =>
  app.fetch(
    new Request(`http://test${p}`, {
      method: init.method ?? "GET",
      headers: { "content-type": "application/json", origin, ...(init.cookie ? { cookie: init.cookie } : {}) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }),
  );
const cookieOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

beforeAll(async () => {
  writeFileSync(path.join(dist, "index.html"), SPA);
  // A fresh deployment: the community exists, nobody has signed up. Invite-only, so only invited emails get in.
  communityId = (await bootstrapCommunity(db, { slug, name: "Admin CLI" })).communityId;
  await db.update(schema.communities).set({ joinPolicy: "invite" }).where(eq(schema.communities.id, communityId));
  auth = createAuth({ db, baseURL: "http://test", secret: "test-secret-test-secret-test-secret", trustedOrigins: [origin], communitySlug: slug, sendEmail: (m) => void mails.push(m) });
  const brand = { ...DEFAULT_BRAND, name: "Acme", webUrl: origin, defaultLocale: "en" as const };
  app = createApp(db, [], { auth, corsOrigins: [origin], webDist: dist, communitySlug: slug, brand });
  env = { db, auth, procedures: procedureContext(db, [], { auth, webUrl: origin, communitySlug: slug, brand }), communitySlug: slug };
});

afterAll(async () => {
  await cli(["call", "landing.unpublish", "--field", "locale=en"]);
  rmSync(dist, { recursive: true, force: true });
  await db.$client.end();
});

test("user create makes an admin account as a sign-up would, and its owner signs in with an emailed code", async () => {
  const created = await cli(["user", "create", "--email", boss, "--name", "The Boss", "--role", "admin"]);
  expect([created.code, created.err]).toEqual([0, ""]);
  const report = created.json();
  expect(report).toMatchObject({ email: boss.toLowerCase(), community: slug, account: "created", emailVerified: true, member: { role: "admin", status: "active" }, roleChanged: false });

  const [user] = await db.select().from(schema.users).where(eq(schema.users.email, boss.toLowerCase()));
  expect(user).toMatchObject({ name: "The Boss", emailVerified: true });
  const members = await db.select().from(schema.actors).where(and(eq(schema.actors.communityId, communityId), eq(schema.actors.userId, user!.id)));
  expect(members).toHaveLength(1);
  expect(members[0]).toMatchObject({ id: report.member.actorId, role: "admin", email: boss.toLowerCase() });
  // Admitted like an invited member: the open spaces are theirs.
  expect((await db.select().from(schema.spaceMembers).where(eq(schema.spaceMembers.actorId, members[0]!.id))).length).toBeGreaterThan(0);

  // Signing in: an emailed code, as on the web app's login page.
  expect((await request("/api/auth/email-otp/send-verification-otp", { method: "POST", body: { email: boss.toLowerCase(), type: "sign-in" } })).status).toBe(200);
  const otp = mails.at(-1)!.code!;
  const signedIn = await request("/api/auth/sign-in/email-otp", { method: "POST", body: { email: boss.toLowerCase(), otp } });
  expect(signedIn.status).toBe(200);
  const me = (await (await request("/api/v1/me", { cookie: cookieOf(signedIn) })).json()) as any;
  expect(me).toMatchObject({ id: members[0]!.id, role: "admin", status: "active", community: { slug } });

  // Again: nothing new, and without --role the role stays.
  const again = await cli(["user", "create", "--email", boss]);
  expect(again.code).toBe(0);
  expect(again.json()).toMatchObject({ account: "exists", member: { actorId: members[0]!.id, role: "admin" }, roleChanged: false });
  expect(await db.select().from(schema.users).where(eq(schema.users.email, boss.toLowerCase()))).toHaveLength(1);
});

test("user set-role changes a role on the operator's word, audited", async () => {
  expect((await cli(["user", "create", "--email", mia])).json()).toMatchObject({ account: "created", member: { role: "member" } });
  const promoted = await cli(["user", "set-role", "--email", mia, "--role", "moderator"]);
  expect(promoted.code).toBe(0);
  expect(promoted.json()).toMatchObject({ member: { role: "moderator" }, roleChanged: true });
  // The operator is nobody in the community: no actor, via the CLI, in the audit log and in the outbox event.
  const [audit] = await db.select().from(schema.auditLog).where(and(eq(schema.auditLog.subjectId, promoted.json().member.actorId), eq(schema.auditLog.action, "members.role")));
  expect(audit).toMatchObject({ actorId: null, via: "cli", payload: { from: "member", to: "moderator" } });
  const events = await db.select().from(schema.outboxEvents).where(and(eq(schema.outboxEvents.type, "members.role"), sql`${schema.outboxEvents.payload}->>'subjectId' = ${promoted.json().member.actorId}`));
  expect(events[0]!.payload).toMatchObject({ actorId: null, via: "cli", from: "member", to: "moderator" });
  expect((await cli(["user", "set-role", "--email", mia, "--role", "member"])).json()).toMatchObject({ member: { role: "member" }, roleChanged: true });

  const unknown = await cli(["user", "set-role", "--email", `nobody@${slug}.test`, "--role", "admin"]);
  expect(unknown.code).toBe(1);
  expect(unknown.err).toContain("user create");
  expect((await cli(["user", "set-role", "--email", mia, "--role", "owner"])).err).toContain("--role must be one of");
});

test("an account whose email is not verified gets no role from the operator: it may not be the address's owner", async () => {
  // Someone signs up with a password and another person's email while sign-ups are open: the email is unverified.
  const victim = `victim@${slug}.test`;
  await db.update(schema.communities).set({ joinPolicy: "open" }).where(eq(schema.communities.id, communityId));
  await auth.api.signUpEmail({ body: { email: victim, password: "password123", name: "Mallory" } });
  await db.update(schema.communities).set({ joinPolicy: "invite" }).where(eq(schema.communities.id, communityId));
  const [squatter] = await db.select().from(schema.users).where(eq(schema.users.email, victim));
  expect(squatter!.emailVerified).toBe(false);

  const created = await cli(["user", "create", "--email", victim, "--role", "admin"]);
  expect(created.code).toBe(1);
  expect(created.err).toContain("has not verified its email");
  expect(created.err).not.toContain("    at ");
  const setRole = await cli(["user", "set-role", "--email", victim, "--role", "admin"]);
  expect(setRole.code).toBe(1);
  expect(setRole.err).toContain("has not verified its email");
  const members = await db.select().from(schema.actors).where(and(eq(schema.actors.communityId, communityId), eq(schema.actors.userId, squatter!.id)));
  expect(members.map((m) => m.role)).toEqual(["member"]);

  // Once the owner signs in with an emailed code (verifying the email), the operator may give the role.
  await request("/api/auth/email-otp/send-verification-otp", { method: "POST", body: { email: victim, type: "sign-in" } });
  expect((await request("/api/auth/sign-in/email-otp", { method: "POST", body: { email: victim, otp: mails.at(-1)!.code! } })).status).toBe(200);
  expect((await cli(["user", "create", "--email", victim, "--role", "moderator"])).json()).toMatchObject({ account: "exists", emailVerified: true, member: { role: "moderator" }, roleChanged: true });
});

test("a failed account creation leaves no claimable member behind, and running it again works", async () => {
  const email = `late@${slug}.test`;
  const failing: AdminEnv = { ...env, auth: { ...auth, createVerifiedLogin: async () => Promise.reject(new Error("database went away")) } as Auth };
  const failed = await cli(["user", "create", "--email", email, "--role", "admin"], { as: failing });
  expect(failed.code).toBe(1);
  expect(failed.err).toContain("database went away");
  expect(await db.select().from(schema.actors).where(and(eq(schema.actors.communityId, communityId), eq(schema.actors.email, email)))).toHaveLength(0);
  expect(await db.select().from(schema.users).where(eq(schema.users.email, email))).toHaveLength(0);

  const retried = await cli(["user", "create", "--email", email, "--role", "admin"]);
  expect(retried.code).toBe(0);
  expect(retried.json()).toMatchObject({ account: "created", member: { role: "admin", status: "active" } });
  await cli(["user", "set-role", "--email", email, "--role", "member"]);
});

test("call runs procedures through the router with the caller's permissions", async () => {
  const listed = await cli(["procedures", "landing"]);
  expect(listed.code).toBe(0);
  expect(listed.out).toContain("landing.saveDraft");
  expect(listed.out).not.toContain("posts.create");

  // A member is refused, exactly as over the API.
  const denied = await cli(["call", "landing.saveDraft", "--as", mia, "--field", "locale=en", "--field", "html=<p>x</p>"]);
  expect(denied.code).toBe(1);
  expect(denied.err).toContain("FORBIDDEN");
  expect(denied.out).toBe("");

  // Input is validated by the contract.
  const invalid = await cli(["call", "landing.saveDraft", "--as", boss, "--field", "locale=xx", "--field", "html=<p>x</p>"]);
  expect(invalid.code).toBe(1);
  expect(invalid.err).toContain("BAD_REQUEST");
  expect(invalid.err).toContain("locale");

  expect((await cli(["call", "nope.nothing"])).err).toContain("No procedure named nope.nothing");

  // The default caller is the community's only admin; fields come from --input, files, stdin and JSON.
  const fromStdin = await cli(["call", "landing.saveDraft", "--input", '{"locale":"en"}', "--field", "html=@-", "--field", "note=@note.txt"], { stdin: "<p>From stdin</p>", files: { "note.txt": "a note" } });
  expect([fromStdin.code, fromStdin.err]).toEqual([0, ""]);
  expect(fromStdin.json().version).toMatchObject({ html: "<p>From stdin</p>", note: "a note" });
  const status = await cli(["call", "landing.list", "--field", "unused:=1"]);
  expect(status.code).toBe(0);
  expect(status.json().items.find((i: any) => i.locale === "en")).toMatchObject({ status: "draft" });
  expect((await cli(["call", "landing.list", "--field", "x:=nope"])).err).toContain("Not JSON");

  // The write is attributed to the admin in the audit log, like any API call, and marked as made through the CLI.
  const [boss_] = await db.select({ id: schema.actors.id }).from(schema.actors).where(and(eq(schema.actors.communityId, communityId), eq(schema.actors.email, boss.toLowerCase())));
  const audits = await db.select().from(schema.auditLog).where(and(eq(schema.auditLog.actorId, boss_!.id), eq(schema.auditLog.communityId, communityId)));
  const landing = audits.filter((a) => a.action.startsWith("landing."));
  expect(landing.length).toBeGreaterThan(0);
  expect(landing.every((a) => a.via === "cli")).toBe(true);
});

test("landing push saves and publishes a page that '/' then serves to signed-out visitors", async () => {
  const html = `<html><head><title>Acme school</title></head><body><h1 onclick="x()">Welcome to {{brand.name}}</h1></body></html>`;
  const pushed = await cli(["landing", "push", "--locale", "en", "--file", "-", "--publish", "--note", "launch"], { stdin: html });
  expect(pushed.code).toBe(0);
  expect(pushed.err).toContain("warning:");
  expect(pushed.err).toContain("onclick");
  const result = pushed.json();
  expect(result).toMatchObject({ locale: "en", published: { locale: "en", status: "published", publishedVersionId: result.versionId } });

  const home = await (await app.fetch(new Request("http://test/", { headers: { "accept-language": "en" } }))).text();
  expect(home).toContain("Welcome to Acme");
  expect(home).not.toContain("onclick");
  expect(home).toContain("<title>Acme school</title>");

  // A file that is not there, and a member pushing, both fail without publishing anything.
  expect((await cli(["landing", "push", "--locale", "en", "--file", "missing.html"])).code).toBe(1);
  const denied = await cli(["landing", "push", "--locale", "en", "--file", "page.html", "--as", mia, "--publish"], { files: { "page.html": "<p>nope</p>" } });
  expect(denied.code).toBe(1);
  expect(denied.err).toContain("FORBIDDEN");
});
