import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { issueApiKey } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/** Saving chat messages, and the cross-room thread inbox: who follows what, unread state, order, access. */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const app = createApp(db, [], {});
let s: Awaited<ReturnType<typeof seed>>;
let other: Awaited<ReturnType<typeof seed>>;
let admin: string;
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

async function member(name: string, actions = ["*"], role: "member" | "moderator" = "member") {
  const [actor] = await db
    .insert(schema.actors)
    .values({ communityId: s.communityId, kind: "human", handle: `${name}${n++}`, displayName: name, role })
    .returning();
  return { id: actor!.id, key: await issueApiKey(db, { actorId: actor!.id, name: "test", scopes: { actions } }) };
}

const send = async (key: string, roomId: string, text: string, extra: Record<string, unknown> = {}) => {
  const res = await call(key, "POST", `/conversations/${roomId}/messages`, { body: doc(text), ...extra });
  expect(res.status).toBe(200);
  return res.json.id as string;
};
const reply = (key: string, roomId: string, parentId: string, text: string, ...mentions: { id: string; label: string }[]) =>
  call(key, "POST", `/conversations/${roomId}/messages`, { body: doc(text, ...mentions), parentId }).then((r) => {
    expect(r.status).toBe(200);
    return r.json.id as string;
  });
const threads = async (key: string, query = "") => (await call(key, "GET", `/chat/threads${query}`)).json;
const unreadThreads = async (key: string) => {
  const res = await call(key, "GET", "/chat/threads/unread");
  expect(res.status).toBe(200);
  return res.json.unreadThreads as number;
};
const threadIds = async (key: string, query = "") => (await threads(key, query)).items.map((t: any) => t.root.id);
const notes = async (key: string) => (await call(key, "GET", "/notifications")).json.items as any[];

async function chatSpace(name: string, visibility: "open" | "private" = "open", members: string[] = []) {
  const space = (await call(admin, "POST", "/spaces", { name: `${name} ${n++}`, type: "chat", visibility })).json;
  if (members.length) expect((await call(admin, "POST", `/spaces/${space.id}/members`, { actorIds: members })).status).toBe(200);
  const room = (await call(admin, "GET", `/spaces/${space.id}/chat`)).json;
  return { spaceId: space.id as string, roomId: room.id as string, name: space.name as string };
}

beforeAll(async () => {
  s = await seed(db, `threads-${Date.now()}`);
  other = await seed(db, `threads-other-${Date.now()}`);
  admin = s.keys.admin;
}, 120_000);

afterAll(async () => {
  for (const x of [s, other]) await db.delete(schema.communities).where(eq(schema.communities.id, x.communityId)).catch(() => {});
  await db.$client.end();
});

