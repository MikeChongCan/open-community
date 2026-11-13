import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { issueApiKey } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/** DM and chat safety (#6): blocks, DMs off, agents not DMing first, new-member threshold, reports, group mentions, chat history. */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const app = createApp(db);
let s: Awaited<ReturnType<typeof seed>>;
let admin: string;
let agentKey: string;
let n = 0;

async function call(key: string, method: string, path: string, body?: unknown) {
  const res = await app.fetch(
    new Request(`http://test/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, json: (await res.json()) as any };
}

const doc = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

async function member(name: string, role: "member" | "moderator" | "admin" = "member") {
  const [actor] = await db
    .insert(schema.actors)
    .values({ communityId: s.communityId, kind: "human", handle: `${name}${n++}`, displayName: name, role, joinedAt: new Date(Date.now() - 30 * 86_400_000) })
    .returning();
  return { id: actor!.id, key: await issueApiKey(db, { actorId: actor!.id, name: "test", scopes: { actions: ["*"] } }) };
}

const dm = async (from: { key: string }, to: { id: string }) => call(from.key, "POST", "/conversations/dm", { actorId: to.id });
const send = (key: string, roomId: string, text: string, extra: Record<string, unknown> = {}) =>
  call(key, "POST", `/conversations/${roomId}/messages`, { body: doc(text), ...extra });
const inboxIds = async (key: string) => (await call(key, "GET", "/conversations")).json.items.map((c: any) => c.id);
const notes = async (key: string) => (await call(key, "GET", "/notifications")).json.items as any[];
const adminMe = () => ({ id: s.actors.admin.id, key: admin });

beforeAll(async () => {
  s = await seed(db, `dmsafety-${Date.now()}`);
  admin = s.keys.admin;
  agentKey = await issueApiKey(db, { actorId: s.actors.agent.id, name: "chat", scopes: { actions: ["chat.*", "reports.create"] } });
});

test("blocking stops 1:1 DMs both ways, silently; group DMs are unaffected; admins and moderators cannot be blocked", async () => {
  const ann = await member("ann");
  const bob = await member("bob");
  const cy = await member("cy");
  const roomId = (await dm(ann, bob)).json.id;
  await send(bob.key, roomId, "hey");

  expect((await call(ann.key, "POST", "/chat/blocks", { actorId: bob.id })).status).toBe(200);
  expect((await call(ann.key, "GET", "/chat/blocks")).json.items.map((b: any) => b.actor.id)).toEqual([bob.id]);
  // Neither side can write; the conversation stays and says why.
  const blocked = await send(bob.key, roomId, "hello?");
  expect(blocked.status).toBe(403);
  expect((await call(bob.key, "GET", `/conversations/${roomId}`)).json).toMatchObject({ canWrite: false, restriction: "blocked_you" });
  expect((await call(ann.key, "GET", `/conversations/${roomId}`)).json).toMatchObject({ canWrite: false, restriction: "blocked_by_you" });
  expect((await send(ann.key, roomId, "bye")).status).toBe(403);
  expect((await call(bob.key, "GET", `/conversations/${roomId}/messages`)).status).toBe(200);
  // Bob is not told.
  expect((await notes(bob.key)).some((x) => x.type.includes("block"))).toBe(false);
  // The people picker shows it; a new DM cannot be started either way (new pair: cy blocks bob first).
  expect((await call(cy.key, "POST", "/chat/blocks", { actorId: bob.id })).status).toBe(200);
  expect((await dm(bob, cy)).status).toBe(403);
  const people = (await call(bob.key, "GET", `/chat/people?q=cy`)).json.items;
  expect(people.find((p: any) => p.id === cy.id).restriction).toBe("blocked_you");

  // Group DMs ignore blocks.
  const group = (await call(cy.key, "POST", "/conversations/group", { actorIds: [ann.id, bob.id] })).json.id;
  expect((await send(bob.key, group, "in the group")).status).toBe(200);
  expect((await send(ann.key, group, "fine here")).status).toBe(200);

  // Staff cannot be blocked; agents can.
  const mod = await member("mod", "moderator");
  expect((await call(ann.key, "POST", "/chat/blocks", { actorId: s.actors.admin.id })).status).toBe(403);
  expect((await call(ann.key, "POST", "/chat/blocks", { actorId: mod.id })).status).toBe(403);
  expect((await call(ann.key, "POST", "/chat/blocks", { actorId: ann.id })).status).toBe(400);
  expect((await call(ann.key, "POST", "/chat/blocks", { actorId: s.actors.agent.id })).status).toBe(200);
  expect((await call(agentKey, "POST", "/conversations/dm", { actorId: ann.id })).status).toBe(403);
  // Authors carry their role, so the apps offer 屏蔽 only where the server allows it.
  const withAdmin = (await dm(adminMe(), ann)).json.id;
  expect((await send(admin, withAdmin, "hi from staff")).status).toBe(200);
  const authors = (await call(ann.key, "GET", `/conversations/${withAdmin}/messages`)).json.items.map((m: any) => m.author);
  expect(authors).toContainEqual(expect.objectContaining({ id: s.actors.admin.id, role: "admin" }));

  expect((await call(ann.key, "DELETE", `/chat/blocks/${bob.id}`)).status).toBe(200);
  expect((await send(bob.key, roomId, "friends again")).status).toBe(200);
});

test("turning DMs off hides conversations except with admins and moderators, who can still reach and be answered", async () => {
  const ann = await member("ann");
  const bob = await member("bob");
  const roomId = (await dm(bob, ann)).json.id;
  await send(bob.key, roomId, "hi ann");
  const staffRoom = (await dm(adminMe(), ann)).json.id;

  const settings = await call(ann.key, "PUT", "/chat/settings", { allowDms: false });
  expect(settings.json).toMatchObject({ allowDms: false, restriction: "dms_off" });
  const annInbox = await inboxIds(ann.key);
  expect(annInbox).not.toContain(roomId);
  expect(annInbox).toContain(staffRoom);
  expect((await call(ann.key, "GET", `/conversations/${roomId}/messages`)).status).toBe(404);
  expect((await dm(ann, bob)).status).toBe(403);
  // Bob still sees the conversation but cannot write.
  expect((await call(bob.key, "GET", `/conversations/${roomId}`)).json).toMatchObject({ canWrite: false, restriction: "their_dms_off" });
  expect((await send(bob.key, roomId, "still there?")).status).toBe(403);
  expect((await call(bob.key, "GET", "/chat/people?q=ann")).json.items.find((p: any) => p.id === ann.id).restriction).toBe("their_dms_off");
  // Admin messages arrive and can be answered.
  expect((await send(admin, staffRoom, "a note from the admins")).status).toBe(200);
  expect((await send(ann.key, staffRoom, "thanks!")).status).toBe(200);
  // Group DMs: Ann cannot be added by members, and is reachable in a group started by staff.
  const cy = await member("cy");
  expect((await call(cy.key, "POST", "/conversations/group", { actorIds: [ann.id, bob.id] })).status).toBe(403);
  const staffGroup = (await call(admin, "POST", "/conversations/group", { actorIds: [ann.id, bob.id] })).json.id;
  expect((await send(ann.key, staffGroup, "here")).status).toBe(200);

  await call(ann.key, "PUT", "/chat/settings", { allowDms: true });
  expect(await inboxIds(ann.key)).toContain(roomId);
  expect((await send(bob.key, roomId, "welcome back")).status).toBe(200);
});

test("admins turn DMs off for one member or the whole community", async () => {
  const ann = await member("ann");
  const bob = await member("bob");
  const mod = await member("mod", "moderator");
  expect((await call(ann.key, "PUT", `/members/${bob.id}/dms`, { disabled: true })).status).toBe(403);
  expect((await call(mod.key, "PUT", `/members/${bob.id}/dms`, { disabled: true })).status).toBe(403);
  expect((await call(admin, "PUT", `/members/${bob.id}/dms`, { disabled: true })).json).toEqual({ ok: true, disabled: true });
  expect((await call(admin, "GET", "/members")).json.items.find((m: any) => m.actor.id === bob.id).dmsDisabled).toBe(true);
  expect((await call(bob.key, "GET", "/chat/settings")).json).toMatchObject({ disabledByAdmin: true, restriction: "dms_disabled" });
  expect((await dm(bob, ann)).status).toBe(403);
  expect((await dm(ann, bob)).status).toBe(403);
  expect((await dm(bob, mod)).status).toBe(200);
  await call(admin, "PUT", `/members/${bob.id}/dms`, { disabled: false });
  expect((await dm(bob, ann)).status).toBe(200);

  expect((await call(ann.key, "PUT", "/chat/community-settings", { dmsEnabled: false })).status).toBe(403);
  expect((await call(admin, "PUT", "/chat/community-settings", { dmsEnabled: false })).json).toMatchObject({ dmsEnabled: false });
  try {
    const cy = await member("cy");
    expect((await dm(cy, ann)).status).toBe(403);
    expect((await call(cy.key, "GET", "/chat/settings")).json.restriction).toBe("community_dms_off");
    // Staff conversations keep working both ways.
    const toAdmin = await dm(cy, adminMe());
    expect(toAdmin.status).toBe(200);
    expect((await send(cy.key, toAdmin.json.id, "question for the admins")).status).toBe(200);
    expect((await dm(mod, cy)).status).toBe(200);
  } finally {
    await call(admin, "PUT", "/chat/community-settings", { dmsEnabled: true });
  }
});

test("members can say agents may not DM them first; once they write, the agent can answer", async () => {
  const ann = await member("ann");
  await call(ann.key, "PUT", "/chat/settings", { allowAgentDms: false });
  expect((await call(agentKey, "POST", "/conversations/dm", { actorId: ann.id })).status).toBe(403);
  expect((await call(agentKey, "GET", "/chat/people?q=ann")).json.items.find((p: any) => p.id === ann.id).restriction).toBe("agent_not_invited");
  // Ann opens the conversation herself: the agent may answer once she has written.
  const roomId = (await dm(ann, { id: s.actors.agent.id })).json.id;
  expect((await send(agentKey, roomId, "Hi! Need help?")).status).toBe(403);
  await send(ann.key, roomId, "Can you help me find the book club?");
  expect((await send(agentKey, roomId, "Sure, it is in #events.")).status).toBe(200);
  // An agent cannot pull her into a group either.
  const bob = await member("bob");
  expect((await call(agentKey, "POST", "/conversations/group", { actorIds: [ann.id, bob.id] })).status).toBe(403);
  // Members who did not opt out still hear from agents first.
  expect((await call(agentKey, "POST", "/conversations/dm", { actorId: bob.id })).status).toBe(200);
});

test("new members wait N days before DMing other members (admins, moderators and agents are reachable)", async () => {
  const old = await member("old");
  const [fresh] = await db
    .insert(schema.actors)
    .values({ communityId: s.communityId, kind: "human", handle: `fresh${n++}`, displayName: "fresh" })
    .returning();
  const newbie = { id: fresh!.id, key: await issueApiKey(db, { actorId: fresh!.id, name: "t", scopes: { actions: ["*"] } }) };
  await call(admin, "PUT", "/chat/community-settings", { dmMinDaysSinceJoin: 3 });
  try {
    expect((await dm(newbie, old)).status).toBe(403);
    expect((await call(newbie.key, "POST", "/conversations/group", { actorIds: [old.id, (await member("x")).id] })).status).toBe(403);
    expect((await dm(newbie, adminMe())).status).toBe(200);
    expect((await dm(newbie, { id: s.actors.agent.id })).status).toBe(200);
    // Others can still reach the newcomer, and the newcomer can answer.
    const room = (await dm(old, newbie)).json.id;
    await send(old.key, room, "welcome!");
    expect((await send(newbie.key, room, "thanks")).status).toBe(403);
    await db.update(schema.actors).set({ joinedAt: new Date(Date.now() - 4 * 86_400_000) }).where(eq(schema.actors.id, newbie.id));
    expect((await send(newbie.key, room, "thanks")).status).toBe(200);
  } finally {
    await call(admin, "PUT", "/chat/community-settings", { dmMinDaysSinceJoin: 0 });
  }
});

test("reports: DM and chat messages (and posts, members) go to one queue that admins and moderators review", async () => {
  const ann = await member("ann");
  const bob = await member("bob");
  const eve = await member("eve");
  const mod = await member("mod", "moderator");
  const roomId = (await dm(bob, ann)).json.id;
  const spam = (await send(bob.key, roomId, "加我微信领 300 套运营模板")).json;

  const report = await call(ann.key, "POST", "/reports", { subjectType: "message", subjectId: spam.id, reason: "spam", note: "广告" });
  expect(report.status).toBe(200);
  expect(report.json).toMatchObject({ status: "open", reason: "spam", subjectActor: { id: bob.id }, snapshot: {} });
  // Reporting again returns the same open report.
  expect((await call(ann.key, "POST", "/reports", { subjectType: "message", subjectId: spam.id, reason: "harassment" })).json.id).toBe(report.json.id);
  // Only people who can see the message can report it; nobody reports themselves.
  expect((await call(eve.key, "POST", "/reports", { subjectType: "message", subjectId: spam.id, reason: "spam" })).status).toBe(404);
  expect((await call(bob.key, "POST", "/reports", { subjectType: "message", subjectId: spam.id, reason: "spam" })).status).toBe(400);
  expect((await call(ann.key, "POST", "/reports", { subjectType: "message", subjectId: spam.id, reason: "rude" })).status).toBe(400);

  // Chat-space messages, posts and members go to the same queue.
  const lounge = (await call(admin, "POST", "/spaces", { name: "Lounge", type: "chat" })).json;
  await call(admin, "POST", `/spaces/${lounge.id}/members`, { actorIds: [ann.id, bob.id] });
  const chatRoom = (await call(admin, "GET", `/spaces/${lounge.id}/chat`)).json.id;
  const rude = (await send(bob.key, chatRoom, "you are all idiots")).json;
  expect((await call(ann.key, "POST", "/reports", { subjectType: "message", subjectId: rude.id, reason: "harassment" })).status).toBe(200);
  await call(admin, "POST", `/spaces/${s.spaces.general.id}/members`, { actorIds: [bob.id, ann.id] });
  const post = (await call(bob.key, "POST", `/spaces/${s.spaces.general.id}/posts`, { body: doc("buy now") })).json;
  expect((await call(ann.key, "POST", "/reports", { subjectType: "post", subjectId: post.id, reason: "guidelines" })).status).toBe(200);
  expect((await call(ann.key, "POST", "/reports", { subjectType: "member", subjectId: bob.id, reason: "other", note: "fake account" })).status).toBe(200);

  // Staff hear about it and see what was reported; members cannot list.
  expect((await notes(mod.key)).some((x) => x.type === "report.created")).toBe(true);
  expect((await call(ann.key, "GET", "/reports")).status).toBe(403);
  const queue = (await call(mod.key, "GET", "/reports?subjectType=message")).json.items;
  const item = queue.find((r: any) => r.id === report.json.id);
  expect(item).toMatchObject({ reporter: { id: ann.id }, note: "广告", snapshot: { excerpt: "加我微信领 300 套运营模板", roomKind: "dm" } });
  // The copy survives the message being deleted.
  await call(bob.key, "DELETE", `/messages/${spam.id}`);
  expect((await call(admin, "GET", "/reports")).json.items.find((r: any) => r.id === report.json.id).snapshot.excerpt).toBe("加我微信领 300 套运营模板");

  // Agents read the queue only with an explicit scope, and never decide.
  const reader = await issueApiKey(db, { actorId: s.actors.agent.id, name: "mod-agent", scopes: { actions: ["reports.read", "reports.review"] } });
  const wildcard = await issueApiKey(db, { actorId: s.actors.agent.id, name: "wild", scopes: { actions: ["*"] } });
  expect((await call(reader, "GET", "/reports")).status).toBe(200);
  expect((await call(wildcard, "GET", "/reports")).status).toBe(403);
  expect((await call(reader, "POST", `/reports/${report.json.id}/review`, { decision: "resolve" })).status).toBe(403);
  expect((await call(ann.key, "POST", `/reports/${report.json.id}/review`, { decision: "dismiss" })).status).toBe(403);
  const done = await call(mod.key, "POST", `/reports/${report.json.id}/review`, { decision: "resolve", note: "removed, warned" });
  expect(done.json).toMatchObject({ status: "resolved", reviewedBy: { id: mod.id }, reviewNote: "removed, warned" });
  expect((await call(mod.key, "GET", "/reports")).json.items.map((r: any) => r.id)).not.toContain(report.json.id);
  // Closed: a new report of the same message can be filed.
  const again = await call(ann.key, "POST", "/reports", { subjectType: "member", subjectId: bob.id, reason: "other" });
  expect(again.status).toBe(200);
});

test("@everyone / @all / @space: top-level only, staff only, never agents; plain text in 1:1 DMs", async () => {
  const ann = await member("ann");
  const bob = await member("bob");
  const cy = await member("cy");
  const space = (await call(admin, "POST", "/spaces", { name: "Announcements chat", type: "chat" })).json;
  await call(admin, "POST", `/spaces/${space.id}/members`, { actorIds: [ann.id, bob.id, cy.id, s.actors.agent.id] });
  const roomId = (await call(admin, "GET", `/spaces/${space.id}/chat`)).json.id;

  expect((await send(ann.key, roomId, "hey @everyone look")).status).toBe(403);
  const root = await send(admin, roomId, "@everyone the meetup moved to 8pm");
  expect(root.status).toBe(200);
  for (const m of [ann, bob, cy]) expect((await notes(m.key)).some((x) => x.type === "message.group_mentioned" && x.subjectId === root.json.id)).toBe(true);
  expect((await send(admin, roomId, "@space reminder", { parentId: root.json.id })).status).toBe(400);
  expect((await send(admin, roomId, "@space one more thing")).status).toBe(200);
  // A space moderator who is not community staff may too.
  await call(admin, "POST", `/spaces/${space.id}/members`, { actorIds: [bob.id], role: "moderator" });
  expect((await send(bob.key, roomId, "@all quiet hours start now")).status).toBe(200);
  const agentSpaceKey = await issueApiKey(db, { actorId: s.actors.agent.id, name: "space", scopes: { actions: ["chat.*"] } });
  expect((await send(agentSpaceKey, roomId, "@everyone hello from the agent")).status).toBe(403);
  // Words that only contain the token are fine.
  expect((await send(ann.key, roomId, "write to x@all.com")).status).toBe(200);

  const group = (await call(ann.key, "POST", "/conversations/group", { actorIds: [bob.id, cy.id] })).json.id;
  expect((await send(cy.key, group, "@all dinner?")).status).toBe(403);
  expect((await send(ann.key, group, "@all dinner?")).status).toBe(200);
  expect((await notes(cy.key)).some((x) => x.type === "message.group_mentioned")).toBe(true);
  expect((await send(cy.key, group, "@space is a chat-space thing")).status).toBe(200);
  const oneToOne = (await dm(cy, ann)).json.id;
  expect((await send(cy.key, oneToOne, "@everyone is just us")).status).toBe(200);
});

test("chat spaces can hide history from new members; pins stay with admins and moderators", async () => {
  const space = (await call(admin, "POST", "/spaces", { name: "Cohort", type: "chat", chatSettings: { historyVisibleToNewMembers: false } })).json;
  expect(space.chatSettings).toEqual({ historyVisibleToNewMembers: false });
  const roomId = (await call(admin, "GET", `/spaces/${space.id}/chat`)).json.id;
  const before = (await send(admin, roomId, "before you joined")).json;
  await send(admin, roomId, "a reply to the old one", { parentId: before.id });
  await Bun.sleep(5);
  const late = await member("late");
  await call(admin, "POST", `/spaces/${space.id}/members`, { actorIds: [late.id] });
  await Bun.sleep(5);
  const after = (await send(admin, roomId, "after you joined")).json;

  const seen = (await call(late.key, "GET", `/conversations/${roomId}/messages`)).json.items.map((m: any) => m.id);
  expect(seen).toEqual([after.id]);
  expect((await call(late.key, "GET", `/messages/${before.id}/thread`)).status).toBe(404);
  expect((await call(late.key, "POST", "/reactions", { subjectType: "message", subjectId: before.id, emoji: "👍" })).status).toBe(404);
  expect((await call(late.key, "GET", "/conversations")).json.items.find((c: any) => c.id === roomId).unreadCount).toBe(1);
  // Admins see everything.
  expect((await call(admin, "GET", `/conversations/${roomId}/messages`)).json.items.map((m: any) => m.id)).toContain(before.id);
  // Turning it back on shows the history.
  await call(admin, "PATCH", `/spaces/${space.id}`, { chatSettings: { historyVisibleToNewMembers: true } });
  expect((await call(late.key, "GET", `/conversations/${roomId}/messages`)).json.items.map((m: any) => m.id)).toContain(before.id);

  expect((await call(late.key, "PUT", `/messages/${after.id}/pin`, { pinned: true })).status).toBe(403);
  expect((await call(admin, "PUT", `/messages/${after.id}/pin`, { pinned: true })).status).toBe(200);
});

// Test files share one Postgres; give the connections back for the files after this one.
afterAll(() => db.$client.end());
