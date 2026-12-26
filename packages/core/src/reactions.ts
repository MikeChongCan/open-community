import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { REACTIONS, reactionOf, type ReactionKey } from "@terminus/contract/reactions";
import { schema, type Conn } from "@terminus/db";
import { DomainError, type Ctx } from "./context";
import { translate } from "@terminus/i18n/server";
import { viewerLanguage } from "./email-language";
import { assertAdmin, assertScope, moderatesSpace } from "./permissions";
import { audit, notify } from "./audit";
import { getPostRow, ownReactions } from "./posts";
import { moderatedSpaceIds, seesLikes } from "./post-privacy";
import { loadActorSummaries } from "./actors";
import { messageForReaction, publishReaction } from "./chat";
import { recordLike } from "./gamification";

const { communities, reactions, comments } = schema;
type Subject = (typeof reactions.$inferSelect)["subjectType"];

/**
 * Reactions (issue #16, after other community platforms):
 * - Posts and comments take a fixed set (`REACTIONS`: like, celebrate, support, love, insightful, funny); admins
 *   turn single ones off. Turning one off stops new ones; existing reactions stay and can still be taken back.
 * - Chat messages and DMs take any emoji.
 * - Gamification is unchanged: any reaction from a person counts as one like per post or comment (#10).
 * - Everyone who can read a post sees the counts per reaction, unless its likes are hidden (see post-privacy.ts); who
 *   reacted is for admins and moderators.
 */

export async function disabledReactions(db: Conn, communityId: string) {
  const [c] = await db.select({ disabled: communities.disabledReactions }).from(communities).where(eq(communities.id, communityId));
  return new Set(c?.disabled ?? []);
}

/** The reaction set (names in the viewer's language) and which reactions are on (everyone: the apps show only those). */
export async function getReactionSettings(ctx: Ctx) {
  const [disabled, language] = await Promise.all([disabledReactions(ctx.db, ctx.viewer.communityId), viewerLanguage(ctx)]);
  return { reactions: REACTIONS.map(({ message, ...r }) => ({ ...r, label: translate(language, message), enabled: !disabled.has(r.key) })) };
}

/** Admins choose which reactions members can use on posts and comments (at least one). */
export async function updateReactionSettings(ctx: Ctx, input: { enabled: ReactionKey[] }) {
  assertAdmin(ctx, "reactions.manage");
  const enabled = new Set(input.enabled);
  if (enabled.size === 0) throw new DomainError("BAD_REQUEST", "Keep at least one reaction", "KEEP_LEAST_REACTION");
  const disabled = REACTIONS.filter((r) => !enabled.has(r.key)).map((r) => r.key);
  await ctx.db.transaction(async (tx) => {
    await tx.update(communities).set({ disabledReactions: disabled }).where(eq(communities.id, ctx.viewer.communityId));
    await audit(ctx, tx, "reactions.manage", "community", ctx.viewer.communityId, { disabled });
  });
  return getReactionSettings(ctx);
}

export async function summarizeReactions(ctx: Ctx, subjectType: Subject, ids: string[]) {
  const out = new Map<string, { emoji: string; count: number; reactedByMe: boolean }[]>();
  if (ids.length === 0) return out;
  const rows = await ctx.db
    .select({
      subjectId: reactions.subjectId,
      emoji: reactions.emoji,
      count: sql<number>`count(*)::int`,
      mine: sql<boolean>`bool_or(${reactions.actorId} = ${ctx.viewer.id})`,
    })
    .from(reactions)
    .where(and(eq(reactions.subjectType, subjectType), inArray(reactions.subjectId, ids)))
    .groupBy(reactions.subjectId, reactions.emoji);
  for (const r of rows) {
    const list = out.get(r.subjectId) ?? [];
    list.push({ emoji: r.emoji, count: r.count, reactedByMe: r.mine });
    out.set(r.subjectId, list);
  }
  return out;
}

/**
 * Toggling the same reaction again takes it back. Messages take any emoji; posts and comments one of the
 * reactions the community has on (given by emoji or key; taking back a reaction that was turned off works).
 */
