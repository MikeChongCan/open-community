import { and, eq, inArray, isNull, ne, notInArray, or, sql, type SQL } from "drizzle-orm";
import { schema, type Db } from "@terminus/db";
import type { Embedder } from "./ai";

const { comments, courseLessons, posts, searchEmbeddings, spaces } = schema;

/**
 * The semantic index (`search_embeddings`), kept in sync by the worker. Only content that every reader of its
 * space or course may see is embedded: published, not deleted, in a space that is not in the trash, and (comments)
 * under a comment section that is not hidden. Anything that stops qualifying (held for review, rejected, removed
 * by a moderator or a ban, deleted, hidden) leaves the index on the next sweep, and queries check access again,
 * so a vector never shows anyone something they could not open.
 */

type Kind = (typeof schema.embeddingSubject.enumValues)[number];
type Due = { id: string; communityId: string; text: string };

const nl = sql`chr(10)`;
const postText = sql<string>`coalesce(${posts.title}, '') || ${nl} || ${posts.bodyText}`;
const lessonText = sql<string>`${courseLessons.title} || ${nl} || ${courseLessons.bodyText}`;
const commentText = sql<string>`${comments.bodyText}`;

const postEligible = and(eq(posts.status, "published"), isNull(posts.deletedAt), isNull(spaces.deletedAt))!;
const commentEligible = and(eq(comments.status, "published"), isNull(comments.deletedAt), eq(posts.commentsHidden, false), postEligible)!;
const lessonEligible = and(eq(courseLessons.status, "published"), isNull(spaces.deletedAt))!;

/** Ids that may stay in the index, per kind (as subqueries). */
const eligibleIds = (db: Db) => ({
  post: db.select({ id: posts.id }).from(posts).innerJoin(spaces, eq(spaces.id, posts.spaceId)).where(postEligible),
  comment: db
    .select({ id: comments.id })
    .from(comments)
    .innerJoin(posts, eq(posts.id, comments.postId))
    .innerJoin(spaces, eq(spaces.id, posts.spaceId))
    .where(commentEligible),
  lesson: db.select({ id: courseLessons.id }).from(courseLessons).innerJoin(spaces, eq(spaces.id, courseLessons.courseId)).where(lessonEligible),
});

/** Removes what no longer qualifies; returns how many vectors went. */
export async function pruneSearchIndex(db: Db) {
  const ids = eligibleIds(db);
  let removed = 0;
  for (const kind of ["post", "comment", "lesson"] as const) {
    const gone = await db
      .delete(searchEmbeddings)
      .where(and(eq(searchEmbeddings.subjectType, kind), notInArray(searchEmbeddings.subjectId, ids[kind])))
      .returning({ id: searchEmbeddings.subjectId });
    removed += gone.length;
  }
  return removed;
}

/** Not embedded yet, changed since, or embedded by another model. */
const stale = (text: SQL<string>, model: string) =>
  and(
    sql`btrim(${text}) <> ''`,
    or(
      isNull(searchEmbeddings.subjectId),
      ne(searchEmbeddings.contentHash, sql`md5(${text})`),
      ne(searchEmbeddings.model, model),
    ),
  );

const indexed = (kind: Kind, id: typeof posts.id | typeof comments.id | typeof courseLessons.id) =>
  and(eq(searchEmbeddings.subjectType, kind), eq(searchEmbeddings.subjectId, id));

async function dueItems(db: Db, kind: Kind, model: string, batch: number, community: SQL | undefined): Promise<(Due & { hash: string })[]> {
  if (kind === "post") {
    return db
      .select({ id: posts.id, communityId: spaces.communityId, text: postText, hash: sql<string>`md5(${postText})` })
      .from(posts)
      .innerJoin(spaces, eq(spaces.id, posts.spaceId))
      .leftJoin(searchEmbeddings, indexed("post", posts.id))
      .where(and(postEligible, community, stale(postText, model)))
      .limit(batch);
  }
  if (kind === "comment") {
    return db
      .select({ id: comments.id, communityId: spaces.communityId, text: commentText, hash: sql<string>`md5(${commentText})` })
      .from(comments)
      .innerJoin(posts, eq(posts.id, comments.postId))
      .innerJoin(spaces, eq(spaces.id, posts.spaceId))
      .leftJoin(searchEmbeddings, indexed("comment", comments.id))
      .where(and(commentEligible, community, stale(commentText, model)))
      .limit(batch);
  }
  return db
    .select({ id: courseLessons.id, communityId: spaces.communityId, text: lessonText, hash: sql<string>`md5(${lessonText})` })
    .from(courseLessons)
    .innerJoin(spaces, eq(spaces.id, courseLessons.courseId))
    .leftJoin(searchEmbeddings, indexed("lesson", courseLessons.id))
    .where(and(lessonEligible, community, stale(lessonText, model)))
    .limit(batch);
}

/** Embedding input is capped; the start of a post or lesson carries most of what it is about. */
const MAX_EMBED_CHARS = 6000;

/**
 * One sweep: prunes, then embeds up to `batch` new or changed items of each kind (of one community, when given).
 * Returns the counts; the worker runs it again while there is work.
 */
export async function syncSearchIndex(db: Db, embedder: Embedder, opts: { batch?: number; communityId?: string } = {}) {
  const batch = opts.batch ?? 32;
  const community = opts.communityId ? eq(spaces.communityId, opts.communityId) : undefined;
  const removed = await pruneSearchIndex(db);
  let embedded = 0;
  for (const kind of ["post", "comment", "lesson"] as const) {
    const due = await dueItems(db, kind, embedder.model, batch, community);
    if (due.length === 0) continue;
    const vectors = await embedder.embed(due.map((d) => d.text.slice(0, MAX_EMBED_CHARS)), "document");
    await db
      .insert(searchEmbeddings)
      .values(due.map((d, i) => ({ subjectType: kind, subjectId: d.id, communityId: d.communityId, contentHash: d.hash, model: embedder.model, embedding: vectors[i]! })))
      .onConflictDoUpdate({
        target: [searchEmbeddings.subjectType, searchEmbeddings.subjectId],
        set: {
          contentHash: sql`excluded.content_hash`,
          model: sql`excluded.model`,
          embedding: sql`excluded.embedding`,
          embeddedAt: new Date(),
        },
      });
    embedded += due.length;
  }
  return { removed, embedded };
}

/** Ids of the given subjects that are in the index (tests and diagnostics). */
export async function indexedIds(db: Db, kind: Kind, ids: string[]) {
  if (ids.length === 0) return new Set<string>();
  const rows = await db
    .select({ id: searchEmbeddings.subjectId })
    .from(searchEmbeddings)
    .where(and(eq(searchEmbeddings.subjectType, kind), inArray(searchEmbeddings.subjectId, ids)));
  return new Set(rows.map((r) => r.id));
}
