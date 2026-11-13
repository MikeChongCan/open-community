import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const app = createApp(db, [], {});
let s: Awaited<ReturnType<typeof seed>>;
let other: Awaited<ReturnType<typeof seed>>;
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
const HOUR = 3_600_000;

const post = async (spaceId: string, title: string) => {
  const res = await call(s.keys.admin, "POST", `/spaces/${spaceId}/posts`, { title, body: doc(title) });
  expect(res.status).toBe(200);
  return res.json.id as string;
};
const comment = async (postId: string, text: string, key = s.keys.admin) => {
  const res = await call(key, "POST", `/posts/${postId}/comments`, { body: doc(text) });
  expect(res.status).toBe(200);
  return res.json.id as string;
};
async function event(title: string) {
  const space = await call(s.keys.admin, "POST", "/spaces", { type: "events", name: `活动 ${n++}`, visibility: "open" });
  const res = await call(s.keys.admin, "POST", "/events", {
    spaceId: space.json.id,
    title,
    body: doc("一起读书"),
    startsAt: new Date(Date.now() + 48 * HOUR).toISOString(),
    endsAt: new Date(Date.now() + 49 * HOUR).toISOString(),
    timezone: "Asia/Shanghai",
    location: { type: "online", url: "https://zoom.example/j/1" },
  });
  expect(res.status).toBe(200);
  return res.json.id as string;
}
async function lesson(title: string, settings: Record<string, unknown> = {}, published = true) {
  const course = await call(s.keys.admin, "POST", "/courses", { name: `Course ${n++}`, visibility: "open", ...settings });
  const section = await call(s.keys.admin, "POST", `/courses/${course.json.id}/sections`, { title: "第一章" });
  const made = await call(s.keys.admin, "POST", `/course-sections/${section.json.id}/lessons`, { title, blocks: [{ type: "text", doc: doc(title) }] });
  expect(made.status).toBe(200);
  if (published) await call(s.keys.admin, "POST", `/courses/${course.json.id}/publish`, { lessonIds: [made.json.id] });
  return { courseId: course.json.id as string, lessonId: made.json.id as string };
}
const save = (key: string, kind: string, id: string) => call(key, "PUT", `/me/bookmarks/${kind}/${id}`);
const list = (key: string, query = "") => call(key, "GET", `/me/bookmarks${query}`);
const subjects = (res: { json: any }) => res.json.items.map((i: { subjectId: string }) => i.subjectId);

beforeAll(async () => {
  s = await seed(db, `saved-${Date.now()}`);
  other = await seed(db, `saved-other-${Date.now()}`);
}, 120_000);

afterAll(async () => {
  for (const x of [s, other]) await db.delete(schema.communities).where(eq(schema.communities.id, x.communityId)).catch(() => {});
  await db.$client.end();
});

test("each kind saves idempotently, shows as bookmarked where it is rendered, and lists newest first with its route info", async () => {
  const p = await post(s.spaces.general.id, "收藏帖");
  const c = await comment(p, "值得收藏的评论");
  const e = await event("直播答疑");
  const l = await lesson("第一课");
  const member = s.keys.member;

  for (const [kind, id] of [["post", p], ["comment", c], ["event", e], ["lesson", l.lessonId]] as const) {
    expect((await save(member, kind, id)).json).toEqual({ bookmarked: true });
    expect((await save(member, kind, id)).json).toEqual({ bookmarked: true });
  }
  expect(await db.$count(schema.savedItems, eq(schema.savedItems.actorId, s.actors.member.id))).toBe(4);

  const all = await list(member);
  expect(all.status).toBe(200);
  expect(subjects(all)).toEqual([l.lessonId, e, c, p]);
  expect(all.json.nextCursor).toBeNull();
  const byKind = Object.fromEntries(all.json.items.map((i: any) => [i.kind, i]));
  expect(byKind.comment).toMatchObject({ postId: p, title: "收藏帖", excerpt: "值得收藏的评论", spaceId: s.spaces.general.id });
  expect(byKind.lesson).toMatchObject({ courseId: l.courseId, postId: null, title: "第一课" });
  expect(byKind.event).toMatchObject({ postId: e, title: "直播答疑" });
  for (const kind of ["post", "comment", "event"]) expect(byKind[kind].author.id).toBe(s.actors.admin.id);
  expect(byKind.lesson.author).toBeNull();
  expect(byKind.event.startsAt).not.toBeNull();
  expect(byKind.post).toMatchObject({ postId: p, spaceName: "General" });

  for (const type of ["post", "comment", "event", "lesson"]) expect((await list(member, `?type=${type}`)).json.items.map((i: any) => i.kind)).toEqual([type]);

  expect((await call(member, "GET", `/posts/${p}`)).json.bookmarked).toBe(true);
  expect((await call(member, "GET", `/posts/${p}/comments`)).json.items.find((x: any) => x.id === c).bookmarked).toBe(true);
  expect((await call(member, "GET", `/events/${e}`)).json.bookmarked).toBe(true);
  expect((await call(member, "GET", `/course-lessons/${l.lessonId}`)).json.bookmarked).toBe(true);
  expect((await call(s.keys.admin, "GET", `/events/${e}`)).json.bookmarked).toBe(false);
  expect((await list(s.keys.admin)).json.items).toEqual([]);

  for (const [kind, id] of [["post", p], ["comment", c], ["event", e], ["lesson", l.lessonId]] as const) {
    expect((await call(member, "DELETE", `/me/bookmarks/${kind}/${id}`)).json).toEqual({ bookmarked: false });
    expect((await call(member, "DELETE", `/me/bookmarks/${kind}/${id}`)).json).toEqual({ bookmarked: false });
  }
  expect((await list(member)).json.items).toEqual([]);
  expect((await call(member, "GET", `/events/${e}`)).json.bookmarked).toBe(false);
});

