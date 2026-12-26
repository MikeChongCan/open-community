import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { issueApiKey, localEmbedder, syncSearchIndex } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/** Blocking hides content (#58 item 2, App Store 1.2): what the blocked person writes disappears for the blocker. */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const embedder = localEmbedder();
const app = createApp(db, [], { ai: { embedder, llm: null } });
let s: Awaited<ReturnType<typeof seed>>;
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

const doc = (text: string, mention?: { id: string; label: string }) => ({
  type: "doc" as const,
  content: [{ type: "paragraph", content: [{ type: "text", text }, ...(mention ? [{ type: "mention", attrs: mention }] : [])] }],
});

async function member(name: string) {
  const [actor] = await db
    .insert(schema.actors)
    .values({ communityId: s.communityId, kind: "human", handle: `${name}${n++}`, displayName: name, joinedAt: new Date(Date.now() - 30 * 86_400_000) })
    .returning();
  await db.insert(schema.spaceMembers).values({ spaceId: s.spaces.general.id, actorId: actor!.id });
  return { id: actor!.id, key: await issueApiKey(db, { actorId: actor!.id, name: "test", scopes: { actions: ["*"] } }) };
}

const post = async (who: { key: string }, text: string) => (await call(who.key, "POST", `/spaces/${s.spaces.general.id}/posts`, { title: text, body: doc(text) })).json.id as string;
const comment = async (who: { key: string }, postId: string, text: string, parentId?: string) =>
  (await call(who.key, "POST", `/posts/${postId}/comments`, { body: doc(text), ...(parentId ? { parentId } : {}) })).json.id as string;
const feedIds = async (who: { key: string }) => (await call(who.key, "GET", "/feed?limit=100")).json.items.map((p: any) => p.id);
const commentIds = async (who: { key: string }, postId: string) => (await call(who.key, "GET", `/posts/${postId}/comments?limit=100`)).json.items.map((c: any) => c.id);
const noteActors = async (who: { key: string }) => (await call(who.key, "GET", "/notifications")).json.items.map((x: any) => x.actor?.id);

beforeAll(async () => {
  s = await seed(db, `blocking-${Date.now()}`);
});

test("after A blocks B, B's posts, comments, replies under them, chat messages and notifications disappear for A only", async () => {
  const ann = await member("ann");
  const bob = await member("bob");
  const cy = await member("cy");

  const annPost = await post(ann, "ann asks");
  const bobPost = await post(bob, "bob posts");
  const bobComment = await comment(bob, annPost, "bob answers");
  const cyReplyToBob = await comment(cy, annPost, "cy replies to bob", bobComment);
  const cyComment = await comment(cy, annPost, "cy answers");
  const group = (await call(cy.key, "POST", "/conversations/group", { actorIds: [ann.id, bob.id] })).json.id;
  await call(bob.key, "POST", `/conversations/${group}/messages`, { body: doc("bob says hi") });
  await call(cy.key, "POST", `/conversations/${group}/messages`, { body: doc("cy says hi") });
  expect(await noteActors(ann)).toContain(bob.id);

  expect((await call(ann.key, "POST", "/chat/blocks", { actorId: bob.id })).status).toBe(200);

  expect(await feedIds(ann)).not.toContain(bobPost);
  expect(await feedIds(ann)).toContain(annPost);
  expect((await call(ann.key, "GET", `/posts/${bobPost}`)).status).toBe(404);
  expect(await commentIds(ann, annPost)).toEqual(expect.arrayContaining([cyComment]));
  expect(await commentIds(ann, annPost)).not.toContain(bobComment);
  expect(await commentIds(ann, annPost)).not.toContain(cyReplyToBob);
  const annMessages = (await call(ann.key, "GET", `/conversations/${group}/messages`)).json.items.map((m: any) => m.bodyText);
  expect(annMessages).toEqual(["cy says hi"]);
  expect(await noteActors(ann)).not.toContain(bob.id);

  // New activity from B never reaches A (in-app or push), mentions included.
  const fromBob = async () => (await db.select().from(schema.notifications)).filter((x) => x.recipientId === ann.id && x.actorId === bob.id).length;
  const before = await fromBob();
  await comment(bob, annPost, "bob again");
  await call(bob.key, "POST", `/spaces/${s.spaces.general.id}/posts`, { title: "hey", body: doc("hey ", { id: ann.id, label: "ann" }) });
  expect(await fromBob()).toBe(before);
  expect(await noteActors(ann)).not.toContain(bob.id);

  // Everyone else still sees B.
  expect(await feedIds(cy)).toContain(bobPost);
  expect(await commentIds(cy, annPost)).toEqual(expect.arrayContaining([bobComment, cyReplyToBob]));
  expect((await call(cy.key, "GET", `/conversations/${group}/messages`)).json.items.map((m: any) => m.bodyText)).toContain("bob says hi");

  // Unblocking brings it all back.
  await call(ann.key, "DELETE", `/chat/blocks/${bob.id}`);
  expect(await feedIds(ann)).toContain(bobPost);
  expect(await commentIds(ann, annPost)).toContain(bobComment);
});

