import { and, desc, eq, gte, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { schema, type Conn } from "@terminus/db";
import { DomainError, type Ctx } from "./context";
import { assertAdmin, assertScope, isStaff } from "./permissions";
import { loadActorSummaries } from "./actors";
import { audit, notify, type Tx } from "./audit";
import { memberState } from "./members";
import { announcePostLive, notifyPublishedPost } from "./posts";
import { notifyNewComment } from "./comments";
import { hydrateReports } from "./reports";

const { actors, chatMessages, chatRooms, comments, communities, contentReviews, moderationLog, posts, reports, spaces } = schema;

/**
 * Layered moderation (issue #7, after other community platforms):
 * - Held content: a new member's first post (community setting), everything a member flagged "posts need
 *   approval" writes, and posts or comments containing a blocked word wait in the moderation inbox, seen
 *   only by their author and moderators. Chat messages with a blocked word are refused outright: a chat
 *   message that shows up minutes later reads out of context, so the filter blocks there instead of holding.
 * - Flags: four independent restrictions per member (posts need approval, no DMs, no chat, no connection requests).
 * - Decisions (approve, reject, hide, warn, flag, ban) are made by people; agents read the queue and add
 *   suggestions that land as approval cards. Every decision goes to the moderation log and can be undone there;
 *   hidden content (including a ban's "delete the last 7 days") is soft-deleted and restorable.
 */

export type ReviewReason = (typeof schema.reviewReason.enumValues)[number];
export type ModerationAction = (typeof schema.moderationAction.enumValues)[number];
type LogRow = typeof moderationLog.$inferSelect;
type ReviewRow = typeof contentReviews.$inferSelect;

/** How far back a ban's "delete this member's content" reaches. */
export const PURGE_DAYS = 7;
export const MAX_BLOCKED_WORDS = 500;

/** Content soft-deleted by one decision, with the exact time used, so restoring touches only what that decision hid. */
export type RemovedContent = { at: string; posts: string[]; comments: string[]; messages: string[] };

// --- Permissions ---------------------------------------------------------------------------------

/** Reading the queue, the log and member signals: admins and moderators, or agents whose key names the action. */
function assertModerationReader(ctx: Ctx, action = "moderation.read") {
  assertScope(ctx, action);
  if (ctx.viewer.kind === "agent") {
    const explicit = ctx.viewer.scopes?.actions.some((a) => a === action || a === "moderation.*");
    if (!explicit) throw new DomainError("FORBIDDEN", `Agents need an API key with the "${action}" scope`, "AGENT_KEY_NEEDS_SCOPE", { action });
    return;
  }
  if (!isStaff(ctx)) throw new DomainError("FORBIDDEN", "Only admins and moderators can moderate", "ADMINS_MODERATORS_MODERATE");
}

/** Decisions are made by people: human admins and moderators. Agents suggest. */
function assertDecider(ctx: Ctx, action = "moderation.decide") {
  assertScope(ctx, action);
  if (ctx.viewer.kind !== "human") throw new DomainError("FORBIDDEN", "Agents can suggest this; a person decides", "AGENTS_SUGGEST_PERSON_DECIDES");
  if (!isStaff(ctx)) throw new DomainError("FORBIDDEN", "Only admins and moderators can moderate", "ADMINS_MODERATORS_MODERATE");
}

/** Bans (and taking them back) are for human admins. */
function assertBanner(ctx: Ctx) {
  assertScope(ctx, "members.write");
  if (ctx.viewer.kind !== "human") throw new DomainError("FORBIDDEN", "Only a human admin can ban or reinstate members", "HUMAN_ADMIN_BAN_REINSTATE_MEMBERS");
  if (ctx.viewer.role !== "admin") throw new DomainError("FORBIDDEN", "Only admins can ban members", "ADMINS_BAN_MEMBERS");
}

async function humanStaffIds(db: Conn, communityId: string) {
  const rows = await db
    .select({ id: actors.id })
    .from(actors)
    .where(and(eq(actors.communityId, communityId), inArray(actors.role, ["admin", "moderator"]), eq(actors.status, "active"), eq(actors.kind, "human")));
  return rows.map((r) => r.id);
}

// --- Settings and the word filter ----------------------------------------------------------------

async function loadSettings(db: Conn, communityId: string) {
  const [c] = await db
    .select({ firstPostReview: communities.firstPostReview, blockedWords: communities.blockedWords })
    .from(communities)
    .where(eq(communities.id, communityId));
  if (!c) throw new DomainError("NOT_FOUND", "Community not found", "COMMUNITY_NOT_FOUND");
  return c;
}

/** Blocked words found in a text: case-insensitive substrings, so they work for Chinese as well (no word boundaries). */
export function matchBlockedWords(text: string, words: string[]) {
  const hay = text.toLowerCase();
  return words.filter((w) => w.length > 0 && hay.includes(w.toLowerCase()));
}

export async function getModerationSettings(ctx: Ctx) {
  assertModerationReader(ctx);
  return loadSettings(ctx.db, ctx.viewer.communityId);
}

/** First-post review and the word list (admins). */
export async function updateModerationSettings(ctx: Ctx, input: { firstPostReview?: boolean; blockedWords?: string[] }) {
  assertAdmin(ctx, "moderation.settings");
  let words: string[] | undefined;
  if (input.blockedWords) {
    const seen = new Set<string>();
    words = [];
    for (const raw of input.blockedWords) {
      const w = raw.trim();
      if (w && !seen.has(w.toLowerCase())) {
        seen.add(w.toLowerCase());
        words.push(w);
      }
    }
    if (words.length > MAX_BLOCKED_WORDS) throw new DomainError("BAD_REQUEST", `At most ${MAX_BLOCKED_WORDS} blocked words`, "TOO_MANY_BLOCKED_WORDS", { max: MAX_BLOCKED_WORDS });
  }
  await ctx.db.transaction(async (tx) => {
    await tx
      .update(communities)
      .set({ firstPostReview: input.firstPostReview, blockedWords: words, updatedAt: new Date() })
      .where(eq(communities.id, ctx.viewer.communityId));
    await logModeration(ctx, tx, {
      action: "moderation.settings",
      subjectType: "community",
      subjectId: ctx.viewer.communityId,
      payload: { firstPostReview: input.firstPostReview, blockedWords: words?.length },
    });
  });
  return loadSettings(ctx.db, ctx.viewer.communityId);
}

// --- Holding content -----------------------------------------------------------------------------

/** The four independent restrictions on a member. */
export async function memberRestrictions(db: Conn, actorId: string) {
  const [a] = await db
    .select({
      postsNeedApproval: actors.postsNeedApproval,
      dmsDisabled: actors.dmsDisabledByAdmin,
      chatDisabled: actors.chatDisabledByAdmin,
      connectionRequestsDisabled: actors.connectionRequestsDisabled,
    })
    .from(actors)
    .where(eq(actors.id, actorId));
  return a ?? { postsNeedApproval: false, dmsDisabled: false, chatDisabled: false, connectionRequestsDisabled: false };
}

/**
 * Why a post or comment the viewer is writing waits for review (no reasons: it goes out at once).
 * People who moderate the space are never held.
 */
export async function reviewReasons(ctx: Ctx, input: { kind: "post" | "comment"; text: string; moderator: boolean }) {
  const none = { reasons: [] as ReviewReason[], matchedWords: [] as string[] };
  // An agent whose approval rules name this action waits for a person, even where it moderates.
  if (ctx.viewer.kind === "agent" && ctx.viewer.agent?.approvalActions.includes(`${input.kind}s.create`)) {
    return { reasons: ["agent_approval" as ReviewReason], matchedWords: [] };
  }
  if (input.moderator) return none;
  const [settings, restrictions] = await Promise.all([loadSettings(ctx.db, ctx.viewer.communityId), memberRestrictions(ctx.db, ctx.viewer.id)]);
  const reasons: ReviewReason[] = [];
  if (restrictions.postsNeedApproval) reasons.push("flagged_member");
  if (input.kind === "post" && settings.firstPostReview && ctx.viewer.kind === "human") {
    // Any post that ever went out (even one deleted since) means this is not their first.
    const [earlier] = await ctx.db
      .select({ id: posts.id })
      .from(posts)
      .where(and(eq(posts.authorId, ctx.viewer.id), eq(posts.status, "published")))
      .limit(1);
    if (!earlier) reasons.push("first_post");
  }
  const matchedWords = matchBlockedWords(input.text, settings.blockedWords);
  if (matchedWords.length) reasons.push("keyword");
  return { reasons, matchedWords };
}

/** Chat messages with a blocked word are refused (moderators are exempt). */
export async function assertNoBlockedWords(ctx: Ctx, text: string, moderator: boolean) {
  if (moderator) return;
  const { blockedWords } = await loadSettings(ctx.db, ctx.viewer.communityId);
  const matched = matchBlockedWords(text, blockedWords);
  if (matched.length) throw new DomainError("BAD_REQUEST", `Your message contains a blocked word: ${matched.join(", ")}`, "BLOCKED_WORD", { words: matched.join("、") });
}

/** Puts held content in the queue (again, after an edit of rejected content) and tells the admins and moderators. */
export async function holdForReview(
  ctx: Ctx,
  tx: Tx,
  input: { subjectType: "post" | "comment"; subjectId: string; authorId: string; reasons: ReviewReason[]; matchedWords: string[]; postId: string },
) {
  const [row] = await tx
    .insert(contentReviews)
    .values({ communityId: ctx.viewer.communityId, ...input })
    .onConflictDoUpdate({
      target: [contentReviews.subjectType, contentReviews.subjectId],
      set: { status: "pending", reasons: input.reasons, matchedWords: input.matchedWords, reviewedById: null, reviewedAt: null, note: null },
    })
    .returning();
  await audit(ctx, tx, "reviews.hold", input.subjectType, input.subjectId, { reasons: input.reasons, matchedWords: input.matchedWords });
  await notify(tx, {
    recipientIds: await humanStaffIds(tx, ctx.viewer.communityId),
    actorId: input.authorId,
    type: "review.pending",
    subjectType: "content_review",
    subjectId: row!.id,
    data: { reviewSubject: input.subjectType, postId: input.postId, reasons: input.reasons },
  });
  return row!;
}

/** The review of each given post or comment (for the author's "waiting for review" banner). */
export async function reviewsOf(db: Conn, subjectType: "post" | "comment", ids: string[]) {
  if (ids.length === 0) return new Map<string, ReviewRow>();
  const rows = await db
    .select()
    .from(contentReviews)
    .where(and(eq(contentReviews.subjectType, subjectType), inArray(contentReviews.subjectId, ids)));
  return new Map(rows.map((r) => [r.subjectId, r]));
}

// --- The log -------------------------------------------------------------------------------------

/** Records a moderation decision (and audits it under the same action name). */
export async function logModeration(
  ctx: Ctx,
  tx: Tx,
  entry: { action: string; subjectType: string; subjectId: string; targetActorId?: string | null; note?: string | null; payload?: Record<string, unknown> },
) {
  const [row] = await tx
    .insert(moderationLog)
    .values({
      communityId: ctx.viewer.communityId,
      actorId: ctx.viewer.id,
      viaAgentId: ctx.viewer.viaAgentId,
      action: entry.action,
      subjectType: entry.subjectType,
      subjectId: entry.subjectId,
      targetActorId: entry.targetActorId ?? null,
      note: entry.note?.trim() || null,
      payload: entry.payload ?? {},
    })
    .returning();
  await audit(ctx, tx, entry.action, entry.subjectType, entry.subjectId, { ...entry.payload, targetActorId: entry.targetActorId ?? null, logId: row!.id });
  return row!;
}

/** Decisions that can be taken back from the log. */
const UNDOABLE = new Set(["reviews.approve", "reviews.reject", "reports.resolve", "reports.dismiss", "content.remove", "members.ban", "members.restrict"]);

async function hydrateLog(ctx: Ctx, rows: LogRow[]) {
  const people = await loadActorSummaries(
    ctx,
    rows.flatMap((r) => [r.actorId, r.viaAgentId, r.targetActorId, r.undoneById]),
  );
  return rows.map((r) => {
    const removed = r.payload.removed as RemovedContent | undefined;
    return {
      id: r.id,
      action: r.action,
      subjectType: r.subjectType,
      subjectId: r.subjectId,
      actor: people.get(r.actorId)!,
      viaAgent: r.viaAgentId ? (people.get(r.viaAgentId) ?? null) : null,
      target: r.targetActorId ? (people.get(r.targetActorId) ?? null) : null,
      note: r.note,
      payload: r.payload,
      removedCount: removed ? removed.posts.length + removed.comments.length + removed.messages.length : 0,
      canUndo: !r.undoneAt && UNDOABLE.has(r.action),
      canRestore: !r.undoneAt && !!removed && !r.payload.restoredAt && removed.posts.length + removed.comments.length + removed.messages.length > 0,
      undoneAt: r.undoneAt,
      undoneBy: r.undoneById ? (people.get(r.undoneById) ?? null) : null,
      createdAt: r.createdAt,
    };
  });
}

/** The moderation log, newest first; optionally about one member. */
export async function listModerationLog(ctx: Ctx, input: { actorId?: string; cursor?: string; limit: number }) {
  assertModerationReader(ctx);
  const rows = await ctx.db
    .select()
    .from(moderationLog)
    .where(
      and(
        eq(moderationLog.communityId, ctx.viewer.communityId),
        input.actorId ? eq(moderationLog.targetActorId, input.actorId) : undefined,
        input.cursor ? lt(moderationLog.id, input.cursor) : undefined,
      ),
    )
    .orderBy(desc(moderationLog.id))
    .limit(input.limit + 1);
  const page = rows.slice(0, input.limit);
  return { items: await hydrateLog(ctx, page), nextCursor: rows.length > input.limit ? page.at(-1)!.id : null };
}

// --- Removing and restoring content --------------------------------------------------------------

const emptyRemoved = (at: Date): RemovedContent => ({ at: at.toISOString(), posts: [], comments: [], messages: [] });

/** Soft-deletes content (skipping what is already deleted) and returns what this call hid. */
async function removeContent(tx: Tx, refs: { posts?: string[]; comments?: string[]; messages?: string[] }, at = new Date()) {
  const removed = emptyRemoved(at);
  if (refs.posts?.length) {
    const rows = await tx
      .update(posts)
      .set({ deletedAt: at })
      .where(and(inArray(posts.id, refs.posts), isNull(posts.deletedAt)))
      .returning({ id: posts.id });
    removed.posts = rows.map((r) => r.id);
  }
  if (refs.comments?.length) {
    const rows = await tx
      .update(comments)
      .set({ deletedAt: at })
      .where(and(inArray(comments.id, refs.comments), isNull(comments.deletedAt)))
      .returning({ id: comments.id });
    removed.comments = rows.map((r) => r.id);
  }
  if (refs.messages?.length) {
    // The text is kept (never shown while deleted), so the message can come back.
    const rows = await tx
      .update(chatMessages)
      .set({ deletedAt: at, pinnedAt: null, pinnedById: null })
      .where(and(inArray(chatMessages.id, refs.messages), isNull(chatMessages.deletedAt)))
      .returning({ id: chatMessages.id });
    removed.messages = rows.map((r) => r.id);
  }
  return removed;
}

/** Brings back what one decision hid. Content deleted again since (by its author, or another decision) stays deleted. */
async function restoreContent(tx: Tx, removed: RemovedContent) {
  const at = new Date(removed.at);
  if (removed.posts.length)
    await tx
      .update(posts)
      .set({ deletedAt: null })
      .where(and(inArray(posts.id, removed.posts), eq(posts.deletedAt, at)));
  if (removed.comments.length)
    await tx
      .update(comments)
      .set({ deletedAt: null })
      .where(and(inArray(comments.id, removed.comments), eq(comments.deletedAt, at)));
  if (removed.messages.length) {
    await tx
      .update(chatMessages)
      .set({ deletedAt: null })
      .where(and(inArray(chatMessages.id, removed.messages), eq(chatMessages.deletedAt, at)));
  }
}

/** What a member wrote in the last `days` days that is still up: posts, comments and chat messages (DMs included). */
async function recentContentIds(db: Conn, actorId: string, days = PURGE_DAYS) {
  const since = new Date(Date.now() - days * 86_400_000);
  const [p, c, m] = await Promise.all([
    db
      .select({ id: posts.id })
      .from(posts)
      .where(and(eq(posts.authorId, actorId), gte(posts.createdAt, since), isNull(posts.deletedAt))),
    db
      .select({ id: comments.id })
      .from(comments)
      .where(and(eq(comments.authorId, actorId), gte(comments.createdAt, since), isNull(comments.deletedAt))),
    db
      .select({ id: chatMessages.id })
      .from(chatMessages)
      .where(and(eq(chatMessages.authorId, actorId), gte(chatMessages.createdAt, since), isNull(chatMessages.deletedAt))),
  ]);
  return { posts: p.map((r) => r.id), comments: c.map((r) => r.id), messages: m.map((r) => r.id) };
}

// --- Subjects ------------------------------------------------------------------------------------

type Subject = "post" | "comment" | "message" | "member";

/**
 * A post, comment, message or member of this community, for moderators and moderation agents. No read
 * checks beyond the community: moderation sees everything, including DMs that were reported.
 */
async function loadSubject(ctx: Ctx, type: Subject, id: string) {
  const communityId = ctx.viewer.communityId;
  switch (type) {
    case "post": {
      const [row] = await ctx.db
        .select({ post: posts })
        .from(posts)
        .innerJoin(spaces, eq(spaces.id, posts.spaceId))
        .where(and(eq(posts.id, id), eq(spaces.communityId, communityId)));
      if (!row) throw new DomainError("NOT_FOUND", "Post not found", "POST_NOT_FOUND");
      const p = row.post;
      return { authorId: p.authorId, deleted: !!p.deletedAt, snapshot: { title: p.title, excerpt: p.bodyText.slice(0, 2000), spaceId: p.spaceId } };
    }
    case "comment": {
      const [row] = await ctx.db
        .select({ comment: comments, spaceId: posts.spaceId })
        .from(comments)
        .innerJoin(posts, eq(posts.id, comments.postId))
        .innerJoin(spaces, eq(spaces.id, posts.spaceId))
        .where(and(eq(comments.id, id), eq(spaces.communityId, communityId)));
      if (!row) throw new DomainError("NOT_FOUND", "Comment not found", "COMMENT_NOT_FOUND");
      const c = row.comment;
      return { authorId: c.authorId, deleted: !!c.deletedAt, snapshot: { excerpt: c.bodyText.slice(0, 2000), postId: c.postId, spaceId: row.spaceId } };
    }
    case "message": {
      const [row] = await ctx.db
        .select({ message: chatMessages, room: chatRooms })
        .from(chatMessages)
        .innerJoin(chatRooms, eq(chatRooms.id, chatMessages.roomId))
        .where(and(eq(chatMessages.id, id), eq(chatRooms.communityId, communityId)));
      if (!row) throw new DomainError("NOT_FOUND", "Message not found", "MESSAGE_NOT_FOUND");
      const m = row.message;
      return {
        authorId: m.authorId,
        deleted: !!m.deletedAt,
        snapshot: {
          excerpt: m.bodyText.slice(0, 2000),
          roomId: m.roomId,
          roomKind: row.room.kind,
          spaceId: row.room.spaceId,
          sentAt: m.createdAt.toISOString(),
        },
      };
    }
    case "member": {
      const [a] = await ctx.db
        .select()
        .from(actors)
        .where(and(eq(actors.id, id), eq(actors.communityId, communityId)));
      if (!a) throw new DomainError("NOT_FOUND", "Member not found", "MEMBER_NOT_FOUND");
      return { authorId: a.id, deleted: false, snapshot: { handle: a.handle, displayName: a.displayName, headline: a.headline } };
    }
  }
}

async function loadTarget(ctx: Ctx, actorId: string) {
  const [target] = await ctx.db
    .select()
    .from(actors)
    .where(and(eq(actors.id, actorId), eq(actors.communityId, ctx.viewer.communityId)));
  if (!target) throw new DomainError("NOT_FOUND", "Member not found", "MEMBER_NOT_FOUND");
  return target;
}

// --- Member actions: warn, flag, ban -------------------------------------------------------------

type Restrictions = { postsNeedApproval: boolean; dmsDisabled: boolean; chatDisabled: boolean; connectionRequestsDisabled: boolean };

async function applyRestrictions(
  ctx: Ctx,
  tx: Tx,
  target: typeof actors.$inferSelect,
  change: Partial<Restrictions>,
  note?: string | null,
  payload: Record<string, unknown> = {},
) {
  if (target.role !== "member") throw new DomainError("FORBIDDEN", "Admins and moderators cannot be restricted", "ADMINS_MODERATORS_CANNOT_RESTRICTED");
  const before: Restrictions = {
    postsNeedApproval: target.postsNeedApproval,
    dmsDisabled: target.dmsDisabledByAdmin,
    chatDisabled: target.chatDisabledByAdmin,
    connectionRequestsDisabled: target.connectionRequestsDisabled,
  };
  const after: Restrictions = { ...before, ...Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined)) };
  await tx
    .update(actors)
    .set({
      postsNeedApproval: after.postsNeedApproval,
      dmsDisabledByAdmin: after.dmsDisabled,
      chatDisabledByAdmin: after.chatDisabled,
      connectionRequestsDisabled: after.connectionRequestsDisabled,
      updatedAt: new Date(),
    })
    .where(eq(actors.id, target.id));
  await logModeration(ctx, tx, {
    action: "members.restrict",
    subjectType: "actor",
    subjectId: target.id,
    targetActorId: target.id,
    note,
    payload: { ...payload, before, after },
  });
  return after;
}

