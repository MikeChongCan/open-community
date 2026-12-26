import { and, asc, count, eq, inArray, isNull, lte } from "drizzle-orm";
import { schema, type Conn, type Db } from "@terminus/db";
import { DomainError, type Ctx } from "./context";
import { translate } from "@terminus/i18n/server";
import { viewerLanguage } from "./email-language";
import { assertScope, loadSpaceAccess, moderatesSpace } from "./permissions";
import { loadActorSummaries } from "./actors";
import { audit, notify, type Tx } from "./audit";
import { getPostRow } from "./posts";

const { actors, agents, polls, pollOptions, pollVotes, posts } = schema;

/**
 * Polls in posts (issue #16, after other community platforms):
 * - up to 5 options, single choice; the options are locked once anyone voted (question, deadline and the
 *   results switch stay editable);
 * - an optional deadline: the poll closes then and the worker tells its creator; it must be later than the post
 *   goes out, so members can vote;
 * - "members can see results": off, only the creator and the space's admins and moderators see the counts;
 * - the creator and moderators see who voted for what and export it as CSV;
 * - a vote is final, except that it can be taken back within 15 seconds (a mis-tap);
 * - agents do not vote: a poll asks people.
 */

export const MAX_POLL_OPTIONS = 5;
export const UNDO_VOTE_SECONDS = 15;

export type PollInput = { question: string; options: string[]; closesAt?: Date | null; membersSeeResults?: boolean };

function checkPoll(input: PollInput, now = new Date(), imported = false) {
  const question = input.question.trim();
  const options = input.options.map((o) => o.trim());
  if (!question) throw new DomainError("BAD_REQUEST", "A poll needs a question", "POLL_NEEDS_QUESTION");
  if (options.length < 2 || options.length > MAX_POLL_OPTIONS) throw new DomainError("BAD_REQUEST", `A poll has 2 to ${MAX_POLL_OPTIONS} options`, "POLL_OPTION_COUNT", { max: MAX_POLL_OPTIONS });
  if (options.some((o) => !o)) throw new DomainError("BAD_REQUEST", "Options cannot be empty", "OPTIONS_CANNOT_EMPTY");
  if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) throw new DomainError("BAD_REQUEST", "Options must differ", "OPTIONS_MUST_DIFFER");
  if (input.closesAt && input.closesAt <= now && !imported) throw new DomainError("BAD_REQUEST", "The deadline must be in the future", "DEADLINE_MUST_FUTURE");
  return { question, options };
}

/** A poll that has closed by the time its post is published could never be voted in. */
export function assertPollOpenAt(closesAt: Date | null | undefined, publishedAt: Date) {
  if (closesAt && closesAt <= publishedAt) throw new DomainError("BAD_REQUEST", "The poll must close after the post is published", "POLL_CLOSES_BEFORE_PUBLISH");
}

/** Checks a poll for a new post (call before its transaction). */
export const checkNewPoll = (input: PollInput) => checkPoll(input);

/**
 * Adds a post's poll (in the post's transaction). An imported poll may have closed already: its creator was told
 * on the old platform, so it is marked as told here.
 */
export async function insertPoll(tx: Tx, postId: string, input: PollInput, opts: { imported?: boolean } = {}) {
  const now = new Date();
  const { question, options } = checkPoll(input, now, opts.imported);
  const closesAt = input.closesAt ?? null;
  const closedNotifiedAt = opts.imported && closesAt && closesAt <= now ? now : null;
  await tx.insert(polls).values({ postId, question, closesAt, closedNotifiedAt, membersSeeResults: input.membersSeeResults ?? true });
  await tx.insert(pollOptions).values(options.map((label, position) => ({ postId, label, position })));
}

type PostRef = { id: string; authorId: string; spaceId: string };

