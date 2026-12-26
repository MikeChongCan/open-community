import { and, asc, desc, eq, inArray, isNotNull, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { schema, type Db } from "@terminus/db";
import { previewText } from "@terminus/contract/richtext";
import { DomainError, type Ctx } from "./context";
import { assertCanPost, assertModerator, assertScope, isStaff, loadSpaceAccess, moderatesSpace, spaceAudience, viewableSpaceIds } from "./permissions";
import { loadActorSummaries } from "./actors";
import { summarizeReactions } from "./reactions";
import { audit, notify, type Tx } from "./audit";
import { linkMentions } from "./mentions";
import { mentionedActorIds, slugify, toPlainText, validateRichText } from "./richtext";
import { checkPostTopics, setPostTopics, topicsOfPosts } from "./topics";
import { holdForReview, reviewReasons, reviewsOf } from "./moderation";
import { followersOf } from "./profiles";
import { onEventPublished } from "./community-events";
import { closeEndedLiveRoom, finishLiveForEvent } from "./live";
import { assertPollOpenAt, checkNewPoll, insertPoll, pollsOf, type PollInput } from "./polls";
import { summaryAvailable } from "./summaries";
import type { Realtime } from "./realtime";
import { savedIds } from "./saved-flags";
import { blockedByViewer, postNotBlockedByViewer } from "./blocks";
import { likesVisible, moderatedSpaceIds, seesAuthor, seesLikes } from "./post-privacy";
import { discussionOf, latestReplies } from "./discussion";

const { actors, events, eventRsvps, posts, comments, savedItems, postFollows, postTopics, reactions, spaceMembers, spaces, topics, polls } = schema;
type PostRow = typeof posts.$inferSelect;
type SpaceRow = typeof spaces.$inferSelect;
type RichText = PostRow["body"];
export type PostSort = (typeof schema.postSort.enumValues)[number];

const live = and(isNull(posts.deletedAt), eq(posts.status, "published"));

/**
 * A post the viewer may see: published ones in spaces they can read; drafts, scheduled and held posts for their author and
 * moderators. Posts by someone the viewer blocked are not found, unless their author is hidden from the viewer (see
 * `postNotBlockedByViewer`), or with `includeBlocked`: moderating a post, or unfollowing it, still reaches it.
 */
export async function getPostRow(ctx: Ctx, postId: string, { includeBlocked = false } = {}) {
  const [row] = await ctx.db.select().from(posts).where(and(eq(posts.id, postId), isNull(posts.deletedAt)));
  if (!row) throw new DomainError("NOT_FOUND", "Post not found", "POST_NOT_FOUND");
  await loadSpaceAccess(ctx, row.spaceId);
  assertScope(ctx, "posts.read", row.spaceId);
  if (row.status !== "published" && row.authorId !== ctx.viewer.id && !(await moderatesSpace(ctx, row.spaceId))) {
    throw new DomainError("NOT_FOUND", "Post not found", "POST_NOT_FOUND");
  }
  if (!includeBlocked && (await blockedByViewer(ctx)).has(row.authorId) && seesAuthor(ctx, row, await moderatedSpaceIds(ctx, [row.spaceId]))) throw new DomainError("NOT_FOUND", "Post not found", "POST_NOT_FOUND");
  return row;
}

/** Hidden likes: the viewer learns which reactions are their own, and nothing about anyone else's. */
export const ownReactions = <T extends { reactedByMe: boolean }>(reactions: T[]) => reactions.filter((r) => r.reactedByMe).map((r) => ({ ...r, count: null }));

/** `discussion`: lists of cards also say who replied last (`Post.discussion`). */
async function hydrate(ctx: Ctx, rows: PostRow[], { discussion = false } = {}) {
  const moderated = await moderatedSpaceIds(ctx, rows.map((r) => r.spaceId));
  // A hidden comment section is hidden entirely, as for `commentCount`.
  const replies = discussion ? await latestReplies(ctx, rows.filter((r) => r.status === "published" && (!r.commentsHidden || moderated.has(r.spaceId))).map((r) => r.id)) : null;
  const ids = rows.map((r) => r.id);
  const held = rows.filter((r) => r.status === "pending" || r.status === "rejected").map((r) => r.id);
  const [actorMap, reactionMap, counts, marked, follows, topicMap, reviews, eventRows] = await Promise.all([
    loadActorSummaries(ctx, [...rows.flatMap((r) => [r.authorId, r.viaAgentId]), ...[...(replies?.values() ?? [])].flatMap((r) => r.authorIds)]),
    summarizeReactions(ctx, "post", ids),
    ids.length
      ? ctx.db
          .select({ postId: comments.postId, n: sql<number>`count(*)::int` })
          .from(comments)
          .where(and(inArray(comments.postId, ids), isNull(comments.deletedAt), eq(comments.status, "published")))
          .groupBy(comments.postId)
      : [],
    savedIds(ctx, "post", ids),
    ids.length
      ? ctx.db
          .select({ postId: postFollows.postId })
          .from(postFollows)
          .where(and(eq(postFollows.actorId, ctx.viewer.id), inArray(postFollows.postId, ids)))
      : [],
    topicsOfPosts(ctx, ids),
    reviewsOf(ctx.db, "post", held),
    ids.length ? ctx.db.select({ event: events, rsvp: eventRsvps.status }).from(events).leftJoin(eventRsvps, and(eq(eventRsvps.eventId, events.postId), eq(eventRsvps.actorId, ctx.viewer.id))).where(inArray(events.postId, ids)) : [],
  ]);
  const polls = await pollsOf(ctx, rows, moderated);
  const eventMap = new Map(eventRows.map(({ event, rsvp }) => [event.postId, { startsAt: event.startsAt, endsAt: event.endsAt, timezone: event.timezone, location: { type: event.locationType, address: event.address, url: null, urlHidden: !!event.url }, rsvp }]));
  const countMap = new Map(counts.map((c) => [c.postId, c.n]));
  const followed = new Set(follows.map((f) => f.postId));
  return rows.map((r) => {
    const canModerate = moderated.has(r.spaceId);
    const review = reviews.get(r.id);
    const showAuthor = seesAuthor(ctx, r, moderated);
    const reactions = reactionMap.get(r.id) ?? [];
    const showLikes = seesLikes(ctx, r, moderated);
    return {
      id: r.id,
      spaceId: r.spaceId,
      slug: r.slug,
      title: r.title,
      body: r.body,
      bodyText: r.bodyText,
      coverUrl: r.coverUrl,
      // A hidden author, and the agent that posted for them, are never sent to a viewer who may not know them.
      author: showAuthor ? actorMap.get(r.authorId)! : null,
      viaAgent: showAuthor && r.viaAgentId ? (actorMap.get(r.viaAgentId) ?? null) : null,
      status: r.status,
      publishedAt: r.publishedAt,
      createdAt: r.createdAt,
      lastActivityAt: r.lastActivityAt,
      pinnedAt: r.pinnedAt,
      featuredAt: r.featuredAt,
      commentsClosed: r.commentsClosed,
      commentsHidden: r.commentsHidden,
      likesHidden: r.likesHidden,
      authorHidden: r.authorHidden,
      excludeFromFeed: r.excludeFromFeed,
      acceptedCommentId: r.acceptedCommentId,
      topics: topicMap.get(r.id) ?? [],
      ...(replies ? { discussion: discussionOf(replies.get(r.id), actorMap) } : {}),
      // A hidden comment section is hidden entirely, its size included.
      commentCount: r.commentsHidden && !canModerate ? 0 : (countMap.get(r.id) ?? 0),
      likeCount: showLikes ? reactions.reduce((n, reaction) => n + reaction.count, 0) : null,
      reactions: showLikes ? reactions : ownReactions(reactions),
      poll: polls.get(r.id) ?? null,
      event: eventMap.get(r.id) ?? null,
      // The AI summary is offered for long posts or busy discussions (comments members can see).
      summaryAvailable: r.status === "published" && summaryAvailable(r.bodyText, r.commentsHidden ? 0 : (countMap.get(r.id) ?? 0)),
      bookmarked: marked.has(r.id),
      following: followed.has(r.id),
      canEdit: canModerate || r.authorId === ctx.viewer.id,
      canModerate,
      // Held posts are only ever loaded for their author and moderators.
      review: review && (r.status === "pending" || r.status === "rejected") ? { id: review.id, status: review.status, reasons: review.reasons, note: review.note } : null,
    };
  });
}

// --- Sorting -------------------------------------------------------------------------------------

type SortKey = { expr: SQL; desc: boolean };

const postTime = sql`coalesce(${posts.publishedAt}, ${posts.createdAt})`;
/** Likes as far as the viewer may know them: an order by hidden likes would tell what the count no longer does. */
function likeCount(ctx: Ctx) {
  const count = sql`(select count(*)::int from ${reactions} r where r.subject_type = 'post' and r.subject_id = ${posts.id})`;
  const visible = likesVisible(ctx);
  return visible ? sql`(case when ${visible} then ${count} else 0 end)` : count;
}
const commentCount = sql`(select count(*)::int from ${comments} c where c.post_id = ${posts.id} and c.deleted_at is null and c.status = 'published')`;
const isPinned = sql`(${posts.pinnedAt} is not null)`;

/**
 * Sort keys (the post id breaks ties) and, for the top-N-days sorts, the window. Popular is the most
 * comments, likes the most reactions, new activity the latest comment (or publication).
 */
function sortKeys(ctx: Ctx, sort: PostSort): { keys: SortKey[]; where?: SQL } {
  switch (sort) {
    case "latest":
      return { keys: [{ expr: postTime, desc: true }] };
    case "oldest":
      return { keys: [{ expr: postTime, desc: false }] };
    case "popular":
      return { keys: [{ expr: commentCount, desc: true }, { expr: postTime, desc: true }] };
    case "likes":
      return { keys: [{ expr: likeCount(ctx), desc: true }, { expr: postTime, desc: true }] };
    case "activity":
      return { keys: [{ expr: sql`${posts.lastActivityAt}`, desc: true }] };
    case "alphabetical":
      return { keys: [{ expr: sql`lower(coalesce(nullif(${posts.title}, ''), ${posts.bodyText}))`, desc: false }, { expr: postTime, desc: true }] };
    case "top_7d":
    case "top_30d": {
      const days = sort === "top_7d" ? 7 : 30;
      return {
        keys: [{ expr: sql`(${likeCount(ctx)} + ${commentCount})`, desc: true }, { expr: postTime, desc: true }],
        where: sql`${posts.publishedAt} > now() - make_interval(days => ${days})`,
      };
    }
  }
}

const withId = (keys: SortKey[]) => [...keys, { expr: sql`${posts.id}`, desc: true }];
const orderBy = (keys: SortKey[]) => withId(keys).map((k) => (k.desc ? desc(k.expr) : asc(k.expr)));

/**
 * Keyset pagination for any sort: rows after the cursor post, compared with the cursor post's own sort
 * values. Each value is computed in a subquery whose `posts` is the cursor row (it shadows the outer one).
 */
function after(keys: SortKey[], cursor: string | undefined): SQL | undefined {
  if (!cursor) return undefined;
  const all = withId(keys);
  const at = (k: SortKey) => sql`(select ${k.expr} from ${posts} where ${posts.id} = ${cursor})`;
  return or(
    ...all.map((k, i) =>
      and(...all.slice(0, i).map((prev) => sql`${prev.expr} is not distinct from ${at(prev)}`), k.desc ? sql`${k.expr} < ${at(k)}` : sql`${k.expr} > ${at(k)}`),
    ),
  );
}

async function page(ctx: Ctx, where: SQL | undefined, keys: SortKey[], input: { cursor?: string; limit: number }) {
  const rows = await ctx.db
    .select()
    .from(posts)
    .where(and(where, postNotBlockedByViewer(ctx), after(keys, input.cursor)))
    .orderBy(...orderBy(keys))
    .limit(input.limit + 1);
  const items = rows.slice(0, input.limit);
  return { items: await hydrate(ctx, items, { discussion: true }), nextCursor: rows.length > input.limit ? items[items.length - 1]!.id : null };
}

/**
 * A space's posts, pinned ones first. Members pick a sort only when the space lets them; otherwise
 * (and by default) the topic's default sort applies, else the space's. Moderators can list drafts
 * and scheduled posts.
 */
export async function listSpacePosts(
  ctx: Ctx,
  input: { spaceId: string; cursor?: string; limit: number; sort?: PostSort; topicId?: string; status?: "draft" | "scheduled" },
) {
  assertScope(ctx, "posts.read", input.spaceId);
  const { space } = await loadSpaceAccess(ctx, input.spaceId);
  const moderator = await moderatesSpace(ctx, space.id);
  let topicSort: PostSort | null = null;
  if (input.topicId) {
    const [topic] = await ctx.db.select().from(topics).where(and(eq(topics.id, input.topicId), eq(topics.spaceId, space.id)));
    if (!topic) throw new DomainError("NOT_FOUND", "Topic not found", "TOPIC_NOT_FOUND");
    topicSort = topic.defaultSort;
  }
  if (input.status && !moderator) throw new DomainError("FORBIDDEN", "Only admins and moderators see drafts and scheduled posts", "ADMINS_MODERATORS_SEE_DRAFTS_SCHEDULED_POSTS");
  const sort = input.sort && (space.membersCanChooseSort || moderator) ? input.sort : (topicSort ?? space.defaultSort);
  const { keys, where } = sortKeys(ctx, sort);
  const result = await page(
    ctx,
    and(
      eq(posts.spaceId, space.id),
      isNull(posts.deletedAt),
      // Authors see their own posts waiting for review in place (moderators find them in the inbox).
      input.status ? eq(posts.status, input.status) : or(eq(posts.status, "published"), and(eq(posts.status, "pending"), eq(posts.authorId, ctx.viewer.id))),
      input.status ? undefined : where,
      input.topicId ? inArray(posts.id, ctx.db.select({ id: postTopics.postId }).from(postTopics).where(eq(postTopics.topicId, input.topicId))) : undefined,
    ),
    input.status ? keys : [{ expr: isPinned, desc: true }, ...keys],
    input,
  );
  return { ...result, sort };
}

/** Home feed: published posts from joined spaces, minus spaces and posts kept out of the feed. */
export async function homeFeed(ctx: Ctx, input: { cursor?: string; limit: number; sort: PostSort; bookmarked?: boolean }) {
  assertScope(ctx, "posts.read");
  if (input.bookmarked) return bookmarkedFeed(ctx, input);
  const joined = ctx.db
    .select({ id: spaceMembers.spaceId })
    .from(spaceMembers)
    .innerJoin(spaces, eq(spaces.id, spaceMembers.spaceId))
    .where(and(eq(spaceMembers.actorId, ctx.viewer.id), isNull(spaces.deletedAt), eq(spaces.excludeFromFeed, false)));
  const scoped = ctx.viewer.scopes?.spaceIds;
  const { keys, where } = sortKeys(ctx, input.sort);
  const result = await page(
    ctx,
    and(live, eq(posts.excludeFromFeed, false), inArray(posts.spaceId, joined), scoped ? inArray(posts.spaceId, scoped) : undefined, where),
    keys,
    input,
  );
  return { ...result, sort: input.sort };
}

/**
 * "Saved" (a filter, not a sort): the viewer's bookmarked posts in the chosen sort, from any space they can still
 * read (joined or not; posts kept out of the feed included). Posts in spaces they lost access to are left out.
 */
async function bookmarkedFeed(ctx: Ctx, input: { cursor?: string; limit: number; sort: PostSort }) {
  const mine = ctx.db.select({ id: sql<string>`coalesce(${savedItems.postId}, ${savedItems.eventId})` }).from(savedItems).where(and(eq(savedItems.actorId, ctx.viewer.id), inArray(savedItems.kind, ["post", "event"])));
  const scoped = ctx.viewer.scopes?.spaceIds;
  const { keys, where } = sortKeys(ctx, input.sort);
  const result = await page(ctx, and(live, inArray(posts.id, mine), scoped ? inArray(posts.spaceId, scoped) : undefined, where), keys, input);
  const visible = await viewableSpaceIds(ctx, result.items.map((p) => p.spaceId));
  return { items: result.items.filter((p) => visible.has(p.spaceId)), nextCursor: result.nextCursor, sort: input.sort };
}

/** Posts pinned to the sidebar's trending list, from spaces the viewer can read. */
export async function trendingPosts(ctx: Ctx, input: { limit: number }) {
  assertScope(ctx, "posts.read");
  const rows = await ctx.db
    .select({ post: posts })
    .from(posts)
    .innerJoin(spaces, eq(spaces.id, posts.spaceId))
    .where(and(eq(spaces.communityId, ctx.viewer.communityId), isNull(spaces.deletedAt), live, isNotNull(posts.featuredAt), postNotBlockedByViewer(ctx)))
    .orderBy(desc(posts.featuredAt))
    .limit(50);
  const visible = await viewableSpaceIds(ctx, rows.map((r) => r.post.spaceId));
  const scoped = ctx.viewer.scopes?.spaceIds;
  const items = rows.map((r) => r.post).filter((p) => visible.has(p.spaceId) && (!scoped || scoped.includes(p.spaceId)));
  return { items: await hydrate(ctx, items.slice(0, input.limit)) };
}

export async function getPost(ctx: Ctx, postId: string, options: { includeBlocked?: boolean } = {}) {
  const row = await getPostRow(ctx, postId, options);
  const [post] = await hydrate(ctx, [row]);
  return post!;
}

/** A post by its (custom) slug within a space. */
export async function getPostBySlug(ctx: Ctx, input: { spaceId: string; slug: string }) {
  assertScope(ctx, "posts.read", input.spaceId);
  await loadSpaceAccess(ctx, input.spaceId);
  const [row] = await ctx.db
    .select({ id: posts.id })
    .from(posts)
    .where(and(eq(posts.spaceId, input.spaceId), eq(posts.slug, input.slug), isNull(posts.deletedAt)));
  if (!row) throw new DomainError("NOT_FOUND", "Post not found", "POST_NOT_FOUND");
  return getPost(ctx, row.id);
}

/** Title and cover only where the space allows them. */
function checkSpaceFields(space: SpaceRow, input: { title?: string | null; coverUrl?: string | null }) {
  if (input.title && !space.allowTitles) throw new DomainError("BAD_REQUEST", "Posts in this space have no title", "POSTS_SPACE_HAVE_NO_TITLE");
  if (input.coverUrl && !space.allowCover) throw new DomainError("BAD_REQUEST", "Posts in this space have no cover image", "POSTS_SPACE_HAVE_NO_COVER_IMAGE");
}

async function mentionNotifications(ctx: Ctx, tx: Tx, space: SpaceRow, postId: string, actorIds: string[], authorId = ctx.viewer.id) {
  // In private and secret spaces only members can be mentioned; anyone else is not told (or shown) anything.
  const mentioned = await spaceAudience(ctx, space, actorIds, { membersOnly: true });
  await notify(tx, { recipientIds: mentioned, actorId: authorId, type: "post.mentioned", subjectType: "post", subjectId: postId });
}

/**
 * What a post sends when it is published (now, on schedule, or once a moderator approves it), from its author:
 * its mentions, "posted" to the author's followers who can read the space, and "new post" to the space's members, on the channels each chose for that space
 * (in-app by default; admins set space defaults). Posts kept out of the feed send no "new post".
 */
async function announcePost(ctx: Ctx, tx: Tx, space: SpaceRow, post: Pick<PostRow, "id" | "body" | "authorId" | "title" | "bodyText" | "excludeFromFeed" | "authorHidden">) {
  // Events send their invitations only now that they are published; later occurrences of a series stay quiet.
  if (space.type === "events" && (await onEventPublished(ctx, tx, space, post.id)) === "quiet") return;
  const mentioned = await spaceAudience(ctx, space, mentionedActorIds(post.body), { membersOnly: true });
  await notify(tx, { recipientIds: mentioned, actorId: post.authorId, type: "post.mentioned", subjectType: "post", subjectId: post.id });
  // People following the author hear about it wherever they can read the space (category "following").
  // Not for a hidden author: "someone you follow posted" names one of a few people. They get "new post" like any member.
  const followers = post.authorHidden ? [] : (await spaceAudience(ctx, space, await followersOf(tx, post.authorId))).filter((id) => !mentioned.includes(id));
  await notify(tx, {
    recipientIds: followers,
    actorId: post.authorId,
    type: "member.posted",
    subjectType: "post",
    subjectId: post.id,
    spaceId: space.id,
    data: { spaceName: space.name, excerpt: post.title ?? previewText(post.bodyText).slice(0, 120) },
  });
  if (space.excludeFromFeed || post.excludeFromFeed) return;
  const members = await tx
    .select({ id: spaceMembers.actorId })
    .from(spaceMembers)
    .innerJoin(actors, eq(actors.id, spaceMembers.actorId))
    .where(and(eq(spaceMembers.spaceId, space.id), eq(actors.status, "active")));
  await notify(tx, {
    recipientIds: members.map((m) => m.id).filter((id) => !mentioned.includes(id) && !followers.includes(id)),
    actorId: post.authorId,
    type: "post.published",
    subjectType: "post",
    subjectId: post.id,
    spaceId: space.id,
    data: { spaceName: space.name, excerpt: post.title ?? previewText(post.bodyText).slice(0, 120) },
  });
}

/**
 * Tells open clients a post went live in a space (call after the transaction commits), so unread counts move without
 * a refetch on focus. The stream only passes it to people who can read the space, including worker-published posts.
 */
export function announcePostLive(ctx: Ctx, post: Pick<PostRow, "id" | "spaceId" | "authorId" | "authorHidden">) {
  ctx.realtime?.publish(ctx.viewer.communityId, { type: "post.created", roomId: post.spaceId, spaceId: post.spaceId, postId: post.id, actorId: post.authorId, actorHidden: post.authorHidden });
}

/** What publishing a held post sends once a moderator approves it. */
export async function notifyPublishedPost(ctx: Ctx, tx: Tx, post: PostRow) {
  const [space] = await tx.select().from(spaces).where(eq(spaces.id, post.spaceId));
  if (space) await announcePost(ctx, tx, space, post);
}

/** Follow a post to hear about every new comment on it (authors follow their own posts). */
export async function followPost(ctx: Ctx, postId: string) {
  const row = await getPostRow(ctx, postId);
  assertScope(ctx, "posts.follow", row.spaceId);
  await ctx.db.transaction(async (tx) => {
    const added = await tx.insert(postFollows).values({ actorId: ctx.viewer.id, postId: row.id }).onConflictDoNothing().returning();
    if (added.length) await audit(ctx, tx, "posts.follow", "post", row.id, { spaceId: row.spaceId });
  });
  return { following: true };
}

export async function unfollowPost(ctx: Ctx, postId: string) {
  const row = await getPostRow(ctx, postId, { includeBlocked: true });
  assertScope(ctx, "posts.follow", row.spaceId);
  await ctx.db.transaction(async (tx) => {
    const removed = await tx.delete(postFollows).where(and(eq(postFollows.actorId, ctx.viewer.id), eq(postFollows.postId, row.id))).returning();
    if (removed.length) await audit(ctx, tx, "posts.unfollow", "post", row.id, { spaceId: row.spaceId });
  });
  return { following: false };
}

/**
 * The post an earlier request of the viewer created with this key, as it is now. Asked before any check on posting: a
 * retry gets its answer although the space or the clock has moved on since.
 */
async function postSentWith(ctx: Ctx, clientKey: string | undefined) {
  if (!clientKey) return null;
  const [row] = await ctx.db.select().from(posts).where(and(eq(posts.authorId, ctx.viewer.id), eq(posts.clientKey, clientKey)));
  if (!row) return null;
  assertScope(ctx, "posts.create", row.spaceId);
  await loadSpaceAccess(ctx, row.spaceId);
  if (row.deletedAt) throw new DomainError("CONFLICT", "This post was already sent, and it has been deleted since", "POST_ALREADY_SENT_DELETED");
  const [post] = await hydrate(ctx, [row]);
  return post!;
}

/**
 * Members publish immediately, unless the post is held for review (a new member's first post, a flagged
 * member, a blocked word): then only they and moderators see it until it is approved. Admins and moderators
 * may also save a draft or schedule the post (the worker publishes it). Mentions are notified when the post
 * is published. A `clientKey` the viewer already used returns the post it created, and does nothing else.
 */
export async function createPost(
  ctx: Ctx,
  input: { spaceId: string; title?: string; body: RichText; coverUrl?: string | null; topicIds?: string[]; draft?: boolean; publishAt?: Date; poll?: PollInput; clientKey?: string },
  /** Runs in the post's transaction before it is announced (events add their own row here). */
  within?: (tx: Tx, post: PostRow) => Promise<void>,
) {
  const sent = await postSentWith(ctx, input.clientKey);
  if (sent) return sent;
  const { space, moderator } = await assertCanPost(ctx, input.spaceId);
  checkSpaceFields(space, input);
  input = { ...input, body: await linkMentions(ctx.db, ctx.viewer.communityId, validateRichText(input.body)) };
  const bodyText = toPlainText(input.body);
  if (!bodyText && !input.title) throw new DomainError("BAD_REQUEST", "Post is empty", "POST_EMPTY");
  if (input.poll) checkNewPoll(input.poll);
  if ((input.draft || input.publishAt) && !moderator) throw new DomainError("FORBIDDEN", "Only admins and moderators can save drafts or schedule posts", "ADMINS_MODERATORS_SAVE_DRAFTS_SCHEDULE_POSTS");
  if (!input.draft && input.publishAt) assertFutureTime(input.publishAt);
  const scheduled = !input.draft && !!input.publishAt;
  if (scheduled) assertPollOpenAt(input.poll?.closesAt, input.publishAt!);
  const held = input.draft || scheduled ? null : await reviewReasons(ctx, { kind: "post", text: `${input.title ?? ""}\n${bodyText}`, moderator });
  const status = input.draft ? "draft" : scheduled ? "scheduled" : held?.reasons.length ? "pending" : "published";
  const topicIds = await checkPostTopics(ctx, space, input.topicIds ?? [], { moderator, publishing: status !== "draft" });
  const slugBase = slugify(input.title ?? previewText(bodyText).slice(0, 60));
  const publishedAt = status === "draft" || status === "pending" ? null : scheduled ? input.publishAt! : new Date();
  const row = await ctx.db.transaction(async (tx) => {
    const id = Bun.randomUUIDv7();
    const [created] = await tx
      .insert(posts)
      .values({
        id,
        spaceId: space.id,
        authorId: ctx.viewer.id,
        viaAgentId: ctx.viewer.viaAgentId,
        slug: `${slugBase}-${id.slice(-6)}`,
        title: input.title ?? null,
        body: input.body,
        bodyText,
        coverUrl: input.coverUrl ?? null,
        status,
        publishedAt,
        lastActivityAt: publishedAt ?? new Date(),
        clientKey: input.clientKey,
      })
      .onConflictDoNothing({ target: [posts.authorId, posts.clientKey], where: isNotNull(posts.clientKey) })
      .returning();
    // The same request got here first.
    if (!created) return null;
    await setPostTopics(tx, id, topicIds);
    if (input.poll) await insertPoll(tx, id, input.poll);
    await tx.insert(postFollows).values({ actorId: ctx.viewer.id, postId: id }).onConflictDoNothing();
    await audit(ctx, tx, "posts.create", "post", id, { spaceId: space.id, status, ...(scheduled ? { publishAt: publishedAt } : {}) });
    if (within) await within(tx, created);
    if (status === "published") await announcePost(ctx, tx, space, created);
    if (status === "pending") await holdForReview(ctx, tx, { subjectType: "post", subjectId: id, authorId: ctx.viewer.id, postId: id, ...held! });
    return created;
  });
  if (!row) return (await postSentWith(ctx, input.clientKey))!;
  if (row.status === "published") announcePostLive(ctx, row);
  const [post] = await hydrate(ctx, [row]);
  return post!;
}

/** Authors edit their own posts; admins and moderators edit any. Newly mentioned people are notified. */
export async function updatePost(
  ctx: Ctx,
  input: { postId: string; title?: string | null; body?: RichText; coverUrl?: string | null; topicIds?: string[] },
) {
  const row = await getPostRow(ctx, input.postId, { includeBlocked: true });
  assertScope(ctx, "posts.update", row.spaceId);
  const { space } = await loadSpaceAccess(ctx, row.spaceId);
  const moderator = await moderatesSpace(ctx, row.spaceId);
  if (row.authorId !== ctx.viewer.id && !(moderator && ctx.viewer.kind === "human")) {
    throw new DomainError("FORBIDDEN", "Only the author, admins and moderators can edit this post", "AUTHOR_ADMINS_MODERATORS_EDIT_POST");
  }
  checkSpaceFields(space, input);
  const title = input.title === undefined ? row.title : input.title?.trim() || null;
  if (input.body) input = { ...input, body: await linkMentions(ctx.db, ctx.viewer.communityId, validateRichText(input.body)) };
  const body = input.body ?? row.body;
  const bodyText = toPlainText(body);
  if (!bodyText && !title) throw new DomainError("BAD_REQUEST", "Post is empty", "POST_EMPTY");
  const existing = ((await topicsOfPosts(ctx, [row.id])).get(row.id) ?? []).map((t) => t.id);
  const topicIds = input.topicIds && (await checkPostTopics(ctx, space, input.topicIds, { moderator, existing, publishing: row.status !== "draft" }));
  const before = new Set(mentionedActorIds(row.body));
  const added = mentionedActorIds(body).filter((id) => !before.has(id));
  // A published post edited to include a blocked word goes back to review; editing a rejected post asks for another review.
  let hold: Awaited<ReturnType<typeof reviewReasons>> | null = null;
  if (row.status === "published" || row.status === "rejected") {
    const check = await reviewReasons(ctx, { kind: "post", text: `${title ?? ""}\n${bodyText}`, moderator });
    const keyword = check.reasons.includes("keyword");
    if (row.status === "published" && keyword) hold = { reasons: ["keyword"], matchedWords: check.matchedWords };
    if (row.status === "rejected" && row.authorId === ctx.viewer.id) {
      const previous = (await reviewsOf(ctx.db, "post", [row.id])).get(row.id)?.reasons ?? [];
      hold = { reasons: [...new Set([...previous, ...check.reasons.filter((r) => r !== "first_post")])], matchedWords: check.matchedWords };
    }
  }
  await ctx.db.transaction(async (tx) => {
    await tx
      .update(posts)
      .set({ title, body, bodyText, coverUrl: input.coverUrl, updatedAt: new Date(), ...(hold ? { status: "pending" as const } : {}) })
      .where(eq(posts.id, row.id));
    if (hold) await holdForReview(ctx, tx, { subjectType: "post", subjectId: row.id, authorId: row.authorId, postId: row.id, ...hold });
    if (topicIds) await setPostTopics(tx, row.id, topicIds);
    const { postId: _, body: __, ...rest } = input;
    await audit(ctx, tx, "posts.update", "post", row.id, { spaceId: row.spaceId, changed: [...Object.keys(rest), ...(input.body ? ["body"] : [])] });
    if (row.status === "published" && !hold) await mentionNotifications(ctx, tx, space, row.id, added);
  });
  return getPost(ctx, row.id, { includeBlocked: true });
}

export async function deletePost(ctx: Ctx, postId: string) {
  const row = await getPostRow(ctx, postId, { includeBlocked: true });
  assertScope(ctx, "posts.delete", row.spaceId);
  if (row.authorId !== ctx.viewer.id && !isStaff(ctx) && !(await moderatesSpace(ctx, row.spaceId))) throw new DomainError("FORBIDDEN", "Not your post", "NOT_YOUR_POST");
  const endedRoom = await ctx.db.transaction(async (tx) => {
    await tx.update(posts).set({ deletedAt: new Date() }).where(eq(posts.id, postId));
    await audit(ctx, tx, "posts.delete", "post", postId);
    return finishLiveForEvent(tx, postId);
  });
  if (endedRoom) await closeEndedLiveRoom(ctx, endedRoom);
  return { ok: true as const };
}

async function slugTaken(ctx: Ctx, spaceId: string, slug: string, exceptId?: string) {
  const [taken] = await ctx.db.select({ id: posts.id }).from(posts).where(and(eq(posts.spaceId, spaceId), eq(posts.slug, slug)));
  return !!taken && taken.id !== exceptId;
}

/** The latest of the publication time and the newest comment. */
const activitySince = (publishedAt: Date) => {
  const at = sql`${publishedAt.toISOString()}::timestamptz`;
  return sql`greatest(${at}, coalesce((select max(c.created_at) from ${comments} c where c.post_id = ${posts.id} and c.deleted_at is null and c.status = 'published'), ${at}))`;
};

/**
 * Moderator settings of one post: custom slug, backfilled publication time, pin to the space or to the
 * sidebar's trending list, close comments (old ones stay, under a banner) or hide them, hide likes or the
 * author and time, keep it out of the feed. People only (agents suggest).
 */
export async function moderatePost(
  ctx: Ctx,
  input: {
    postId: string;
    slug?: string;
    publishedAt?: Date;
    pinned?: boolean;
    featured?: boolean;
    commentsClosed?: boolean;
    commentsHidden?: boolean;
    likesHidden?: boolean;
    authorHidden?: boolean;
    excludeFromFeed?: boolean;
  },
) {
  const row = await getPostRow(ctx, input.postId, { includeBlocked: true });
  await assertModerator(ctx, row.spaceId, "posts.moderate");
  let slug: string | undefined;
  if (input.slug !== undefined) {
    slug = slugify(input.slug);
    if (await slugTaken(ctx, row.spaceId, slug, row.id)) throw new DomainError("CONFLICT", "Another post in this space uses this slug", "ANOTHER_POST_SPACE_USES_SLUG");
  }
  if (input.publishedAt) {
    if (row.status !== "published") throw new DomainError("BAD_REQUEST", "Schedule drafts with publish instead", "SCHEDULE_DRAFTS_PUBLISH_INSTEAD");
    if (input.publishedAt > new Date()) throw new DomainError("BAD_REQUEST", "The publication time cannot be in the future", "PUBLICATION_TIME_CANNOT_FUTURE");
  }
  const flag = (on: boolean | undefined, current: Date | null) => (on === undefined ? undefined : on ? (current ?? new Date()) : null);
  await ctx.db.transaction(async (tx) => {
    await tx
      .update(posts)
      .set({
        slug,
        publishedAt: input.publishedAt,
        // Backfilling never brings a post back to the top: activity is recomputed from the new time.
        lastActivityAt: input.publishedAt ? activitySince(input.publishedAt) : undefined,
        pinnedAt: flag(input.pinned, row.pinnedAt),
        featuredAt: flag(input.featured, row.featuredAt),
        commentsClosed: input.commentsClosed,
        commentsHidden: input.commentsHidden,
        likesHidden: input.likesHidden,
        authorHidden: input.authorHidden,
        excludeFromFeed: input.excludeFromFeed,
        updatedAt: new Date(),
      })
      .where(eq(posts.id, row.id));
    const { postId: _, ...changed } = input;
    await audit(ctx, tx, "posts.moderate", "post", row.id, {
      spaceId: row.spaceId,
      changed,
      ...(input.publishedAt ? { previousPublishedAt: row.publishedAt } : {}),
    });
  });
  return getPost(ctx, row.id, { includeBlocked: true });
}

/** Moves a post with its comments and reactions. Topics belong to spaces, so the post takes topics of the new space. */
export async function movePost(ctx: Ctx, input: { postId: string; spaceId: string; topicIds?: string[] }) {
  const row = await getPostRow(ctx, input.postId, { includeBlocked: true });
  await assertModerator(ctx, row.spaceId, "posts.moderate");
  if (input.spaceId === row.spaceId) throw new DomainError("BAD_REQUEST", "The post is already in this space", "POST_ALREADY_SPACE");
  const { space: target } = await loadSpaceAccess(ctx, input.spaceId);
  await assertModerator(ctx, target.id, "posts.moderate");
  if (target.type !== "posts" && target.type !== "events") throw new DomainError("BAD_REQUEST", "This space does not accept posts", "SPACE_DOES_NOT_ACCEPT_POSTS");
  const topicIds = await checkPostTopics(ctx, target, input.topicIds ?? [], { moderator: true, publishing: row.status !== "draft" });
  const slug = (await slugTaken(ctx, target.id, row.slug)) ? `${row.slug}-${row.id.slice(-6)}` : row.slug;
  await ctx.db.transaction(async (tx) => {
    await tx.update(posts).set({ spaceId: target.id, slug, updatedAt: new Date() }).where(eq(posts.id, row.id));
    await setPostTopics(tx, row.id, topicIds);
    await audit(ctx, tx, "posts.move", "post", row.id, { from: row.spaceId, to: target.id });
  });
  return getPost(ctx, row.id, { includeBlocked: true });
}

/** Adds an author to a post's space if they are not in it yet; returns whether they joined. */
async function ensureSpaceMember(tx: Tx, spaceId: string, actorId: string, source: "manual" | "import") {
  const added = await tx.insert(spaceMembers).values({ spaceId, actorId, source }).onConflictDoNothing().returning({ actorId: spaceMembers.actorId });
  return added.length > 0;
}

export async function loadCommunityActor(ctx: Ctx, actorId: string) {
  const [actor] = await ctx.db
    .select()
    .from(actors)
    .where(and(eq(actors.id, actorId), eq(actors.communityId, ctx.viewer.communityId)));
  if (!actor) throw new DomainError("NOT_FOUND", "Member not found", "MEMBER_NOT_FOUND");
  return actor;
}

/**
 * Gives a post another author (used when migrating content). The new author joins the space if they are
 * not a member, and is told only when asked to (off by default, so migrations stay quiet).
 */
export async function changePostAuthor(ctx: Ctx, input: { postId: string; authorId: string; notifyAuthor?: boolean }) {
  const row = await getPostRow(ctx, input.postId, { includeBlocked: true });
  await assertModerator(ctx, row.spaceId, "posts.moderate");
  const author = await loadCommunityActor(ctx, input.authorId);
  // Applicants waiting for approval are not members yet: they would be added to the space.
  if (author.status !== "active") throw new DomainError("BAD_REQUEST", "This member cannot be an author", "MEMBER_CANNOT_AUTHOR");
  if (author.id === row.authorId) return getPost(ctx, row.id, { includeBlocked: true });
  await ctx.db.transaction(async (tx) => {
    await tx.update(posts).set({ authorId: author.id, viaAgentId: null, clientKey: null, updatedAt: new Date() }).where(eq(posts.id, row.id));
    const joined = await ensureSpaceMember(tx, row.spaceId, author.id, "manual");
    await audit(ctx, tx, "posts.changeAuthor", "post", row.id, {
      spaceId: row.spaceId,
      from: row.authorId,
      to: author.id,
      ...(joined ? { access: [{ actorId: author.id, gained: [row.spaceId], lost: [] }] } : {}),
    });
    if (input.notifyAuthor) {
      await notify(tx, { recipientIds: [author.id], actorId: ctx.viewer.id, type: "post.authorChanged", subjectType: "post", subjectId: row.id });
    }
  });
  return getPost(ctx, row.id, { includeBlocked: true });
}

/** A publish time must be ahead: a time already past is refused rather than published at once. */
function assertFutureTime(at: Date) {
  if (at.getTime() <= Date.now()) throw new DomainError("BAD_REQUEST", "The publish time has already passed; pick a later time", "PUBLISH_TIME_HAS_ALREADY_PASSED_PICK");
}

/** Publishes a draft or scheduled post now, or (re)schedules it for later. Admins and moderators. */
export async function publishPost(ctx: Ctx, input: { postId: string; at?: Date }) {
  const row = await getPostRow(ctx, input.postId, { includeBlocked: true });
  await assertModerator(ctx, row.spaceId, "posts.moderate");
  if (row.status === "published") throw new DomainError("CONFLICT", "This post is already published", "POST_ALREADY_PUBLISHED");
  if (row.status === "pending" || row.status === "rejected") throw new DomainError("BAD_REQUEST", "Approve or reject this post in the moderation inbox", "APPROVE_REJECT_POST_MODERATION_INBOX");
  const { space } = await loadSpaceAccess(ctx, row.spaceId);
  const existing = ((await topicsOfPosts(ctx, [row.id])).get(row.id) ?? []).map((t) => t.id);
  await checkPostTopics(ctx, space, existing, { moderator: true, existing, publishing: true });
  if (input.at) assertFutureTime(input.at);
  const [poll] = await ctx.db.select({ closesAt: polls.closesAt }).from(polls).where(eq(polls.postId, row.id));
  assertPollOpenAt(poll?.closesAt, input.at ?? new Date());
  const later = !!input.at;
  await ctx.db.transaction(async (tx) => {
    if (later) {
      await tx.update(posts).set({ status: "scheduled", publishedAt: input.at, updatedAt: new Date() }).where(eq(posts.id, row.id));
      await audit(ctx, tx, "posts.schedule", "post", row.id, { spaceId: row.spaceId, publishAt: input.at });
      return;
    }
    const now = new Date();
    await tx.update(posts).set({ status: "published", publishedAt: now, lastActivityAt: now, updatedAt: now }).where(eq(posts.id, row.id));
    await audit(ctx, tx, "posts.publish", "post", row.id, { spaceId: row.spaceId });
    await announcePost(ctx, tx, space, row);
  });
  if (!later) announcePostLive(ctx, row);
  return getPost(ctx, row.id, { includeBlocked: true });
}

/** Run by the worker: publishes due posts as their author and announces them after commit. */
export async function publishScheduledPosts(db: Db, now = new Date(), realtime?: Realtime) {
  const due = await db
    .select({ post: posts, author: actors, space: spaces })
    .from(posts)
    .innerJoin(actors, eq(actors.id, posts.authorId))
    .innerJoin(spaces, eq(spaces.id, posts.spaceId))
    .where(and(eq(posts.status, "scheduled"), lte(posts.publishedAt, now), isNull(posts.deletedAt), isNull(spaces.deletedAt)))
    .limit(100);
  let published = 0;
  for (const { post, author, space } of due) {
    const ctx: Ctx = { db, viewer: { id: author.id, communityId: author.communityId, kind: author.kind, role: author.role } };
    const done = await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(posts)
        .set({ status: "published", lastActivityAt: post.publishedAt! })
        .where(and(eq(posts.id, post.id), eq(posts.status, "scheduled")))
        .returning({ id: posts.id });
      if (!updated) return false;
      await audit(ctx, tx, "posts.publish", "post", post.id, { spaceId: post.spaceId, scheduled: true });
      await announcePost(ctx, tx, space, post);
      return true;
    });
    if (done) {
      published++;
      announcePostLive({ ...ctx, realtime }, post);
    }
  }
  return published;
}

export { ensureSpaceMember, hydrate as hydratePosts };