/** Flag a member: four independent restrictions (human admins and moderators). Admins and moderators cannot be flagged. */
export async function setMemberRestrictions(ctx: Ctx, input: Partial<Restrictions> & { actorId: string; note?: string | null }) {
  assertDecider(ctx, "members.restrict");
  const target = await loadTarget(ctx, input.actorId);
  const { actorId: _, note, ...change } = input;
  const after = await ctx.db.transaction((tx) => applyRestrictions(ctx, tx, target, change, note));
  return { actorId: target.id, ...after };
}

async function warn(ctx: Ctx, tx: Tx, target: { id: string }, note: string, about?: { subjectType: string; subjectId: string; postId?: string }) {
  await notify(tx, {
    recipientIds: [target.id],
    actorId: ctx.viewer.id,
    type: "moderation.warned",
    subjectType: "actor",
    subjectId: target.id,
    data: { note, ...(about ?? {}) },
  });
}

/** A warning: the member is told (with the note) and it is logged. */
export async function warnMember(ctx: Ctx, input: { actorId: string; note: string }) {
  assertDecider(ctx, "members.warn");
  const target = await loadTarget(ctx, input.actorId);
  if (target.id === ctx.viewer.id) throw new DomainError("BAD_REQUEST", "You cannot warn yourself", "CANNOT_WARN_YOURSELF");
  await ctx.db.transaction(async (tx) => {
    await warn(ctx, tx, target, input.note);
    await logModeration(ctx, tx, { action: "members.warn", subjectType: "actor", subjectId: target.id, targetActorId: target.id, note: input.note });
  });
  return { ok: true as const };
}

