import { and, desc, eq, inArray, isNull, lt } from "drizzle-orm";
import { schema } from "@terminus/db";
import { DomainError, type Ctx } from "./context";
import { audit, notify } from "./audit";
import { loadActorSummaries } from "./actors";
import { DEFAULT_REAPPLY_DAYS } from "./join";
import { assertScope, findSpace, isStaff } from "./permissions";

const { actors, spaceJoinRequests, spaceMembers, spaces } = schema;

/**
 * Asking to join a private space, the space-level twin of the community join request:
 * - community admins and moderators, and the space's own admins and moderators, are told and decide;
 * - only humans decide (agents can read the queue with a scoped key but cannot approve);
 * - after a rejection the member may ask again after `reapplyAfter` (default 30 days; null = never);
 * - open spaces are joined directly, and secret spaces stay invisible, so neither takes requests;
 * - a private space can turn requests off (`acceptsJoinRequests`): then only admins, access groups
 *   and invite links add people, and the lock screen says to contact an admin.
 */

type Request = typeof spaceJoinRequests.$inferSelect;

export const publicSpaceJoinRequest = (r: Request) => ({
  id: r.id,
  spaceId: r.spaceId,
  status: r.status,
  message: r.message,
  reviewNote: r.reviewNote,
  reviewedAt: r.reviewedAt,
  reapplyAfter: r.reapplyAfter,
  createdAt: r.createdAt,
});

async function loadSpace(ctx: Ctx, spaceId: string) {
  const space = await findSpace(ctx, spaceId);
  if (!space) throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
  return space;
}

export async function latestSpaceJoinRequest(ctx: Ctx, spaceId: string) {
  const [request] = await ctx.db
    .select()
    .from(spaceJoinRequests)
    .where(and(eq(spaceJoinRequests.spaceId, spaceId), eq(spaceJoinRequests.actorId, ctx.viewer.id)))
    .orderBy(desc(spaceJoinRequests.createdAt))
    .limit(1);
  return request ?? null;
}

async function isSpaceMember(ctx: Ctx, spaceId: string) {
  const [row] = await ctx.db
    .select({ role: spaceMembers.role })
    .from(spaceMembers)
    .where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.actorId, ctx.viewer.id)));
  return !!row;
}

/** Spaces whose requests the viewer may decide: all of them for community staff, else the ones they moderate. */
async function reviewableSpaceIds(ctx: Ctx): Promise<string[] | "all"> {
  if (isStaff(ctx)) return "all";
  const rows = await ctx.db
    .select({ spaceId: spaceMembers.spaceId })
    .from(spaceMembers)
    .innerJoin(spaces, eq(spaces.id, spaceMembers.spaceId))
    .where(and(eq(spaceMembers.actorId, ctx.viewer.id), inArray(spaceMembers.role, ["admin", "moderator"]), eq(spaces.communityId, ctx.viewer.communityId)));
  return rows.map((r) => r.spaceId);
}

async function reviewerIds(ctx: Ctx, spaceId: string) {
  const [staff, spaceStaff] = await Promise.all([
    ctx.db
      .select({ id: actors.id })
      .from(actors)
      .where(and(eq(actors.communityId, ctx.viewer.communityId), inArray(actors.role, ["admin", "moderator"]), eq(actors.status, "active"), eq(actors.kind, "human"))),
    ctx.db
      .select({ id: actors.id })
      .from(spaceMembers)
      .innerJoin(actors, eq(actors.id, spaceMembers.actorId))
      .where(and(eq(spaceMembers.spaceId, spaceId), inArray(spaceMembers.role, ["admin", "moderator"]), eq(actors.status, "active"), eq(actors.kind, "human"))),
  ]);
  return [...staff, ...spaceStaff].map((a) => a.id);
}

/** My latest request for a space (to show "Requested" or when I may ask again). */
export async function mySpaceJoinRequest(ctx: Ctx, spaceId: string) {
  assertScope(ctx, "spaces.read", spaceId);
  const space = await loadSpace(ctx, spaceId);
  if (space.visibility === "secret" && !(await isSpaceMember(ctx, spaceId)) && !isStaff(ctx)) throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
  const request = await latestSpaceJoinRequest(ctx, spaceId);
  return { request: request ? publicSpaceJoinRequest(request) : null };
}