const send = async (who: { key: string }, roomId: string, text: string, parentId?: string) =>
  (await call(who.key, "POST", `/conversations/${roomId}/messages`, { body: doc(text), ...(parentId ? { parentId } : {}) })).json.id as string;

function listen(key: string) {
  const controller = new AbortController();
  const events: any[] = [];
  void Promise.resolve(app.fetch(new Request("http://test/api/v1/chat/events", { headers: { authorization: `Bearer ${key}`, accept: "text/event-stream" }, signal: controller.signal })))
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
}

test("chat previews, pins, the thread inbox, saved messages and live events leave out what a blocked person wrote", async () => {
  const ann = await member("ann");
  const bob = await member("bob");
  const cy = await member("cy");
  const group = (await call(cy.key, "POST", "/conversations/group", { actorIds: [ann.id, bob.id] })).json.id as string;

  const cyRoot = await send(cy, group, "cy starts a thread");
  const annReply = await send(ann, group, "ann replies to cy", cyRoot);
  const bobRoot = await send(bob, group, "bob starts a thread");
  await send(ann, group, "ann replies to bob", bobRoot);
  const bobPinned = await send(bob, group, "bob pinned note");
  const cyPinned = await send(cy, group, "cy pinned note");
  await call(cy.key, "PUT", `/messages/${bobPinned}/pin`, { pinned: true });
  await call(cy.key, "PUT", `/messages/${cyPinned}/pin`, { pinned: true });
  expect((await call(ann.key, "PUT", `/me/bookmarks/message/${bobPinned}`)).json).toEqual({ bookmarked: true });
  expect((await call(ann.key, "PUT", `/me/bookmarks/message/${cyPinned}`)).json).toEqual({ bookmarked: true });

  expect((await call(ann.key, "POST", "/chat/blocks", { actorId: bob.id })).status).toBe(200);
  await send(bob, group, "bob replies last", cyRoot);
  await send(cy, group, "cy says something");
  await send(bob, group, "bob speaks last");

  const conversation = (await call(ann.key, "GET", "/conversations")).json.items.find((c: any) => c.id === group);
  expect(conversation.lastMessage).toMatchObject({ excerpt: "cy says something", author: { id: cy.id } });
  expect(conversation.unreadCount).toBe(2);
  expect((await call(cy.key, "GET", "/conversations")).json.items.find((c: any) => c.id === group).lastMessage.excerpt).toBe("bob speaks last");

  expect((await call(ann.key, "GET", `/conversations/${group}/pins`)).json.items.map((m: any) => m.id)).toEqual([cyPinned]);

  const threads = (await call(ann.key, "GET", "/chat/threads")).json;
  expect(threads.items.map((t: any) => t.root.id)).toEqual([cyRoot]);
  expect(threads.items[0]).toMatchObject({ replyCount: 1, lastReply: { id: annReply, author: { id: ann.id } }, unreadCount: 0 });
  expect(threads.unreadThreads).toBe(0);

  expect((await call(ann.key, "GET", "/me/bookmarks?type=message")).json.items.map((i: any) => i.subjectId)).toEqual([cyPinned]);

  const space = (await call(s.keys.admin, "POST", "/spaces", { name: `Live ${n++}`, type: "posts", visibility: "open" })).json.id as string;
  for (const who of [ann, bob, cy]) expect((await call(who.key, "POST", `/spaces/${space}/join`)).status).toBe(200);
  const annStream = listen(ann.key);
  const cyStream = listen(cy.key);
  await Bun.sleep(50);
  await call(bob.key, "PATCH", `/messages/${bobPinned}`, { body: doc("bob edits") });
  await call(bob.key, "POST", `/spaces/${space}/posts`, { title: "bob news", body: doc("bob news") });
  await Bun.sleep(100);
  annStream.stop();
  cyStream.stop();
  const fromBob = (events: any[]) => events.filter((e) => e.actorId === bob.id).map((e) => e.type).sort();
  expect(fromBob(cyStream.events)).toEqual(["message.updated", "post.created"]);
  expect(fromBob(annStream.events)).toEqual([]);
});

