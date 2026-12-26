import { afterAll, beforeAll, expect, test } from "bun:test";
import { issueApiKey, realtimeFor, redisFromEnv, RedisRealtime } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/** Chat spaces, DMs with members and agents, group DMs: who can read and write, unread state, threads, live updates. */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
// Live updates go through Redis when REDIS_URL is set (CI), as with several API processes.
const redis = redisFromEnv();
const realtime = realtimeFor(redis);
const app = createApp(db, [], { realtime });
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

async function mcpTool(key: string, name: string, args: unknown) {
  const res = await app.fetch(
    new Request("http://test/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }),
  );
  const out = (await res.json()) as any;
  return { isError: !!out.result?.isError, text: String(out.result?.content?.[0]?.text ?? "") };
}

const doc = (text: string, ...mentions: { id: string; label: string }[]) => ({
  type: "doc" as const,
  content: [{ type: "paragraph", content: [{ type: "text", text }, ...mentions.map((attrs) => ({ type: "mention", attrs }))] }],
});

async function member(name: string, role: "member" | "moderator" | "admin" = "member") {
  const [actor] = await db
    .insert(schema.actors)
    .values({ communityId: s.communityId, kind: "human", handle: `${name}${n++}`, displayName: name, role })
    .returning();
  return { id: actor!.id, key: await issueApiKey(db, { actorId: actor!.id, name: "test", scopes: { actions: ["*"] } }) };
}

const send = (key: string, roomId: string, text: string, extra: Record<string, unknown> = {}) =>
  call(key, "POST", `/conversations/${roomId}/messages`, { body: doc(text), ...extra });
const inbox = async (key: string, filter = "all") => (await call(key, "GET", `/conversations?filter=${filter}`)).json;
const notes = async (key: string) => (await call(key, "GET", "/notifications")).json.items as any[];

beforeAll(async () => {
  s = await seed(db, `chat-${Date.now()}`);
  admin = s.keys.admin;
  agentKey = await issueApiKey(db, { actorId: s.actors.agent.id, name: "chat", scopes: { actions: ["chat.*", "reactions.create", "notifications.read"] } });
});

test("1:1 DMs: one conversation per pair, private to the two, unread counts and one notification per unread batch", async () => {
  const ann = await member("ann");
  const bob = await member("bob");
  const eve = await member("eve");

  const opened = await call(ann.key, "POST", "/conversations/dm", { actorId: bob.id });
  expect(opened.status).toBe(200);
  expect(opened.json).toMatchObject({ kind: "dm", unreadCount: 0, canWrite: true });
  expect(opened.json.participants.map((p: any) => p.id).sort()).toEqual([ann.id, bob.id].sort());
  const roomId = opened.json.id;
  // Either side opening it again gets the same conversation.
  expect((await call(bob.key, "POST", "/conversations/dm", { actorId: ann.id })).json.id).toBe(roomId);
  expect((await call(ann.key, "POST", "/conversations/dm", { actorId: ann.id })).status).toBe(400);

  const first = await send(ann.key, roomId, "Hi Bob");
  expect(first.status).toBe(200);
  expect(first.json).toMatchObject({ bodyText: "Hi Bob", author: { id: ann.id }, canEdit: true, canDelete: true, deleted: false });
  await send(ann.key, roomId, "Are you there?");

  const bobInbox = await inbox(bob.key);
  const conv = bobInbox.items.find((c: any) => c.id === roomId);
  expect(conv).toMatchObject({ unreadCount: 2, lastMessage: { excerpt: "Are you there?" } });
  expect(bobInbox.unreadTotal).toBeGreaterThanOrEqual(2);
  expect((await inbox(bob.key, "unread")).items.map((c: any) => c.id)).toContain(roomId);
  expect((await inbox(ann.key)).items.find((c: any) => c.id === roomId).unreadCount).toBe(0);
  // Two messages, one notification: nothing new while the first is still unread.
  expect((await notes(bob.key)).filter((x) => x.type === "message.dm")).toHaveLength(1);

  // Outsiders see nothing, not even that it exists.
  expect((await call(eve.key, "GET", `/conversations/${roomId}/messages`)).status).toBe(404);
  expect((await call(eve.key, "GET", `/conversations/${roomId}`)).status).toBe(404);
  expect((await send(eve.key, roomId, "let me in")).status).toBe(404);
  expect((await inbox(eve.key)).items.map((c: any) => c.id)).not.toContain(roomId);

  // Read, then mark the last one unread again.
  const messages = (await call(bob.key, "GET", `/conversations/${roomId}/messages`)).json.items;
  expect(messages.map((m: any) => m.bodyText)).toEqual(["Are you there?", "Hi Bob"]);
  // Reading says where the reader had got to (nowhere yet), so a client can mark where the new messages start.
  expect((await call(bob.key, "POST", `/conversations/${roomId}/read`, {})).json).toEqual({ ok: true, previous: null });
  expect((await call(bob.key, "POST", `/conversations/${roomId}/read`, {})).json).toEqual({ ok: true, previous: messages[0].id });
  expect((await inbox(bob.key)).items.find((c: any) => c.id === roomId).unreadCount).toBe(0);
  await call(bob.key, "POST", `/conversations/${roomId}/unread`, { messageId: messages[0].id });
  expect((await inbox(bob.key)).items.find((c: any) => c.id === roomId).unreadCount).toBe(1);
  await call(bob.key, "POST", `/conversations/${roomId}/unread`, { messageId: messages[1].id });
  expect((await inbox(bob.key)).items.find((c: any) => c.id === roomId).unreadCount).toBe(2);
  // Replying reads the conversation; the next message notifies again.
  await send(bob.key, roomId, "Yes!");
  expect((await inbox(bob.key)).items.find((c: any) => c.id === roomId).unreadCount).toBe(0);
  await send(bob.key, roomId, "Still here");
  expect((await notes(ann.key)).filter((x) => x.type === "message.dm")).toHaveLength(1);
  await call(ann.key, "POST", `/conversations/${roomId}/read`, {});
  await send(bob.key, roomId, "Hello?");
  expect((await notes(ann.key)).filter((x) => x.type === "message.dm")).toHaveLength(2);

  // Edit and delete: authors only.
  expect((await call(bob.key, "PATCH", `/messages/${first.json.id}`, { body: doc("hacked") })).status).toBe(403);
  const edited = await call(ann.key, "PATCH", `/messages/${first.json.id}`, { body: doc("Hi Bob!") });
  expect(edited.json).toMatchObject({ bodyText: "Hi Bob!" });
  expect(edited.json.editedAt).not.toBeNull();
  expect((await call(bob.key, "DELETE", `/messages/${first.json.id}`)).status).toBe(403);
  expect((await call(ann.key, "DELETE", `/messages/${first.json.id}`)).status).toBe(200);
  const after = (await call(bob.key, "GET", `/conversations/${roomId}/messages`)).json.items;
  expect(after.map((m: any) => m.id)).not.toContain(first.json.id);
});

test("reactions (any emoji), threads, mentions and pins in DMs", async () => {
  const ann = await member("ann");
  const bob = await member("bob");
  const roomId = (await call(ann.key, "POST", "/conversations/dm", { actorId: bob.id })).json.id;
  const root = (await send(ann.key, roomId, "Book club on Saturday?")).json;

  expect((await call(bob.key, "POST", "/reactions", { subjectType: "message", subjectId: root.id, emoji: "🦄" })).json).toEqual({ reacted: true });
  expect((await notes(ann.key)).some((x) => x.type === "message.reacted" && x.data.roomId === roomId)).toBe(true);
  const outsider = await member("eve");
  expect((await call(outsider.key, "POST", "/reactions", { subjectType: "message", subjectId: root.id, emoji: "👍" })).status).toBe(404);

  const reply = await send(bob.key, roomId, "Count me in", { parentId: root.id });
  expect(reply.json.parentId).toBe(root.id);
  // Replying to a reply stays in the same thread.
  const nested = await send(ann.key, roomId, "Great", { parentId: reply.json.id });
  expect(nested.json.parentId).toBe(root.id);
  const thread = (await call(ann.key, "GET", `/messages/${root.id}/thread`)).json;
  expect(thread.root).toMatchObject({ id: root.id, replyCount: 2, reactions: [{ emoji: "🦄", count: 1, reactedByMe: false }] });
  expect(thread.items.map((m: any) => m.bodyText)).toEqual(["Count me in", "Great"]);
  // Threads stay out of the main list.
  expect((await call(ann.key, "GET", `/conversations/${roomId}/messages`)).json.items.map((m: any) => m.id)).toEqual([root.id]);
  expect((await notes(ann.key)).some((x) => x.type === "message.replied")).toBe(true);

  // Deleting a thread's first message keeps the thread, without the text.
  await call(ann.key, "DELETE", `/messages/${root.id}`);
  const [kept] = (await call(bob.key, "GET", `/conversations/${roomId}/messages`)).json.items;
  expect(kept).toMatchObject({ id: root.id, deleted: true, bodyText: "", replyCount: 2 });

  const pinMe = (await send(ann.key, roomId, "Address: 1 Main St")).json;
  expect((await call(bob.key, "PUT", `/messages/${pinMe.id}/pin`, { pinned: true })).json.pinnedAt).not.toBeNull();
  expect((await call(ann.key, "GET", `/conversations/${roomId}/pins`)).json.items.map((m: any) => m.id)).toEqual([pinMe.id]);
  expect((await call(ann.key, "PUT", `/messages/${reply.json.id}/pin`, { pinned: true })).status).toBe(400);
});

test("agents: members DM an agent, agents DM members, the agents filter, MCP", async () => {
  const ann = await member("ann");
  const opened = await call(ann.key, "POST", "/conversations/dm", { actorId: s.actors.agent.id });
  expect(opened.status).toBe(200);
  const roomId = opened.json.id;
  await send(ann.key, roomId, "Can you sign me up?");
  expect((await notes(agentKey)).some((x) => x.type === "message.dm" && x.data.roomId === roomId)).toBe(true);
  const answer = await send(agentKey, roomId, "Done, you are on the list.");
  expect(answer.json.author).toMatchObject({ id: s.actors.agent.id, kind: "agent" });
  expect((await inbox(ann.key, "agents")).items.map((c: any) => c.id)).toEqual([roomId]);

  // An agent starts a conversation itself, over MCP too.
  const bob = await member("bob");
  const viaMcp = await mcpTool(agentKey, "chat_openDm", { actorId: bob.id });
  expect(viaMcp.isError).toBe(false);
  const bobRoom = JSON.parse(viaMcp.text).id;
  const sent = await mcpTool(agentKey, "chat_send", { roomId: bobRoom, body: doc("Welcome to the community!") });
  expect(sent.isError).toBe(false);
  expect((await inbox(bob.key)).items.find((c: any) => c.id === bobRoom).unreadCount).toBe(1);

  // A key without chat scopes cannot.
  const narrow = await issueApiKey(db, { actorId: s.actors.agent.id, name: "narrow", scopes: { actions: ["posts.read"] } });
  expect((await call(narrow, "POST", "/conversations/dm", { actorId: bob.id })).status).toBe(403);
  expect((await call(narrow, "GET", `/conversations/${bobRoom}/messages`)).status).toBe(403);
});

test("group DMs: 3 to 10 people, no agents, leaving ends access", async () => {
  const ann = await member("ann");
  const bob = await member("bob");
  const cy = await member("cy");
  const eve = await member("eve");
  expect((await call(ann.key, "POST", "/conversations/group", { actorIds: [bob.id, s.actors.agent.id] })).status).toBe(400);
  const many = await Promise.all(Array.from({ length: 10 }, (_, i) => member(`m${i}`)));
  expect((await call(ann.key, "POST", "/conversations/group", { actorIds: many.map((m) => m.id) })).status).toBe(400);

  const group = await call(ann.key, "POST", "/conversations/group", { actorIds: [bob.id, cy.id], title: "Book club" });
  expect(group.json).toMatchObject({ kind: "group", title: "Book club" });
  expect(group.json.participants.find((p: any) => p.id === ann.id).role).toBe("admin");
  const roomId = group.json.id;
  await send(bob.key, roomId, "Hello all", {});
  expect((await inbox(cy.key)).items.find((c: any) => c.id === roomId).unreadCount).toBe(1);
  expect((await notes(cy.key)).some((x) => x.type === "message.group")).toBe(true);
  expect((await call(eve.key, "GET", `/conversations/${roomId}/messages`)).status).toBe(404);

  // Mentioning someone outside the group reaches nobody.
  await call(ann.key, "POST", `/conversations/${roomId}/messages`, { body: doc("cc ", { id: eve.id, label: "eve" }) });
  expect((await notes(eve.key)).filter((x) => x.subjectType === "message")).toEqual([]);

  expect((await call(cy.key, "POST", `/conversations/${roomId}/leave`)).status).toBe(200);
  expect((await call(cy.key, "GET", `/conversations/${roomId}/messages`)).status).toBe(404);
  expect((await inbox(cy.key)).items.map((c: any) => c.id)).not.toContain(roomId);
  // Earlier notifications from it disappear.
  expect((await notes(cy.key)).filter((x) => x.subjectType === "message")).toEqual([]);
  // 1:1 DMs cannot be left.
  const dm = (await call(ann.key, "POST", "/conversations/dm", { actorId: bob.id })).json.id;
  expect((await call(ann.key, "POST", `/conversations/${dm}/leave`)).status).toBe(400);
});

for (const kind of ["dm", "group"] as const) {
  test(`${kind} mute/unmute: private participant preferences, list/detail flags, idempotence, and non-participant denial`, async () => {
    const ann = await member(`mute${kind}ann`);
    const bob = await member(`mute${kind}bob`);
    const cy = await member(`mute${kind}cy`);
    const eve = await member(`mute${kind}eve`);
    const opened = await call(ann.key, "POST", `/conversations/${kind}`, kind === "dm" ? { actorId: bob.id } : { actorIds: [bob.id, cy.id] });
    expect(opened.status).toBe(200);
    expect(opened.json).toMatchObject({ kind, muted: false });
    const roomId = opened.json.id;
    for (const action of ["mute", "unmute"]) {
      expect((await call(eve.key, "POST", `/conversations/${roomId}/${action}`, {})).status).toBe(404);
      expect((await call(admin, "POST", `/conversations/${roomId}/${action}`, {})).status).toBe(404);
      expect((await call(eve.key, "POST", `/conversations/${crypto.randomUUID()}/${action}`, {})).status).toBe(404);
    }
    for (let i = 0; i < 2; i++) {
      expect(await call(ann.key, "POST", `/conversations/${roomId}/mute`, {})).toEqual({ status: 200, json: { ok: true } });
    }
    expect((await call(ann.key, "GET", `/conversations/${roomId}`)).json.muted).toBe(true);
    expect((await inbox(ann.key)).items.find((r: any) => r.id === roomId).muted).toBe(true);
    expect((await call(bob.key, "GET", `/conversations/${roomId}`)).json.muted).toBe(false);
    expect((await inbox(bob.key)).items.find((r: any) => r.id === roomId).muted).toBe(false);
    // Unmuting one participant cannot change another participant's preference.
    expect((await call(bob.key, "POST", `/conversations/${roomId}/unmute`, {})).status).toBe(200);
    expect((await call(ann.key, "GET", `/conversations/${roomId}`)).json.muted).toBe(true);
    for (let i = 0; i < 2; i++) {
      expect(await call(ann.key, "POST", `/conversations/${roomId}/unmute`, {})).toEqual({ status: 200, json: { ok: true } });
    }
    expect((await call(ann.key, "GET", `/conversations/${roomId}`)).json.muted).toBe(false);
    expect((await inbox(ann.key)).items.find((r: any) => r.id === roomId).muted).toBe(false);
    if (kind === "group") {
      expect((await call(cy.key, "POST", `/conversations/${roomId}/leave`)).status).toBe(200);
      for (const action of ["mute", "unmute"]) expect((await call(cy.key, "POST", `/conversations/${roomId}/${action}`, {})).status).toBe(404);
    }
  });
}

test("mute/unmute require chat.read and chat.write scopes, including agent keys and MCP", async () => {
  const ann = await member("mutescopeann");
  const bob = await member("mutescopebob");
  const roomId = (await call(ann.key, "POST", "/conversations/dm", { actorId: s.actors.agent.id })).json.id;
  const foreignRoom = (await call(ann.key, "POST", "/conversations/dm", { actorId: bob.id })).json.id;
  for (const actorId of [ann.id, s.actors.agent.id]) {
    for (const actions of [["posts.read"], ["chat.read"], ["chat.write"]]) {
      const key = await issueApiKey(db, { actorId, name: "mute-narrow", scopes: { actions } });
      for (const action of ["mute", "unmute"]) expect((await call(key, "POST", `/conversations/${roomId}/${action}`, {})).status).toBe(403);
    }
    const key = await issueApiKey(db, { actorId, name: "mute-scoped", scopes: { actions: ["chat.read", "chat.write"] } });
    for (const action of ["mute", "unmute"]) expect(await call(key, "POST", `/conversations/${roomId}/${action}`, {})).toEqual({ status: 200, json: { ok: true } });
  }
  for (const action of ["mute", "unmute"]) expect((await call(agentKey, "POST", `/conversations/${foreignRoom}/${action}`, {})).status).toBe(404);
  const muted = await mcpTool(agentKey, "chat_mute", { roomId });
  expect(muted.isError).toBe(false);
  expect(JSON.parse(muted.text)).toEqual({ ok: true });
  expect((await call(agentKey, "GET", `/conversations/${roomId}`)).json.muted).toBe(true);
  expect((await call(ann.key, "GET", `/conversations/${roomId}`)).json.muted).toBe(false);
  const unmuted = await mcpTool(agentKey, "chat_unmute", { roomId });
  expect(unmuted.isError).toBe(false);
  expect(JSON.parse(unmuted.text)).toEqual({ ok: true });
  expect((await call(agentKey, "GET", `/conversations/${roomId}`)).json.muted).toBe(false);
});

test("mute preserves unread rows and unmute preserves batching until the conversation is read", async () => {
  const ann = await member("mutebatchann");
  const bob = await member("mutebatchbob");
  const roomId = (await call(ann.key, "POST", "/conversations/dm", { actorId: bob.id })).json.id;
  expect((await send(ann.key, roomId, "An outstanding notification")).status).toBe(200);
  const dmNotes = async () => (await notes(bob.key)).filter((r) => r.type === "message.dm" && r.data.roomId === roomId);
  expect(await dmNotes()).toHaveLength(1);
  expect((await call(bob.key, "POST", `/conversations/${roomId}/mute`, {})).status).toBe(200);
  expect((await send(ann.key, roomId, "Silent while muted")).status).toBe(200);
  const muted = await inbox(bob.key);
  expect(muted).toMatchObject({ unreadTotal: 0 });
  expect(muted.items.find((r: any) => r.id === roomId)).toMatchObject({ muted: true, unreadCount: 2 });
  expect((await inbox(bob.key, "unread")).items.find((r: any) => r.id === roomId)).toMatchObject({ muted: true, unreadCount: 2 });
  expect((await call(bob.key, "GET", `/conversations/${roomId}`)).json).toMatchObject({ muted: true, unreadCount: 2 });
  expect(await dmNotes()).toHaveLength(1);
  expect((await call(bob.key, "POST", `/conversations/${roomId}/unmute`, {})).status).toBe(200);
  const unmuted = await inbox(bob.key);
  expect(unmuted.unreadTotal).toBe(2);
  expect(unmuted.items.find((r: any) => r.id === roomId)).toMatchObject({ muted: false, unreadCount: 2 });
  expect((await send(ann.key, roomId, "Still the same unread notification batch")).status).toBe(200);
  expect(await dmNotes()).toHaveLength(1);
  expect((await inbox(bob.key)).unreadTotal).toBe(3);
  // Room read markers, rather than notification.readAt, end the notification batch.
  expect((await call(bob.key, "POST", `/conversations/${roomId}/read`, {})).status).toBe(200);
  expect((await inbox(bob.key)).unreadTotal).toBe(0);
  expect((await send(ann.key, roomId, "A new unread batch")).status).toBe(200);
  expect(await dmNotes()).toHaveLength(2);
  expect((await inbox(bob.key)).items.find((r: any) => r.id === roomId)).toMatchObject({ muted: false, unreadCount: 1 });
});

test("chat spaces follow space access: open, private (lock), secret (404), and no posts", async () => {
  const bob = await member("bob");
  const open = (await call(admin, "POST", "/spaces", { name: "Lounge", type: "chat", visibility: "open" })).json;
  const room = await call(admin, "GET", `/spaces/${open.id}/chat`);
  expect(room.json).toMatchObject({ kind: "space", space: { id: open.id }, canWrite: true, canModerate: true });
  const roomId = room.json.id;
  const hello = await send(admin, roomId, "Welcome to the lounge");
  expect(hello.status).toBe(200);
  // Not yet a member of an open space: can read, cannot write.
  expect((await call(bob.key, "GET", `/spaces/${open.id}/chat`)).json.canWrite).toBe(false);
  expect((await call(bob.key, "GET", `/conversations/${roomId}/messages`)).json.items).toHaveLength(1);
  expect((await send(bob.key, roomId, "hi")).status).toBe(403);
  expect((await inbox(bob.key)).items.map((c: any) => c.id)).not.toContain(roomId);
  await call(bob.key, "POST", `/spaces/${open.id}/join`);
  expect((await send(bob.key, roomId, "hi")).status).toBe(200);
  expect((await inbox(bob.key)).items.find((c: any) => c.id === roomId)).toMatchObject({ kind: "space", unreadCount: 0 });
  // Chat spaces take no posts.
  expect((await call(bob.key, "POST", `/spaces/${open.id}/posts`, { body: doc("a post") })).status).toBe(400);

  // Pins and others' messages: moderators only.
  expect((await call(bob.key, "PUT", `/messages/${hello.json.id}/pin`, { pinned: true })).status).toBe(403);
  expect((await call(admin, "PUT", `/messages/${hello.json.id}/pin`, { pinned: true })).status).toBe(200);
  const bobMsg = (await send(bob.key, roomId, "spam")).json;
  expect((await call(admin, "GET", `/conversations/${roomId}/messages`)).json.items[0]).toMatchObject({ id: bobMsg.id, canDelete: true, canEdit: false });
  expect((await call(admin, "DELETE", `/messages/${bobMsg.id}`)).status).toBe(200);
  expect((await call(bob.key, "DELETE", `/messages/${hello.json.id}`)).status).toBe(403);

  const priv = (await call(admin, "POST", "/spaces", { name: "Inner circle", type: "chat", visibility: "private" })).json;
  const privRoom = (await call(admin, "GET", `/spaces/${priv.id}/chat`)).json.id;
  expect((await call(bob.key, "GET", `/spaces/${priv.id}/chat`)).status).toBe(403);
  expect((await call(bob.key, "GET", `/conversations/${privRoom}/messages`)).status).toBe(403);

  // Secret: the same answer as for something that does not exist, on every route.
  const secret = (await call(admin, "POST", "/spaces", { name: "War room", type: "chat", visibility: "secret" })).json;
  const secretRoom = (await call(admin, "GET", `/spaces/${secret.id}/chat`)).json.id;
  const dave = await member("dave");
  await call(admin, "POST", `/spaces/${secret.id}/members`, { actorIds: [dave.id] });
  const ping = await call(admin, "POST", `/conversations/${secretRoom}/messages`, { body: doc("plan ", { id: dave.id, label: "dave" }, { id: bob.id, label: "bob" }) });
  expect(ping.status).toBe(200);
  for (const path of [`/spaces/${secret.id}/chat`, `/conversations/${secretRoom}`, `/conversations/${secretRoom}/messages`, `/messages/${ping.json.id}/thread`]) {
    expect((await call(bob.key, "GET", path)).status).toBe(404);
  }
  expect((await send(bob.key, secretRoom, "hello?")).status).toBe(404);
  expect((await call(bob.key, "POST", "/reactions", { subjectType: "message", subjectId: ping.json.id, emoji: "👀" })).status).toBe(404);
  expect((await notes(bob.key)).filter((x) => x.subjectId === ping.json.id)).toEqual([]);
  // The member heard about the mention; once removed, it is gone.
  expect((await notes(dave.key)).some((x) => x.type === "message.mentioned" && x.subjectId === ping.json.id)).toBe(true);
  expect((await inbox(dave.key)).items.map((c: any) => c.id)).toContain(secretRoom);
  await call(admin, "DELETE", `/spaces/${secret.id}/members/${dave.id}`);
  expect((await notes(dave.key)).filter((x) => x.subjectId === ping.json.id)).toEqual([]);
  expect((await inbox(dave.key)).items.map((c: any) => c.id)).not.toContain(secretRoom);
});

test("live updates over server-sent events reach only people who can read the room", async () => {
  const ann = await member("ann");
  const bob = await member("bob");
  const eve = await member("eve");
  const roomId = (await call(ann.key, "POST", "/conversations/dm", { actorId: bob.id })).json.id;

  const listen = (key: string) => {
    const controller = new AbortController();
    const events: any[] = [];
    const done = Promise.resolve(
      app.fetch(new Request("http://test/api/v1/chat/events", { headers: { authorization: `Bearer ${key}`, accept: "text/event-stream" }, signal: controller.signal })),
    )
      .then(async (res: Response) => {
        const reader = res.body!.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value);
          for (const line of buffer.split("\n")) if (line.startsWith("data: ")) events.push(JSON.parse(line.slice(6)));
          buffer = buffer.slice(buffer.lastIndexOf("\n") + 1);
        }
      })
      .catch(() => {});
    return { events, stop: () => controller.abort(), done };
  };
  const bobStream = listen(bob.key);
  const eveStream = listen(eve.key);
  await Bun.sleep(redis ? 150 : 50);
  const sent = (await send(ann.key, roomId, "ping")).json;
  await call(ann.key, "POST", `/conversations/${roomId}/typing`);
  await Bun.sleep(100);
  bobStream.stop();
  eveStream.stop();
  expect(bobStream.events).toContainEqual(expect.objectContaining({ type: "message.created", roomId, messageId: sent.id, actorId: ann.id }));
  expect(bobStream.events).toContainEqual(expect.objectContaining({ type: "typing", roomId }));
  expect(eveStream.events).toEqual([]);
});