/**
 * Bans a member (inside the caller's transaction), optionally soft-deleting what they wrote in the last
 * 7 days (posts, comments, chat messages). The email stays on the banned member, so it cannot sign up or
 * apply again.
 */
export async function banMember(
  ctx: Ctx,
  tx: Tx,
  target: typeof actors.$inferSelect,
  input: { deleteRecentContent?: boolean; note?: string | null; reportId?: string },
) {
  if (target.id === ctx.viewer.id) throw new DomainError("BAD_REQUEST", "You cannot change your own status", "CANNOT_CHANGE_OWN_STATUS");
  if (target.role === "admin") throw new DomainError("FORBIDDEN", "Admins cannot be banned", "ADMINS_CANNOT_BANNED");
  if (target.status === "banned") throw new DomainError("CONFLICT", "This member is already banned", "MEMBER_ALREADY_BANNED");
  await tx.update(actors).set({ status: "banned", updatedAt: new Date() }).where(eq(actors.id, target.id));
  const removed = input.deleteRecentContent ? await removeContent(tx, await recentContentIds(tx, target.id)) : null;
  return logModeration(ctx, tx, {
    action: "members.ban",
    subjectType: "actor",
    subjectId: target.id,
    targetActorId: target.id,
    note: input.note,
    payload: { handle: target.handle, previousStatus: target.status, ...(removed ? { removed } : {}), ...(input.reportId ? { reportId: input.reportId } : {}) },
  });
}

