import { and, eq, inArray, isNull } from "drizzle-orm";
import { schema } from "@terminus/db";
import { DomainError, type Ctx } from "./context";

const { actors, courseEnrollments, memberPoints, spaces, spaceMembers } = schema;

export const isStaff = (ctx: { viewer: Pick<Ctx["viewer"], "role"> }) => ctx.viewer.role === "admin" || ctx.viewer.role === "moderator";

/** API-key scopes narrow what an agent may do; session-authenticated humans are unrestricted here. */
export function assertScope(ctx: Ctx, action: string, spaceId?: string) {
  if (spaceId) assertAgentSpaceAction(ctx, action, spaceId);
  const scopes = ctx.viewer.scopes;
  if (!scopes) return;
  const [ns] = action.split(".");
  const allowed = scopes.actions.some((a) => a === "*" || a === action || a === `${ns}.*`);
  if (!allowed) throw new DomainError("FORBIDDEN", `API key lacks scope "${action}"`, "API_KEY_LACKS_SCOPE", { action });
  if (spaceId && scopes.spaceIds && !scopes.spaceIds.includes(spaceId)) {
    throw new DomainError("FORBIDDEN", "API key is not allowed in this space", "API_KEY_NOT_ALLOWED_SPACE");
  }
}

export type AgentSpaceAction = schema.AgentSpaceAction;

/** The column of the agent matrix an action falls in (null: the matrix does not govern it). */
export function agentSpaceActionOf(action: string): AgentSpaceAction | null {
  if (action === "posts.suggest" || action === "posts.moderate" || action.startsWith("moderation.")) return "moderate";
  if (action.endsWith(".read") || action.endsWith(".follow") || action.endsWith(".unfollow")) return "read";
  if (action.startsWith("comments.") || action.startsWith("reactions.")) return "comment";
  if (action.startsWith("chat.")) return "chat";
  if (action.startsWith("posts.") || action.startsWith("events.") || action.startsWith("polls.")) return "post";
  return null;
}

/** Whether the agent's matrix lets it do this kind of thing in the space (true for people and agents without one). */
export function agentMayInSpace(ctx: Ctx, column: AgentSpaceAction, spaceId: string) {
  const matrix = ctx.viewer.kind === "agent" ? ctx.viewer.agent?.spacePermissions : null;
  if (!matrix) return true;
  return (matrix.spaces[spaceId] ?? matrix.default).includes(column);
}

/** The admins' space × action matrix for agents: narrows what its keys allow, never widens it. */
function assertAgentSpaceAction(ctx: Ctx, action: string, spaceId: string) {
  const column = agentSpaceActionOf(action);
  if (!column || agentMayInSpace(ctx, column, spaceId)) return;
  // A space it may not read answers like a space it cannot see.
  if (column === "read" || !agentMayInSpace(ctx, "read", spaceId)) throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
  throw new DomainError("FORBIDDEN", "This agent is not allowed to do this in this space", "AGENT_NOT_ALLOWED_DO_SPACE");
}

/**
 * Admin-only operations: human admins, or agents whose API key names the action (or its namespace)
 * explicitly. A catch-all "*" key is not enough for an agent here.
 */
export function assertAdmin(ctx: Ctx, action: string) {
  assertScope(ctx, action);
  if (ctx.viewer.kind === "agent") {
    const [ns] = action.split(".");
    const explicit = ctx.viewer.scopes?.actions.some((a) => a === action || a === `${ns}.*`);
    if (!explicit) throw new DomainError("FORBIDDEN", `Agents need an API key with the "${action}" scope`, "AGENT_KEY_NEEDS_SCOPE", { action });
    return;
  }
  if (ctx.viewer.role !== "admin") throw new DomainError("FORBIDDEN", "Only admins can do this", "ADMINS_ONLY");
}

/**
 * What it takes to see or take part in something, composable with `any` / `all`.
 * Space membership, days since joining the community, gamification level and course ownership are evaluated
 * today. Paid tiers are reserved; until they land `tier` evaluates to false, so anything gated on it stays closed.
 */
export type AccessCondition =
  | { kind: "space_member"; spaceId: string }
  | { kind: "tier"; tierId: string }
  | { kind: "level"; min: number }
  | { kind: "days_since_join"; min: number }
  /** Enrolled in or granted the course (a course's id is its space's id); see `courseGranted`. */
  | { kind: "course_owner"; courseId: string }
  | { kind: "any"; of: AccessCondition[] }
  | { kind: "all"; of: AccessCondition[] };

export type AccessPurpose = "read" | "write";