test("chat messages save like other items: idempotent, flagged where rendered, listed with where to open them", async () => {
  const ann = await member("Ann");
  const bob = await member("Bob");
  const eve = await member("Eve");
  const lounge = await chatSpace("Lounge", "open", [ann.id, bob.id]);
  const top = await send(bob.key, lounge.roomId, "Release notes are up");
  const answer = await reply(ann.key, lounge.roomId, top, "Thanks, reading now");
  const dm = (await call(ann.key, "POST", "/conversations/dm", { actorId: bob.id })).json.id as string;
  const dmMessage = await send(bob.key, dm, "The address is 12 Elm St");

  for (const id of [top, answer, dmMessage]) {
    expect((await call(ann.key, "PUT", `/me/bookmarks/message/${id}`)).json).toEqual({ bookmarked: true });
    expect((await call(ann.key, "PUT", `/me/bookmarks/message/${id}`)).json).toEqual({ bookmarked: true });
  }
  expect(await db.$count(schema.savedItems, eq(schema.savedItems.actorId, ann.id))).toBe(3);

  // Flags: the room's messages, the thread, and only for the saver.
  const listed = (await call(ann.key, "GET", `/conversations/${lounge.roomId}/messages`)).json.items;
  expect(listed.find((m: any) => m.id === top).bookmarked).toBe(true);
  const thread = (await call(ann.key, "GET", `/messages/${top}/thread`)).json;
  expect(thread.root.bookmarked).toBe(true);
  expect(thread.items.find((m: any) => m.id === answer).bookmarked).toBe(true);
  expect((await call(bob.key, "GET", `/messages/${top}/thread`)).json.root.bookmarked).toBe(false);

  const saved = (await call(ann.key, "GET", "/me/bookmarks?type=message")).json.items;
  expect(saved.map((i: any) => i.subjectId)).toEqual([dmMessage, answer, top]);
  expect(saved[0]).toMatchObject({
    kind: "message",
    title: "Bob",
    excerpt: "The address is 12 Elm St",
    spaceId: null,
    spaceName: null,
    postId: null,
    roomId: dm,
    threadId: null,
    author: { id: bob.id },
  });
  expect(saved[1]).toMatchObject({ title: lounge.name, spaceId: lounge.spaceId, spaceName: lounge.name, roomId: lounge.roomId, threadId: top, author: { id: ann.id } });
  // A top-level message with replies opens its thread.
  expect(saved[2]).toMatchObject({ roomId: lounge.roomId, threadId: top });
  expect((await call(ann.key, "GET", "/me/bookmarks")).json.items.map((i: any) => i.subjectId)).toEqual([dmMessage, answer, top]);

  // Only messages one can read; deleted ones cannot be saved and drop out of the list.
  expect((await call(eve.key, "PUT", `/me/bookmarks/message/${dmMessage}`)).status).toBe(404);
  expect((await call(other.keys.admin, "PUT", `/me/bookmarks/message/${top}`)).status).toBe(404);
  await call(ann.key, "DELETE", `/messages/${answer}`);
  expect((await call(ann.key, "PUT", `/me/bookmarks/message/${answer}`)).status).toBe(404);
  expect((await call(ann.key, "GET", "/me/bookmarks?type=message")).json.items.map((i: any) => i.subjectId)).toEqual([dmMessage, top]);

  // Unsave; and saving through MCP (MCP is for moderators, admins and agents).
  expect((await call(ann.key, "DELETE", `/me/bookmarks/message/${dmMessage}`)).json).toEqual({ bookmarked: false });
  expect((await call(ann.key, "GET", `/conversations/${dm}/messages`)).json.items[0].bookmarked).toBe(false);
  const mod = await member("Mod", ["*"], "moderator");
  const viaMcp = await mcpTool(mod.key, "bookmarks_save", { kind: "message", id: top });
  expect(viaMcp.isError).toBe(false);
  expect((await call(mod.key, "GET", `/messages/${top}/thread`)).json.root.bookmarked).toBe(true);
});

test("saved messages disappear when their conversation can no longer be read", async () => {
  const ann = await member("Ann");
  const bob = await member("Bob");
  const cat = await member("Cat");
  const group = (await call(ann.key, "POST", "/conversations/group", { actorIds: [bob.id, cat.id] })).json.id as string;
  const inGroup = await send(ann.key, group, "Group plans");
  const secret = await chatSpace("Inner", "private", [bob.id]);
  const inSpace = await send(admin, secret.roomId, "Members only");
  expect((await call(bob.key, "PUT", `/me/bookmarks/message/${inGroup}`)).status).toBe(200);
  expect((await call(bob.key, "PUT", `/me/bookmarks/message/${inSpace}`)).status).toBe(200);
  expect((await call(cat.key, "PUT", `/me/bookmarks/message/${inSpace}`)).status).toBe(403);
  const titles = (await call(bob.key, "GET", "/me/bookmarks?type=message")).json.items.map((i: any) => i.title);
  expect(titles).toEqual([secret.name, "Ann, Cat"]);

  await call(bob.key, "POST", `/conversations/${group}/leave`);
  await call(admin, "DELETE", `/spaces/${secret.spaceId}/members/${bob.id}`);
  expect((await call(bob.key, "GET", "/me/bookmarks?type=message")).json.items).toEqual([]);
});

