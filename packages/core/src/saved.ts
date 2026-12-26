import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { schema } from "@terminus/db";
import { previewText } from "@terminus/contract/richtext";
import { DomainError, type Ctx } from "./context";
import { agentMayInSpace, assertScope, moderatesSpace, viewableSpaceIds } from "./permissions";
import { loadActorSummaries, type ActorSummary } from "./actors";
import { getPostRow } from "./posts";
import { postNotBlockedByViewer } from "./blocks";
import { moderatedSpaceIds, seesAuthor } from "./post-privacy";
import { liveComment } from "./comments";
import { loadLesson, loadReadableCourse, outline } from "./courses";
import { messageForSaving, savedMessageViews } from "./chat";

const { comments, courseLessons, events, posts, savedItems, spaces } = schema;

export type SavedKind = (typeof schema.savedItemKind.enumValues)[number];
type PostRow = typeof posts.$inferSelect;

const COLUMN = { post: "postId", comment: "commentId", event: "eventId", lesson: "lessonId", message: "messageId" } as const;
const BATCH = 100;

/** `spaceId` is null for a message in a DM or group DM. */
type Subject = { kind: SavedKind; id: string; spaceId: string | null };

async function postSubject(ctx: Ctx, post: PostRow): Promise<Subject> {
  const [event] = await ctx.db.select({ id: events.postId }).from(events).where(eq(events.postId, post.id));
  return { kind: event ? "event" : "post", id: post.id, spaceId: post.spaceId };
}

async function readableSubject(ctx: Ctx, kind: SavedKind, id: string): Promise<Subject> {
  if (kind === "post" || kind === "event") {
    const subject = await postSubject(ctx, await getPostRow(ctx, id));
    if (kind === "event" && subject.kind !== "event") throw new DomainError("NOT_FOUND", "Event not found", "EVENT_NOT_FOUND");
    return subject;
  }
  if (kind === "comment") {
    const { row, post } = await liveComment(ctx, id);
    if (post.commentsHidden && !(await moderatesSpace(ctx, post.spaceId))) throw new DomainError("NOT_FOUND", "Comment not found", "COMMENT_NOT_FOUND");
    return { kind, id: row.id, spaceId: post.spaceId };
  }
  if (kind === "message") {
    const message = await messageForSaving(ctx, id);
    return { kind, id: message.id, spaceId: message.spaceId };
  }
  const { item } = await loadLesson(ctx, id, "courses.read");
  if (item.lock) throw new DomainError("NOT_FOUND", "Lesson not found", "LESSON_NOT_FOUND");
  return { kind, id: item.lesson.id, spaceId: item.lesson.courseId };
}

async function store(ctx: Ctx, subject: Subject) {
  await ctx.db
    .insert(savedItems)
    .values({ actorId: ctx.viewer.id, kind: subject.kind, [COLUMN[subject.kind]]: subject.id })
    .onConflictDoNothing();
  return { bookmarked: true };
}

async function remove(ctx: Ctx, kind: SavedKind, id: string) {
  const subject = kind === "post" || kind === "event" ? or(eq(savedItems.postId, id), eq(savedItems.eventId, id)) : eq(savedItems[COLUMN[kind]], id);
  await ctx.db.delete(savedItems).where(and(eq(savedItems.actorId, ctx.viewer.id), subject));
  return { bookmarked: false };
}

export async function saveItem(ctx: Ctx, input: { kind: SavedKind; id: string }) {
  const subject = await readableSubject(ctx, input.kind, input.id);
  assertScope(ctx, "bookmarks.save", subject.spaceId ?? undefined);
  return store(ctx, subject);
}

export async function unsaveItem(ctx: Ctx, input: { kind: SavedKind; id: string }) {
  assertScope(ctx, "bookmarks.save");
  return remove(ctx, input.kind, input.id);
}

export async function bookmarkPost(ctx: Ctx, postId: string) {
  const row = await getPostRow(ctx, postId);
  assertScope(ctx, "posts.bookmark", row.spaceId);
  return store(ctx, await postSubject(ctx, row));
}

export async function unbookmarkPost(ctx: Ctx, postId: string) {
  const row = await getPostRow(ctx, postId, { includeBlocked: true });
  assertScope(ctx, "posts.bookmark", row.spaceId);
  return remove(ctx, "post", row.id);
}

export type SavedEntry = {
  id: string;
  kind: SavedKind;
  subjectId: string;
  title: string;
  excerpt: string;
  spaceId: string | null;
  spaceName: string | null;
  postId: string | null;
  courseId: string | null;
  roomId: string | null;
  threadId: string | null;
  startsAt: Date | null;
  createdAt: Date;
  author: ActorSummary | null;
};

type Row = typeof savedItems.$inferSelect;
type Presented = Omit<SavedEntry, "id" | "createdAt" | "author"> & { authorId: string | null };

