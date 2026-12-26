import { afterAll, beforeAll, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { createAuth } from "@terminus/auth";
import { deleteMyAccount, recordPaidAccessEnded } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/** Account deletion (#57, App Store 5.1.1(v)): a member deletes their own account from the apps. */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const origin = "http://localhost:5173";
let s: Awaited<ReturnType<typeof seed>>;
let app: ReturnType<typeof createApp>;

type Auth = { cookie?: string; key?: string };
const call = async (auth: Auth, method: string, path: string, body?: unknown) => {
  const res = await app.fetch(
    new Request(`http://test/api/v1${path}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: {
        "content-type": "application/json",
        origin,
        ...(auth.cookie ? { cookie: auth.cookie } : {}),
        ...(auth.key ? { authorization: `Bearer ${auth.key}` } : {}),
      },
    }),
  );
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
};
const cookieOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
const authPost = (path: string, body: unknown) =>
  app.fetch(new Request(`http://test/api/auth${path}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", origin } }));
const signIn = async (login: { email: string; password: string }) => ({ cookie: cookieOf(await authPost("/sign-in/email", login)) });
const doc = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

beforeAll(async () => {
  const slug = `deletion-${Date.now()}`;
  s = await seed(db, slug);
  const auth = createAuth({ db, baseURL: "http://test", secret: "test-secret-test-secret-test-secret", trustedOrigins: [origin], communitySlug: slug });
  app = createApp(db, [], { auth, corsOrigins: [origin] });
});

test("a member deletes their account: signed out everywhere, profile scrubbed, content kept as a deleted member, email free to sign up again", async () => {
  const login = s.logins.member;
  const session = await signIn(login);
  const other = await signIn(login);
  const me = (await call(session, "GET", "/me")).json;
  const post = await call(session, "POST", `/spaces/${s.spaces.general.id}/posts`, { title: "Kept", body: doc("my post stays") });
  expect(post.status).toBe(200);
  await call(session, "POST", "/notifications/push-tokens", { token: "ExponentPushToken[deleteme]", platform: "ios" });
  await call(session, "PATCH", "/me/profile", { headline: "Private headline", bio: "Private bio" });

  const check = await call(session, "GET", "/me/account-deletion");
  expect(check.json).toEqual({ email: login.email, soleAdminOf: [] });

  const wrong = await call(session, "POST", "/me/account-deletion", { confirmEmail: "someone@example.com" });
  expect(wrong.status).toBe(400);
  expect(wrong.json.data.reason).toBe("ACCOUNT_DELETION_EMAIL_MISMATCH");

  const done = await call(session, "POST", "/me/account-deletion", { confirmEmail: ` ${login.email.toUpperCase()} ` });
  expect(done.status).toBe(200);
  expect(done.json).toEqual({ deleted: true });

  expect((await call(session, "GET", "/me")).status).toBe(401);
  expect((await call(other, "GET", "/me")).status).toBe(401);
  expect(await db.select().from(schema.users).where(eq(schema.users.email, login.email))).toEqual([]);

  const [actor] = await db.select().from(schema.actors).where(eq(schema.actors.id, me.id));
  expect(actor).toMatchObject({ userId: null, email: null, displayName: "Deleted member", avatarUrl: null, headline: null, bio: null, status: "deactivated" });
  expect(await db.select().from(schema.pushTokens).where(eq(schema.pushTokens.actorId, me.id))).toEqual([]);

  const kept = await call({ key: s.keys.admin }, "GET", `/posts/${post.json.id}`);
  expect(kept.status).toBe(200);
  expect(kept.json.author.displayName).toBe("Deleted member");

  const events = await db.select().from(schema.outboxEvents).where(eq(schema.outboxEvents.type, "actor.deleted"));
  expect(events.filter((e) => (e.payload as any).actorId === me.id).map((e) => e.payload)).toEqual([
    { subjectType: "actor", subjectId: me.id, actorId: me.id, communityId: s.communityId, email: login.email },
  ]);

  const again = await authPost("/sign-up/email", { email: login.email, password: "password123", name: "New me" });
  expect(again.status).toBe(200);
  const fresh = await call({ cookie: cookieOf(again) }, "GET", "/me");
  if (fresh.status === 200) expect(fresh.json.id).not.toBe(me.id);
});

test("running the deletion again once the account is gone changes nothing", async () => {
  const [member] = await db
    .insert(schema.actors)
    .values({ communityId: s.communityId, kind: "human", handle: `ghost${Date.now()}`, displayName: "Ghost" })
    .returning();
  const ctx = { db, viewer: { id: member!.id, communityId: s.communityId, kind: "human" as const, role: "member" as const }, session: { id: "gone", user: { id: "gone-user", name: "Ghost", email: "ghost@example.com", image: null } } };
  const before = await db.$count(schema.outboxEvents, eq(schema.outboxEvents.type, "actor.deleted"));
  expect(await deleteMyAccount(ctx, { confirmEmail: "ghost@example.com" })).toEqual({ deleted: true });
  expect(await deleteMyAccount(ctx, { confirmEmail: "ghost@example.com" })).toEqual({ deleted: true });
  expect(await db.$count(schema.outboxEvents, eq(schema.outboxEvents.type, "actor.deleted"))).toBe(before);
  const [untouched] = await db.select().from(schema.actors).where(eq(schema.actors.id, member!.id));
  expect(untouched!.displayName).toBe("Ghost");
});

test("the only admin of a community cannot delete their account until someone else is admin", async () => {
  const admin = await signIn(s.logins.admin);
  const check = await call(admin, "GET", "/me/account-deletion");
  expect(check.json.soleAdminOf.map((c: any) => c.id)).toEqual([s.communityId]);
  const refused = await call(admin, "POST", "/me/account-deletion", { confirmEmail: s.logins.admin.email });
  expect(refused.status).toBe(409);
  expect(refused.json.data.reason).toBe("ACCOUNT_DELETION_SOLE_ADMIN");
  expect((await call(admin, "GET", "/me")).status).toBe(200);
});

test("API keys cannot delete an account", async () => {
  const res = await call({ key: s.keys.admin }, "POST", "/me/account-deletion", { confirmEmail: s.logins.admin.email });
  expect(res.status).toBe(403);
  expect(res.json.data.reason).toBe("ACCOUNT_DELETION_SIGNED_IN_ONLY");
});

test("account deletion is no MCP tool, and refuses a call that came in over MCP even with an app session", async () => {
  const admin = await signIn(s.logins.admin);
  const res = await app.fetch(
    new Request("http://test/mcp", {
      method: "POST",
      headers: { cookie: admin.cookie, origin, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    }),
  );
  expect(res.status).toBe(200);
  const names: string[] = ((await res.json()) as any).result.tools.map((t: any) => t.name);
  expect(names).toContain("me_updateProfile");
  expect(names).not.toContain("me_deleteAccount");

  const [member] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", handle: `mcp${Date.now()}`, displayName: "Over MCP" }).returning();
  const ctx = { db, via: "mcp" as const, viewer: { id: member!.id, communityId: s.communityId, kind: "human" as const, role: "member" as const }, session: { id: "x", user: { id: "mcp-user", name: "M", email: "mcp@example.com", image: null } } };
  await expect(deleteMyAccount(ctx, { confirmEmail: "mcp@example.com" })).rejects.toMatchObject({ reason: "ACCOUNT_DELETION_SIGNED_IN_ONLY" });
});

/** A person with a sign-in account and a member in the community, as a procedure context (no HTTP). */
async function personIn(communityId: string, role: "admin" | "member", tag: string) {
  const email = `${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
  const [user] = await db.insert(schema.users).values({ id: crypto.randomUUID(), name: tag, email }).returning();
  const [actor] = await db.insert(schema.actors).values({ communityId, kind: "human", handle: `${tag}${Math.random().toString(36).slice(2, 10)}`, displayName: tag, role, userId: user!.id }).returning();
  const ctx = { db, viewer: { id: actor!.id, communityId, kind: "human" as const, role }, session: { id: `s-${actor!.id}`, user: { id: user!.id, name: tag, email, image: null } } };
  return { email, user: user!, actor: actor!, ctx };
}

test("two admins deleting their accounts at the same moment leave the community one admin", async () => {
  const other = await seed(db, `deletion-race-${Date.now()}`);
  await db.update(schema.actors).set({ role: "member" }).where(eq(schema.actors.id, other.actors.admin.id));
  const a = await personIn(other.communityId, "admin", "ada");
  const b = await personIn(other.communityId, "admin", "bo");
  const results = await Promise.allSettled([deleteMyAccount(a.ctx, { confirmEmail: a.email }), deleteMyAccount(b.ctx, { confirmEmail: b.email })]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
  expect(refused.reason).toMatchObject({ reason: "ACCOUNT_DELETION_SOLE_ADMIN" });
  const admins = await db.select().from(schema.actors).where(and(eq(schema.actors.communityId, other.communityId), eq(schema.actors.role, "admin"), eq(schema.actors.status, "active")));
  expect(admins).toHaveLength(1);
});

test("a deletion in flight does not stop other work in the same community from inserting rows that reference it", async () => {
  const who = await personIn(s.communityId, "member", "holder");
  await db.insert(schema.recentSearches).values({ actorId: who.actor.id, query: "held" });
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const locked = new Promise<void>((resolve) => {
    void db.transaction(async (tx) => {
      await tx.select().from(schema.recentSearches).where(eq(schema.recentSearches.actorId, who.actor.id)).for("update");
      resolve();
      await held;
    });
  });
  await locked;
  const deleting = deleteMyAccount(who.ctx, { confirmEmail: who.email });
  await Bun.sleep(300);
  const insert = db.insert(schema.spaces).values({ communityId: s.communityId, name: "During deletion", slug: `during-${Date.now()}`, type: "posts", visibility: "open" });
  const outcome = await Promise.race([insert.then(() => "inserted"), Bun.sleep(3000).then(() => "blocked")]);
  release();
  await deleting;
  expect(outcome).toBe("inserted");
});

test("a stalled or failing Apple token revocation neither blocks nor stops the deletion", async () => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const env = { APPLE_CLIENT_ID: "com.example.web", APPLE_TEAM_ID: "TEAM123456", APPLE_KEY_ID: "KEY1234567", APPLE_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try {
    const p = await personIn(s.communityId, "member", "apple");
    await db.insert(schema.accounts).values({ id: crypto.randomUUID(), accountId: "apple-sub", providerId: "apple", userId: p.user.id, refreshToken: "r-token" });
    const signals: (AbortSignal | null | undefined)[] = [];
    const stalled = ((_url: string, init?: RequestInit) => {
      signals.push(init?.signal);
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
    }) as unknown as typeof fetch;
    const deletion = deleteMyAccount(p.ctx, { confirmEmail: p.email }, { fetch: stalled });
    for (let i = 0; i < 100 && signals.length === 0; i++) await Bun.sleep(20);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    expect(await db.select().from(schema.users).where(eq(schema.users.id, p.user.id))).toEqual([]);
    expect(await deletion).toEqual({ deleted: true });
  } finally {
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
}, 30_000);

test("deletion forgets search history, course enrollments and group conversations, and the deleted member is never notified again", async () => {
  const p = await personIn(s.communityId, "member", "gone");
  const friend = await personIn(s.communityId, "member", "friend");
  const course = await call({ key: s.keys.admin }, "POST", "/courses", { name: `Bought ${Date.now()}`, visibility: "open", access: "paid" });
  expect(course.status).toBe(200);
  await db.insert(schema.courseEnrollments).values({ courseId: course.json.id, actorId: p.actor.id, source: "purchase" });
  await db.insert(schema.recentSearches).values({ actorId: p.actor.id, query: "my private search" });
  const [group] = await db.insert(schema.chatRooms).values({ communityId: s.communityId, kind: "group", title: "Trio", createdById: friend.actor.id }).returning();
  const [dm] = await db.insert(schema.chatRooms).values({ communityId: s.communityId, kind: "dm", dmKey: `${p.actor.id}:${friend.actor.id}`, createdById: friend.actor.id }).returning();
  await db.insert(schema.chatParticipants).values([group!, dm!].flatMap((r) => [{ roomId: r.id, actorId: p.actor.id }, { roomId: r.id, actorId: friend.actor.id }]));
  const [root] = await db.insert(schema.chatMessages).values({ roomId: group!.id, authorId: friend.actor.id, body: doc("hi") as never, bodyText: "hi" }).returning();
  await db.insert(schema.chatReadStates).values({ roomId: group!.id, actorId: p.actor.id, lastReadMessageId: root!.id });
  await db.insert(schema.chatThreadFollows).values({ rootId: root!.id, actorId: p.actor.id });

  const [stuck] = await db
    .insert(schema.outboxEvents)
    .values({ type: "purchase.completed", payload: { actorId: p.actor.id, communityId: s.communityId, email: p.email, orderId: "o-stuck" }, failedAt: new Date() })
    .returning();

  expect(await deleteMyAccount(p.ctx, { confirmEmail: p.email })).toEqual({ deleted: true });

  const [scrubbed] = await db.select().from(schema.outboxEvents).where(eq(schema.outboxEvents.id, stuck!.id));
  expect(scrubbed!.payload).toEqual({ actorId: p.actor.id, communityId: s.communityId, orderId: "o-stuck" });

  const mine = <T extends { actorId: any }>(table: any) => db.select().from(table).where(eq(table.actorId, p.actor.id)) as Promise<T[]>;
  expect(await mine(schema.courseEnrollments)).toEqual([]);
  expect(await mine(schema.recentSearches)).toEqual([]);
  expect(await mine(schema.chatReadStates)).toEqual([]);
  expect(await mine(schema.chatThreadFollows)).toEqual([]);
  expect((await mine<{ roomId: string; actorId: string }>(schema.chatParticipants)).map((r) => r.roomId)).toEqual([dm!.id]);

  await recordPaidAccessEnded(db, { communityId: s.communityId, actorId: p.actor.id, targets: [{ type: "course", id: course.json.id }] });
  expect(await db.select().from(schema.notifications).where(eq(schema.notifications.recipientId, p.actor.id))).toEqual([]);
});

afterAll(async () => {
  await db.$client.end();
});