/** Ban or reinstate (human admins). Banning can also hide the member's content from the last 7 days. */
export async function setBanStatus(ctx: Ctx, input: { actorId: string; status: "active" | "banned"; deleteRecentContent?: boolean; note?: string | null }) {
  assertBanner(ctx);
  if (input.actorId === ctx.viewer.id) throw new DomainError("BAD_REQUEST", "You cannot change your own status", "CANNOT_CHANGE_OWN_STATUS");
  const target = await loadTarget(ctx, input.actorId);
  if (input.status === "active" && target.status !== "banned") throw new DomainError("CONFLICT", "Only banned members can be reinstated", "BANNED_MEMBERS_REINSTATED");
  await ctx.db.transaction(async (tx) => {
    if (input.status === "banned") return banMember(ctx, tx, target, input);
    await tx.update(actors).set({ status: "active", updatedAt: new Date() }).where(eq(actors.id, target.id));
    await logModeration(ctx, tx, {
      action: "members.unban",
      subjectType: "actor",
      subjectId: target.id,
      targetActorId: target.id,
      note: input.note,
      payload: { handle: target.handle },
    });
  });
  return { ok: true as const };
}

/** For the ban dialog and member panel: what the member wrote lately, how often they were reported, their flags. */
export async function memberModeration(ctx: Ctx, actorId: string) {
  assertModerationReader(ctx);
  const target = await loadTarget(ctx, actorId);
  const recent = await recentContentIds(ctx.db, target.id);
  const [counts] = await ctx.db
    .select({
      open: sql<number>`count(*) filter (where ${reports.status} = 'open')::int`,
      upheld: sql<number>`count(*) filter (where ${reports.status} = 'resolved')::int`,
      total: sql<number>`count(*)::int`,
      byAgents: sql<number>`count(*) filter (where ${actors.kind} = 'agent')::int`,
    })
    .from(reports)
    .innerJoin(actors, eq(actors.id, reports.reporterId))
    .where(eq(reports.subjectActorId, target.id));
  const [summary] = (await loadActorSummaries(ctx, [target.id])).values();
  return {
    actor: summary!,
    role: target.role,
    state: memberState(target),
    joinedAt: target.joinedAt,
    restrictions: await memberRestrictions(ctx.db, target.id),
    recent: { days: PURGE_DAYS, posts: recent.posts.length, comments: recent.comments.length, messages: recent.messages.length },
    reports: counts ?? { open: 0, upheld: 0, total: 0, byAgents: 0 },
  };
}