export async function spaceMembership(ctx: Ctx, spaceId: string) {
  const [row] = await ctx.db
    .select({ role: spaceMembers.role, source: spaceMembers.source })
    .from(spaceMembers)
    .where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.actorId, ctx.viewer.id)));
  return row ?? null;
}

export async function meetsAccessCondition(ctx: Ctx, condition: AccessCondition, purpose: AccessPurpose = "read"): Promise<boolean> {
  switch (condition.kind) {
    case "space_member": {
      const membership = await spaceMembership(ctx, condition.spaceId);
      if (!membership) return false;
      // Agents never gain write access through access groups: their API-key scopes and manual memberships govern writing.
      return purpose === "read" || ctx.viewer.kind !== "agent" || membership.source !== "access_group";
    }
    case "days_since_join": {
      const [me] = await ctx.db.select({ joinedAt: actors.joinedAt }).from(actors).where(eq(actors.id, ctx.viewer.id));
      return !!me && Date.now() - me.joinedAt.getTime() >= condition.min * 86_400_000;
    }
    case "level":
      return condition.min <= 1 || ((await viewerLevel(ctx)) ?? 0) >= condition.min;
    case "course_owner":
      return courseGranted(ctx, condition.courseId);
    case "any":
      for (const c of condition.of) if (await meetsAccessCondition(ctx, c, purpose)) return true;
      return false;
    case "all":
      for (const c of condition.of) if (!(await meetsAccessCondition(ctx, c, purpose))) return false;
      return condition.of.length > 0;
    default:
      return false;
  }
}

/**
 * The viewer owns a course: they enrolled or were granted it (by an instructor or admin), or an access group
 * covering the course's space gives it to them. An enrollment that came from an access group counts only while
 * the group still gives them the space, so leaving the group takes the course away.
 */
export async function courseGranted(ctx: Ctx, courseId: string) {
  const [enrollment] = await ctx.db
    .select({ source: courseEnrollments.source })
    .from(courseEnrollments)
    .where(and(eq(courseEnrollments.courseId, courseId), eq(courseEnrollments.actorId, ctx.viewer.id)));
  if (enrollment && enrollment.source !== "access_group") return true;
  return (await spaceMembership(ctx, courseId))?.source === "access_group";
}

/** The viewer's gamification level: 1 until they earn points, null for agents (they never earn any). */
export async function viewerLevel(ctx: Ctx) {
  if (ctx.viewer.kind === "agent") return null;
  const [row] = await ctx.db.select({ level: memberPoints.level }).from(memberPoints).where(eq(memberPoints.actorId, ctx.viewer.id));
  return row?.level ?? 1;
}

/**
 * A `level >= N` gate on something the viewer could otherwise do (post in a space, write in a chat space,
 * start DMs): null when it does not apply, else the level needed and the viewer's own. Admins and moderators
 * are exempt, and so are agents, which never earn points: their API-key scopes govern what they may write.
 */
export async function levelLock(ctx: Ctx, minLevel: number) {
  if (minLevel <= 1 || isStaff(ctx) || ctx.viewer.kind === "agent") return null;
  if (await meetsAccessCondition(ctx, { kind: "level", min: minLevel })) return null;
  return { requiredLevel: minLevel, level: (await viewerLevel(ctx)) ?? 1 };
}

/** A space of the viewer's community that is not in the trash. */
export async function findSpace(ctx: Ctx, spaceId: string) {
  const [space] = await ctx.db
    .select()
    .from(spaces)
    .where(and(eq(spaces.id, spaceId), eq(spaces.communityId, ctx.viewer.communityId), isNull(spaces.deletedAt)));
  return space ?? null;
}

/**
 * What the viewer may do in a space. Reading needs membership, staff, or an open space.
 * Non-members get FORBIDDEN for a private space (it shows a lock screen) and NOT_FOUND for a secret
 * or deleted one, the same answer as for a space that never existed.
 */
export async function loadSpaceAccess(ctx: Ctx, spaceId: string) {
  const space = await findSpace(ctx, spaceId);
  if (!space) throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
  // An agent whose matrix does not let it read a space gets the answer a stranger to a secret space gets.
  if (!agentMayInSpace(ctx, "read", spaceId)) throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
  const member: AccessCondition = { kind: "space_member", spaceId };
  const isMember = await meetsAccessCondition(ctx, member, "read");
  const canView = isStaff(ctx) || isMember || space.visibility === "open";
  if (!canView) {
    if (space.visibility === "private") throw new DomainError("FORBIDDEN", "This space is private; join it to see its content", "SPACE_PRIVATE_JOIN_SEE_CONTENT");
    throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
  }
  const canWrite = isStaff(ctx) || (isMember && (await meetsAccessCondition(ctx, member, "write")));
  return { space, isMember, canWrite };
}