test("thread inbox: starters, repliers and people mentioned follow; unread counts, newest reply first across rooms", async () => {
  const ann = await member("Ann");
  const bob = await member("Bob");
  const cat = await member("Cat");
  const lounge = await chatSpace("Lounge", "open", [ann.id, bob.id, cat.id]);
  const root = await send(ann.key, lounge.roomId, "Who is coming Friday?");
  // A message without replies is not a thread yet.
  expect(await threadIds(ann.key)).toEqual([]);

  await reply(bob.key, lounge.roomId, root, "Me! ", { id: cat.id, label: "Cat" });
  const annView = await threads(ann.key);
  expect(annView.items).toHaveLength(1);
  expect(annView.items[0]).toMatchObject({
    root: { id: root, replyCount: 1 },
    conversation: { id: lounge.roomId, kind: "space", space: { id: lounge.spaceId } },
    replyCount: 1,
    lastReply: { author: { id: bob.id }, excerpt: "Me! @Cat" },
    unreadCount: 1,
  });
  expect(annView.unreadThreads).toBe(1);
  expect((await threads(bob.key)).items[0].unreadCount).toBe(0);
  expect((await threads(bob.key)).unreadThreads).toBe(0);
  expect((await threads(cat.key)).items[0].unreadCount).toBe(1);
  expect((await call(ann.key, "GET", `/messages/${root}/thread`)).json.following).toBe(true);

  // A thread in a DM, more recent, comes first; the unread filter keeps only unread ones.
  const dm = (await call(ann.key, "POST", "/conversations/dm", { actorId: bob.id })).json.id as string;
  const dmRoot = await send(bob.key, dm, "Quick question");
  await reply(ann.key, dm, dmRoot, "Sure");
  expect(await threadIds(ann.key)).toEqual([dmRoot, root]);
  expect(await threadIds(ann.key, "?filter=unread")).toEqual([root]);
  expect(await threadIds(bob.key, "?filter=unread")).toEqual([dmRoot]);
  // A newer reply moves a thread back to the top.
  await reply(cat.key, lounge.roomId, root, "Count me in");
  expect(await threadIds(ann.key)).toEqual([root, dmRoot]);
  expect((await threads(ann.key)).items[0]).toMatchObject({ unreadCount: 2, replyCount: 2, lastReply: { author: { id: cat.id } } });

  // Paging by the last reply.
  const first = await threads(ann.key, "?limit=1");
  expect(first.items.map((t: any) => t.root.id)).toEqual([root]);
  expect(first.nextCursor).toBe(first.items[0].lastReply.id);
  const second = await threads(ann.key, `?limit=1&cursor=${first.nextCursor}`);
  expect(second.items.map((t: any) => t.root.id)).toEqual([dmRoot]);
  expect(second.nextCursor).toBeNull();

  // Reading the thread (by its root or by any reply) clears it; replying reads it too.
  const readTo = (await call(ann.key, "GET", `/messages/${root}/thread`)).json.items.at(-1).id;
  expect((await call(ann.key, "POST", `/messages/${root}/thread/read`)).json).toMatchObject({ ok: true });
  expect((await threads(ann.key)).unreadThreads).toBe(0);
  await reply(bob.key, lounge.roomId, root, "Bringing snacks");
  expect((await threads(ann.key)).items[0].unreadCount).toBe(1);
  const latest = (await call(ann.key, "GET", `/messages/${root}/thread`)).json.items.at(-1).id;
  // The answer says where the reader had got to, so a client can mark where the new replies start.
  expect((await call(ann.key, "POST", `/messages/${latest}/thread/read`)).json).toEqual({ ok: true, previous: readTo });
  expect((await threads(ann.key)).items[0].unreadCount).toBe(0);
  // Reading the room does not read its threads.
  await reply(bob.key, lounge.roomId, root, "And drinks");
  await call(ann.key, "POST", `/conversations/${lounge.roomId}/read`);
  expect((await threads(ann.key)).items[0].unreadCount).toBe(1);
  await reply(ann.key, lounge.roomId, root, "Great");
  expect((await threads(ann.key)).items[0].unreadCount).toBe(0);

  // Threads whose replies were all deleted drop out.
  const lonely = await send(cat.key, lounge.roomId, "Anyone?");
  const only = await reply(ann.key, lounge.roomId, lonely, "Me");
  expect(await threadIds(cat.key)).toContain(lonely);
  await call(ann.key, "DELETE", `/messages/${only}`);
  expect(await threadIds(cat.key)).not.toContain(lonely);
});

