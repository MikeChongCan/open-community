import { and, desc, eq, inArray, lt } from "drizzle-orm";
import { schema } from "@terminus/db";
import { DomainError, type Ctx } from "./context";
import { assertScope, isStaff } from "./permissions";
import { loadActorSummaries } from "./actors";
import { audit, notify } from "./audit";
import { actOnReport, type ModerationAction } from "./moderation";
import { messageForReport } from "./chat";
import { getPostRow } from "./posts";
import { namingHiddenAuthor } from "./post-privacy";

const { actors, comments, reports } = schema;
type ReportRow = typeof reports.$inferSelect;
type Subject = ReportRow["subjectType"];
type Reason = ReportRow["reason"];

/** Who wrote (or is) the reported thing, and a copy of it as the reporter saw it. */
async function resolveSubject(ctx: Ctx, type: Subject, id: string): Promise<{ authorId: string; snapshot: Record<string, unknown> }> {
  switch (type) {
    case "message":
      return messageForReport(ctx, id);
    case "post": {
      const post = await getPostRow(ctx, id, { includeBlocked: true });
      return { authorId: post.authorId, snapshot: { title: post.title, excerpt: post.bodyText.slice(0, 2000), spaceId: post.spaceId } };
    }
    case "comment": {
      const [comment] = await ctx.db.select().from(comments).where(eq(comments.id, id));
      if (!comment || comment.deletedAt) throw new DomainError("NOT_FOUND", "Comment not found", "COMMENT_NOT_FOUND");
      const post = await getPostRow(ctx, comment.postId, { includeBlocked: true });
      return { authorId: comment.authorId, snapshot: { excerpt: comment.bodyText.slice(0, 2000), postId: post.id, spaceId: post.spaceId } };
    }
    case "member": {
      const [actor] = await ctx.db
        .select()
        .from(actors)
        .where(and(eq(actors.id, id), eq(actors.communityId, ctx.viewer.communityId)));
      if (!actor) throw new DomainError("NOT_FOUND", "Member not found", "MEMBER_NOT_FOUND");
      return { authorId: actor.id, snapshot: { handle: actor.handle, displayName: actor.displayName, headline: actor.headline } };
    }
  }
}

export async function hydrateReports(ctx: Ctx, rows: ReportRow[], forStaff: boolean) {
  // Reporting a post whose author is hidden must not answer who wrote it.
  const secret = await namingHiddenAuthor(ctx, rows.map((r) => ({ id: r.id, actorId: r.subjectActorId, subjectType: r.subjectType, subjectId: r.subjectId })));
  const people = await loadActorSummaries(ctx, rows.flatMap((r) => [r.reporterId, r.subjectActorId, r.reviewedById]));
  return rows.map((r) => ({
    id: r.id,
    subjectType: r.subjectType,
    subjectId: r.subjectId,
    reason: r.reason,
    note: r.note,
    status: r.status,
    reporter: people.get(r.reporterId)!,
    subjectActor: r.subjectActorId && !secret.has(r.id) ? (people.get(r.subjectActorId) ?? null) : null,
    // The copy of what was reported is for the people who review it.
    snapshot: forStaff ? r.snapshot : {},
    reviewedBy: r.reviewedById ? (people.get(r.reviewedById) ?? null) : null,
    reviewedAt: r.reviewedAt,
    reviewNote: forStaff ? r.reviewNote : null,
    /** Approval cards: what the reporting agent recommends, and how risky it thinks this is. */
    suggestedAction: r.suggestedAction,
    risk: r.risk,
    actionTaken: forStaff ? r.actionTaken : null,
    createdAt: r.createdAt,
  }));
}

/**
 * Report a message (DM or chat), post, comment or member to the admins and moderators. The reporter must be
 * able to see it. Reporting the same thing again while the first report is open returns that report.
 */