export async function requestSpaceJoin(ctx: Ctx, input: { spaceId: string; message?: string }) {
  assertScope(ctx, "spaces.join", input.spaceId);
  const space = await loadSpace(ctx, input.spaceId);
  const member = await isSpaceMember(ctx, space.id);
  if (space.visibility === "secret" && !member) throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
  if (member) throw new DomainError("CONFLICT", "You are already a member of this space", "ALREADY_MEMBER_SPACE");
  if (space.visibility === "open") throw new DomainError("BAD_REQUEST", "This space is open; join it directly", "SPACE_OPEN_JOIN_DIRECTLY");
  if (!space.acceptsJoinRequests) throw new DomainError("FORBIDDEN", "This space does not take requests; contact an admin", "SPACE_DOES_NOT_TAKE_REQUESTS_CONTACT");
  const previous = await latestSpaceJoinRequest(ctx, space.id);
  if (previous?.status === "pending") throw new DomainError("CONFLICT", "Your request is waiting for review", "REQUEST_WAITING_REVIEW");
  if (previous?.status === "rejected") {
    if (!previous.reapplyAfter) throw new DomainError("FORBIDDEN", "This space does not accept a new request from you", "SPACE_DOES_NOT_ACCEPT_NEW_REQUEST");
    if (previous.reapplyAfter > new Date()) throw new DomainError("FORBIDDEN", `You can ask again after ${previous.reapplyAfter.toISOString()}`, "REQUEST_AGAIN_AFTER", {
      date: previous.reapplyAfter.toISOString(),
    });
  }
  const request = await ctx.db.transaction(async (tx) => {
    const [request] = await tx
      .insert(spaceJoinRequests)
      .values({ spaceId: space.id, actorId: ctx.viewer.id, message: input.message?.trim() || null })
      .returning();
    await notify(tx, {
      recipientIds: await reviewerIds(ctx, space.id),
      actorId: ctx.viewer.id,
      type: "space.join_requested",
      subjectType: "space_join_request",
      subjectId: request!.id,
      data: { spaceId: space.id, spaceName: space.name },
    });
    await audit(ctx, tx, "spaces.requestJoin", "space", space.id, { requestId: request!.id });
    return request!;
  });
  return publicSpaceJoinRequest(request);
}

/** Take back my pending request. */
export async function withdrawSpaceJoinRequest(ctx: Ctx, spaceId: string) {
  assertScope(ctx, "spaces.join", spaceId);
  const space = await loadSpace(ctx, spaceId);
  if (space.visibility === "secret" && !(await isSpaceMember(ctx, spaceId)) && !isStaff(ctx)) throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
  const request = await latestSpaceJoinRequest(ctx, spaceId);
  if (request?.status !== "pending") throw new DomainError("CONFLICT", "You have no pending request for this space", "HAVE_NO_PENDING_REQUEST_SPACE");
  await ctx.db.transaction(async (tx) => {
    await tx.delete(spaceJoinRequests).where(and(eq(spaceJoinRequests.id, request.id), eq(spaceJoinRequests.status, "pending")));
    await audit(ctx, tx, "spaces.withdrawJoin", "space", spaceId, { requestId: request.id });
  });
  return { ok: true as const };
}