test("a post published in a space reaches open streams of people who can read it (post.created), so unread counts move", async () => {
  const ann = await member("ann");
  const bob = await member("bob");
  const eve = await member("eve");
  const open = (await call(admin, "POST", "/spaces", { name: "Live posts", type: "posts", visibility: "open" })).json;
  const secret = (await call(admin, "POST", "/spaces", { name: "Live secret", type: "posts", visibility: "secret" })).json;
  await call(admin, "POST", `/spaces/${secret.id}/members`, { actorIds: [ann.id, bob.id] });
  expect((await call(ann.key, "POST", `/spaces/${open.id}/join`)).status).toBe(200);

  const listen = (key: string) => {
    const controller = new AbortController();
    const events: any[] = [];
    void Promise.resolve(
      app.fetch(new Request("http://test/api/v1/chat/events", { headers: { authorization: `Bearer ${key}`, accept: "text/event-stream" }, signal: controller.signal })),
    )
      .then(async (res: Response) => {
        const reader = res.body!.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value);
          for (const line of buffer.split("\n")) if (line.startsWith("data: ")) events.push(JSON.parse(line.slice(6)));
          buffer = buffer.slice(buffer.lastIndexOf("\n") + 1);
        }
      })
      .catch(() => {});
    return { events, stop: () => controller.abort() };
  };
  const bobStream = listen(bob.key);
  const eveStream = listen(eve.key);
  await Bun.sleep(redis ? 150 : 50);
  const pub = (await call(ann.key, "POST", `/spaces/${open.id}/posts`, { title: "Hello", body: doc("hello everyone") })).json;
  expect(pub.id).toBeString();
  const hidden = (await call(ann.key, "POST", `/spaces/${secret.id}/posts`, { title: "Psst", body: doc("members only") })).json;
  await Bun.sleep(100);
  bobStream.stop();
  eveStream.stop();
  const created = (events: any[]) => events.filter((e) => e.type === "post.created");
  expect(created(bobStream.events)).toEqual([
    { type: "post.created", roomId: open.id, spaceId: open.id, postId: pub.id, actorId: ann.id },
    { type: "post.created", roomId: secret.id, spaceId: secret.id, postId: hidden.id, actorId: ann.id },
  ]);
  // eve cannot read the secret space: she hears about the open one only.
  expect(created(eveStream.events).map((e) => e.postId)).toEqual([pub.id]);
});

// Test files share one Postgres; give the connections back for the files after this one.
afterAll(async () => {
  if (realtime instanceof RedisRealtime) await realtime.close();
  redis?.close();
  await db.$client.end();
});