export async function createReport(ctx: Ctx, input: { subjectType: Subject; subjectId: string; reason: Reason; note?: string | null }) {
  assertScope(ctx, "reports.create");
  const { authorId, snapshot } = await resolveSubject(ctx, input.subjectType, input.subjectId);
  if (authorId === ctx.viewer.id) throw new DomainError("BAD_REQUEST", "You cannot report yourself", "CANNOT_REPORT_YOURSELF");
  const mine = and(eq(reports.reporterId, ctx.viewer.id), eq(reports.subjectType, input.subjectType), eq(reports.subjectId, input.subjectId), eq(reports.status, "open"));
  const [open] = await ctx.db.select().from(reports).where(mine);
  if (open) return (await hydrateReports(ctx, [open], false))[0]!;
  const row = await ctx.db.transaction(async (tx) => {
    const [created] = await tx
      .insert(reports)
      .values({
        communityId: ctx.viewer.communityId,
        subjectType: input.subjectType,
        subjectId: input.subjectId,
        reason: input.reason,
        note: input.note?.trim() || null,
        reporterId: ctx.viewer.id,
        subjectActorId: authorId,
        snapshot,
      })
      .onConflictDoNothing()
      .returning();
    if (!created) return null;
    const staff = await tx
      .select({ id: actors.id })
      .from(actors)
      .where(and(eq(actors.communityId, ctx.viewer.communityId), inArray(actors.role, ["admin", "moderator"]), eq(actors.status, "active"), eq(actors.kind, "human")));
    await audit(ctx, tx, "reports.create", "report", created.id, { subjectType: input.subjectType, subjectId: input.subjectId, reason: input.reason });
    await notify(tx, {
      recipientIds: staff.map((s) => s.id).filter((id) => id !== authorId),
      actorId: ctx.viewer.id,
      type: "report.created",
      subjectType: "report",
      subjectId: created.id,
      data: { reportSubject: input.subjectType, reason: input.reason },
    });
    return created;
  });
  const [report] = await hydrateReports(ctx, [row ?? (await ctx.db.select().from(reports).where(mine))[0]!], false);
  return report!;
}

/** Admins and moderators (people), or agents whose key names the action explicitly. */
function assertReviewer(ctx: Ctx, action: string, decide = false) {
  assertScope(ctx, action);
  if (ctx.viewer.kind === "agent") {
    if (decide) throw new DomainError("FORBIDDEN", "Agents can read reports; a person decides", "AGENTS_READ_REPORTS_PERSON_DECIDES");
    const explicit = ctx.viewer.scopes?.actions.some((a) => a === action || a === "reports.*");
    if (!explicit) throw new DomainError("FORBIDDEN", `Agents need an API key with the "${action}" scope`, "AGENT_KEY_NEEDS_SCOPE", { action });
    return;
  }
  if (!isStaff(ctx)) throw new DomainError("FORBIDDEN", "Only admins and moderators can review reports", "ADMINS_MODERATORS_REVIEW_REPORTS");
}

/** The report queue, newest first. */
export async function listReports(ctx: Ctx, input: { status: "open" | "resolved" | "dismissed"; subjectType?: Subject; cursor?: string; limit: number }) {
  assertReviewer(ctx, "reports.read");
  const rows = await ctx.db
    .select()
    .from(reports)
    .where(
      and(
        eq(reports.communityId, ctx.viewer.communityId),
        eq(reports.status, input.status),
        input.subjectType ? eq(reports.subjectType, input.subjectType) : undefined,
        input.cursor ? lt(reports.id, input.cursor) : undefined,
      ),
    )
    .orderBy(desc(reports.id))
    .limit(input.limit + 1);
  const page = rows.slice(0, input.limit);
  return { items: await hydrateReports(ctx, page, true), nextCursor: rows.length > input.limit ? page.at(-1)!.id : null };
}

/**
 * Close a report (people only): dismiss keeps the content; resolve can act on it at the same time (hide the
 * content, warn, flag or ban its author). Recorded in the moderation log, where it can be undone.
 */
export async function reviewReport(
  ctx: Ctx,
  input: { reportId: string; decision: "resolve" | "dismiss"; note?: string | null; action?: ModerationAction | null; deleteRecentContent?: boolean },
) {
  assertReviewer(ctx, "reports.review", true);
  const [report] = await ctx.db.select().from(reports).where(and(eq(reports.id, input.reportId), eq(reports.communityId, ctx.viewer.communityId)));
  if (!report) throw new DomainError("NOT_FOUND", "Report not found", "REPORT_NOT_FOUND");
  if (report.status !== "open") throw new DomainError("CONFLICT", "This report was already reviewed", "REPORT_WAS_ALREADY_REVIEWED");
  await actOnReport(ctx, report, input);
  const [row] = await ctx.db.select().from(reports).where(eq(reports.id, report.id));
  return (await hydrateReports(ctx, [row!], true))[0]!;
}