/** The polls of these posts as the viewer sees them (`moderated`: spaces where the viewer moderates). */
export async function pollsOf(ctx: Ctx, rows: PostRef[], moderated: Set<string>) {
  const out = new Map<string, Awaited<ReturnType<typeof presentPoll>>>();
  const ids = rows.map((r) => r.id);
  if (ids.length === 0) return out;
  const found = await ctx.db.select().from(polls).where(inArray(polls.postId, ids));
  if (found.length === 0) return out;
  const withPoll = found.map((p) => p.postId);
  const [options, tallies, mine] = await Promise.all([
    ctx.db.select().from(pollOptions).where(inArray(pollOptions.postId, withPoll)).orderBy(asc(pollOptions.position)),
    ctx.db.select({ optionId: pollVotes.optionId, n: count() }).from(pollVotes).where(inArray(pollVotes.postId, withPoll)).groupBy(pollVotes.optionId),
    ctx.db.select().from(pollVotes).where(and(inArray(pollVotes.postId, withPoll), eq(pollVotes.actorId, ctx.viewer.id))),
  ]);
  const byPost = new Map(rows.map((r) => [r.id, r]));
  const votes = new Map(tallies.map((t) => [t.optionId, t.n]));
  for (const poll of found) {
    const post = byPost.get(poll.postId)!;
    const manager = post.authorId === ctx.viewer.id || moderated.has(post.spaceId);
    out.set(
      poll.postId,
      presentPoll(
        poll,
        options.filter((o) => o.postId === poll.postId),
        votes,
        mine.find((v) => v.postId === poll.postId) ?? null,
        manager,
      ),
    );
  }
  return out;
}

function presentPoll(
  poll: typeof polls.$inferSelect,
  options: (typeof pollOptions.$inferSelect)[],
  votes: Map<string, number>,
  mine: typeof pollVotes.$inferSelect | null,
  manager: boolean,
  now = new Date(),
) {
  const canSeeResults = poll.membersSeeResults || manager;
  const total = options.reduce((sum, o) => sum + (votes.get(o.id) ?? 0), 0);
  const undoUntil = mine ? new Date(mine.createdAt.getTime() + UNDO_VOTE_SECONDS * 1000) : null;
  return {
    question: poll.question,
    closesAt: poll.closesAt,
    closed: !!poll.closesAt && poll.closesAt <= now,
    membersSeeResults: poll.membersSeeResults,
    canSeeResults,
    /** The creator and the space's admins and moderators: voters per option, CSV export. */
    canSeeVoters: manager,
    canEdit: manager,
    optionsLocked: total > 0,
    totalVotes: canSeeResults ? total : null,
    options: options.map((o) => ({ id: o.id, label: o.label, votes: canSeeResults ? (votes.get(o.id) ?? 0) : null })),
    myVote: mine ? { optionId: mine.optionId, votedAt: mine.createdAt, undoUntil: undoUntil! > now ? undoUntil : null } : null,
  };
}

export type PollView = ReturnType<typeof presentPoll>;

async function loadPoll(ctx: Ctx, postId: string) {
  const post = await getPostRow(ctx, postId);
  const [poll] = await ctx.db.select().from(polls).where(eq(polls.postId, post.id));
  if (!poll) throw new DomainError("NOT_FOUND", "This post has no poll", "POST_HAS_NO_POLL");
  const moderator = ctx.viewer.kind === "human" && (await moderatesSpace(ctx, post.spaceId));
  return { post, poll, manager: post.authorId === ctx.viewer.id || moderator };
}

export async function getPoll(ctx: Ctx, postId: string) {
  const post = await getPostRow(ctx, postId);
  const moderated = ctx.viewer.kind === "human" && (await moderatesSpace(ctx, post.spaceId)) ? new Set([post.spaceId]) : new Set<string>();
  const poll = (await pollsOf(ctx, [post], moderated)).get(post.id);
  if (!poll) throw new DomainError("NOT_FOUND", "This post has no poll", "POST_HAS_NO_POLL");
  return poll;
}