const postTitle = (p: Pick<PostRow, "title" | "bodyText">) => p.title ?? previewText(p.bodyText).slice(0, 60);

function moderation(ctx: Ctx) {
  const known = new Map<string, Promise<boolean>>();
  return (spaceId: string) => {
    if (!known.has(spaceId)) known.set(spaceId, moderatesSpace(ctx, spaceId));
    return known.get(spaceId)!;
  };
}

async function readablePosts(ctx: Ctx, ids: string[], moderates: (spaceId: string) => Promise<boolean>) {
  const out = new Map<string, { post: PostRow; spaceName: string }>();
  if (ids.length === 0) return out;
  const rows = await ctx.db
    .select({ post: posts, spaceName: spaces.name })
    .from(posts)
    .innerJoin(spaces, eq(spaces.id, posts.spaceId))
    .where(and(inArray(posts.id, ids), isNull(posts.deletedAt), postNotBlockedByViewer(ctx)));
  const visible = await viewableSpaceIds(ctx, rows.map((r) => r.post.spaceId));
  const scoped = ctx.viewer.scopes?.spaceIds;
  for (const r of rows) {
    const { post } = r;
    if (!visible.has(post.spaceId) || (scoped && !scoped.includes(post.spaceId))) continue;
    if (post.status !== "published" && post.authorId !== ctx.viewer.id && !(await moderates(post.spaceId))) continue;
    out.set(post.id, r);
  }
  return out;
}

async function presentPosts(ctx: Ctx, rows: Row[], moderates: (spaceId: string) => Promise<boolean>) {
  const ids = rows.flatMap((r) => (r.postId ? [r.postId] : r.eventId ? [r.eventId] : []));
  const out = new Map<string, Presented>();
  if (ids.length === 0) return out;
  const [readable, eventRows] = await Promise.all([
    readablePosts(ctx, ids, moderates),
    ctx.db.select({ postId: events.postId, startsAt: events.startsAt }).from(events).where(inArray(events.postId, ids)),
  ]);
  const moderated = await moderatedSpaceIds(ctx, [...readable.values()].map((r) => r.post.spaceId));
  const starts = new Map(eventRows.map((e) => [e.postId, e.startsAt]));
  for (const row of rows) {
    const subjectId = row.postId ?? row.eventId!;
    const found = readable.get(subjectId);
    if (!found) continue;
    out.set(row.id, {
      kind: row.kind,
      authorId: seesAuthor(ctx, found.post, moderated) ? found.post.authorId : null,
      subjectId,
      title: postTitle(found.post),
      excerpt: previewText(found.post.bodyText).slice(0, 200),
      spaceId: found.post.spaceId,
      spaceName: found.spaceName,
      postId: subjectId,
      courseId: null,
      roomId: null,
      threadId: null,
      startsAt: row.kind === "event" ? (starts.get(subjectId) ?? null) : null,
    });
  }
  return out;
}

async function presentComments(ctx: Ctx, rows: Row[], moderates: (spaceId: string) => Promise<boolean>) {
  const ids = rows.flatMap((r) => (r.commentId ? [r.commentId] : []));
  const out = new Map<string, Presented>();
  if (ids.length === 0) return out;
  const found = await ctx.db.select().from(comments).where(and(inArray(comments.id, ids), isNull(comments.deletedAt)));
  const parents = await readablePosts(ctx, [...new Set(found.map((c) => c.postId))], moderates);
  const byId = new Map(found.map((c) => [c.id, c]));
  for (const row of rows) {
    const comment = byId.get(row.commentId!);
    const parent = comment && parents.get(comment.postId);
    if (!comment || !parent) continue;
    const { post } = parent;
    if (comment.status !== "published" && comment.authorId !== ctx.viewer.id && !(await moderates(post.spaceId))) continue;
    if (post.commentsHidden && !(await moderates(post.spaceId))) continue;
    out.set(row.id, {
      kind: "comment",
      authorId: comment.authorId,
      subjectId: comment.id,
      title: postTitle(post),
      excerpt: previewText(comment.bodyText).slice(0, 200),
      spaceId: post.spaceId,
      spaceName: parent.spaceName,
      postId: post.id,
      courseId: null,
      roomId: null,
      threadId: null,
      startsAt: null,
    });
  }
  return out;
}