// --- Reviews (held content) ----------------------------------------------------------------------

async function loadReview(ctx: Ctx, reviewId: string) {
  const [review] = await ctx.db
    .select()
    .from(contentReviews)
    .where(and(eq(contentReviews.id, reviewId), eq(contentReviews.communityId, ctx.viewer.communityId)));
  if (!review) throw new DomainError("NOT_FOUND", "Review not found", "REVIEW_NOT_FOUND");
  return review;
}

/** Sets the held post or comment to the status matching a review decision. Approving publishes it (and sends what publishing sends). */
async function applyReviewStatus(ctx: Ctx, tx: Tx, review: ReviewRow, status: "pending" | "approved" | "rejected") {
  if (review.subjectType === "post") {
    const now = new Date();
    if (status === "approved") {
      const [post] = await tx
        .update(posts)
        .set({ status: "published", publishedAt: now, lastActivityAt: now, updatedAt: now })
        .where(eq(posts.id, review.subjectId))
        .returning();
      if (post) await notifyPublishedPost(ctx, tx, post);
    } else {
      await tx
        .update(posts)
        .set({ status: status === "pending" ? "pending" : "rejected", updatedAt: now })
        .where(eq(posts.id, review.subjectId));
    }
    return;
  }
  const [comment] = await tx
    .update(comments)
    .set({ status: status === "approved" ? "published" : status, updatedAt: new Date() })
    .where(eq(comments.id, review.subjectId))
    .returning();
  if (comment && status === "approved") await notifyNewComment(ctx, tx, comment);
}

/** Approve (publish) or reject (keep hidden, the author sees the note) held content. Human admins and moderators. */
export async function decideReview(ctx: Ctx, input: { reviewId: string; decision: "approve" | "reject"; note?: string | null }) {
  assertDecider(ctx);
  const review = await loadReview(ctx, input.reviewId);
  if (review.status !== "pending") throw new DomainError("CONFLICT", "This was already reviewed", "WAS_ALREADY_REVIEWED");
  const status = input.decision === "approve" ? "approved" : "rejected";
  const note = input.note?.trim() || null;
  await ctx.db.transaction(async (tx) => {
    const [updated] = await tx
      .update(contentReviews)
      .set({ status, reviewedById: ctx.viewer.id, reviewedAt: new Date(), note })
      .where(and(eq(contentReviews.id, review.id), eq(contentReviews.status, "pending")))
      .returning();
    if (!updated) throw new DomainError("CONFLICT", "This was already reviewed", "WAS_ALREADY_REVIEWED");
    await applyReviewStatus(ctx, tx, review, status);
    const postId = review.subjectType === "post" ? review.subjectId : await postOfComment(tx, review.subjectId);
    await notify(tx, {
      recipientIds: [review.authorId],
      actorId: ctx.viewer.id,
      type: `review.${status}`,
      subjectType: review.subjectType,
      subjectId: review.subjectId,
      data: { postId, note },
    });
    await logModeration(ctx, tx, {
      action: `reviews.${input.decision}`,
      subjectType: "content_review",
      subjectId: review.id,
      targetActorId: review.authorId,
      note,
      payload: { reviewSubject: review.subjectType, contentId: review.subjectId, reasons: review.reasons },
    });
  });
  if (status === "approved" && review.subjectType === "post") {
    const [post] = await ctx.db.select({ id: posts.id, spaceId: posts.spaceId, authorId: posts.authorId, authorHidden: posts.authorHidden }).from(posts).where(eq(posts.id, review.subjectId));
    if (post) announcePostLive(ctx, post);
  }
  return (await hydrateReviews(ctx, [await loadReview(ctx, review.id)]))[0]!;
}

async function postOfComment(db: Conn, commentId: string) {
  const [c] = await db.select({ postId: comments.postId }).from(comments).where(eq(comments.id, commentId));
  return c?.postId ?? null;
}

async function hydrateReviews(ctx: Ctx, rows: ReviewRow[]) {
  const postIds = rows.filter((r) => r.subjectType === "post").map((r) => r.subjectId);
  const commentIds = rows.filter((r) => r.subjectType === "comment").map((r) => r.subjectId);
  const [postRows, commentRows] = await Promise.all([
    postIds.length
      ? ctx.db
          .select({ id: posts.id, spaceId: posts.spaceId, title: posts.title, bodyText: posts.bodyText, deletedAt: posts.deletedAt })
          .from(posts)
          .where(inArray(posts.id, postIds))
      : [],
    commentIds.length
      ? ctx.db
          .select({
            id: comments.id,
            postId: comments.postId,
            spaceId: posts.spaceId,
            title: posts.title,
            bodyText: comments.bodyText,
            deletedAt: comments.deletedAt,
          })
          .from(comments)
          .innerJoin(posts, eq(posts.id, comments.postId))
          .where(inArray(comments.id, commentIds))
      : [],
  ]);
  const content = new Map<string, { postId: string; spaceId: string; title: string | null; excerpt: string; deleted: boolean }>();
  for (const p of postRows) content.set(p.id, { postId: p.id, spaceId: p.spaceId, title: p.title, excerpt: p.bodyText.slice(0, 2000), deleted: !!p.deletedAt });
  for (const c of commentRows)
    content.set(c.id, { postId: c.postId, spaceId: c.spaceId, title: c.title, excerpt: c.bodyText.slice(0, 2000), deleted: !!c.deletedAt });
  const people = await loadActorSummaries(
    ctx,
    rows.flatMap((r) => [r.authorId, r.reviewedById]),
  );
  return rows.map((r) => ({
    id: r.id,
    subjectType: r.subjectType,
    subjectId: r.subjectId,
    content: content.get(r.subjectId) ?? null,
    author: people.get(r.authorId)!,
    reasons: r.reasons,
    matchedWords: r.matchedWords,
    status: r.status,
    note: r.note,
    reviewedBy: r.reviewedById ? (people.get(r.reviewedById) ?? null) : null,
    reviewedAt: r.reviewedAt,
    createdAt: r.createdAt,
  }));
}

