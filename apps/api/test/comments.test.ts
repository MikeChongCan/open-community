import { afterAll, beforeAll, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { issueApiKey } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/**
 * Editing and deleting comments: authors edit their own (marked edited; new mentions are told; the word filter
 * still applies); authors delete their own and human moderators delete anyone's, as a restorable moderation
 * decision; a deleted comment with replies stays as a placeholder so the thread keeps its shape. Every change is
 * audited.
 */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const app = createApp(db, []);
let s: Awaited<ReturnType<typeof seed>>;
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

const doc = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

/** A member of General; `spaceRole: "moderator"` moderates it without being community staff. */
async function member(name: string, opts: { spaceRole?: "moderator" } = {}) {
  const handle = `${name.toLowerCase()}${n++}`;
  const userId = Bun.randomUUIDv7();
  await db.insert(schema.users).values({ id: userId, name, email: `${handle}@${s.communityId}.test` });
  const [actor] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", userId, handle, displayName: name }).returning();
  await db.insert(schema.spaceMembers).values({ spaceId: s.spaces.general.id, actorId: actor!.id, role: opts.spaceRole ?? "member" });
  return { id: actor!.id, handle, key: await issueApiKey(db, { actorId: actor!.id, name: "test", scopes: { actions: ["*"] } }) };
}

async function newPost(key: string) {
  const res = await call(key, "POST", `/spaces/${s.spaces.general.id}/posts`, { title: `Thread ${n++}`, body: doc("一个帖子") });
  expect(res.status).toBe(200);
  return res.json;
}

async function comment(key: string, postId: string, text: string, parentId?: string) {
  const res = await call(key, "POST", `/posts/${postId}/comments`, { body: doc(text), parentId });
  expect(res.status).toBe(200);
  return res.json;
}

const list = async (key: string, postId: string) => (await call(key, "GET", `/posts/${postId}/comments?limit=100`)).json.items as any[];
const auditOf = async (action: string, subjectId: string) =>
  db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, action), eq(schema.auditLog.subjectId, subjectId)));

beforeAll(async () => {
  s = await seed(db, `comments-${Date.now()}`);
  admin = s.keys.admin;
});

test("authors edit their own comments: marked edited, audited, new mentions told; nobody else edits", async () => {
  const ann = await member("Ann");
  const bo = await member("Bo");
  const mod = await member("Mod", { spaceRole: "moderator" });
  const post = await newPost(ann.key);
  const c = await comment(ann.key, post.id, "第一版");
  expect(c).toMatchObject({ editedAt: null, deleted: false, canEdit: true, canDelete: true });

  const edited = await call(ann.key, "PATCH", `/comments/${c.id}`, { body: doc(`第二版 @${bo.handle}`) });
  expect(edited.status).toBe(200);
  expect(edited.json.bodyText).toBe(`第二版 @${bo.handle}`);
  expect(edited.json.editedAt).not.toBeNull();
  expect((await list(bo.key, post.id))[0]).toMatchObject({ id: c.id, bodyText: `第二版 @${bo.handle}`, canEdit: false, canDelete: false });
  // The newly mentioned member hears about it, once.
  const mentions = await db.select().from(schema.notifications).where(and(eq(schema.notifications.recipientId, bo.id), eq(schema.notifications.type, "comment.mentioned")));
  expect(mentions).toHaveLength(1);
  await call(ann.key, "PATCH", `/comments/${c.id}`, { body: doc(`第三版 @${bo.handle}`) });
  expect(await db.select().from(schema.notifications).where(and(eq(schema.notifications.recipientId, bo.id), eq(schema.notifications.type, "comment.mentioned")))).toHaveLength(1);
  expect(await auditOf("comments.update", c.id)).toHaveLength(2);

  // Other members, moderators and admins cannot change someone's words; an empty comment is refused.
  expect((await call(bo.key, "PATCH", `/comments/${c.id}`, { body: doc("改你的") })).status).toBe(403);
  expect((await call(mod.key, "PATCH", `/comments/${c.id}`, { body: doc("改你的") })).status).toBe(403);
  expect((await call(admin, "PATCH", `/comments/${c.id}`, { body: doc("改你的") })).status).toBe(403);
  expect((await call(ann.key, "PATCH", `/comments/${c.id}`, { body: doc("  ") })).status).toBe(400);
  // Moderators see that they may delete it, not edit it.
  expect((await list(mod.key, post.id))[0]).toMatchObject({ canEdit: false, canDelete: true });
});

