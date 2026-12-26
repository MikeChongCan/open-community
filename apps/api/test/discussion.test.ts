import { afterAll, beforeAll, expect, test } from "bun:test";
import { issueApiKey } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { eq } from "drizzle-orm";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/** The line under a post's card (`discussion`): it shows nothing the viewer could not read under the post. */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const app = createApp(db, []);
let s: Awaited<ReturnType<typeof seed>>;
let n = 0;
type Person = { id: string; key: string };
let viewer: Person, author: Person, moderator: Person, ana: Person, ben: Person, cleo: Person, dan: Person;
let spaceId: string;

async function call(key: string, method: string, path: string, body?: unknown) {
  const res = await app.fetch(
    new Request(`http://test/api/v1${path}`, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }),
  );
  const text = await res.text();
  if (res.status !== 200) throw new Error(`${method} ${path}: ${res.status} ${text}`);
  return { text, json: JSON.parse(text) as any };
}
const doc = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

async function person(displayName: string, role: "member" | "moderator" = "member"): Promise<Person> {
  const [actor] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", handle: `disc${Date.now()}${n++}`, displayName }).returning();
  await db.insert(schema.spaceMembers).values({ spaceId, actorId: actor!.id, role });
  return { id: actor!.id, key: await issueApiKey(db, { actorId: actor!.id, name: "test", scopes: { actions: ["*"] } }) };
}

const write = async (title: string, by = author) => (await call(by.key, "POST", `/spaces/${spaceId}/posts`, { title, body: doc(title) })).json.id as string;
const reply = async (who: Person, postId: string, text: string, parentId?: string) => (await call(who.key, "POST", `/posts/${postId}/comments`, { body: doc(text), parentId })).json.id as string;
const moderate = (postId: string, settings: Record<string, unknown>) => call(s.keys.admin, "PATCH", `/posts/${postId}/moderation`, settings);
const hold = (commentId: string, status: "pending" | "rejected") => db.update(schema.comments).set({ status }).where(eq(schema.comments.id, commentId));

/** The post as a list sends it to `who`, and the whole raw answer it came in. */
async function card(who: Person, postId: string, path = `/spaces/${spaceId}/posts?limit=50`) {
  const { json, text } = await call(who.key, "GET", path);
  const post = json.items.find((p: any) => p.id === postId);
  return { post, discussion: post.discussion, raw: JSON.stringify(post.discussion), text };
}

beforeAll(async () => {
  s = await seed(db, `discussion-${Date.now()}`);
  spaceId = (await call(s.keys.admin, "POST", "/spaces", { name: "Discussion", visibility: "open" })).json.id;
  viewer = await person("Viewer");
  author = await person("Writer");
  moderator = await person("Moderator", "moderator");
  ana = await person("Ana");
  ben = await person("Ben");
  cleo = await person("Cleo");
  dan = await person("Dan");
}, 60_000);

afterAll(() => db.$client.end());

test("the latest reply and at most three people, latest first and once each, in the space and the home feed", async () => {
  const post = await write("busy");
  for (const [who, text] of [[ana, "one"], [ben, "two"], [cleo, "three"], [ben, "four"], [dan, `five   ${"long ".repeat(60)}`]] as const) await reply(who, post, text);
  for (const path of [undefined, "/feed?limit=50"]) {
    const { discussion } = await card(viewer, post, path);
    expect(discussion.people.map((p: any) => p.id)).toEqual([dan.id, ben.id, cleo.id]);
    expect(discussion.lastReply.author.id).toBe(dan.id);
    expect(discussion.lastReply.excerpt).toStartWith("five long long");
    expect(discussion.lastReply.excerpt).toHaveLength(141);
    expect(Date.parse(discussion.lastReply.createdAt)).toBeGreaterThan(0);
  }
});

test("a post without replies has none", async () => {
  const post = await write("quiet");
  expect((await card(viewer, post)).discussion).toBeNull();
});

test("a deleted comment is never sent, and a reply under its placeholder still is, as under the post", async () => {
  const post = await write("deleted");
  const top = await reply(ana, post, "secretdeleted");
  await reply(ben, post, "kept answer", top);
  const gone = await reply(cleo, post, "secretdeletedtoo");
  for (const [who, id] of [[ana, top], [cleo, gone]] as const) await call(who.key, "DELETE", `/comments/${id}`);
  const { text, raw, discussion } = await card(viewer, post);
  expect(text).not.toContain("secretdeleted");
  expect(raw).not.toContain(ana.id);
  expect(raw).not.toContain(cleo.id);
  expect(discussion.people.map((p: any) => p.id)).toEqual([ben.id]);
});

test("a comment that is not published is never sent, not even to its author or a moderator", async () => {
  const post = await write("held");
  await hold(await reply(ana, post, "secretpending"), "pending");
  await hold(await reply(ben, post, "secretrejected"), "rejected");
  for (const who of [viewer, ana, moderator]) {
    const { text, discussion } = await card(who, post);
    expect(text).not.toContain("secretpending");
    expect(text).not.toContain("secretrejected");
    expect(discussion).toBeNull();
  }
});

test("hidden comments: nothing for members, the author included; moderators see it", async () => {
  const post = await write("hidden section");
  await reply(ana, post, "secrethiddensection");
  await moderate(post, { commentsHidden: true });
  for (const who of [viewer, author, ana]) {
    const { text, discussion } = await card(who, post);
    expect(discussion).toBeNull();
    expect(text).not.toContain("secrethiddensection");
  }
  expect((await card(moderator, post)).discussion.lastReply.excerpt).toBe("secrethiddensection");
});

test("blocking: the blocked person's replies are gone, and the replies under theirs", async () => {
  const post = await write("blocked");
  await reply(ben, post, "fine");
  const theirs = await reply(cleo, post, "secretblocked");
  await reply(ana, post, "secretunderblocked", theirs);
  await call(viewer.key, "POST", "/chat/blocks", { actorId: cleo.id });
  const { text, raw, discussion } = await card(viewer, post);
  expect(text).not.toContain("secretblocked");
  expect(text).not.toContain("secretunderblocked");
  expect(raw).not.toContain(cleo.id);
  expect(raw).not.toContain(ana.id);
  expect(discussion.people.map((p: any) => p.id)).toEqual([ben.id]);
  expect((await card(dan, post)).discussion.lastReply.excerpt).toBe("secretunderblocked");
  await call(viewer.key, "DELETE", `/chat/blocks/${cleo.id}`);
});

test("a hidden author who replies on their own post is not named by the line", async () => {
  const post = await write("unsigned");
  const alone = await write("unsigned, only its author replied");
  await reply(ben, post, "a question");
  for (const id of [post, alone]) {
    await reply(author, id, "secretownreply");
    await moderate(id, { authorHidden: true });
  }
  const { discussion, raw, post: sent } = await card(viewer, post);
  expect(sent.author).toBeNull();
  expect(discussion.people.map((p: any) => p.id)).toEqual([ben.id]);
  expect(raw).not.toContain(author.id);
  expect(raw).not.toContain("secretownreply");
  const only = await card(viewer, alone);
  expect(only.discussion).toBeNull();
  expect(JSON.stringify(only.post)).not.toContain(author.id);
  // Who may know the author sees the line as it is.
  for (const who of [author, moderator]) expect((await card(who, post)).discussion.lastReply.excerpt).toBe("secretownreply");
});