test("the old post endpoints share the model: an event post is stored as an event, and the feed filter keeps counting both", async () => {
  const p = await post(s.spaces.general.id, "旧接口帖");
  const e = await event("旧接口活动");
  const member = s.keys.member;
  expect((await call(member, "PUT", `/posts/${p}/bookmark`)).json).toEqual({ bookmarked: true });
  expect((await call(member, "PUT", `/posts/${e}/bookmark`)).json).toEqual({ bookmarked: true });

  const rows = await db.select().from(schema.savedItems).where(eq(schema.savedItems.actorId, s.actors.member.id));
  expect(rows.map((r) => r.kind).sort()).toEqual(["event", "post"]);
  expect((await save(member, "post", e)).json).toEqual({ bookmarked: true });
  expect(await db.$count(schema.savedItems, eq(schema.savedItems.actorId, s.actors.member.id))).toBe(2);
  expect((await save(member, "event", p)).status).toBe(404);

  expect((await call(member, "GET", `/posts/${e}`)).json.bookmarked).toBe(true);
  const feed = await call(member, "GET", "/feed?bookmarked=true");
  expect(feed.json.items.map((x: any) => x.id).sort()).toEqual([p, e].sort());
  expect((await list(member, "?type=event")).json.items.map((i: any) => i.subjectId)).toEqual([e]);

  expect((await call(member, "DELETE", `/posts/${e}/bookmark`)).json).toEqual({ bookmarked: false });
  expect((await call(member, "DELETE", `/posts/${p}/bookmark`)).json).toEqual({ bookmarked: false });
  expect((await list(member)).json.items).toEqual([]);
});

test("saving needs read access, and losing access hides the item from the list", async () => {
  const member = s.keys.member;
  const secret = await post(s.spaces.staff.id, "员工帖");
  const secretComment = await comment(secret, "员工评论");
  expect((await save(member, "post", secret)).status).toBe(404);
  expect((await save(member, "comment", secretComment)).status).toBe(404);

  const p = await post(s.spaces.intros.id, "会失去权限的帖子");
  const c = await comment(p, "评论", member);
  const hidden = await post(s.spaces.intros.id, "评论被隐藏");
  const hiddenComment = await comment(hidden, "被隐藏的评论");
  await save(member, "post", p);
  await save(member, "comment", c);
  await save(member, "comment", hiddenComment);
  expect(subjects(await list(member))).toEqual([hiddenComment, c, p]);

  await call(s.keys.admin, "PATCH", `/posts/${hidden}/moderation`, { commentsHidden: true });
  expect(subjects(await list(member))).toEqual([c, p]);
  expect((await save(member, "comment", hiddenComment)).status).toBe(404);

  expect((await call(s.keys.admin, "PATCH", `/spaces/${s.spaces.intros.id}`, { visibility: "secret" })).status).toBe(200);
  expect((await call(s.keys.admin, "DELETE", `/spaces/${s.spaces.intros.id}/members/${s.actors.member.id}`)).status).toBe(200);
  expect((await list(member)).json.items).toEqual([]);
  expect((await save(member, "post", p)).status).toBe(404);
  await call(s.keys.admin, "POST", `/spaces/${s.spaces.intros.id}/members`, { actorIds: [s.actors.member.id] });
  expect(subjects(await list(member))).toEqual([c, p]);
  await call(member, "DELETE", `/me/bookmarks/comment/${c}`);
  await call(member, "DELETE", `/me/bookmarks/post/${p}`);
});

test("lessons: drafts, locks and private courses are not saved; unpublishing hides a saved lesson", async () => {
  const member = s.keys.member;
  const draft = await lesson("草稿课", {}, false);
  expect((await save(member, "lesson", draft.lessonId)).status).toBe(404);

  const dripped = await lesson("未开放", { access: "private" });
  expect((await save(member, "lesson", dripped.lessonId)).status).toBe(404);

  const open = await lesson("开放课");
  expect((await save(member, "lesson", open.lessonId)).json).toEqual({ bookmarked: true });
  await call(s.keys.admin, "POST", `/courses/${open.courseId}/publish`, { lessonIds: [open.lessonId], publish: false });
  expect((await list(member)).json.items).toEqual([]);
  await call(s.keys.admin, "POST", `/courses/${open.courseId}/publish`, { lessonIds: [open.lessonId] });
  expect(subjects(await list(member))).toEqual([open.lessonId]);
  await call(member, "DELETE", `/me/bookmarks/lesson/${open.lessonId}`);
});