// --- Inbox ---------------------------------------------------------------------------------------

type Tab = "pending" | "approved" | "rejected";
/** Reports in the inbox's tabs: dismissed (content stays) sits with approved, resolved (acted on) with rejected. */
const REPORT_STATUS: Record<Tab, "open" | "dismissed" | "resolved"> = { pending: "open", approved: "dismissed", rejected: "resolved" };

/**
 * The moderation inbox: held posts and comments plus reports (members') and suggestions (agents'), newest
 * first. Ids of both are time-ordered, so one cursor pages through the merged list.
 */
export async function moderationInbox(ctx: Ctx, input: { tab: Tab; cursor?: string; limit: number }) {
  assertModerationReader(ctx);
  const [reviewRows, reportRows] = await Promise.all([
    ctx.db
      .select()
      .from(contentReviews)
      .where(
        and(
          eq(contentReviews.communityId, ctx.viewer.communityId),
          eq(contentReviews.status, input.tab),
          input.cursor ? lt(contentReviews.id, input.cursor) : undefined,
        ),
      )
      .orderBy(desc(contentReviews.id))
      .limit(input.limit + 1),
    ctx.db
      .select()
      .from(reports)
      .where(
        and(
          eq(reports.communityId, ctx.viewer.communityId),
          eq(reports.status, REPORT_STATUS[input.tab]),
          input.cursor ? lt(reports.id, input.cursor) : undefined,
        ),
      )
      .orderBy(desc(reports.id))
      .limit(input.limit + 1),
  ]);
  const merged = [
    ...reviewRows.map((r) => ({ kind: "review" as const, id: r.id, row: r })),
    ...reportRows.map((r) => ({ kind: "report" as const, id: r.id, row: r })),
  ]
    .sort((a, b) => (a.id < b.id ? 1 : -1))
    .slice(0, input.limit);
  const pageReviews = merged.flatMap((m) => (m.kind === "review" ? [m.row] : []));
  const pageReports = merged.flatMap((m) => (m.kind === "report" ? [m.row] : []));
  const [reviews, reportItems] = await Promise.all([hydrateReviews(ctx, pageReviews), hydrateReports(ctx, pageReports, true)]);
  const reviewMap = new Map(reviews.map((r) => [r.id, r]));
  const reportMap = new Map(reportItems.map((r) => [r.id, r]));
  const more = reviewRows.length + reportRows.length > merged.length;
  return {
    items: merged.map((m) =>
      m.kind === "review" ? { kind: "review" as const, review: reviewMap.get(m.id)! } : { kind: "report" as const, report: reportMap.get(m.id)! },
    ),
    nextCursor: more && merged.length ? merged.at(-1)!.id : null,
  };
}

/** How many items wait in the inbox (for the admin nav badge). */
export async function moderationCounts(ctx: Ctx) {
  assertModerationReader(ctx);
  const [[reviews], [open]] = await Promise.all([
    ctx.db
      .select({ n: sql<number>`count(*)::int` })
      .from(contentReviews)
      .where(and(eq(contentReviews.communityId, ctx.viewer.communityId), eq(contentReviews.status, "pending"))),
    ctx.db
      .select({ n: sql<number>`count(*)::int` })
      .from(reports)
      .where(and(eq(reports.communityId, ctx.viewer.communityId), eq(reports.status, "open"))),
  ]);
  return { reviews: reviews?.n ?? 0, reports: open?.n ?? 0 };
}

// --- Acting on reports ---------------------------------------------------------------------------

/**
 * Close a report. Dismiss keeps the content; resolve can also act on it: hide the reported post, comment or
 * message (restorable), warn its author, flag them (posts need approval) or ban them (admins).
 */
export async function actOnReport(
  ctx: Ctx,
  report: typeof reports.$inferSelect,
  input: { decision: "resolve" | "dismiss"; action?: ModerationAction | null; note?: string | null; deleteRecentContent?: boolean },
) {
  const action = input.decision === "resolve" ? (input.action ?? null) : null;
  if (action === "ban") assertBanner(ctx);
  if (action === "remove" && report.subjectType === "member") throw new DomainError("BAD_REQUEST", "Hide applies to content; ban or flag the member instead", "HIDE_APPLIES_CONTENT_BAN_FLAG_MEMBER");
  const subject = action ? await loadSubject(ctx, report.subjectType, report.subjectId) : null;
  const target = action && action !== "remove" ? await loadTarget(ctx, subject!.authorId) : null;
  const note = input.note?.trim() || null;
  await ctx.db.transaction(async (tx) => {
    const [updated] = await tx
      .update(reports)
      .set({
        status: input.decision === "resolve" ? "resolved" : "dismissed",
        reviewedById: ctx.viewer.id,
        reviewedAt: new Date(),
        reviewNote: note,
        actionTaken: action,
      })
      .where(and(eq(reports.id, report.id), eq(reports.status, "open")))
      .returning();
    if (!updated) throw new DomainError("CONFLICT", "This report was already reviewed", "REPORT_WAS_ALREADY_REVIEWED");
    let removed: RemovedContent | null = null;
    if (action === "remove") {
      const type = report.subjectType;
      removed = await removeContent(
        tx,
        type === "post" ? { posts: [report.subjectId] } : type === "comment" ? { comments: [report.subjectId] } : { messages: [report.subjectId] },
      );
    }
    if (action === "warn") {
      const postId = report.subjectType === "post" ? report.subjectId : (subject!.snapshot as { postId?: string }).postId;
      await warn(ctx, tx, target!, note ?? "", { subjectType: report.subjectType, subjectId: report.subjectId, ...(postId ? { postId } : {}) });
    }
    if (action === "flag") await applyRestrictions(ctx, tx, target!, { postsNeedApproval: true }, note, { reportId: report.id });
    if (action === "ban") await banMember(ctx, tx, target!, { deleteRecentContent: input.deleteRecentContent, note, reportId: report.id });
    await logModeration(ctx, tx, {
      action: `reports.${input.decision}`,
      subjectType: "report",
      subjectId: report.id,
      targetActorId: report.subjectActorId,
      note,
      payload: { reportSubject: report.subjectType, contentId: report.subjectId, action, ...(removed ? { removed } : {}) },
    });
  });
}