test("keyword search, semantic search and Ask leave out a blocked person's posts, comments, events and what hangs under them", async () => {
  const ann = await member("ann");
  const bob = await member("bob");
  const cy = await member("cy");
  const word = `zqblk${Date.now()}`;
  const bobPost = await post(bob, `${word} bob post`);
  const cyPost = await post(cy, `${word} cy post`);
  const cyUnderBob = await comment(cy, bobPost, `${word} cy under bob post`);
  const bobComment = await comment(bob, cyPost, `${word} bob comment`);
  const cyReplyToBob = await comment(cy, cyPost, `${word} cy reply to bob`, bobComment);
  const cyComment = await comment(cy, cyPost, `${word} cy comment`);
  const events = (await call(s.keys.admin, "POST", "/spaces", { type: "events", name: `Events ${n++}`, visibility: "open" })).json.id as string;
  for (const who of [ann, bob]) expect((await call(who.key, "POST", `/spaces/${events}/join`)).status).toBe(200);
  const at = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
  const bobEvent = await call(bob.key, "POST", "/events", { spaceId: events, title: `${word} bob event`, body: doc(`${word} bob event`), startsAt: at(48), endsAt: at(49), timezone: "UTC", location: { type: "tbd" } });
  expect(bobEvent.status).toBe(200);
  for (let i = 0; i < 50 && (await syncSearchIndex(db, embedder, { batch: 200, communityId: s.communityId })).embedded > 0; i++);

  expect((await call(ann.key, "POST", "/chat/blocks", { actorId: bob.id })).status).toBe(200);
  const hidden = [bobPost, cyUnderBob, bobComment, cyReplyToBob, bobEvent.json.id];
  const found = async (who: { key: string }, query: string) => (await call(who.key, "GET", `/search?q=${word}&limit=50${query}`)).json.groups.flatMap((g: any) => g.items).map((h: any) => h.id);
  const cited = async (who: { key: string }) => (await call(who.key, "POST", "/ask", { q: `${word} cy bob` })).json.citations.map((c: any) => c.id);

  for (const query of ["&type=posts", "&type=comments", "&type=events", "&type=posts&semantic=true", "&type=comments&semantic=true"]) {
    const ids = await found(ann, query);
    for (const id of hidden) expect([query, ids.includes(id)]).toEqual([query, false]);
  }
  expect(await found(ann, "&type=comments")).toContain(cyComment);
  expect(await found(ann, "&type=posts&semantic=true")).toContain(cyPost);
  const annCited = await cited(ann);
  expect(annCited.length).toBeGreaterThan(0);
  for (const id of hidden) expect(annCited).not.toContain(id);
  // One source per question, so the keyword matches are cited on their own.
  for (const [text, id] of [["bob post", bobPost], ["cy under bob post", cyUnderBob], ["bob comment", bobComment], ["cy reply to bob", cyReplyToBob]] as const) {
    const ask = async (who: { key: string }) => (await call(who.key, "POST", "/ask", { q: `${word} ${text}` })).json.citations.map((c: any) => c.id);
    expect([text, (await ask(ann)).includes(id)]).toEqual([text, false]);
    expect([text, (await ask(cy)).includes(id)]).toEqual([text, true]);
  }

  expect(await found(cy, "&type=comments")).toEqual(expect.arrayContaining([cyUnderBob, bobComment, cyReplyToBob]));
  expect(await found(cy, "&type=events")).toContain(bobEvent.json.id);
  // Bob's post ties with four other sources for the last four slots, so which of them is cited is arbitrary.
  expect(await cited(cy)).toEqual(expect.arrayContaining([cyUnderBob, cyReplyToBob]));
});