test("deleted subjects disappear: soft-deleted posts and comments from the list, removed rows by cascade", async () => {
  const member = s.keys.member;
  const keep = await post(s.spaces.general.id, "留下");
  const gone = await post(s.spaces.general.id, "删除我");
  const comments = await comment(keep, "删掉的评论");
  const e = await event("取消的活动");
  await save(member, "post", keep);
  await save(member, "post", gone);
  await save(member, "comment", comments);
  await save(member, "event", e);

  expect((await call(s.keys.admin, "DELETE", `/posts/${gone}`)).status).toBe(200);
  expect((await call(s.keys.admin, "DELETE", `/comments/${comments}`)).status).toBe(200);
  expect(subjects(await list(member))).toEqual([e, keep]);

  await db.delete(schema.posts).where(eq(schema.posts.id, e));
  expect(subjects(await list(member))).toEqual([keep]);
  expect(await db.$count(schema.savedItems, eq(schema.savedItems.eventId, e))).toBe(0);
  await db.delete(schema.comments).where(eq(schema.comments.id, comments));
  expect(await db.$count(schema.savedItems, eq(schema.savedItems.commentId, comments))).toBe(0);
  await call(member, "DELETE", `/me/bookmarks/post/${keep}`);
});

test("pages are stable: a cursor continues where the last page ended, even when saves are removed or lose access in between", async () => {
  const member = s.keys.member;
  const ids: string[] = [];
  for (let i = 0; i < 5; i++) {
    const id = await post(s.spaces.general.id, `分页 ${i}`);
    ids.push(id);
    await save(member, "post", id);
  }
  const secret = await post(s.spaces.staff.id, "员工帖");
  await db.insert(schema.savedItems).values({ actorId: s.actors.member.id, kind: "post", postId: secret });

  const first = await list(member, "?type=post&limit=2");
  expect(subjects(first)).toEqual([ids[4], ids[3]]);
  expect(first.json.nextCursor).toBeString();
  await call(member, "DELETE", `/me/bookmarks/post/${ids[3]}`);
  const second = await list(member, `?type=post&limit=2&cursor=${encodeURIComponent(first.json.nextCursor)}`);
  expect(subjects(second)).toEqual([ids[2], ids[1]]);
  const third = await list(member, `?type=post&limit=2&cursor=${encodeURIComponent(second.json.nextCursor)}`);
  expect(subjects(third)).toEqual([ids[0]]);
  expect(third.json.nextCursor).toBeNull();
  expect((await list(member, "?limit=2&cursor=nonsense")).status).toBe(400);

  const hiddenFirst = await list(member, "?type=post&limit=1");
  expect(subjects(hiddenFirst)).toEqual([ids[4]]);
  for (const id of ids) await call(member, "DELETE", `/me/bookmarks/post/${id}`);
  await db.delete(schema.savedItems).where(eq(schema.savedItems.postId, secret));
});

test("communities are isolated: another community cannot save or see these, and has its own list", async () => {
  const p = await post(s.spaces.general.id, "本社区");
  await save(s.keys.member, "post", p);
  expect((await save(other.keys.member, "post", p)).status).toBe(404);
  expect((await call(other.keys.member, "PUT", `/posts/${p}/bookmark`)).status).toBe(404);
  expect((await list(other.keys.member)).json.items).toEqual([]);

  const mine = await call(other.keys.admin, "POST", `/spaces/${other.spaces.general.id}/posts`, { title: "别的社区", body: doc("别的社区") });
  expect((await save(other.keys.member, "post", mine.json.id)).json).toEqual({ bookmarked: true });
  expect(subjects(await list(other.keys.member))).toEqual([mine.json.id]);
  expect(subjects(await list(s.keys.member))).toEqual([p]);
  await call(s.keys.member, "DELETE", `/me/bookmarks/post/${p}`);
});

test("API keys: the old bookmark scope still works, and the list and save need the bookmarks scope", async () => {
  const { issueApiKey } = await import("@terminus/core");
  const p = await post(s.spaces.general.id, "密钥");
  const old = await issueApiKey(db, { actorId: s.actors.member.id, name: "old", scopes: { actions: ["posts.read", "posts.bookmark"] } });
  expect((await call(old, "PUT", `/posts/${p}/bookmark`)).json).toEqual({ bookmarked: true });
  expect((await list(old)).status).toBe(403);
  expect((await save(old, "post", p)).status).toBe(403);
  const modern = await issueApiKey(db, { actorId: s.actors.member.id, name: "new", scopes: { actions: ["posts.read", "bookmarks.*"] } });
  expect(subjects(await list(modern))).toEqual([p]);
  expect((await call(modern, "DELETE", `/me/bookmarks/post/${p}`)).json).toEqual({ bookmarked: false });
});