/** Requests for the spaces the viewer can decide on, newest first. */
export async function listSpaceJoinRequests(
  ctx: Ctx,
  input: { status: "pending" | "approved" | "rejected"; spaceId?: string; limit: number; cursor?: string },
) {
  assertScope(ctx, "spaces.review", input.spaceId);
  const allowed = await reviewableSpaceIds(ctx);
  if (allowed !== "all" && allowed.length === 0) throw new DomainError("FORBIDDEN", "Only space and community moderators can review requests", "SPACE_COMMUNITY_MODERATORS_REVIEW_REQUESTS");
  if (input.spaceId && allowed !== "all" && !allowed.includes(input.spaceId)) throw new DomainError("FORBIDDEN", "You cannot review requests for this space", "CANNOT_REVIEW_REQUESTS_SPACE");
  const spaceFilter = input.spaceId ? [input.spaceId] : allowed === "all" ? null : allowed;
  const rows = await ctx.db
    .select({ request: spaceJoinRequests, space: { id: spaces.id, name: spaces.name, emoji: spaces.emoji, visibility: spaces.visibility } })
    .from(spaceJoinRequests)
    .innerJoin(spaces, eq(spaces.id, spaceJoinRequests.spaceId))
    .where(
      and(
        eq(spaces.communityId, ctx.viewer.communityId),
        isNull(spaces.deletedAt),
        eq(spaceJoinRequests.status, input.status),
        spaceFilter ? inArray(spaceJoinRequests.spaceId, spaceFilter) : undefined,
        input.cursor ? lt(spaceJoinRequests.id, input.cursor) : undefined,
      ),
    )
    .orderBy(desc(spaceJoinRequests.id))
    .limit(input.limit + 1);
  const page = rows.slice(0, input.limit);
  const people = await loadActorSummaries(ctx, page.flatMap((r) => [r.request.actorId, r.request.reviewedById]));
  return {
    items: page.map(({ request, space }) => ({
      ...publicSpaceJoinRequest(request),
      space,
      requester: people.get(request.actorId)!,
      reviewedBy: request.reviewedById ? (people.get(request.reviewedById) ?? null) : null,
    })),
    nextCursor: rows.length > input.limit ? page.at(-1)!.request.id : null,
  };
}

export async function reviewSpaceJoinRequest(
  ctx: Ctx,
  input: { requestId: string; decision: "approve" | "reject"; note?: string; reapplyAfterDays?: number | null },
) {
  const [request] = await ctx.db
    .select({ request: spaceJoinRequests, space: spaces })
    .from(spaceJoinRequests)
    .innerJoin(spaces, eq(spaces.id, spaceJoinRequests.spaceId))
    .where(and(eq(spaceJoinRequests.id, input.requestId), eq(spaces.communityId, ctx.viewer.communityId)));
  if (!request) throw new DomainError("NOT_FOUND", "Request not found", "REQUEST_NOT_FOUND");
  const { space } = request;
  assertScope(ctx, "spaces.review", space.id);
  if (ctx.viewer.kind !== "human") throw new DomainError("FORBIDDEN", "Only people decide on join requests", "PEOPLE_DECIDE_JOIN_REQUESTS");
  const allowed = await reviewableSpaceIds(ctx);
  if (allowed !== "all" && !allowed.includes(space.id)) throw new DomainError("FORBIDDEN", "You cannot review requests for this space", "CANNOT_REVIEW_REQUESTS_SPACE");
  if (request.request.status !== "pending") throw new DomainError("CONFLICT", "This request was already reviewed", "REQUEST_WAS_ALREADY_REVIEWED");
  const days = input.reapplyAfterDays === undefined ? DEFAULT_REAPPLY_DAYS : input.reapplyAfterDays;
  const reapplyAfter = input.decision === "reject" && days !== null ? new Date(Date.now() + days * 86_400_000) : null;
  const requesterId = request.request.actorId;
  await ctx.db.transaction(async (tx) => {
    const [updated] = await tx
      .update(spaceJoinRequests)
      .set({
        status: input.decision === "approve" ? "approved" : "rejected",
        reviewedById: ctx.viewer.id,
        reviewNote: input.note ?? null,
        reviewedAt: new Date(),
        reapplyAfter,
      })
      .where(and(eq(spaceJoinRequests.id, input.requestId), eq(spaceJoinRequests.status, "pending")))
      .returning();
    if (!updated) throw new DomainError("CONFLICT", "This request was already reviewed", "REQUEST_WAS_ALREADY_REVIEWED");
    let gained: string[] = [];
    if (input.decision === "approve") {
      const rows = await tx.insert(spaceMembers).values({ spaceId: space.id, actorId: requesterId, source: "manual" }).onConflictDoNothing().returning();
      gained = rows.length ? [space.id] : [];
    }
    await notify(tx, {
      recipientIds: [requesterId],
      actorId: ctx.viewer.id,
      type: input.decision === "approve" ? "space.join_approved" : "space.join_rejected",
      subjectType: "space",
      subjectId: space.id,
      data: { spaceName: space.name, note: input.note ?? null },
    });
    await audit(ctx, tx, `spaces.${input.decision}Join`, "space", space.id, {
      requestId: input.requestId,
      requesterId,
      ...(gained.length ? { access: [{ actorId: requesterId, gained, lost: [] }] } : {}),
    });
  });
  return { ok: true as const };
}