test("blocking hides a post from reading, not from moderating it or from unfollowing it", async () => {
  const ann = await member("ann");
  const bob = await member("bob");
  const bobPost = await post(bob, "bob posts for the mods");
  const annPost = await post(ann, "ann posts");
  const bobComment = await comment(bob, bobPost, "bob comments");
  const annComment = await comment(ann, bobPost, "ann comments");
  const other = (await call(s.keys.admin, "POST", "/spaces", { name: `Move ${n++}`, type: "posts", visibility: "open" })).json.id as string;
  expect((await call(ann.key, "POST", `/posts/${bobPost}/follow`)).status).toBe(200);

  expect((await call(ann.key, "POST", "/chat/blocks", { actorId: bob.id })).status).toBe(200);
  expect((await call(s.keys.admin, "POST", "/chat/blocks", { actorId: bob.id })).status).toBe(200);
  expect((await call(ann.key, "GET", `/posts/${bobPost}`)).status).toBe(404);
  expect((await call(ann.key, "DELETE", `/posts/${bobPost}/follow`)).json).toEqual({ following: false });
  expect((await call(ann.key, "DELETE", `/comments/${annComment}`)).status).toBe(200);

  const admin = s.keys.admin;
  expect((await call(admin, "GET", `/posts/${bobPost}`)).status).toBe(404);
  expect((await call(admin, "PATCH", `/posts/${bobPost}/moderation`, { commentsClosed: true })).json).toMatchObject({ id: bobPost, commentsClosed: true });
  expect((await call(admin, "PATCH", `/posts/${bobPost}`, { title: "retitled by mods" })).json).toMatchObject({ id: bobPost, title: "retitled by mods" });
  expect((await call(admin, "POST", `/posts/${bobPost}/move`, { spaceId: other })).json).toMatchObject({ id: bobPost, spaceId: other });
  expect((await call(admin, "DELETE", `/comments/${bobComment}`)).status).toBe(200);
  expect((await call(admin, "DELETE", `/posts/${bobPost}`)).status).toBe(200);
  expect((await call(ann.key, "GET", `/posts/${annPost}`)).status).toBe(200);
});

test("after blocking an author you can still unbookmark their post and report it or a comment under it", async () => {
  const ann = await member("ann");
  const bob = await member("bob");
  const bobPost = await post(bob, "bob posts to be reported");
  const bobComment = await comment(bob, bobPost, "bob comments to be reported");
  expect((await call(ann.key, "PUT", `/posts/${bobPost}/bookmark`)).status).toBe(200);
  expect((await call(ann.key, "POST", "/chat/blocks", { actorId: bob.id })).status).toBe(200);
  expect((await call(ann.key, "DELETE", `/posts/${bobPost}/bookmark`)).json).toEqual({ bookmarked: false });
  expect((await call(ann.key, "POST", "/reports", { subjectType: "post", subjectId: bobPost, reason: "spam" })).status).toBe(200);
  expect((await call(ann.key, "POST", "/reports", { subjectType: "comment", subjectId: bobComment, reason: "spam" })).status).toBe(200);
});

afterAll(() => db.$client.end());

test("someone A blocked is not suggested to A: not to greet on the welcome page, not to mention; the directory still lists them", async () => {
  const dee = await member("dee");
  const eli = await member("eli");
  // Signed in, as mention suggestions ask, and seen just now, so the welcome page picks them first.
  const [user] = await db.insert(schema.users).values({ id: crypto.randomUUID(), name: "eli", email: `eli-${Date.now()}@example.com` }).returning();
  await db.update(schema.actors).set({ userId: user!.id, lastSeenAt: new Date(Date.now() + 60_000) }).where(eq(schema.actors.id, eli.id));
  const similar = async () => (await call(dee.key, "GET", "/me/welcome")).json.similar.map((x: any) => x.actor.id);
  const listed = async (query: string) => (await call(dee.key, "GET", `/directory?q=eli&limit=50${query}`)).json.items.map((x: any) => x.actor.id);
  expect(await similar()).toContain(eli.id);
  expect(await listed("&claimedOnly=true")).toContain(eli.id);

  expect((await call(dee.key, "POST", "/chat/blocks", { actorId: eli.id })).status).toBe(200);

  expect(await similar()).not.toContain(eli.id);
  expect(await listed("&claimedOnly=true")).not.toContain(eli.id);
  expect(await listed("")).toContain(eli.id);
});