/**
 * Adds, changes or removes a post's poll (its author, or a person who moderates the space). Once someone voted,
 * the options cannot change and the poll cannot be removed; the question, deadline and results switch can.
 */
export async function setPoll(ctx: Ctx, input: { postId: string; poll: PollInput | null }) {
  const post = await getPostRow(ctx, input.postId);
  assertScope(ctx, "posts.update", post.spaceId);
  const moderator = ctx.viewer.kind === "human" && (await moderatesSpace(ctx, post.spaceId));
  if (post.authorId !== ctx.viewer.id && !moderator) throw new DomainError("FORBIDDEN", "Only the author, admins and moderators can change the poll", "AUTHOR_ADMINS_MODERATORS_CHANGE_POLL");
  const [existing] = await ctx.db.select().from(polls).where(eq(polls.postId, post.id));
  const [voted] = existing ? await ctx.db.select({ n: count() }).from(pollVotes).where(eq(pollVotes.postId, post.id)) : [{ n: 0 }];
  const locked = voted!.n > 0;
  if (!input.poll) {
    if (!existing) return { poll: null };
    if (locked) throw new DomainError("CONFLICT", "People have voted; the poll can no longer be removed", "PEOPLE_HAVE_VOTED_POLL_NO_LONGER");
    await ctx.db.transaction(async (tx) => {
      await tx.delete(polls).where(eq(polls.postId, post.id));
      await audit(ctx, tx, "polls.remove", "post", post.id, { spaceId: post.spaceId });
    });
    return { poll: null };
  }
  const next = input.poll;
  // A deadline left as it was is not refused again.
  const deadlineChanged = !existing || (next.closesAt?.getTime() ?? null) !== (existing.closesAt?.getTime() ?? null);
  if (post.status === "scheduled" && deadlineChanged) assertPollOpenAt(next.closesAt, post.publishedAt!);
  if (!existing) {
    await ctx.db.transaction(async (tx) => {
      await insertPoll(tx, post.id, next);
      await audit(ctx, tx, "polls.create", "post", post.id, { spaceId: post.spaceId });
    });
    return { poll: await getPoll(ctx, post.id) };
  }
  // A deadline that already passed may stay as it is (editing the question of a closed poll).
  const { question, options } = checkPoll({ ...next, closesAt: deadlineChanged ? next.closesAt : null });
  const current = await ctx.db.select().from(pollOptions).where(eq(pollOptions.postId, post.id)).orderBy(asc(pollOptions.position));
  const optionsChanged = current.length !== options.length || current.some((o, i) => o.label !== options[i]);
  if (optionsChanged && locked) throw new DomainError("CONFLICT", "People have voted; the options are locked", "PEOPLE_HAVE_VOTED_OPTIONS_LOCKED");
  await ctx.db.transaction(async (tx) => {
    await tx
      .update(polls)
      .set({
        question,
        closesAt: next.closesAt ?? null,
        membersSeeResults: next.membersSeeResults ?? existing.membersSeeResults,
        // A new deadline is a new closing to tell the creator about.
        ...(deadlineChanged ? { closedNotifiedAt: null } : {}),
      })
      .where(eq(polls.postId, post.id));
    if (optionsChanged) {
      await tx.delete(pollOptions).where(eq(pollOptions.postId, post.id));
      await tx.insert(pollOptions).values(options.map((label, position) => ({ postId: post.id, label, position })));
    }
    await audit(ctx, tx, "polls.update", "post", post.id, { spaceId: post.spaceId, optionsChanged, deadlineChanged });
  });
  return { poll: await getPoll(ctx, post.id) };
}

