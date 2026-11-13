import { afterAll, beforeAll, expect, test } from "bun:test";
import { createAuth } from "@terminus/auth";
import { createDb, schema } from "@terminus/db";
import { eq } from "drizzle-orm";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const origin = "http://localhost:5173";
let a: Awaited<ReturnType<typeof seed>>;
let b: Awaited<ReturnType<typeof seed>>;
let app: ReturnType<typeof createApp>;
let n = 0;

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
const signUp = async (name: string) => {
  const email = `${name}-${Date.now()}-${n++}@example.com`;
  const res = await authPost("/sign-up/email", { email, password: "password123", name });
  return { cookie: cookieOf(res), email };
};
const doc = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
const setPolicy = (admin: Auth, policy: "open" | "approval" | "invite") => call(admin, "PUT", "/join/settings", { policy, questions: [] });
const actorsOf = async (email: string) => {
  const [user] = await db.select().from(schema.users).where(eq(schema.users.email, email));
  return db.select().from(schema.actors).where(eq(schema.actors.userId, user!.id));
};

beforeAll(async () => {
  const t = Date.now();
  a = await seed(db, `mc-a-${t}`);
  b = await seed(db, `mc-b-${t}`);
  const auth = createAuth({ db, baseURL: "http://test", secret: "test-secret-test-secret-test-secret", trustedOrigins: [origin], communitySlug: `mc-a-${t}` });
  app = createApp(db, [], { auth, corsOrigins: [origin] });
});

test("signing in never adds a member to another community; a member of only B works in B", async () => {
  const adminB = await signIn(b.logins.admin);
  const me = await call(adminB, "GET", "/me");
  expect(me.json).toMatchObject({ communityId: b.communityId, role: "admin", community: { id: b.communityId, name: "Demo Community" } });
  await call(adminB, "GET", "/spaces");
  expect(await actorsOf(b.logins.admin.email)).toHaveLength(1);
  expect((await call(adminB, "GET", "/me/communities")).json).toMatchObject({ activeCommunityId: b.communityId, items: [{ id: b.communityId, role: "admin" }] });
});

test("admin in A, member in B: role follows the switch, and each community's content stays out of the other", async () => {
  const adminA = await signIn(a.logins.admin);
  expect((await call(adminA, "GET", "/me")).json).toMatchObject({ communityId: a.communityId, role: "admin" });
  const postA = (await call(adminA, "POST", `/spaces/${a.spaces.general.id}/posts`, { title: "In A", body: doc("only for A") })).json;

  const joined = await call(adminA, "POST", "/communities/join", { slug: (await call(await signIn(b.logins.admin), "GET", "/me")).json.community.slug });
  expect(joined.json).toMatchObject({ communityId: b.communityId, role: "member", status: "active" });
  expect((await call(adminA, "GET", "/me")).json).toMatchObject({ communityId: b.communityId, role: "member" });
  const mine = (await call(adminA, "GET", "/me/communities")).json;
  expect(mine.activeCommunityId).toBe(b.communityId);
  expect(mine.items.map((c: any) => [c.id, c.role])).toEqual([
    [a.communityId, "admin"],
    [b.communityId, "member"],
  ]);

  expect((await call(adminA, "GET", `/posts/${postA.id}`)).status).toBe(404);
  expect((await call(adminA, "GET", `/spaces/${a.spaces.general.id}`)).status).toBe(404);
  expect((await call(adminA, "GET", `/members/${a.actors.member.id}/profile`)).status).toBe(404);
  expect((await call(adminA, "GET", "/spaces")).json.spaces.map((s: any) => s.id)).not.toContain(a.spaces.general.id);
  expect((await call(adminA, "GET", `/spaces/${b.spaces.general.id}`)).status).toBe(200);
  expect((await call(adminA, "GET", "/invite-links")).status).toBe(403);
  const postB = (await call(adminA, "POST", `/spaces/${b.spaces.general.id}/posts`, { title: "In B", body: doc("only for B") })).json;

  for (let i = 0; i < 2; i++) {
    expect((await call(adminA, "PUT", "/me/active-community", { communityId: a.communityId })).json).toEqual({
      activeCommunityId: a.communityId,
      actorId: a.actors.admin.id,
      role: "admin",
      status: "active",
    });
  }
  expect((await call(adminA, "GET", "/me")).json).toMatchObject({ communityId: a.communityId, role: "admin" });
  expect((await call(adminA, "GET", "/invite-links")).status).toBe(200);
  expect((await call(adminA, "GET", `/posts/${postB.id}`)).status).toBe(404);
  expect((await call(adminA, "GET", `/spaces/${b.spaces.general.id}`)).status).toBe(404);
  expect((await call(adminA, "GET", `/members/${b.actors.member.id}/profile`)).status).toBe(404);
  expect((await call(adminA, "GET", `/posts/${postA.id}`)).status).toBe(200);
});