/** Hide one post, comment or message directly (human admins and moderators); restorable from the log. */
export async function removeSubject(ctx: Ctx, input: { subjectType: "post" | "comment" | "message"; subjectId: string; note?: string | null }) {
  assertDecider(ctx);
  const subject = await loadSubject(ctx, input.subjectType, input.subjectId);
  if (subject.deleted) throw new DomainError("CONFLICT", "This is already deleted", "ALREADY_DELETED");
  const entry = await ctx.db.transaction(async (tx) => {
    const t = input.subjectType;
    const removed = await removeContent(
      tx,
      t === "post" ? { posts: [input.subjectId] } : t === "comment" ? { comments: [input.subjectId] } : { messages: [input.subjectId] },
    );
    return logModeration(ctx, tx, {
      action: "content.remove",
      subjectType: t,
      subjectId: input.subjectId,
      targetActorId: subject.authorId,
      note: input.note,
      payload: { removed },
    });
  });
  return (await hydrateLog(ctx, [entry]))[0]!;
}

// --- Undo and restore ----------------------------------------------------------------------------

async function loadLogEntry(ctx: Ctx, entryId: string) {
  const [entry] = await ctx.db
    .select()
    .from(moderationLog)
    .where(and(eq(moderationLog.id, entryId), eq(moderationLog.communityId, ctx.viewer.communityId)));
  if (!entry) throw new DomainError("NOT_FOUND", "Log entry not found", "LOG_ENTRY_NOT_FOUND");
  return entry;
}

/**
 * Takes a decision back: a review returns to pending (an approved post is hidden again), a report reopens
 * (and what it hid comes back), hidden content is restored, a ban is lifted (with its deleted content), flags
 * return to what they were.
 */
export async function undoModeration(ctx: Ctx, entryId: string) {
  assertDecider(ctx);
  const entry = await loadLogEntry(ctx, entryId);
  if (entry.undoneAt) throw new DomainError("CONFLICT", "This was already undone", "WAS_ALREADY_UNDONE");
  if (!UNDOABLE.has(entry.action)) throw new DomainError("BAD_REQUEST", "This decision cannot be undone", "DECISION_CANNOT_UNDONE");
  if (entry.action === "members.ban") assertBanner(ctx);
  const removed = entry.payload.removed as RemovedContent | undefined;
  await ctx.db.transaction(async (tx) => {
    const [marked] = await tx
      .update(moderationLog)
      .set({ undoneAt: new Date(), undoneById: ctx.viewer.id })
      .where(and(eq(moderationLog.id, entry.id), isNull(moderationLog.undoneAt)))
      .returning();
    if (!marked) throw new DomainError("CONFLICT", "This was already undone", "WAS_ALREADY_UNDONE");
    switch (entry.action) {
      case "reviews.approve":
      case "reviews.reject": {
        const [review] = await tx.select().from(contentReviews).where(eq(contentReviews.id, entry.subjectId));
        const decided = entry.action === "reviews.approve" ? "approved" : "rejected";
        if (!review || review.status !== decided) throw new DomainError("CONFLICT", "This review was decided again since", "REVIEW_WAS_DECIDED_AGAIN_SINCE");
        await tx.update(contentReviews).set({ status: "pending", reviewedById: null, reviewedAt: null, note: null }).where(eq(contentReviews.id, review.id));
        await applyReviewStatus(ctx, tx, review, "pending");
        break;
      }
      case "reports.resolve":
      case "reports.dismiss": {
        const [reopened] = await tx
          .update(reports)
          .set({ status: "open", reviewedById: null, reviewedAt: null, reviewNote: null, actionTaken: null })
          .where(and(eq(reports.id, entry.subjectId), ne(reports.status, "open")))
          .returning();
        if (!reopened) throw new DomainError("CONFLICT", "This report is open again already", "REPORT_OPEN_AGAIN_ALREADY");
        if (removed && !entry.payload.restoredAt) await restoreContent(tx, removed);
        break;
      }
      case "content.remove":
        if (removed && !entry.payload.restoredAt) await restoreContent(tx, removed);
        break;
      case "members.ban": {
        const [lifted] = await tx
          .update(actors)
          .set({ status: (entry.payload.previousStatus as "active" | "pending" | undefined) ?? "active", updatedAt: new Date() })
          .where(and(eq(actors.id, entry.subjectId), eq(actors.status, "banned")))
          .returning();
        if (!lifted) throw new DomainError("CONFLICT", "This member is not banned anymore", "MEMBER_NOT_BANNED_ANYMORE");
        if (removed && !entry.payload.restoredAt) await restoreContent(tx, removed);
        break;
      }
      case "members.restrict": {
        const before = entry.payload.before as Restrictions;
        await tx
          .update(actors)
          .set({
            postsNeedApproval: before.postsNeedApproval,
            dmsDisabledByAdmin: before.dmsDisabled,
            chatDisabledByAdmin: before.chatDisabled,
            connectionRequestsDisabled: before.connectionRequestsDisabled,
            updatedAt: new Date(),
          })
          .where(eq(actors.id, entry.subjectId));
        break;
      }
    }
    await logModeration(ctx, tx, {
      action: "moderation.undo",
      subjectType: "moderation_log",
      subjectId: entry.id,
      targetActorId: entry.targetActorId,
      payload: { undid: entry.action },
    });
  });
  return (await hydrateLog(ctx, [await loadLogEntry(ctx, entry.id)]))[0]!;
}

/** Brings back content a decision hid (a ban's 7-day purge, a hidden post) while the decision itself stands. */
export async function restoreRemoved(ctx: Ctx, entryId: string) {
  assertDecider(ctx);
  const entry = await loadLogEntry(ctx, entryId);
  const removed = entry.payload.removed as RemovedContent | undefined;
  if (!removed || entry.undoneAt) throw new DomainError("BAD_REQUEST", "Nothing to restore", "NOTHING_RESTORE");
  if (entry.payload.restoredAt) throw new DomainError("CONFLICT", "Already restored", "ALREADY_RESTORED");
  await ctx.db.transaction(async (tx) => {
    await restoreContent(tx, removed);
    await tx
      .update(moderationLog)
      .set({ payload: { ...entry.payload, restoredAt: new Date().toISOString() } })
      .where(eq(moderationLog.id, entry.id));
    await logModeration(ctx, tx, {
      action: "content.restore",
      subjectType: "moderation_log",
      subjectId: entry.id,
      targetActorId: entry.targetActorId,
      payload: { posts: removed.posts.length, comments: removed.comments.length, messages: removed.messages.length },
    });
  });
  return (await hydrateLog(ctx, [await loadLogEntry(ctx, entry.id)]))[0]!;
}