test("following: unfollow hides a thread and quiets replies, replying or following again brings it back", async () => {
  const ann = await member("Ann");
  const bob = await member("Bob");
  const cat = await member("Cat");
  const lounge = await chatSpace("Lounge", "open", [ann.id, bob.id, cat.id]);
  const root = await send(ann.key, lounge.roomId, "Book club picks");
  await reply(bob.key, lounge.roomId, root, "Dune");

  expect((await call(ann.key, "PUT", `/messages/${root}/follow`, { following: false })).json).toEqual({ following: false });
  expect(await threadIds(ann.key)).toEqual([]);
  expect((await call(ann.key, "GET", `/messages/${root}/thread`)).json.following).toBe(false);
  const quiet = await reply(bob.key, lounge.roomId, root, "Or Hyperion");
  expect((await notes(ann.key)).some((x) => x.subjectId === quiet)).toBe(false);
  expect(await threadIds(ann.key)).toEqual([]);
  // A mention still notifies, but does not re-follow.
  const ping = await reply(bob.key, lounge.roomId, root, "What do you think ", { id: ann.id, label: "Ann" });
  expect((await notes(ann.key)).some((x) => x.subjectId === ping && x.type === "message.mentioned")).toBe(true);
  expect(await threadIds(ann.key)).toEqual([]);
  // Replying follows again, read up to the reply.
  await reply(ann.key, lounge.roomId, root, "Dune it is");
  expect((await threads(ann.key)).items).toMatchObject([{ root: { id: root }, unreadCount: 0 }]);
  const heard = await reply(bob.key, lounge.roomId, root, "Done");
  expect((await notes(ann.key)).some((x) => x.subjectId === heard && x.type === "message.replied")).toBe(true);

  // Anyone who can read the room may follow a thread, from any message in it, read up to now.
  expect(await threadIds(cat.key)).toEqual([]);
  expect((await call(cat.key, "PUT", `/messages/${heard}/follow`, { following: true })).json).toEqual({ following: true });
  expect((await threads(cat.key)).items).toMatchObject([{ root: { id: root }, unreadCount: 0 }]);
  // Marking read a thread one does not follow is a no-op.
  const dan = await member("Dan");
  expect((await call(dan.key, "POST", `/messages/${root}/thread/read`)).json).toEqual({ ok: true, previous: null });
  expect(await threadIds(dan.key)).toEqual([]);
  // Followed through MCP too (moderators, admins and agents use MCP).
  const mod = await member("Mod", ["*"], "moderator");
  expect((await mcpTool(mod.key, "chat_followThread", { messageId: root, following: true })).isError).toBe(false);
  expect(await threadIds(mod.key)).toEqual([root]);
});