/** Ids of the spaces the viewer can read (not deleted; open, joined, or any for staff). */
export async function viewableSpaceIds(ctx: Ctx, spaceIds: string[]) {
  const ids = [...new Set(spaceIds)];
  if (ids.length === 0) return new Set<string>();
  const rows = await ctx.db
    .select({ id: spaces.id, visibility: spaces.visibility, memberRole: spaceMembers.role })
    .from(spaces)
    .leftJoin(spaceMembers, and(eq(spaceMembers.spaceId, spaces.id), eq(spaceMembers.actorId, ctx.viewer.id)))
    .where(and(inArray(spaces.id, ids), eq(spaces.communityId, ctx.viewer.communityId), isNull(spaces.deletedAt)));
  const staff = isStaff(ctx);
  return new Set(rows.filter((r) => (staff || r.memberRole !== null || r.visibility === "open") && agentMayInSpace(ctx, "read", r.id)).map((r) => r.id));
}

/**
 * Of the given actors, the ones who may hear about activity in a space: active members of this community
 * who can read it. `membersOnly` drops staff who are not members, used for @mentions in private and
 * secret spaces, where only space members can be mentioned.
 */
export async function spaceAudience(
  ctx: Ctx,
  space: { id: string; visibility: "open" | "private" | "secret" },
  actorIds: string[],
  opts: { membersOnly?: boolean } = {},
) {
  const ids = [...new Set(actorIds)];
  if (ids.length === 0) return [];
  const rows = await ctx.db
    .select({ id: actors.id, role: actors.role, memberRole: spaceMembers.role })
    .from(actors)
    .leftJoin(spaceMembers, and(eq(spaceMembers.spaceId, space.id), eq(spaceMembers.actorId, actors.id)))
    .where(and(inArray(actors.id, ids), eq(actors.communityId, ctx.viewer.communityId), eq(actors.status, "active")));
  return rows
    .filter((r) => {
      if (space.visibility === "open" || r.memberRole !== null) return true;
      return !opts.membersOnly && (r.role === "admin" || r.role === "moderator");
    })
    .map((r) => r.id);
}

/** Community admins and moderators, or the space's own admins and moderators. */
export async function moderatesSpace(ctx: Ctx, spaceId: string) {
  if (isStaff(ctx)) return true;
  const membership = await spaceMembership(ctx, spaceId);
  return membership?.role === "admin" || membership?.role === "moderator";
}

/**
 * Moderating content (pin, move, change author, close or hide comments, topics) is done by people:
 * community staff or the space's admins and moderators. Agents propose such changes as suggestions.
 */
export async function assertModerator(ctx: Ctx, spaceId: string, action: string) {
  assertScope(ctx, action, spaceId);
  if (ctx.viewer.kind !== "human") throw new DomainError("FORBIDDEN", "Agents can suggest this change; a person makes it", "AGENTS_SUGGEST_CHANGE_PERSON_MAKES");
  if (!(await moderatesSpace(ctx, spaceId))) throw new DomainError("FORBIDDEN", "Only admins and moderators can do this", "STAFF_ONLY");
}

/** Posting needs write access; announcement spaces (members may not post) take posts from moderators only. */
export async function assertCanPost(ctx: Ctx, spaceId: string) {
  assertScope(ctx, "posts.create", spaceId);
  const access = await loadSpaceAccess(ctx, spaceId);
  if (access.space.type !== "posts" && access.space.type !== "events") {
    throw new DomainError("BAD_REQUEST", "This space does not accept posts", "SPACE_DOES_NOT_ACCEPT_POSTS");
  }
  if (!access.canWrite) throw new DomainError("FORBIDDEN", "Join the space to post", "JOIN_SPACE_POST");
  const moderator = await moderatesSpace(ctx, spaceId);
  if (!access.space.membersCanPost && !moderator) throw new DomainError("FORBIDDEN", "Only admins and moderators post in this space", "ADMINS_MODERATORS_POST_SPACE");
  const lock = await levelLock(ctx, access.space.writeMinLevel);
  if (lock) throw new DomainError("FORBIDDEN", `Posting here unlocks at level ${lock.requiredLevel}`, "POSTING_UNLOCKS_AT_LEVEL", { level: lock.requiredLevel });
  return { ...access, moderator };
}