test("an edit that adds a blocked word goes back to review, visible to its author only", async () => {
  const ann = await member("Ann");
  const bo = await member("Bo");
  const post = await newPost(bo.key);
  const c = await comment(ann.key, post.id, "正常内容");
  const word = `违禁${Date.now()}`;
  expect((await call(admin, "PUT", "/moderation/settings", { blockedWords: [word] })).status).toBe(200);
  try {
    const edited = await call(ann.key, "PATCH", `/comments/${c.id}`, { body: doc(`改成 ${word}`) });
    expect(edited.json.status).toBe("pending");
    expect((await list(bo.key, post.id)).map((x) => x.id)).not.toContain(c.id);
    expect((await list(ann.key, post.id)).map((x) => x.id)).toContain(c.id);
  } finally {
    await call(admin, "PUT", "/moderation/settings", { blockedWords: [] });
  }
});

test("authors delete their own; a deleted comment with replies stays as a placeholder; replies and reactions to it are refused", async () => {
  const ann = await member("Ann");
  const bo = await member("Bo");
  const post = await newPost(ann.key);
  const top = await comment(ann.key, post.id, "顶层评论");
  const reply = await comment(bo.key, post.id, "回复", top.id);
  const lone = await comment(ann.key, post.id, "没人回复的评论");

  expect((await call(bo.key, "DELETE", `/comments/${top.id}`)).status).toBe(403);
  expect((await call(ann.key, "DELETE", `/comments/${lone.id}`)).status).toBe(200);
  expect((await call(ann.key, "DELETE", `/comments/${top.id}`)).status).toBe(200);
  expect((await call(ann.key, "DELETE", `/comments/${top.id}`)).status).toBe(404);
  expect(await auditOf("comments.delete", top.id)).toHaveLength(1);

  const items = await list(bo.key, post.id);
  expect(items.map((x) => x.id)).toEqual([top.id, reply.id]);
  expect(items[0]).toMatchObject({ deleted: true, author: null, bodyText: "", reactions: [], canEdit: false, canDelete: false });
  expect(items[1]).toMatchObject({ parentId: top.id, deleted: false, bodyText: "回复" });
  // The post's comment count leaves it out.
  expect((await call(bo.key, "GET", `/posts/${post.id}`)).json.commentCount).toBe(1);

  expect((await call(bo.key, "POST", `/posts/${post.id}/comments`, { body: doc("再回复"), parentId: top.id })).status).toBe(404);
  expect((await call(bo.key, "POST", "/reactions", { subjectType: "comment", subjectId: top.id, emoji: "❤️" })).status).toBe(404);
  expect((await call(ann.key, "PATCH", `/comments/${top.id}`, { body: doc("复活") })).status).toBe(404);

  // Once its last reply is gone too, the placeholder goes.
  expect((await call(bo.key, "DELETE", `/comments/${reply.id}`)).status).toBe(200);
  expect(await list(bo.key, post.id)).toEqual([]);
});

test("moderators delete anyone's comment as a restorable moderation decision; agents only their own", async () => {
  const ann = await member("Ann");
  const mod = await member("Mod", { spaceRole: "moderator" });
  const post = await newPost(ann.key);
  const c = await comment(ann.key, post.id, "被版主删除的评论");
  expect((await call(ann.key, "PUT", `/posts/${post.id}/accepted-answer`, { commentId: c.id })).status).toBe(200);

  // An agent, even one whose key allows deleting comments, cannot delete a person's comment.
  const agentKey = await issueApiKey(db, { actorId: s.actors.agent.id, name: "comments", scopes: { actions: ["comments.*", "posts.read", "spaces.read"] } });
  expect((await call(agentKey, "DELETE", `/comments/${c.id}`)).status).toBe(403);
  const own = await comment(agentKey, post.id, "Agent 自己的评论");
  expect((await call(agentKey, "PATCH", `/comments/${own.id}`, { body: doc("Agent 改过") })).json.editedAt).not.toBeNull();
  expect((await call(agentKey, "DELETE", `/comments/${own.id}`)).status).toBe(200);

  expect((await call(mod.key, "DELETE", `/comments/${c.id}`)).status).toBe(200);
  expect(await list(ann.key, post.id)).toEqual([]);
  // The accepted answer is cleared.
  expect((await call(ann.key, "GET", `/posts/${post.id}`)).json.acceptedCommentId).toBeNull();
  // The moderation log names the author; restoring brings the comment back.
  const log = (await call(admin, "GET", `/moderation/log?actorId=${ann.id}&limit=20`)).json.items as any[];
  const entry = log.find((e) => e.action === "content.remove" && e.subjectId === c.id);
  expect(entry).toBeDefined();
  expect(entry.actor.id).toBe(mod.id);
  expect((await call(admin, "POST", `/moderation/log/${entry.id}/restore`)).status).toBe(200);
  expect((await list(ann.key, post.id)).map((x) => x.id)).toEqual([c.id]);
});

// Test files share one Postgres; give the connections back for the files after this one.
afterAll(() => db.$client.end());