test("thread inbox follows access: leaving a private space or a group hides its threads; other communities never show", async () => {
  const ann = await member("Ann");
  const bob = await member("Bob");
  const cat = await member("Cat");
  const inner = await chatSpace("Inner", "private", [ann.id, bob.id]);
  const spaceRoot = await send(ann.key, inner.roomId, "Plans");
  await reply(bob.key, inner.roomId, spaceRoot, "Yes");
  const group = (await call(ann.key, "POST", "/conversations/group", { actorIds: [bob.id, cat.id] })).json.id as string;
  const groupRoot = await send(bob.key, group, "Lunch?");
  await reply(ann.key, group, groupRoot, "Sure");
  expect((await threadIds(ann.key)).sort()).toEqual([spaceRoot, groupRoot].sort());
  // Someone without access can neither read nor follow.
  expect((await call(cat.key, "PUT", `/messages/${spaceRoot}/follow`, { following: true })).status).toBe(403);
  expect((await call(other.keys.admin, "PUT", `/messages/${spaceRoot}/follow`, { following: true })).status).toBe(404);
  expect(await threadIds(other.keys.admin)).toEqual([]);

  await call(admin, "DELETE", `/spaces/${inner.spaceId}/members/${ann.id}`);
  await call(ann.key, "POST", `/conversations/${group}/leave`);
  expect(await threadIds(ann.key)).toEqual([]);
  expect((await threads(ann.key)).unreadThreads).toBe(0);
  expect(await threadIds(bob.key)).toContain(spaceRoot);
});

test("API keys need chat scopes for the thread inbox", async () => {
  const ann = await member("Ann", ["posts.read"]);
  expect((await call(ann.key, "GET", "/chat/threads")).status).toBe(403);
  expect((await call(ann.key, "GET", "/chat/threads/unread")).status).toBe(403);
  const reader = await member("Reader", ["chat.read"]);
  expect((await call(reader.key, "GET", "/chat/threads")).status).toBe(200);
  expect((await call(reader.key, "GET", "/chat/threads/unread")).status).toBe(200);
});

test("unreadThreads matches listThreads across read, unread, blocked and left-room threads", async () => {
  const ann = await member("Ann");
  const bob = await member("Bob");
  const cat = await member("Cat");
  const dan = await member("Dan");
  const lounge = await chatSpace("Lounge", "open", [ann.id, bob.id, cat.id, dan.id]);
  const inner = await chatSpace("Inner", "private", [ann.id, bob.id]);
  const group = (await call(ann.key, "POST", "/conversations/group", { actorIds: [bob.id, cat.id] })).json.id as string;

  // 1. Unread thread in an open space.
  const unreadRoot = await send(ann.key, lounge.roomId, "Still unread");
  await reply(bob.key, lounge.roomId, unreadRoot, "New reply");

  // 2. Read thread in the same space.
  const readRoot = await send(ann.key, lounge.roomId, "Already read");
  await reply(bob.key, lounge.roomId, readRoot, "Read reply");
  expect((await call(ann.key, "POST", `/messages/${readRoot}/thread/read`)).status).toBe(200);

  // 3. Thread started by someone Ann will block, plus a thread whose only unread reply is from them.
  const blockedRoot = await send(dan.key, lounge.roomId, "Dan starts a thread");
  await reply(bob.key, lounge.roomId, blockedRoot, "Looping in ", { id: ann.id, label: "Ann" });
  const blockedReplyRoot = await send(ann.key, lounge.roomId, "Only Dan replied since read");
  await reply(bob.key, lounge.roomId, blockedReplyRoot, "Earlier reply");
  expect((await call(ann.key, "POST", `/messages/${blockedReplyRoot}/thread/read`)).status).toBe(200);
  await reply(dan.key, lounge.roomId, blockedReplyRoot, "Dan replies");

  // 4. Threads in rooms Ann will lose access to.
  const privateRoot = await send(ann.key, inner.roomId, "Private thread");
  await reply(bob.key, inner.roomId, privateRoot, "Private reply");
  const groupRoot = await send(bob.key, group, "Group thread");
  await reply(cat.key, group, groupRoot, "Ping ", { id: ann.id, label: "Ann" });

  // Before blocking and leaving: 5 unread threads.
  const beforeAll = await threads(ann.key);
  const beforeUnread = await threads(ann.key, "?filter=unread");
  expect(await unreadThreads(ann.key)).toBe(5);
  expect(beforeAll.unreadThreads).toBe(5);
  expect(beforeUnread.unreadThreads).toBe(5);
  expect(beforeUnread.items).toHaveLength(5);

  // Block Dan, remove Ann from the private space, and leave the group DM.
  expect((await call(ann.key, "POST", "/chat/blocks", { actorId: dan.id })).status).toBe(200);
  expect((await call(admin, "DELETE", `/spaces/${inner.spaceId}/members/${ann.id}`)).status).toBe(200);
  expect((await call(ann.key, "POST", `/conversations/${group}/leave`)).status).toBe(200);

  const afterAll = await threads(ann.key);
  const afterUnread = await threads(ann.key, "?filter=unread");
  expect(await unreadThreads(ann.key)).toBe(1);
  expect(afterAll.unreadThreads).toBe(1);
  expect(afterUnread.unreadThreads).toBe(1);
  expect(afterUnread.items.map((t: any) => t.root.id)).toEqual([unreadRoot]);

  // Reading the last unread thread brings every unread counter to 0.
  expect((await call(ann.key, "POST", `/messages/${unreadRoot}/thread/read`)).status).toBe(200);
  expect(await unreadThreads(ann.key)).toBe(0);
  expect((await threads(ann.key)).unreadThreads).toBe(0);
  expect((await threads(ann.key, "?filter=unread")).items).toEqual([]);
});