async function presentLessons(ctx: Ctx, rows: Row[]) {
  const ids = rows.flatMap((r) => (r.lessonId ? [r.lessonId] : []));
  const out = new Map<string, Presented>();
  if (ids.length === 0) return out;
  const lessons = await ctx.db
    .select({ lesson: courseLessons })
    .from(courseLessons)
    .innerJoin(spaces, eq(spaces.id, courseLessons.courseId))
    .where(and(inArray(courseLessons.id, ids), eq(spaces.communityId, ctx.viewer.communityId)));
  const scoped = ctx.viewer.scopes?.spaceIds;
  const open = new Map<string, { lesson: typeof courseLessons.$inferSelect; courseName: string }>();
  for (const courseId of new Set(lessons.map((l) => l.lesson.courseId))) {
    if (!agentMayInSpace(ctx, "read", courseId) || (scoped && !scoped.includes(courseId))) continue;
    let access;
    try {
      access = await loadReadableCourse(ctx, courseId);
    } catch (e) {
      if (e instanceof DomainError) continue;
      throw e;
    }
    for (const section of (await outline(ctx, access)).sections) {
      for (const item of section.items) {
        if (!item.lock && ids.includes(item.lesson.id)) open.set(item.lesson.id, { lesson: item.lesson, courseName: access.space.name });
      }
    }
  }
  for (const row of rows) {
    const found = open.get(row.lessonId ?? "");
    if (!found) continue;
    out.set(row.id, {
      kind: "lesson",
      authorId: null,
      subjectId: found.lesson.id,
      title: found.lesson.title,
      excerpt: previewText(found.lesson.bodyText).slice(0, 200),
      spaceId: found.lesson.courseId,
      spaceName: found.courseName,
      postId: null,
      courseId: found.lesson.courseId,
      roomId: null,
      threadId: null,
      startsAt: null,
    });
  }
  return out;
}

async function presentMessages(ctx: Ctx, rows: Row[]) {
  const out = new Map<string, Presented>();
  const views = await savedMessageViews(ctx, rows.flatMap((r) => (r.messageId ? [r.messageId] : [])));
  for (const row of rows) {
    const view = views.get(row.messageId ?? "");
    if (!view) continue;
    out.set(row.id, {
      kind: "message",
      authorId: view.message.authorId,
      subjectId: view.message.id,
      title: view.title,
      excerpt: view.message.bodyText.slice(0, 200),
      spaceId: view.space?.id ?? null,
      spaceName: view.space?.name ?? null,
      postId: null,
      courseId: null,
      roomId: view.roomId,
      threadId: view.threadId,
      startsAt: null,
    });
  }
  return out;
}

async function presentRows(ctx: Ctx, rows: Row[]) {
  const moderates = moderation(ctx);
  const of = (...kinds: SavedKind[]) => rows.filter((r) => kinds.includes(r.kind));
  const parts = await Promise.all([presentPosts(ctx, of("post", "event"), moderates), presentComments(ctx, of("comment"), moderates), presentLessons(ctx, of("lesson")), presentMessages(ctx, of("message"))]);
  return new Map(parts.flatMap((m) => [...m]));
}

const STAMP = sql<string>`to_char(${savedItems.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const CURSOR = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z)_([0-9a-f-]{36})$/i;

/**
 * The viewer's saved items, newest first, as (saved time, id) pages. Items they can no longer open are skipped, and
 * scanning goes on until the page is full or the saves run out, so a page's size and cursor say nothing about
 * content hidden from them.
 */
export async function listSaved(ctx: Ctx, input: { type: "all" | SavedKind; limit: number; cursor?: string }) {
  assertScope(ctx, "bookmarks.list");
  let after = input.cursor ? CURSOR.exec(input.cursor) : null;
  if (input.cursor && !after) throw new DomainError("BAD_REQUEST", "Invalid cursor");
  const page: { entry: Presented & { id: string; createdAt: Date }; cursor: string }[] = [];
  let more = false;
  scan: for (;;) {
    const rows = await ctx.db
      .select({ row: savedItems, stamp: STAMP })
      .from(savedItems)
      .where(
        and(
          eq(savedItems.actorId, ctx.viewer.id),
          input.type === "all" ? undefined : eq(savedItems.kind, input.type),
          after ? sql`(${savedItems.createdAt}, ${savedItems.id}) < (${after[1]}::timestamptz, ${after[2]}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(savedItems.createdAt), desc(savedItems.id))
      .limit(BATCH);
    const shown = await presentRows(ctx, rows.map((r) => r.row));
    for (const { row, stamp } of rows) {
      const view = shown.get(row.id);
      if (!view) continue;
      if (page.length === input.limit) {
        more = true;
        break scan;
      }
      page.push({ entry: { id: row.id, createdAt: row.createdAt, ...view }, cursor: `${stamp}_${row.id}` });
    }
    if (rows.length < BATCH) break;
    after = CURSOR.exec(`${rows[rows.length - 1]!.stamp}_${rows[rows.length - 1]!.row.id}`);
  }
  const authors = await loadActorSummaries(ctx, page.map((p) => p.entry.authorId));
  return { items: page.map(({ entry: { authorId, ...entry } }) => ({ ...entry, author: authorId ? (authors.get(authorId) ?? null) : null })), nextCursor: more ? page[page.length - 1]!.cursor : null };
}
