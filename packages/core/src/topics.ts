import { and, asc, count, eq, inArray, isNull, max } from "drizzle-orm";
import { schema, type Conn } from "@terminus/db";
import { DomainError, type Ctx } from "./context";
import { audit } from "./audit";
import { assertModerator, assertScope, loadSpaceAccess } from "./permissions";

const { posts, postTopics, topics } = schema;

/** Like Skool's categories: a handful per space. */
export const MAX_TOPICS_PER_SPACE = 10;
/** A post carries at most five topics. */
export const MAX_TOPICS_PER_POST = 5;

type TopicRow = typeof topics.$inferSelect;
type PostSort = (typeof schema.postSort.enumValues)[number];

const present = (t: TopicRow, postCount = 0) => ({
  id: t.id,
  spaceId: t.spaceId,
  name: t.name,
  position: t.position,
  adminOnly: t.adminOnly,
  defaultSort: t.defaultSort,
  postCount,
});

export async function loadTopic(ctx: Ctx, topicId: string) {
  const [topic] = await ctx.db.select().from(topics).where(eq(topics.id, topicId));
  if (!topic) throw new DomainError("NOT_FOUND", "Topic not found", "TOPIC_NOT_FOUND");
  // Topics of a space the viewer cannot see do not exist for them.
  await loadSpaceAccess(ctx, topic.spaceId);
  return topic;
}

/** A space's topics in order, with how many published posts carry each. */
export async function listTopics(ctx: Ctx, spaceId: string) {
  assertScope(ctx, "posts.read", spaceId);
  await loadSpaceAccess(ctx, spaceId);
  const [rows, counts] = await Promise.all([
    ctx.db.select().from(topics).where(eq(topics.spaceId, spaceId)).orderBy(asc(topics.position), asc(topics.createdAt)),
    ctx.db
      .select({ topicId: postTopics.topicId, n: count() })
      .from(postTopics)
      .innerJoin(posts, eq(posts.id, postTopics.postId))
      .where(and(eq(posts.spaceId, spaceId), eq(posts.status, "published"), isNull(posts.deletedAt)))
      .groupBy(postTopics.topicId),
  ]);
  const n = new Map(counts.map((c) => [c.topicId, c.n]));
  return { items: rows.map((t) => present(t, n.get(t.id) ?? 0)) };
}

export async function createTopic(ctx: Ctx, input: { spaceId: string; name: string; adminOnly?: boolean; defaultSort?: PostSort | null }) {
  await loadSpaceAccess(ctx, input.spaceId);
  await assertModerator(ctx, input.spaceId, "topics.manage");
  const [{ n, last }] = (await ctx.db
    .select({ n: count(), last: max(topics.position) })
    .from(topics)
    .where(eq(topics.spaceId, input.spaceId))) as [{ n: number; last: number | null }];
  if (n >= MAX_TOPICS_PER_SPACE) throw new DomainError("CONFLICT", `A space has at most ${MAX_TOPICS_PER_SPACE} topics`, "TOO_MANY_SPACE_TOPICS", { max: MAX_TOPICS_PER_SPACE });
  const name = input.name.trim();
  const [taken] = await ctx.db.select({ id: topics.id }).from(topics).where(and(eq(topics.spaceId, input.spaceId), eq(topics.name, name)));
  if (taken) throw new DomainError("CONFLICT", "This space already has a topic with that name", "SPACE_ALREADY_HAS_TOPIC_NAME");
  return ctx.db.transaction(async (tx) => {
    const [topic] = await tx
      .insert(topics)
      .values({ spaceId: input.spaceId, name, adminOnly: input.adminOnly ?? false, defaultSort: input.defaultSort ?? null, position: (last ?? -1) + 1 })
      .returning();
    await audit(ctx, tx, "topics.create", "topic", topic!.id, { spaceId: input.spaceId, name });
    return present(topic!);
  });
}

export async function updateTopic(
  ctx: Ctx,
  input: { topicId: string; name?: string; adminOnly?: boolean; defaultSort?: PostSort | null; position?: number },
) {
  const topic = await loadTopic(ctx, input.topicId);
  await assertModerator(ctx, topic.spaceId, "topics.manage");
  const name = input.name?.trim();
  if (name && name !== topic.name) {
    const [taken] = await ctx.db.select({ id: topics.id }).from(topics).where(and(eq(topics.spaceId, topic.spaceId), eq(topics.name, name)));
    if (taken) throw new DomainError("CONFLICT", "This space already has a topic with that name", "SPACE_ALREADY_HAS_TOPIC_NAME");
  }
  return ctx.db.transaction(async (tx) => {
    const [updated] = await tx
      .update(topics)
      .set({ name, adminOnly: input.adminOnly, defaultSort: input.defaultSort, position: input.position })
      .where(eq(topics.id, topic.id))
      .returning();
    const { topicId: _, ...changed } = input;
    await audit(ctx, tx, "topics.update", "topic", topic.id, { spaceId: topic.spaceId, changed });
    return present(updated!);
  });
}

