import { afterAll, beforeAll, expect, test } from "bun:test";
import { count, eq, sql } from "drizzle-orm";
import { InProcessRealtime, issueApiKey, publishScheduledPosts, type RealtimeEvent } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/** `clientKey`: sending a post, comment or chat message again returns what the first request created, and nothing else happens. */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const { posts, comments, chatMessages, chatRooms, chatReadStates, notifications, outboxEvents, auditLog, memberPoints, postFollows, postTopics, polls } = schema;
const realtime = new InProcessRealtime();
const app = createApp(db, [], { realtime });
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

const doc = (text: string, ...mentions: { id: string; label: string }[]) => ({
  type: "doc" as const,
  content: [{ type: "paragraph", content: [{ type: "text", text }, ...mentions.map((attrs) => ({ type: "mention", attrs }))] }],
});

type Member = { id: string; key: string };
async function member(name: string, role: "admin" | "moderator" | "member" = "member", communityId = s.communityId): Promise<Member> {
  const [actor] = await db.insert(schema.actors).values({ communityId, kind: "human", handle: `${name}${n++}`, displayName: name, role }).returning();
  return { id: actor!.id, key: await issueApiKey(db, { actorId: actor!.id, name: "test", scopes: { actions: ["*"] } }) };
}

async function space(body: Record<string, unknown> = {}) {
  const res = await call(s.keys.admin, "POST", "/spaces", { name: `Once ${n++}`, ...body });
  expect(res.status).toBe(200);
  return res.json;
}

/** Everything a create may touch besides its own row. Emails, pushes and webhooks all start from the outbox. */
async function sideEffects(roomId?: string) {
  const rows = async (table: typeof notifications | typeof outboxEvents | typeof auditLog | typeof postFollows | typeof postTopics | typeof polls) => (await db.select({ n: count() }).from(table))[0]!.n;
  return {
    notifications: await rows(notifications),
    outbox: await rows(outboxEvents),
    audit: await rows(auditLog),
    follows: await rows(postFollows),
    topics: await rows(postTopics),
    polls: await rows(polls),
    points: await db.select().from(memberPoints).orderBy(memberPoints.actorId),
    room: roomId ? await db.select().from(chatRooms).where(eq(chatRooms.id, roomId)) : null,
    read: roomId ? await db.select().from(chatReadStates).where(eq(chatReadStates.roomId, roomId)).orderBy(chatReadStates.actorId) : null,
  };
}

let ann: Member;
let ben: Member;
let general: string;
let hostPost: string;
let roomId: string;
let dmId: string;
let rootId: string;
const events: RealtimeEvent[] = [];
const listening = new AbortController();

beforeAll(async () => {
  s = await seed(db, `once-${Date.now()}`);
  general = s.spaces.general.id;
  [ann, ben] = [await member("ann"), await member("ben")];
  const chat = await space({ type: "chat" });
  for (const who of [ann, ben]) {
    await call(who.key, "POST", `/spaces/${general}/join`);
    await call(who.key, "POST", `/spaces/${chat.id}/join`);
  }
  hostPost = (await call(ben.key, "POST", `/spaces/${general}/posts`, { body: doc("Host") })).json.id;
  roomId = (await call(ann.key, "GET", `/spaces/${chat.id}/chat`)).json.id;
  dmId = (await call(ann.key, "POST", "/conversations/dm", { actorId: ben.id })).json.id;
  rootId = (await call(ben.key, "POST", `/conversations/${roomId}/messages`, { body: doc("Root") })).json.id;
  void (async () => {
    for await (const event of realtime.subscribe(s.communityId, listening.signal)) events.push(event);
  })();
});

afterAll(async () => {
  listening.abort();
  await db.$client.end();
});