test("an API key stays in its community whatever its owner's session does, and cannot switch or join", async () => {
  const miaA = await signIn(a.logins.member);
  await call(miaA, "POST", "/communities/join", { slug: (await db.select().from(schema.communities).where(eq(schema.communities.id, b.communityId)))[0]!.slug });
  expect((await call(miaA, "GET", "/me")).json.communityId).toBe(b.communityId);
  const key = { key: a.keys.member };
  expect((await call(key, "GET", "/me")).json).toMatchObject({ id: a.actors.member.id, communityId: a.communityId });
  expect((await call(key, "GET", `/spaces/${b.spaces.general.id}`)).status).toBe(404);
  expect((await call(key, "PUT", "/me/active-community", { communityId: b.communityId })).status).toBe(403);
  expect((await call(key, "GET", "/me/communities")).status).toBe(403);
  expect((await call(key, "POST", "/communities/join", { slug: "anything" })).status).toBe(403);
  expect((await call(key, "GET", "/me")).json.communityId).toBe(a.communityId);
});

test("two sessions of one person keep their own community; switching to a community without a member is not found", async () => {
  const first = await signIn(a.logins.member);
  const second = await signIn(a.logins.member);
  expect((await call(first, "PUT", "/me/active-community", { communityId: a.communityId })).status).toBe(200);
  expect((await call(second, "PUT", "/me/active-community", { communityId: b.communityId })).status).toBe(200);
  expect((await call(first, "GET", "/me")).json.communityId).toBe(a.communityId);
  expect((await call(second, "GET", "/me")).json.communityId).toBe(b.communityId);

  const loner = await signUp("loner");
  expect((await call(loner, "PUT", "/me/active-community", { communityId: b.communityId })).json).toMatchObject({ code: "NOT_FOUND" });
  expect((await call(loner, "PUT", "/me/active-community", { communityId: crypto.randomUUID() })).status).toBe(404);
  expect((await call(loner, "GET", "/me")).json.communityId).toBe(a.communityId);
  expect((await call(loner, "POST", "/communities/join", { slug: "no-such-community" })).status).toBe(404);
});

test("a ban in A leaves B alone: the session moves to B and A cannot be switched to or rejoined", async () => {
  const adminA = await signIn(a.logins.admin);
  await call(adminA, "PUT", "/me/active-community", { communityId: a.communityId });
  const person = await signUp("dual");
  const slugB = (await call(await signIn(b.logins.admin), "GET", "/me")).json.community.slug;
  expect((await call(person, "POST", "/communities/join", { slug: slugB })).json.status).toBe("active");
  await call(person, "PUT", "/me/active-community", { communityId: a.communityId });
  const actorA = (await call(person, "GET", "/me")).json.id;
  expect((await call(adminA, "PUT", `/members/${actorA}/status`, { status: "banned" })).status).toBe(200);

  expect((await call(person, "GET", "/me")).json).toMatchObject({ communityId: b.communityId, status: "active" });
  expect((await call(person, "GET", `/spaces/${b.spaces.general.id}`)).status).toBe(200);
  expect((await call(person, "GET", "/me/communities")).json.items.map((c: any) => c.id)).toEqual([b.communityId]);
  expect((await call(person, "PUT", "/me/active-community", { communityId: a.communityId })).status).toBe(404);
  const slugA = (await call(adminA, "GET", "/me")).json.community.slug;
  expect((await call(person, "POST", "/communities/join", { slug: slugA })).json).toMatchObject({ code: "FORBIDDEN", data: { reason: "COMMUNITY_REMOVED_YOU" } });
});