/** A topic that posts still carry can only be deleted by moving those posts to another topic of the space. */
export async function deleteTopic(ctx: Ctx, input: { topicId: string; moveToTopicId?: string }) {
  const topic = await loadTopic(ctx, input.topicId);
  await assertModerator(ctx, topic.spaceId, "topics.manage");
  const tagged = await ctx.db.select({ postId: postTopics.postId }).from(postTopics).where(eq(postTopics.topicId, topic.id));
  let target: TopicRow | null = null;
  if (input.moveToTopicId) {
    target = await loadTopic(ctx, input.moveToTopicId);
    if (target.spaceId !== topic.spaceId || target.id === topic.id) throw new DomainError("BAD_REQUEST", "Move the posts to another topic of the same space", "MOVE_POSTS_ANOTHER_TOPIC_SAME_SPACE");
  } else if (tagged.length) {
    throw new DomainError("CONFLICT", `${tagged.length} posts have this topic; choose a topic to move them to first`, "TOPIC_IN_USE_CHOOSE_TARGET", { count: tagged.length });
  }
  await ctx.db.transaction(async (tx) => {
    if (target && tagged.length) {
      await tx
        .insert(postTopics)
        .values(tagged.map((t) => ({ postId: t.postId, topicId: target.id })))
        .onConflictDoNothing();
    }
    await tx.delete(topics).where(eq(topics.id, topic.id));
    await audit(ctx, tx, "topics.delete", "topic", topic.id, { spaceId: topic.spaceId, name: topic.name, movedTo: target?.id ?? null, moved: tagged.length });
  });
  return { ok: true as const, moved: tagged.length };
}

/**
 * Checks topics given for a post: from its space, at most five, admin-only ones only for moderators
 * (or already on the post), and at least one when the space requires it. `importing` skips the
 * admin-only and required rules: imported content keeps the topics it had.
 */
export async function checkPostTopics(
  ctx: Ctx,
  space: { id: string; topicRequired: boolean },
  topicIds: string[],
  opts: { moderator: boolean; existing?: string[]; publishing: boolean; importing?: boolean },
) {
  const ids = [...new Set(topicIds)];
  if (ids.length > MAX_TOPICS_PER_POST) throw new DomainError("BAD_REQUEST", `A post has at most ${MAX_TOPICS_PER_POST} topics`, "TOO_MANY_POST_TOPICS", { max: MAX_TOPICS_PER_POST });
  const rows = ids.length ? await ctx.db.select().from(topics).where(and(eq(topics.spaceId, space.id), inArray(topics.id, ids))) : [];
  if (rows.length !== ids.length) throw new DomainError("BAD_REQUEST", "Topic not found in this space", "TOPIC_NOT_FOUND_SPACE");
  if (opts.importing) return ids;
  const kept = new Set(opts.existing ?? []);
  if (!opts.moderator && rows.some((t) => t.adminOnly && !kept.has(t.id))) {
    throw new DomainError("FORBIDDEN", "Only admins and moderators can use this topic", "ADMINS_MODERATORS_USE_TOPIC");
  }
  if (opts.publishing && space.topicRequired && ids.length === 0) throw new DomainError("BAD_REQUEST", "Choose a topic for this post", "CHOOSE_TOPIC_POST");
  return ids;
}

/** Replaces a post's topics. */
export async function setPostTopics(tx: Conn, postId: string, topicIds: string[]) {
  await tx.delete(postTopics).where(eq(postTopics.postId, postId));
  if (topicIds.length) await tx.insert(postTopics).values(topicIds.map((topicId) => ({ postId, topicId })));
}

export async function topicsOfPosts(ctx: Ctx, postIds: string[]) {
  const map = new Map<string, { id: string; name: string }[]>();
  if (postIds.length === 0) return map;
  const rows = await ctx.db
    .select({ postId: postTopics.postId, id: topics.id, name: topics.name })
    .from(postTopics)
    .innerJoin(topics, eq(topics.id, postTopics.topicId))
    .where(inArray(postTopics.postId, postIds))
    .orderBy(asc(topics.position));
  for (const r of rows) map.set(r.postId, [...(map.get(r.postId) ?? []), { id: r.id, name: r.name }]);
  return map;
}