export async function toggleReaction(ctx: Ctx, request: { subjectType: Subject; subjectId: string; emoji: string }) {
  assertScope(ctx, "reactions.create");
  const message = request.subjectType === "message" ? await messageForReaction(ctx, request.subjectId) : null;
  const subject = message ? null : await subjectOf(ctx, request.subjectType, request.subjectId);
  const ownerId = message ? message.authorId : subject!.ownerId;
  // Points are public. Liking a post whose author is hidden and watching whose points move would name them.
  const earnsPoints = !subject?.post?.authorHidden;
  let input = request;
  if (!message) {
    const reaction = reactionOf(request.emoji);
    if (!reaction) throw new DomainError("BAD_REQUEST", `Posts and comments take one of: ${REACTIONS.map((r) => r.emoji).join(" ")}`, "REACTION_NOT_ALLOWED", {
      emojis: REACTIONS.map((r) => r.emoji).join(" "),
    });
    input = { ...request, emoji: reaction.emoji };
    if ((await disabledReactions(ctx.db, ctx.viewer.communityId)).has(reaction.key)) {
      const [mine] = await ctx.db
        .select({ emoji: reactions.emoji })
        .from(reactions)
        .where(and(eq(reactions.subjectType, input.subjectType), eq(reactions.subjectId, input.subjectId), eq(reactions.actorId, ctx.viewer.id), eq(reactions.emoji, input.emoji)));
      if (!mine) throw new DomainError("BAD_REQUEST", "This reaction is turned off in this community", "REACTION_TURNED_OFF_COMMUNITY");
    }
  }
  const result = await ctx.db.transaction(async (tx) => {
    const key = and(
      eq(reactions.subjectType, input.subjectType),
      eq(reactions.subjectId, input.subjectId),
      eq(reactions.actorId, ctx.viewer.id),
      eq(reactions.emoji, input.emoji),
    );
    const removed = await tx.delete(reactions).where(key).returning();
    if (removed.length > 0) {
      if (earnsPoints) await recordLike(ctx, tx, { ...input, ownerId, added: false });
      return { reacted: false };
    }
    await tx.insert(reactions).values({ ...input, actorId: ctx.viewer.id });
    // Points for likes go into the ledger in the same transaction as the reaction.
    if (earnsPoints) await recordLike(ctx, tx, { ...input, ownerId, added: true });
    await audit(ctx, tx, "reactions.create", input.subjectType, input.subjectId, { emoji: input.emoji });
    if (ownerId) {
      await notify(tx, {
        recipientIds: [ownerId],
        actorId: ctx.viewer.id,
        type: `${input.subjectType}.reacted`,
        subjectType: input.subjectType,
        subjectId: input.subjectId,
        data: { emoji: input.emoji, ...(message ? { roomId: message.roomId } : {}) },
      });
    }
    return { reacted: true };
  });
  if (message) publishReaction(ctx, message, input.subjectId);
  return result;
}

/** A post or comment the viewer can see: its author and its post's space (and the post itself, when it is one). */
async function subjectOf(ctx: Ctx, type: Subject, id: string) {
  if (type === "post") {
    const post = await getPostRow(ctx, id);
    return { ownerId: post.authorId, spaceId: post.spaceId, post };
  }
  if (type === "comment") {
    const [c] = await ctx.db.select({ authorId: comments.authorId, postId: comments.postId, status: comments.status, deletedAt: comments.deletedAt }).from(comments).where(eq(comments.id, id));
    if (!c || c.deletedAt) throw new DomainError("NOT_FOUND", "Comment not found", "COMMENT_NOT_FOUND");
    const post = await getPostRow(ctx, c.postId); // visibility check
    const moderator = await moderatesSpace(ctx, post.spaceId);
    if ((post.commentsHidden || c.status !== "published") && !moderator && c.authorId !== ctx.viewer.id) throw new DomainError("NOT_FOUND", "Comment not found", "COMMENT_NOT_FOUND");
    return { ownerId: c.authorId, spaceId: post.spaceId, post: null };
  }
  throw new DomainError("BAD_REQUEST", "Unknown subject", "UNKNOWN_SUBJECT");
}

/**
 * The reaction breakdown of a post or comment: the count of each reaction, and for admins and moderators of
 * its space (people), who reacted with what. A post's hidden likes: the viewer's own reactions, without any count.
 */
export async function reactionBreakdown(ctx: Ctx, input: { subjectType: "post" | "comment"; subjectId: string }) {
  const { spaceId, post } = await subjectOf(ctx, input.subjectType, input.subjectId);
  const showLikes = !post || seesLikes(ctx, post, await moderatedSpaceIds(ctx, [spaceId]));
  const canSeePeople = ctx.viewer.kind === "human" && (await moderatesSpace(ctx, spaceId));
  const rows = await ctx.db
    .select({ emoji: reactions.emoji, actorId: reactions.actorId })
    .from(reactions)
    .where(and(eq(reactions.subjectType, input.subjectType), eq(reactions.subjectId, input.subjectId)))
    .orderBy(asc(reactions.createdAt));
  const people = canSeePeople ? await loadActorSummaries(ctx, rows.map((r) => r.actorId)) : new Map();
  const language = await viewerLanguage(ctx);
  const byEmoji = new Map<string, typeof rows>();
  for (const r of rows) byEmoji.set(r.emoji, [...(byEmoji.get(r.emoji) ?? []), r]);
  const items = [...byEmoji].map(([emoji, list]) => {
    const reaction = reactionOf(emoji);
    return {
      key: reaction?.key ?? null,
      emoji,
      label: reaction ? translate(language, reaction.message) : emoji,
      count: list.length,
      reactedByMe: list.some((r) => r.actorId === ctx.viewer.id),
      people: canSeePeople ? list.flatMap((r) => people.get(r.actorId) ?? []) : null,
    };
  });
  if (!showLikes) return { total: null, canSeePeople, items: ownReactions(items) };
  items.sort((a, b) => b.count - a.count);
  return { total: new Set(rows.map((r) => r.actorId)).size, canSeePeople, items };
}