/** Every call that takes a key: how it is made, and the table its row lands in. */
const kinds = () => {
  const mention = { id: ben.id, label: "ben" };
  return [
    { name: "a post", path: `/spaces/${general}/posts`, body: { title: "Hi", body: doc("Hello ", mention), poll: { question: "Which?", options: ["a", "b"] } }, table: posts },
    { name: "a comment", path: `/posts/${hostPost}/comments`, body: { body: doc("Nice ", mention) }, table: comments },
    { name: "a chat space message", path: `/conversations/${roomId}/messages`, body: { body: doc("Hey ", mention) }, table: chatMessages, room: roomId },
    { name: "a direct message", path: `/conversations/${dmId}/messages`, body: { body: doc("Psst") }, table: chatMessages, room: dmId },
    { name: "a thread reply", path: `/conversations/${roomId}/messages`, body: { parentId: rootId, body: doc("In thread") }, table: chatMessages, room: roomId },
  ];
};
const kept = (table: typeof posts | typeof comments | typeof chatMessages, clientKey: string) => db.select({ id: table.id }).from(table).where(eq(table.clientKey, clientKey));

test("sending again with the same key returns the first one and does nothing else", async () => {
  for (const { name, path, body, table, room } of kinds()) {
    const clientKey = crypto.randomUUID();
    const first = await call(ann.key, "POST", path, { ...body, clientKey });
    expect([name, first.status]).toEqual([name, 200]);
    const before = await sideEffects(room);
    const heard = events.length;
    const again = await call(ann.key, "POST", path, { ...body, clientKey });
    expect([name, again.status]).toEqual([name, 200]);
    // The same thing in the same shape.
    expect([name, again.json]).toEqual([name, first.json]);
    expect([name, await sideEffects(room)]).toEqual([name, before]);
    expect([name, events.length]).toEqual([name, heard]);
    expect([name, await kept(table, clientKey)]).toEqual([name, [{ id: first.json.id }]]);
  }
});

test("a reply to a comment is sent once, under its parent", async () => {
  const parent = (await call(ben.key, "POST", `/posts/${hostPost}/comments`, { body: doc("Parent") })).json;
  const input = { parentId: parent.id, body: doc("Reply"), clientKey: crypto.randomUUID() };
  const first = await call(ann.key, "POST", `/posts/${hostPost}/comments`, input);
  const again = await call(ann.key, "POST", `/posts/${hostPost}/comments`, input);
  expect(first.json.parentId).toBe(parent.id);
  expect(again.json).toEqual(first.json);
});

test("requests that arrive at the same moment create one", async () => {
  for (const { name, path, body, table } of kinds()) {
    const clientKey = crypto.randomUUID();
    const before = await sideEffects();
    const answers = await Promise.all(Array.from({ length: 8 }, () => call(ann.key, "POST", path, { ...body, clientKey })));
    expect([name, answers.map((a) => a.status)]).toEqual([name, Array(8).fill(200)]);
    expect([name, new Set(answers.map((a) => a.json.id)).size]).toEqual([name, 1]);
    expect([name, (await kept(table, clientKey)).length]).toEqual([name, 1]);
    expect([name, (await sideEffects()).audit]).toEqual([name, before.audit + 1]);
  }
});

