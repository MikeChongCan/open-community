import { afterAll, beforeAll, expect, test } from "bun:test";
import { and, eq, sql } from "drizzle-orm";
import { admitMember, deliverWelcomeDm, issueApiKey } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";
import { translate } from "@terminus/i18n/server";

/** Server text as members of the test community read it (its default language, zh-CN), whatever the catalogs hold. */
const zh = (id: string, values?: Record<string, unknown>) => translate("zh-CN", { id }, values);

/** New-member activation (#11): welcome DM, Get Started checklist, key moments, rules, public About, sidebar links. */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
let app: ReturnType<typeof createApp>;
let s: Awaited<ReturnType<typeof seed>>;
let slug: string;
let n = 0;

async function call(key: string | null, method: string, path: string, body?: unknown) {
  const res = await app.fetch(
    new Request(`http://test${path.startsWith("/api/") ? path : `/api/v1${path}`}`, {
      method,
      headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, json: (await res.json()) as any };
}

const doc = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

/** A newly admitted member (open spaces, welcome DM scheduled), with an API key. */
async function newcomer(name: string, extra: Partial<typeof schema.actors.$inferInsert> = {}) {
  const handle = `${name.toLowerCase()}${n++}`;
  const [actor] = await db
    .insert(schema.actors)
    .values({ communityId: s.communityId, kind: "human", handle, displayName: name, email: `${handle}@onboarding.test`, ...extra })
    .returning();
  await db.transaction((tx) => admitMember(tx, actor!));
  return { ...actor!, key: await issueApiKey(db, { actorId: actor!.id, name: "test", scopes: { actions: ["*"] } }) };
}

const dueEvents = (actorId: string) =>
  db
    .select()
    .from(schema.outboxEvents)
    .where(and(eq(schema.outboxEvents.type, "welcome_dm.due"), sql`${schema.outboxEvents.payload}->>'subjectId' = ${actorId}`));

beforeAll(async () => {
  slug = `onboard-${Date.now()}`;
  s = await seed(db, slug);
  app = createApp(db, [], {});
}, 120_000);

test("welcome DM: scheduled 1–5 minutes after admission, sent by the guide agent with variables, no notification, pinned until read", async () => {
  const before = Date.now();
  const lin = await newcomer("Lin");
  const [event] = await dueEvents(lin.id);
  expect(event).toBeDefined();
  const delay = event!.availableAt.getTime() - before;
  expect(delay).toBeGreaterThanOrEqual(60_000 - 5_000);
  expect(delay).toBeLessThanOrEqual(5 * 60_000 + 5_000);

  const result = await deliverWelcomeDm(db, lin.id);
  expect(result.sent).toBe(true);
  const { json: inbox } = await call(lin.key, "GET", "/conversations");
  const welcome = inbox.items.find((c: any) => c.kind === "dm");
  expect(welcome.participants.some((p: any) => p.id === s.actors.agent.id)).toBe(true);
  expect(welcome.lastMessage.excerpt).toContain(zh("Hi {name}, welcome to {community}! I'm the community guide. Start by completing your profile and saying hello in the introductions space. If you have any questions, just reply to me.", { name: "Lin", community: "Demo Community" }).slice(0, 8));
  expect(welcome.lastMessage.excerpt).toContain("Demo Community");
  expect(welcome.pinned).toBe(true);
  expect(inbox.items[0].id).toBe(welcome.id);
  // No notification at all: no push, no email, nothing in the bell.
  const notes = await db.select().from(schema.notifications).where(eq(schema.notifications.recipientId, lin.id));
  expect(notes).toHaveLength(0);

  // Read: no longer pinned.
  await call(lin.key, "POST", `/conversations/${welcome.id}/read`, {});
  const after = (await call(lin.key, "GET", "/conversations")).json.items.find((c: any) => c.id === welcome.id);
  expect(after.pinned).toBe(false);

  // Delivered twice (at-least-once outbox): the conversation exists, nothing more is sent.
  expect(await deliverWelcomeDm(db, lin.id)).toEqual({ sent: false, reason: "conversation_exists" });
  const messages = (await call(lin.key, "GET", `/conversations/${welcome.id}/messages`)).json.items;
  expect(messages).toHaveLength(1);
});

test("welcome DM: skipped when a conversation exists, when turned off, or when the member refuses DMs; sent despite 'agents may not message me first'", async () => {
  const eager = await newcomer("Eager");
  // The member wrote to the guide before the welcome fell due.
  const dm = await call(eager.key, "POST", "/conversations/dm", { actorId: s.actors.agent.id });
  expect(dm.status).toBe(200);
  expect(await deliverWelcomeDm(db, eager.id)).toEqual({ sent: false, reason: "conversation_exists" });

  const shy = await newcomer("Shy", { allowAgentDms: false });
  expect((await deliverWelcomeDm(db, shy.id)).sent).toBe(true);

  const quiet = await newcomer("Quiet", { allowDms: false });
  expect(await deliverWelcomeDm(db, quiet.id)).toEqual({ sent: false, reason: "dm_restricted" });

  const off = await call(s.keys.admin, "PUT", "/onboarding/settings", { welcomeDm: { enabled: false } });
  expect(off.status).toBe(200);
  const late = await newcomer("Late");
  // Off at admission: nothing is scheduled; off when due: nothing is sent.
  expect(await dueEvents(late.id)).toHaveLength(0);
  expect(await deliverWelcomeDm(db, late.id)).toEqual({ sent: false, reason: "disabled" });
  await call(s.keys.admin, "PUT", "/onboarding/settings", { welcomeDm: { enabled: true } });
});

test("welcome DM settings: admins only, delay 1–5 minutes, sender is an agent or staff, custom template", async () => {
  const mia = s.keys.member;
  expect((await call(mia, "GET", "/onboarding/settings")).status).toBe(403);
  expect((await call(mia, "PUT", "/onboarding/settings", { welcomeDm: { delayMinutes: 3 } })).status).toBe(403);
  // A catch-all agent key is not enough for admin settings.
  expect((await call(s.keys.agent, "GET", "/onboarding/settings")).status).toBe(403);

  const settings = (await call(s.keys.admin, "GET", "/onboarding/settings")).json;
  expect(settings.welcomeDm.senderId).toBeNull();
  expect(settings.effectiveSender.id).toBe(s.actors.agent.id);

  expect((await call(s.keys.admin, "PUT", "/onboarding/settings", { welcomeDm: { delayMinutes: 9 } })).status).toBe(400);
  expect((await call(s.keys.admin, "PUT", "/onboarding/settings", { welcomeDm: { senderId: s.actors.member.id } })).status).toBe(400);

  const updated = await call(s.keys.admin, "PUT", "/onboarding/settings", {
    welcomeDm: { senderId: s.actors.admin.id, delayMinutes: 5, template: "嗨 {名字}，我是{社区名}的管理员。" },
  });
  expect(updated.status).toBe(200);
  const zoe = await newcomer("Zoe");
  const [event] = await dueEvents(zoe.id);
  expect(event!.availableAt.getTime() - Date.now()).toBeGreaterThan(4 * 60_000);
  expect((await deliverWelcomeDm(db, zoe.id)).sent).toBe(true);
  const inbox = (await call(zoe.key, "GET", "/conversations")).json.items;
  const welcome = inbox.find((c: any) => c.participants.some((p: any) => p.id === s.actors.admin.id));
  expect(welcome.lastMessage.excerpt).toBe("嗨 Zoe，我是Demo Community的管理员。");
  await call(s.keys.admin, "PUT", "/onboarding/settings", { welcomeDm: { senderId: null, delayMinutes: 2, template: "你好 {名字}" } });
});

test("Get Started checklist: built-in steps check themselves from data; custom steps are ticked; done or dismissed hides it", async () => {
  const amy = await newcomer("Amy");
  let o = (await call(amy.key, "GET", "/me/onboarding")).json;
  expect(o.checklist.items.map((i: any) => i.kind)).toEqual(["profile", "introduce", "join_space"]);
  expect(o.checklist.doneCount).toBe(0);
  expect(o.checklist.visible).toBe(true);
  expect(o.showWelcome).toBe(true);
  // Agents have no checklist.
  const agentKey = await issueApiKey(db, { actorId: s.actors.agent.id, name: "all", scopes: { actions: ["*"] } });
  expect((await call(agentKey, "GET", "/me/onboarding")).json.checklist.visible).toBe(false);

  await call(amy.key, "PATCH", "/me/profile", { headline: "在杭州做读书会" });
  o = (await call(amy.key, "GET", "/me/onboarding")).json;
  expect(o.checklist.items.find((i: any) => i.kind === "profile").done).toBe(true);

  // Open spaces given on admission do not count; joining one does.
  const [hobby] = await db.insert(schema.spaces).values({ communityId: s.communityId, type: "posts", slug: `hobby-${n++}`, name: "Hobby" }).returning();
  expect((await call(amy.key, "GET", "/me/onboarding")).json.checklist.doneCount).toBe(1);
  expect((await call(amy.key, "POST", `/spaces/${hobby!.id}/join`, {})).status).toBe(200);

  const first = await call(amy.key, "POST", `/spaces/${s.spaces.intros.id}/posts`, { title: "大家好", body: doc("大家好，我是 Amy") });
  expect(first.status).toBe(200);
  o = (await call(amy.key, "GET", "/me/onboarding")).json;
  expect(o.checklist.doneCount).toBe(3);
  expect(o.checklist.complete).toBe(true);
  expect(o.checklist.visible).toBe(false);

  // Key moment 2: the first post, with who can see it, until seen.
  expect(o.firstPost.postId).toBe(first.json.id);
  expect(o.firstPost.audience).toBeGreaterThan(0);
  o = (await call(amy.key, "PATCH", "/me/onboarding", { firstPostSeen: true, welcomeSeen: true })).json;
  expect(o.firstPost).toBeNull();
  expect(o.showWelcome).toBe(false);

  // Admins add a custom step: members tick it; built-in steps cannot be ticked by hand.
  const custom = await call(s.keys.admin, "PUT", "/onboarding/settings", {
    checklist: [
      { kind: "profile", title: "补全资料" },
      { kind: "custom", title: "看一遍入门视频", url: "https://example.com/intro" },
    ],
  });
  expect(custom.status).toBe(200);
  const customId = custom.json.checklist[1].id;
  o = (await call(amy.key, "GET", "/me/onboarding")).json;
  expect(o.checklist.visible).toBe(true);
  expect((await call(amy.key, "PATCH", "/me/onboarding", { item: { id: "profile", done: true } })).status).toBe(400);
  o = (await call(amy.key, "PATCH", "/me/onboarding", { item: { id: customId, done: true } })).json;
  expect(o.checklist.complete).toBe(true);

  // Dismissing hides it before it is done.
  const ben = await newcomer("Ben");
  o = (await call(ben.key, "PATCH", "/me/onboarding", { checklistDismissed: true })).json;
  expect(o.checklist.visible).toBe(false);
  expect(o.checklist.dismissed).toBe(true);
  await call(s.keys.admin, "PUT", "/onboarding/settings", { checklist: null });
});

test("key moment 3: the first reply on a member's first post has its own notification", async () => {
  const cara = await newcomer("Cara");
  const post = (await call(cara.key, "POST", `/spaces/${s.spaces.general.id}/posts`, { title: "Hi", body: doc("我是 Cara") })).json;
  await call(s.keys.member, "POST", `/posts/${post.id}/comments`, { body: doc("欢迎！") });
  await call(s.keys.admin, "POST", `/posts/${post.id}/comments`, { body: doc("欢迎欢迎") });
  const notes = await db.select().from(schema.notifications).where(eq(schema.notifications.recipientId, cara.id)).orderBy(schema.notifications.id);
  expect(notes.map((x) => [x.type, x.data.firstReply ?? false])).toEqual([
    ["post.commented", true],
    ["post.commented", false],
  ]);
});

test("welcome page: three similar people, never agents, hidden members or the viewer", async () => {
  const dan = await newcomer("Dan");
  await newcomer("Hidden", { showInDirectory: false });
  const w = (await call(dan.key, "GET", "/me/welcome")).json;
  expect(w.community.name).toBe("Demo Community");
  expect(w.memberCount).toBeGreaterThanOrEqual(2); // people who signed up (the seed's admin and member; the newcomers here have no account)
  expect(w.similar.length).toBeLessThanOrEqual(3);
  for (const p of w.similar) {
    expect(p.actor.kind).toBe("human");
    expect(p.actor.id).not.toBe(dan.id);
    expect(p.actor.displayName).not.toBe("Hidden");
  }
  expect(w.introSpace.id).toBe(s.spaces.intros.id);
  expect(w.introDraft).toContain("Dan");
});

test("rules: admins edit, members and agents read", async () => {
  expect((await call(s.keys.member, "PUT", "/community/rules", { rules: doc("x") })).status).toBe(403);
  const saved = await call(s.keys.admin, "PUT", "/community/rules", { rules: doc("1. 友善待人") });
  expect(saved.status).toBe(200);
  expect(saved.json.rulesText).toBe("1. 友善待人");
  expect((await call(s.keys.member, "GET", "/community/rules")).json.rulesText).toBe("1. 友善待人");
  // A moderator agent cites them with a key that can read the community.
  const modKey = await issueApiKey(db, { actorId: s.actors.agent.id, name: "moderator", scopes: { actions: ["community.read"] } });
  expect((await call(modKey, "GET", "/community/rules")).json.rulesText).toBe("1. 友善待人");
  expect((await call(s.keys.agent, "GET", "/community/rules")).status).toBe(403);
});

test("public About: readable without signing in, shows the join policy and admins, leaks nothing private", async () => {
  await call(s.keys.admin, "PUT", "/onboarding/settings", { description: "做社群的人在这里交流。" });
  const res = await call(null, "GET", `/api/public/about?community=${slug}`);
  expect(res.status).toBe(200);
  const about = res.json;
  expect(about.name).toBe("Demo Community");
  expect(about.description).toBe("做社群的人在这里交流。");
  expect(about.joinPolicy).toBe("open");
  expect(about.memberCount).toBeGreaterThan(0);
  // Someone invited who never signed in is not a member yet.
  await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", handle: `invited${Date.now()}`, displayName: "Invited", email: `invited${Date.now()}@x.test` });
  expect((await call(null, "GET", `/api/public/about?community=${slug}`)).json.memberCount).toBe(about.memberCount);
  expect(about.admins.map((a: any) => a.handle)).toContain("admin");
  expect(Object.keys(about).sort()).toEqual(["about", "admins", "brandColor", "description", "introVideoUrl", "joinPolicy", "logoUrl", "memberCount", "name", "slug"]);
  for (const a of about.admins) expect(Object.keys(a).sort()).toEqual(["avatarUrl", "displayName", "handle", "headline"]);
  const text = JSON.stringify(about);
  expect(text).not.toContain("@");
  expect(text).not.toContain("Staff");
  expect(text).not.toContain(s.communityId);
  expect(text).not.toContain("友善待人");

  await db.update(schema.communities).set({ joinPolicy: "invite" }).where(eq(schema.communities.id, s.communityId));
  expect((await call(null, "GET", `/api/public/about?community=${slug}`)).json.joinPolicy).toBe("invite");
  await db.update(schema.communities).set({ joinPolicy: "open" }).where(eq(schema.communities.id, s.communityId));
  expect((await call(null, "GET", "/api/public/about?community=no-such-community")).status).toBe(404);
  // The authenticated API is still authenticated.
  expect((await call(null, "GET", "/community/about")).status).toBe(401);
});

test("sidebar links: admins add, edit and remove; members read; only http(s) or relative links", async () => {
  expect((await call(s.keys.member, "POST", "/community/links", { label: "x", url: "https://x.test" })).status).toBe(403);
  expect((await call(s.keys.admin, "POST", "/community/links", { label: "x", url: "javascript:alert(1)" })).status).toBe(400);
  const created = await call(s.keys.admin, "POST", "/community/links", { label: "入门视频", url: "https://example.com/v", emoji: "🎬" });
  expect(created.status).toBe(200);
  const link = created.json.items[0];
  const edited = await call(s.keys.admin, "PATCH", `/community/links/${link.id}`, { label: "新手视频" });
  expect(edited.json.items[0].label).toBe("新手视频");
  expect((await call(s.keys.member, "GET", "/community/links")).json.items).toHaveLength(1);
  expect((await call(s.keys.admin, "DELETE", `/community/links/${link.id}`)).json.items).toHaveLength(0);
});

// Test files share one Postgres; give the connections back for the files after this one.
afterAll(() => db.$client.end());
