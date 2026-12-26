import { and, asc, desc, eq, gt, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import { schema } from "@terminus/db";
import { DomainError, type Ctx } from "./context";
import { assertScope, isStaff, loadSpaceAccess, moderatesSpace, spaceAudience } from "./permissions";
import { loadActorSummaries } from "./actors";
import { summarizeReactions } from "./reactions";
import { getPostRow } from "./posts";
import { savedIds } from "./saved-flags";
import { audit, notify } from "./audit";
import { linkMentions } from "./mentions";
import { mentionedActorIds, toPlainText, validateRichText } from "./richtext";
import { holdForReview, logModeration, reviewReasons, reviewsOf } from "./moderation";
import type { Tx } from "./audit";
import { assertAgentMayAnswer, mayAcceptAnswer } from "./agents";
import { commentSeenByViewer } from "./comment-visibility";

const { comments, postFollows, posts, spaces } = schema;
type CommentRow = typeof comments.$inferSelect;

const EMPTY_DOC: CommentRow["body"] = { type: "doc", content: [] };

/**
 * Comments as the API shows them. A deleted comment that still has replies is kept as a placeholder (no text, no
 * author) so the thread keeps its shape. `moderator`: the viewer moderates the post's space (may delete any comment).
 */
async function hydrate(ctx: Ctx, rows: CommentRow[], opts: { moderator?: boolean } = {}) {
  const live = rows.filter((r) => !r.deletedAt);
  const [actorMap, reactionMap, marked] = await Promise.all([
    loadActorSummaries(ctx, live.flatMap((r) => [r.authorId, r.viaAgentId])),
    summarizeReactions(ctx, "comment", live.map((r) => r.id)),
    savedIds(ctx, "comment", live.map((r) => r.id)),
  ]);
  const mayDeleteAny = !!opts.moderator && ctx.viewer.kind === "human";
  return rows.map((r) => {
    const deleted = !!r.deletedAt;
    const mine = r.authorId === ctx.viewer.id;
    return {
      id: r.id,
      postId: r.postId,
      parentId: r.parentId,
      body: deleted ? EMPTY_DOC : r.body,
      bodyText: deleted ? "" : r.bodyText,
      author: deleted ? null : actorMap.get(r.authorId)!,
      viaAgent: !deleted && r.viaAgentId ? (actorMap.get(r.viaAgentId) ?? null) : null,
      createdAt: r.createdAt,
      editedAt: deleted ? null : r.editedAt,
      deleted,
      reactions: deleted ? [] : (reactionMap.get(r.id) ?? []),
      bookmarked: marked.has(r.id),
      /** pending / rejected: held for review, shown only to its author. */
      status: r.status,
      canEdit: !deleted && mine,
      canDelete: !deleted && (mine || mayDeleteAny),
    };
  });
}

/**
 * Oldest or latest first (the space's default unless asked). Ids are time-ordered (imported comments get
 * ids from their original time), so they order and page the list. Replies are returned flat; clients group
 * them by parentId. A hidden comment section is empty for everyone but moderators. Comments held for review
 * are shown to their author only. A deleted top-level comment with replies the viewer sees stays as a placeholder.
 */
export async function listComments(ctx: Ctx, input: { postId: string; cursor?: string; limit: number; sort?: "latest" | "oldest" }) {
  const post = await getPostRow(ctx, input.postId);
  const { space } = await loadSpaceAccess(ctx, post.spaceId);
  const sort = input.sort ?? space.defaultCommentSort;
  const moderator = await moderatesSpace(ctx, post.spaceId);
  if (post.commentsHidden && !moderator) return { items: [], nextCursor: null, sort };
  const latest = sort === "latest";
  const visibleReply = sql`exists (select 1 from comments r where r.parent_id = ${comments.id} and r.deleted_at is null and (r.status = 'published' or r.author_id = ${ctx.viewer.id}))`;
  const rows = await ctx.db
    .select()
    .from(comments)
    .where(
      and(
        eq(comments.postId, input.postId),
        or(
          isNull(comments.deletedAt),
          and(isNull(comments.parentId), visibleReply),
        ),
        ...commentSeenByViewer(ctx),
        input.cursor ? (latest ? lt(comments.id, input.cursor) : gt(comments.id, input.cursor)) : undefined,
      ),
    )
    .orderBy(latest ? desc(comments.id) : asc(comments.id))
    .limit(input.limit + 1);
  const items = rows.slice(0, input.limit);
  return {
    items: await hydrate(ctx, items, { moderator }),
    nextCursor: rows.length > input.limit ? items[items.length - 1]!.id : null,
    sort,
  };
}

/** As for posts (`postSentWith`). One deleted since comes back as the placeholder threads show. */
async function commentSentWith(ctx: Ctx, clientKey: string | undefined) {
  if (!clientKey) return null;
  const [row] = await ctx.db.select().from(comments).where(and(eq(comments.authorId, ctx.viewer.id), eq(comments.clientKey, clientKey)));
  if (!row) return null;
  const post = await getPostRow(ctx, row.postId, { includeBlocked: true });
  assertScope(ctx, "comments.create", post.spaceId);
  const [comment] = await hydrate(ctx, [row]);
  return comment!;
}

/** A `clientKey` the viewer already used returns the comment it created, and does nothing else. */
export async function createComment(ctx: Ctx, input: { postId: string; parentId?: string; body: CommentRow["body"]; clientKey?: string }) {
  const sent = await commentSentWith(ctx, input.clientKey);
  if (sent) return sent;
  const post = await getPostRow(ctx, input.postId);
  assertScope(ctx, "comments.create", post.spaceId);
  const { canWrite } = await loadSpaceAccess(ctx, post.spaceId);
  if (!canWrite) throw new DomainError("FORBIDDEN", "Join the space to comment", "JOIN_SPACE_COMMENT");
  if (post.status !== "published") throw new DomainError("BAD_REQUEST", "This post is not published yet", "POST_NOT_PUBLISHED_YET");
  // Agents do not talk over people: the "skip if someone already answered" rule (top-level comments only).
  if (!input.parentId) await assertAgentMayAnswer(ctx, post);
  // Closed (or hidden) comments: moderators can still add a last word.
  if ((post.commentsClosed || post.commentsHidden) && !(await moderatesSpace(ctx, post.spaceId))) {
    throw new DomainError("FORBIDDEN", "Comments are closed", "COMMENTS_CLOSED");
  }

  let parent: CommentRow | undefined;
  if (input.parentId) {
    [parent] = await ctx.db.select().from(comments).where(and(eq(comments.id, input.parentId), eq(comments.postId, post.id), isNull(comments.deletedAt)));
    if (!parent) throw new DomainError("NOT_FOUND", "Parent comment not found", "PARENT_COMMENT_NOT_FOUND");
    // Two levels only: replying to a reply attaches to its top-level comment.
    if (parent.parentId) {
      const [top] = await ctx.db.select().from(comments).where(eq(comments.id, parent.parentId));
      parent = top ?? parent;
    }
  }

  input = { ...input, body: await linkMentions(ctx.db, ctx.viewer.communityId, validateRichText(input.body)) };
  const bodyText = toPlainText(input.body);
  if (!bodyText) throw new DomainError("BAD_REQUEST", "Comment is empty", "COMMENT_EMPTY");
  // Flagged members and blocked words: the comment waits for a moderator; nobody is notified until it is approved.
  const held = await reviewReasons(ctx, { kind: "comment", text: bodyText, moderator: await moderatesSpace(ctx, post.spaceId) });

  const row = await ctx.db.transaction(async (tx) => {
    const [created] = await tx
      .insert(comments)
      .values({
        postId: post.id,
        parentId: parent?.id ?? null,
        authorId: ctx.viewer.id,
        viaAgentId: ctx.viewer.viaAgentId,
        body: input.body,
        bodyText,
        status: held.reasons.length ? "pending" : "published",
        clientKey: input.clientKey,
      })
      .onConflictDoNothing({ target: [comments.authorId, comments.clientKey], where: isNotNull(comments.clientKey) })
      .returning();
    // The same request got here first.
    if (!created) return null;
    await audit(ctx, tx, "comments.create", "comment", created.id, { postId: post.id, ...(held.reasons.length ? { held: held.reasons } : {}) });
    if (held.reasons.length) {
      await holdForReview(ctx, tx, { subjectType: "comment", subjectId: created.id, authorId: ctx.viewer.id, postId: post.id, ...held });
    } else {
      await notifyNewComment(ctx, tx, created);
    }
    return created;
  });
  if (!row) return (await commentSentWith(ctx, input.clientKey))!;
  const [comment] = await hydrate(ctx, [row]);
  return comment!;
}

/**
 * What a published comment sends (now, or when a moderator approves it): the post's activity moves, and the
 * post author, the replied-to commenter and mentioned people hear about it, from the comment's author.
 * Only people who can still read the space hear about it; mentions in private and secret spaces reach members only.
 */
export async function notifyNewComment(ctx: Ctx, tx: Tx, comment: CommentRow) {
  const [post] = await tx.select().from(posts).where(eq(posts.id, comment.postId));
  const [space] = post ? await tx.select().from(spaces).where(eq(spaces.id, post.spaceId)) : [];
  if (!post || !space) return;
  const [parent] = comment.parentId ? await tx.select().from(comments).where(eq(comments.id, comment.parentId)) : [];
  const [followers, mentioned] = await Promise.all([
    spaceAudience(ctx, space, [post.authorId, parent?.authorId ?? post.authorId]),
    spaceAudience(ctx, space, mentionedActorIds(comment.body), { membersOnly: true }),
  ]);
  const hears = (id: string) => (followers.includes(id) ? [id] : []);
  await tx.update(posts).set({ lastActivityAt: sql`greatest(${posts.lastActivityAt}, now())` }).where(eq(posts.id, post.id));
  const base = { actorId: comment.authorId, subjectType: "comment", subjectId: comment.id, data: { postId: post.id } };
  const firstReply = await isFirstReply(tx, post, comment);
  await notify(tx, { ...base, recipientIds: hears(post.authorId), type: "post.commented", data: firstReply ? { postId: post.id, firstReply: true } : base.data });
  if (parent) await notify(tx, { ...base, recipientIds: hears(parent.authorId), type: "comment.replied" });
  await notify(tx, { ...base, recipientIds: mentioned, type: "comment.mentioned" });
  // Followers hear about every comment, unless one of the above already told them.
  const follows = await tx.select({ id: postFollows.actorId }).from(postFollows).where(eq(postFollows.postId, post.id));
  const told = new Set([post.authorId, ...(parent ? [parent.authorId] : []), ...mentioned]);
  const watchers = await spaceAudience(ctx, space, follows.map((f) => f.id).filter((id) => !told.has(id)));
  await notify(tx, { ...base, recipientIds: watchers, type: "post.followed_commented", data: { postId: post.id, excerpt: comment.bodyText.slice(0, 120) } });
}

/**
 * The first reply someone else writes on a member's first post (design v0.4, key moment 3): its notification
 * carries `firstReply`, so the apps say so and open the post on it with quick responses.
 */
async function isFirstReply(tx: Tx, post: typeof posts.$inferSelect, comment: CommentRow) {
  if (comment.authorId === post.authorId) return false;
  const [first] = await tx
    .select({ id: posts.id })
    .from(posts)
    .where(and(eq(posts.authorId, post.authorId), isNull(posts.deletedAt)))
    .orderBy(asc(posts.createdAt))
    .limit(1);
  if (first?.id !== post.id) return false;
  const [earlier] = await tx
    .select({ id: comments.id })
    .from(comments)
    .where(and(eq(comments.postId, post.id), ne(comments.authorId, post.authorId), ne(comments.id, comment.id), eq(comments.status, "published")))
    .limit(1);
  return !earlier;
}

export { hydrate as hydrateComments };

/**
 * Marks a comment as the answer to a post (or clears it): the post's author or someone who moderates its space,
 * people only. Agents with the "accepted answer" skip rule leave answered posts alone.
 */
export async function acceptAnswer(ctx: Ctx, input: { postId: string; commentId: string | null }) {
  const post = await getPostRow(ctx, input.postId);
  assertScope(ctx, "posts.update", post.spaceId);
  if (!(await mayAcceptAnswer(ctx, post))) throw new DomainError("FORBIDDEN", "Only the author or a moderator marks the answer", "AUTHOR_MODERATOR_MARKS_ANSWER");
  if (input.commentId) {
    const [comment] = await ctx.db
      .select({ id: comments.id })
      .from(comments)
      .where(and(eq(comments.id, input.commentId), eq(comments.postId, post.id), eq(comments.status, "published"), isNull(comments.deletedAt)));
    if (!comment) throw new DomainError("NOT_FOUND", "Comment not found", "COMMENT_NOT_FOUND");
  }
  await ctx.db.transaction(async (tx) => {
    await tx.update(posts).set({ acceptedCommentId: input.commentId }).where(eq(posts.id, post.id));
    await audit(ctx, tx, "posts.acceptAnswer", "post", post.id, { spaceId: post.spaceId, commentId: input.commentId });
  });
  return { postId: post.id, acceptedCommentId: input.commentId };
}

export async function liveComment(ctx: Ctx, commentId: string, options: { includeBlocked?: boolean } = {}) {
  const [row] = await ctx.db.select().from(comments).where(and(eq(comments.id, commentId), isNull(comments.deletedAt)));
  if (!row) throw new DomainError("NOT_FOUND", "Comment not found", "COMMENT_NOT_FOUND");
  // Seeing the post (and its space) is required, as for reading the comment; held comments are their author's.
  const post = await getPostRow(ctx, row.postId, options);
  await loadSpaceAccess(ctx, post.spaceId);
  if (row.status !== "published" && row.authorId !== ctx.viewer.id && !(await moderatesSpace(ctx, post.spaceId))) {
    throw new DomainError("NOT_FOUND", "Comment not found", "COMMENT_NOT_FOUND");
  }
  return { row, post };
}

/**
 * Its author changes a comment's text; it is marked edited. As with posts: newly mentioned people are told, a
 * published comment edited to include a blocked word goes back to review, and editing a rejected comment asks for
 * another review.
 */
export async function updateComment(ctx: Ctx, input: { commentId: string; body: CommentRow["body"] }) {
  const { row, post } = await liveComment(ctx, input.commentId);
  assertScope(ctx, "comments.update", post.spaceId);
  if (row.authorId !== ctx.viewer.id) throw new DomainError("FORBIDDEN", "Only its author can edit a comment", "AUTHOR_EDIT_COMMENT");
  const body = await linkMentions(ctx.db, ctx.viewer.communityId, validateRichText(input.body));
  const bodyText = toPlainText(body);
  if (!bodyText) throw new DomainError("BAD_REQUEST", "Comment is empty", "COMMENT_EMPTY");
  const moderator = await moderatesSpace(ctx, post.spaceId);
  let hold: Awaited<ReturnType<typeof reviewReasons>> | null = null;
  if (row.status === "published" || row.status === "rejected") {
    const check = await reviewReasons(ctx, { kind: "comment", text: bodyText, moderator });
    if (row.status === "published" && check.reasons.includes("keyword")) hold = { reasons: ["keyword"], matchedWords: check.matchedWords };
    if (row.status === "rejected") {
      const previous = (await reviewsOf(ctx.db, "comment", [row.id])).get(row.id)?.reasons ?? [];
      hold = { reasons: [...new Set([...previous, ...check.reasons.filter((r) => r !== "first_post")])], matchedWords: check.matchedWords };
    }
  }
  const before = new Set(mentionedActorIds(row.body));
  const added = mentionedActorIds(body).filter((id) => !before.has(id));
  const updated = await ctx.db.transaction(async (tx) => {
    const now = new Date();
    const [saved] = await tx
      .update(comments)
      .set({ body, bodyText, editedAt: now, updatedAt: now, ...(hold ? { status: "pending" as const } : {}) })
      .where(eq(comments.id, row.id))
      .returning();
    await audit(ctx, tx, "comments.update", "comment", row.id, { postId: post.id, ...(hold ? { held: hold.reasons } : {}) });
    if (hold) await holdForReview(ctx, tx, { subjectType: "comment", subjectId: row.id, authorId: row.authorId, postId: post.id, ...hold });
    if (saved!.status === "published" && added.length) {
      const [space] = await tx.select().from(spaces).where(eq(spaces.id, post.spaceId));
      const mentioned = space ? await spaceAudience(ctx, space, added, { membersOnly: true }) : [];
      await notify(tx, { recipientIds: mentioned, actorId: row.authorId, type: "comment.mentioned", subjectType: "comment", subjectId: row.id, data: { postId: post.id } });
    }
    return saved!;
  });
  const [comment] = await hydrate(ctx, [updated], { moderator });
  return comment!;
}

/**
 * Deletes a comment: its author, or (people only) admins and the space's moderators. A soft delete: the row stays,
 * and if it has replies the thread shows "This comment was deleted" in its place. An accepted answer stops being the answer.
 * Someone else's comment is removed as a moderation decision: it goes into the moderation log (with its author),
 * from where it can be restored.
 */
export async function deleteComment(ctx: Ctx, commentId: string) {
  const { row, post } = await liveComment(ctx, commentId, { includeBlocked: true });
  assertScope(ctx, "comments.delete", post.spaceId);
  const mine = row.authorId === ctx.viewer.id;
  const moderator = ctx.viewer.kind === "human" && (isStaff(ctx) || (await moderatesSpace(ctx, post.spaceId)));
  if (!mine && !moderator) throw new DomainError("FORBIDDEN", "Only its author, admins and moderators can delete a comment", "AUTHOR_ADMINS_MODERATORS_DELETE_COMMENT");
  await ctx.db.transaction(async (tx) => {
    const at = new Date();
    await tx.update(comments).set({ deletedAt: at }).where(eq(comments.id, row.id));
    if (post.acceptedCommentId === row.id) await tx.update(posts).set({ acceptedCommentId: null }).where(eq(posts.id, post.id));
    if (mine) await audit(ctx, tx, "comments.delete", "comment", row.id, { postId: post.id, spaceId: post.spaceId });
    else {
      const removed = { at: at.toISOString(), posts: [], comments: [row.id], messages: [] };
      await logModeration(ctx, tx, { action: "content.remove", subjectType: "comment", subjectId: row.id, targetActorId: row.authorId, payload: { removed } });
    }
  });
  return { ok: true as const };
}