test("joining follows the target community's policy: approval leaves you pending there, invite-only needs a code", async () => {
  const adminB = await signIn(b.logins.admin);
  const slugB = (await call(adminB, "GET", "/me")).json.community.slug;
  try {
    await setPolicy(adminB, "approval");
    const applicant = await signUp("applicant");
    expect((await call(applicant, "POST", "/communities/join", { slug: slugB })).json).toMatchObject({ communityId: b.communityId, status: "pending" });
    expect((await call(applicant, "GET", "/me")).json).toMatchObject({ communityId: b.communityId, status: "pending" });
    expect((await call(applicant, "GET", "/join")).status).toBe(200);
    expect((await call(applicant, "GET", "/spaces")).json.code).toBe("PENDING_APPROVAL");
    expect((await call(applicant, "GET", "/me/communities")).json.items.map((c: any) => [c.id, c.status])).toEqual([
      [a.communityId, "active"],
      [b.communityId, "pending"],
    ]);
    expect((await call(applicant, "PUT", "/me/active-community", { communityId: a.communityId })).status).toBe(200);
    expect((await call(applicant, "GET", "/spaces")).status).toBe(200);

    await setPolicy(adminB, "invite");
    const outsider = await signUp("outsider");
    expect((await call(outsider, "POST", "/communities/join", { slug: slugB })).json).toMatchObject({ code: "FORBIDDEN", data: { reason: "COMMUNITY_INVITE_ASK_ADMIN_INVITE_LINK" } });
    expect(await actorsOf(outsider.email)).toHaveLength(1);
    const link = (await call(adminB, "POST", "/invite-links", {})).json;
    const joined = await call(outsider, "POST", "/communities/join", { inviteToken: link.token });
    expect(joined.json).toMatchObject({ communityId: b.communityId, status: "active", role: "member" });
    expect((await call(outsider, "GET", `/spaces/${b.spaces.general.id}`)).status).toBe(200);
    expect((await call(adminB, "GET", "/invite-links")).json.items.find((l: any) => l.id === link.id).useCount).toBe(1);
  } finally {
    await setPolicy(adminB, "open");
  }
});

test("accepting B's invite link while working in A joins B and switches to it", async () => {
  const adminB = await signIn(b.logins.admin);
  await setPolicy(adminB, "invite");
  try {
    const link = (await call(adminB, "POST", "/invite-links", {})).json;
    const person = await signUp("invited");
    expect((await call(person, "GET", "/me")).json.communityId).toBe(a.communityId);
    const accepted = await call(person, "POST", "/invites/accept", { token: link.token });
    expect(accepted.json).toMatchObject({ ok: true, communityId: b.communityId });
    expect((await call(person, "GET", "/me")).json).toMatchObject({ communityId: b.communityId, status: "active" });
    const adminA = await signIn(a.logins.admin);
    await call(adminA, "PUT", "/me/active-community", { communityId: a.communityId });
    const linkA = (await call(adminA, "POST", "/invite-links", {})).json;
    await call(person, "PUT", "/me/active-community", { communityId: a.communityId });
    expect((await call(person, "POST", "/invites/accept", { token: linkA.token })).json).toEqual({ ok: true, gainedSpaceIds: [], communityId: a.communityId });
  } finally {
    await setPolicy(adminB, "open");
  }
});

afterAll(() => db.$client.end());