test("a request that meets the first one still being saved waits for it: its row if it was saved, a new one if it was not", async () => {
  for (const saved of [true, false]) {
    for (const { name, path, body, table } of kinds()) {
      const clientKey = crypto.randomUUID();
      const id = Bun.randomUUIDv7();
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      let inserted!: () => void;
      const ready = new Promise<void>((resolve) => (inserted = resolve));
      const words = { id, authorId: ann.id, body: doc("First"), bodyText: "First", clientKey };
      const first = db
        .transaction(async (tx) => {
          if (table === posts) await tx.insert(posts).values({ ...words, spaceId: general, slug: `first-${id}` });
          else if (table === comments) await tx.insert(comments).values({ ...words, postId: hostPost });
          else await tx.insert(chatMessages).values({ ...words, roomId });
          inserted();
          await held;
          if (!saved) throw new Error("lost");
        })
        .catch(() => {});
      await ready;
      const second = call(ann.key, "POST", path, { ...body, clientKey });
      const waiting = async () => (await db.execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`))[0]!.n > 0;
      for (let i = 0; i < 200 && !(await waiting()); i++) await Bun.sleep(10);
      expect([name, await waiting()]).toEqual([name, true]);
      release();
      await first;
      const answer = await second;
      expect([name, answer.status]).toEqual([name, 200]);
      expect([name, answer.json.id === id]).toEqual([name, saved]);
      expect([name, await kept(table, clientKey)]).toEqual([name, [{ id: answer.json.id }]]);
    }
  }
});

test("a key of someone else, in this community or another, matches nothing", async () => {
  const elsewhere = await seed(db, `once-other-${Date.now()}`);
  const far = await member("far", "member", elsewhere.communityId);
  await call(far.key, "POST", `/spaces/${elsewhere.spaces.general.id}/join`);
  for (const { name, path, body } of kinds()) {
    const clientKey = crypto.randomUUID();
    const hers = await call(ann.key, "POST", path, { ...body, clientKey });
    const his = await call(ben.key, "POST", path, { body: doc("Ben's own"), clientKey });
    expect([name, his.status]).toEqual([name, 200]);
    expect([name, his.json.id === hers.json.id]).toEqual([name, false]);
    expect([name, his.json.author.id, his.json.bodyText]).toEqual([name, ben.id, "Ben's own"]);
  }
  const clientKey = crypto.randomUUID();
  const here = await call(ann.key, "POST", `/spaces/${general}/posts`, { body: doc("Here"), clientKey });
  const there = await call(far.key, "POST", `/spaces/${elsewhere.spaces.general.id}/posts`, { body: doc("There"), clientKey });
  expect(there.json.bodyText).toBe("There");
  expect(there.json.id).not.toBe(here.json.id);
});

test("without a key every request creates, and a new key is a new thing", async () => {
  for (const { name, path, body, table } of kinds()) {
    const made = [await call(ann.key, "POST", path, body), await call(ann.key, "POST", path, body), await call(ann.key, "POST", path, { ...body, clientKey: crypto.randomUUID() })];
    expect([name, new Set(made.map((m) => m.json.id)).size]).toEqual([name, 3]);
    const [row] = await db.select({ clientKey: table.clientKey }).from(table).where(eq(table.id, made[0]!.json.id));
    expect([name, row]).toEqual([name, { clientKey: null }]);
  }
  expect((await call(ann.key, "POST", `/spaces/${general}/posts`, { body: doc("x"), clientKey: "not a uuid" })).status).toBe(400);
});

test("drafts and scheduled posts are kept once, also when the time has passed or the post is out by the retry", async () => {
  const mod = await member("mod", "moderator");
  const path = `/spaces/${general}/posts`;
  const draft = { body: doc("Draft"), draft: true, clientKey: crypto.randomUUID() };
  const kept = await call(mod.key, "POST", path, draft);
  expect(kept.json.status).toBe("draft");
  expect((await call(mod.key, "POST", path, draft)).json).toEqual(kept.json);

  const at = new Date(Date.now() + 400);
  const timed = { body: doc("Later"), publishAt: at.toISOString(), clientKey: crypto.randomUUID() };
  const scheduled = await call(mod.key, "POST", path, timed);
  expect(scheduled.json.status).toBe("scheduled");
  await Bun.sleep(450);
  await publishScheduledPosts(db);
  const again = await call(mod.key, "POST", path, timed);
  expect(again.json).toMatchObject({ id: scheduled.json.id, status: "published" });
});

test("a retry finds what was sent even when sending is no longer possible, and as it is now", async () => {
  const cat = await member("cat");
  await call(cat.key, "POST", `/spaces/${general}/join`);
  const host = (await call(ben.key, "POST", `/spaces/${general}/posts`, { body: doc("Closing soon") })).json.id;
  const comment = { body: doc("Just in time"), clientKey: crypto.randomUUID() };
  const first = await call(cat.key, "POST", `/posts/${host}/comments`, comment);
  await call(s.keys.admin, "PATCH", `/posts/${host}/moderation`, { commentsClosed: true });
  expect((await call(cat.key, "POST", `/posts/${host}/comments`, { body: doc("Too late") })).status).toBe(403);
  await call(cat.key, "PATCH", `/comments/${first.json.id}`, { body: doc("Reworded") });
  expect((await call(cat.key, "POST", `/posts/${host}/comments`, comment)).json).toMatchObject({ id: first.json.id, bodyText: "Reworded" });

  const post = { body: doc("Before leaving"), clientKey: crypto.randomUUID() };
  const sent = await call(cat.key, "POST", `/spaces/${general}/posts`, post);
  await call(cat.key, "POST", `/spaces/${general}/leave`);
  expect((await call(cat.key, "POST", `/spaces/${general}/posts`, { body: doc("After") })).status).toBe(403);
  expect((await call(cat.key, "POST", `/spaces/${general}/posts`, post)).json.id).toBe(sent.json.id);
});

test("what was deleted since is not sent again", async () => {
  const [post, comment, message] = kinds();
  const sent = async ({ path, body }: { path: string; body: object }) => {
    const input = { ...body, clientKey: crypto.randomUUID() };
    const first = await call(ann.key, "POST", path, input);
    return { id: first.json.id as string, clientKey: input.clientKey, again: () => call(ann.key, "POST", path, input) };
  };
  const p = await sent(post!);
  await call(ann.key, "DELETE", `/posts/${p.id}`);
  const refused = await p.again();
  expect(refused.status).toBe(409);
  expect(refused.json.data).toEqual({ reason: "POST_ALREADY_SENT_DELETED" });
  expect(await kept(posts, p.clientKey)).toEqual([{ id: p.id }]);

  // Comments and messages have a shape for "deleted": the placeholder their thread shows.
  const c = await sent(comment!);
  await call(ann.key, "DELETE", `/comments/${c.id}`);
  expect((await c.again()).json).toMatchObject({ id: c.id, deleted: true, bodyText: "" });
  const m = await sent(message!);
  await call(ann.key, "DELETE", `/messages/${m.id}`);
  expect((await m.again()).json).toMatchObject({ id: m.id, deleted: true, bodyText: "" });
});

test("a post given to another author takes no key along", async () => {
  const path = `/spaces/${general}/posts`;
  const clientKey = crypto.randomUUID();
  const post = (await call(ann.key, "POST", path, { body: doc("Handed over"), clientKey })).json;
  await call(s.keys.admin, "PUT", `/posts/${post.id}/author`, { authorId: ben.id });
  const [row] = await db.select({ authorId: posts.authorId, clientKey: posts.clientKey }).from(posts).where(eq(posts.id, post.id));
  expect(row).toEqual({ authorId: ben.id, clientKey: null });
  const his = await call(ben.key, "POST", path, { body: doc("His"), clientKey });
  expect(his.json.id).not.toBe(post.id);
});

test("an agent at its daily quota gets its answer again, and the retry counts for nothing", async () => {
  const agent = s.actors.agent.id;
  const key = await issueApiKey(db, { actorId: agent, name: "quota", scopes: { actions: ["*"] } });
  await db.update(schema.agents).set({ dailyQuota: 1 }).where(eq(schema.agents.actorId, agent));
  const input = { body: doc("One a day"), clientKey: crypto.randomUUID() };
  const first = await call(key, "POST", `/posts/${hostPost}/comments`, input);
  expect(first.status).toBe(200);
  expect((await call(key, "POST", `/posts/${hostPost}/comments`, { body: doc("Another") })).status).toBe(429);
  expect((await call(key, "POST", `/posts/${hostPost}/comments`, input)).json.id).toBe(first.json.id);
});