/** One vote per person, final after the undo window. People who can write in the space vote; agents do not. */
export async function votePoll(ctx: Ctx, input: { postId: string; optionId: string }) {
  const { post, poll } = await loadPoll(ctx, input.postId);
  assertScope(ctx, "polls.vote", post.spaceId);
  if (ctx.viewer.kind !== "human") throw new DomainError("FORBIDDEN", "Polls ask people; agents do not vote", "POLLS_ASK_PEOPLE_AGENTS_DO_NOT");
  if (post.status !== "published") throw new DomainError("BAD_REQUEST", "This post is not published", "POST_NOT_PUBLISHED");
  if (poll.closesAt && poll.closesAt <= new Date()) throw new DomainError("BAD_REQUEST", "This poll has closed", "POLL_HAS_CLOSED");
  const { canWrite } = await loadSpaceAccess(ctx, post.spaceId);
  if (!canWrite) throw new DomainError("FORBIDDEN", "Join the space to vote", "JOIN_SPACE_VOTE");
  const [option] = await ctx.db.select().from(pollOptions).where(and(eq(pollOptions.id, input.optionId), eq(pollOptions.postId, post.id)));
  if (!option) throw new DomainError("NOT_FOUND", "Option not found", "OPTION_NOT_FOUND");
  await ctx.db.transaction(async (tx) => {
    const added = await tx.insert(pollVotes).values({ postId: post.id, optionId: option.id, actorId: ctx.viewer.id }).onConflictDoNothing().returning();
    if (added.length === 0) throw new DomainError("CONFLICT", "You already voted", "ALREADY_VOTED");
    await audit(ctx, tx, "polls.vote", "post", post.id, { spaceId: post.spaceId, optionId: option.id });
  });
  return getPoll(ctx, post.id);
}

/** Takes a vote back, only within `UNDO_VOTE_SECONDS` of casting it. */
export async function undoVote(ctx: Ctx, postId: string, now = new Date()) {
  const { post, poll } = await loadPoll(ctx, postId);
  assertScope(ctx, "polls.vote", post.spaceId);
  const [mine] = await ctx.db.select().from(pollVotes).where(and(eq(pollVotes.postId, post.id), eq(pollVotes.actorId, ctx.viewer.id)));
  if (!mine) throw new DomainError("NOT_FOUND", "You have not voted", "HAVE_NOT_VOTED");
  if (now.getTime() - mine.createdAt.getTime() > UNDO_VOTE_SECONDS * 1000) {
    throw new DomainError("CONFLICT", `A vote can be taken back within ${UNDO_VOTE_SECONDS} seconds only`, "VOTE_UNDO_WINDOW", { seconds: UNDO_VOTE_SECONDS });
  }
  if (poll.closesAt && poll.closesAt <= now) throw new DomainError("BAD_REQUEST", "This poll has closed", "POLL_HAS_CLOSED");
  await ctx.db.transaction(async (tx) => {
    await tx.delete(pollVotes).where(and(eq(pollVotes.postId, post.id), eq(pollVotes.actorId, ctx.viewer.id)));
    await audit(ctx, tx, "polls.undoVote", "post", post.id, { spaceId: post.spaceId, optionId: mine.optionId });
  });
  return getPoll(ctx, post.id);
}