// --- Agents: risky members and suggestions -------------------------------------------------------

/**
 * Signals per member for a moderator agent (or a person) to judge: reports against them (open and upheld),
 * rejected and word-filtered content, and new members posting a lot. Only members with at least one signal,
 * riskiest first. The score is a sort key, not a verdict.
 */
export async function riskyMembers(ctx: Ctx, input: { limit: number }) {
  assertModerationReader(ctx);
  const communityId = ctx.viewer.communityId;
  const dayAgo = new Date(Date.now() - 86_400_000);
  const [reportRows, reviewRows, postRows] = await Promise.all([
    ctx.db
      .select({
        actorId: reports.subjectActorId,
        open: sql<number>`count(*) filter (where ${reports.status} = 'open')::int`,
        upheld: sql<number>`count(*) filter (where ${reports.status} = 'resolved')::int`,
      })
      .from(reports)
      .where(eq(reports.communityId, communityId))
      .groupBy(reports.subjectActorId),
    ctx.db
      .select({
        actorId: contentReviews.authorId,
        rejected: sql<number>`count(*) filter (where ${contentReviews.status} = 'rejected')::int`,
        keyword: sql<number>`count(*) filter (where ${contentReviews.reasons} ? 'keyword')::int`,
      })
      .from(contentReviews)
      .where(eq(contentReviews.communityId, communityId))
      .groupBy(contentReviews.authorId),
    ctx.db
      .select({ actorId: posts.authorId, n: sql<number>`count(*)::int` })
      .from(posts)
      .innerJoin(spaces, eq(spaces.id, posts.spaceId))
      .where(and(eq(spaces.communityId, communityId), gte(posts.createdAt, dayAgo)))
      .groupBy(posts.authorId),
  ]);
  const signals = new Map<string, { openReports: number; upheldReports: number; rejectedContent: number; filteredContent: number; postsLastDay: number }>();
  const at = (id: string) => {
    let s = signals.get(id);
    if (!s) signals.set(id, (s = { openReports: 0, upheldReports: 0, rejectedContent: 0, filteredContent: 0, postsLastDay: 0 }));
    return s;
  };
  for (const r of reportRows) if (r.actorId) Object.assign(at(r.actorId), { openReports: r.open, upheldReports: r.upheld });
  for (const r of reviewRows) Object.assign(at(r.actorId), { rejectedContent: r.rejected, filteredContent: r.keyword });
  for (const r of postRows) if (r.n >= 3) at(r.actorId).postsLastDay = r.n;
  const ids = [...signals.keys()];
  if (ids.length === 0) return { items: [] };
  const members = await ctx.db
    .select()
    .from(actors)
    .where(
      and(
        inArray(actors.id, ids),
        eq(actors.communityId, communityId),
        eq(actors.role, "member"),
        or(eq(actors.status, "active"), eq(actors.status, "pending")),
      ),
    );
  const people = await loadActorSummaries(
    ctx,
    members.map((m) => m.id),
  );
  const items = members
    .map((m) => {
      const s = signals.get(m.id)!;
      const isNew = Date.now() - m.joinedAt.getTime() < PURGE_DAYS * 86_400_000;
      const burst = isNew && s.postsLastDay >= 3;
      const score = s.upheldReports * 3 + s.openReports * 2 + s.rejectedContent * 2 + s.filteredContent + (burst ? 2 : 0);
      return {
        actor: people.get(m.id)!,
        joinedAt: m.joinedAt,
        isNew,
        signals: s,
        score,
        restrictions: {
          postsNeedApproval: m.postsNeedApproval,
          dmsDisabled: m.dmsDisabledByAdmin,
          chatDisabled: m.chatDisabledByAdmin,
          connectionRequestsDisabled: m.connectionRequestsDisabled,
        },
      };
    })
    .filter((i) => i.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, input.limit);
  return { items };
}

/**
 * A moderator agent's (or a person's) suggestions: content to hide, members to warn, flag or ban. Each lands in
 * the inbox as an approval card (a report from the agent with its recommendation); a person decides. Agents
 * need an API key with `moderation.suggest`. Suggesting the same thing again while it is open is skipped.
 */
export async function suggestModeration(
  ctx: Ctx,
  input: {
    items: {
      subjectType: Subject;
      subjectId: string;
      action: ModerationAction;
      risk: "low" | "medium" | "high";
      reason: string;
      category?: "harassment" | "spam" | "guidelines" | "other";
    }[];
  },
) {
  assertModerationReader(ctx, "moderation.suggest");
  const created: (typeof reports.$inferSelect)[] = [];
  for (const item of input.items) {
    if (item.action === "remove" && item.subjectType === "member")
      throw new DomainError("BAD_REQUEST", "Suggest hiding content, or warning, flagging or banning a member", "SUGGEST_HIDING_CONTENT_WARNING_FLAGGING_BANNING");
    const subject = await loadSubject(ctx, item.subjectType, item.subjectId);
    if (subject.authorId === ctx.viewer.id) throw new DomainError("BAD_REQUEST", "You cannot suggest action against yourself", "CANNOT_SUGGEST_ACTION_AGAINST_YOURSELF");
    const row = await ctx.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(reports)
        .values({
          communityId: ctx.viewer.communityId,
          subjectType: item.subjectType,
          subjectId: item.subjectId,
          reason: item.category ?? "guidelines",
          note: item.reason.trim(),
          reporterId: ctx.viewer.id,
          subjectActorId: subject.authorId,
          snapshot: subject.snapshot,
          suggestedAction: item.action,
          risk: item.risk,
        })
        .onConflictDoNothing()
        .returning();
      if (!row) return null;
      await audit(ctx, tx, "moderation.suggest", "report", row.id, {
        subjectType: item.subjectType,
        subjectId: item.subjectId,
        action: item.action,
        risk: item.risk,
      });
      await notify(tx, {
        recipientIds: (await humanStaffIds(tx, ctx.viewer.communityId)).filter((id) => id !== subject.authorId),
        actorId: ctx.viewer.id,
        type: "moderation.suggested",
        subjectType: "report",
        subjectId: row.id,
        data: { reportSubject: item.subjectType, action: item.action, risk: item.risk },
      });
      return row;
    });
    if (row) created.push(row);
  }
  return { items: await hydrateReports(ctx, created, true) };
}