test("re-following a thread advances the read marker to the latest reply", async () => {
  const ann = await member("Ann");
  const bob = await member("Bob");
  const lounge = await chatSpace("Lounge", "open", [ann.id, bob.id]);
  const root = await send(ann.key, lounge.roomId, "Release checklist");
  await reply(bob.key, lounge.roomId, root, "First reply");
  expect((await call(ann.key, "POST", `/messages/${root}/thread/read`)).status).toBe(200);

  expect((await call(ann.key, "PUT", `/messages/${root}/follow`, { following: false })).json).toEqual({ following: false });
  await reply(bob.key, lounge.roomId, root, "Second reply while unfollowed");
  await reply(bob.key, lounge.roomId, root, "Third reply while unfollowed");
  expect(await unreadThreads(ann.key)).toBe(0);

  expect((await call(ann.key, "PUT", `/messages/${root}/follow`, { following: true })).json).toEqual({ following: true });
  const view = await threads(ann.key);
  expect(view.items).toMatchObject([{ root: { id: root }, unreadCount: 0 }]);
  expect(view.unreadThreads).toBe(0);
  expect(await unreadThreads(ann.key)).toBe(0);

  // Replies arriving after re-following count as unread as usual.
  await reply(bob.key, lounge.roomId, root, "Fourth reply after re-follow");
  expect((await threads(ann.key)).items).toMatchObject([{ root: { id: root }, unreadCount: 1 }]);
  expect(await unreadThreads(ann.key)).toBe(1);
});

test("concurrent replies mentioning each other do not deadlock", async () => {
  const ann = await member("Ann");
  const bob = await member("Bob");
  const cat = await member("Cat");
  const lounge = await chatSpace("Lounge", "open", [ann.id, bob.id, cat.id]);
  const root = await send(cat.key, lounge.roomId, "Concurrent thread");

  for (let i = 0; i < 20; i++) {
    const [r1, r2] = await Promise.all([
      reply(ann.key, lounge.roomId, root, `Ann #${i} `, { id: bob.id, label: "Bob" }),
      reply(bob.key, lounge.roomId, root, `Bob #${i} `, { id: ann.id, label: "Ann" }),
    ]);
    expect(r1).toBeTruthy();
    expect(r2).toBeTruthy();
  }

  const thread = (await call(cat.key, "GET", `/messages/${root}/thread?limit=50`)).json;
  expect(thread.items).toHaveLength(40);
  expect(await threadIds(ann.key)).toEqual([root]);
  expect(await threadIds(bob.key)).toEqual([root]);
  expect(await threadIds(cat.key)).toEqual([root]);
});