/** Who voted for each option: the poll's creator and people who moderate its space. */
export async function pollVoters(ctx: Ctx, postId: string) {
  const { post, manager } = await loadPoll(ctx, postId);
  assertScope(ctx, "polls.voters", post.spaceId);
  if (!manager) throw new DomainError("FORBIDDEN", "Only the poll's creator, admins and moderators see who voted", "POLLS_CREATOR_ADMINS_MODERATORS_SEE_WHO");
  const options = await ctx.db.select().from(pollOptions).where(eq(pollOptions.postId, post.id)).orderBy(asc(pollOptions.position));
  const votes = await ctx.db.select().from(pollVotes).where(eq(pollVotes.postId, post.id)).orderBy(asc(pollVotes.createdAt));
  const people = await loadActorSummaries(ctx, votes.map((v) => v.actorId));
  return {
    options: options.map((o) => ({
      id: o.id,
      label: o.label,
      voters: votes.filter((v) => v.optionId === o.id).map((v) => ({ actor: people.get(v.actorId)!, votedAt: v.createdAt })),
    })),
  };
}

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? "" : v instanceof Date ? v.toISOString() : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** The votes as CSV in the viewer's language (UTF-8 with a BOM so spreadsheets read non-ASCII text): same people as `pollVoters`. */
export async function exportPollCsv(ctx: Ctx, postId: string) {
  const { options } = await pollVoters(ctx, postId);
  const [poll] = await ctx.db.select({ question: polls.question }).from(polls).where(eq(polls.postId, postId));
  const language = await viewerLanguage(ctx);
  const t = (descriptor: Parameters<typeof translate>[1], values?: Record<string, unknown>) => translate(language, descriptor, values);
  const rows = [
    [
      t(/* i18n */ { id: "Option", comment: "Poll export column" }),
      t(/* i18n */ { id: "Name", comment: "Progress export column" }),
      t(/* i18n */ { id: "Username", comment: "Progress export column" }),
      t(/* i18n */ { id: "Voted at", comment: "Poll export column" }),
    ],
  ];
  for (const o of options) for (const v of o.voters) rows.push([o.label, v.actor.displayName, v.actor.handle, v.votedAt.toISOString()]);
  const csv = "﻿" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
  const name = (poll?.question ?? t(/* i18n */ { id: "Poll", comment: "Name of a poll export without a question" })).replace(/[\\/:*?"<>|]/g, "").slice(0, 40);
  return { filename: t(/* i18n */ { id: "{name}-poll-results.csv", comment: "File name of a poll export" }, { name }), csv };
}

/** The community's built-in guide agent, which signs system messages that have no other sender. */
async function guideAgent(db: Conn, communityId: string) {
  const [guide] = await db
    .select({ id: actors.id })
    .from(agents)
    .innerJoin(actors, eq(actors.id, agents.actorId))
    .where(and(eq(actors.communityId, communityId), eq(agents.isBuiltin, true), eq(actors.status, "active")))
    .orderBy(asc(actors.createdAt))
    .limit(1);
  return guide?.id ?? null;
}

/**
 * Run by the worker: tells the creators of polls whose deadline passed that they closed (once per deadline). A poll on
 * a post still waiting (held for review, or published late) is told about once the post is out, so nobody's poll
 * closes without their knowing.
 */
export async function notifyClosedPolls(db: Db, now = new Date()) {
  const due = await db
    .select({ poll: polls, post: posts, communityId: actors.communityId })
    .from(polls)
    .innerJoin(posts, eq(posts.id, polls.postId))
    .innerJoin(actors, eq(actors.id, posts.authorId))
    .where(and(lte(polls.closesAt, now), isNull(polls.closedNotifiedAt), eq(posts.status, "published"), isNull(posts.deletedAt)))
    .limit(100);
  let sent = 0;
  for (const { poll, post, communityId } of due) {
    await db.transaction(async (tx) => {
      const [claimed] = await tx
        .update(polls)
        .set({ closedNotifiedAt: now })
        .where(and(eq(polls.postId, poll.postId), isNull(polls.closedNotifiedAt)))
        .returning({ postId: polls.postId });
      if (!claimed) return;
      const [total] = await tx.select({ n: count() }).from(pollVotes).where(eq(pollVotes.postId, poll.postId));
      // Notifications need a sender other than the recipient: the guide agent tells the creator.
      const sender = await guideAgent(tx, communityId);
      if (!sender || sender === post.authorId) return;
      await notify(tx, {
        recipientIds: [post.authorId],
        actorId: sender,
        type: "poll.closed",
        subjectType: "post",
        subjectId: post.id,
        data: { question: poll.question, votes: total!.n },
      });
      sent++;
    });
  }
  return sent;
}
