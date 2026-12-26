import { and, asc, count, eq, gt, isNull } from "drizzle-orm";
import { schema } from "@terminus/db";
import { DomainError, type Ctx } from "./context";
import { accessGroupsGranting } from "./access";
import { loadActorSummaries } from "./actors";
import { assertScope, findSpace, isStaff, levelLock, loadSpaceAccess, moderatesSpace, spaceMembership } from "./permissions";
import { latestSpaceJoinRequest, publicSpaceJoinRequest } from "./space-requests";
import { spaceUnreadCounts } from "./space-unread";
import { audit } from "./audit";

const { actors, communities, spaces, spaceGroups, spaceMembers } = schema;

/**
 * The sidebar. Which spaces exist for the viewer follows access (secret spaces only for members and staff;
 * deleted spaces for nobody); whether a visible space is *listed* is a separate decision (`inSidebar`):
 * - a space can be hidden from the sidebar for everyone (still reachable by link and from "browse spaces");
 * - a space group can hide itself from members who are in none of its spaces;
 * - the community can list only the spaces a member has joined.
 * Space groups are only shown to non-staff when they contain a space the viewer can see, so a group of
 * secret spaces does not give away its name.
 */
export async function listSidebar(ctx: Ctx) {
  assertScope(ctx, "spaces.read");
  const [[community], groups, rows] = await Promise.all([
    ctx.db.select({ sidebarJoinedOnly: communities.sidebarJoinedOnly }).from(communities).where(eq(communities.id, ctx.viewer.communityId)),
    ctx.db.select().from(spaceGroups).where(eq(spaceGroups.communityId, ctx.viewer.communityId)).orderBy(asc(spaceGroups.position), asc(spaceGroups.createdAt)),
    ctx.db
      .select({ space: spaces, memberRole: spaceMembers.role })
      .from(spaces)
      .leftJoin(spaceMembers, and(eq(spaceMembers.spaceId, spaces.id), eq(spaceMembers.actorId, ctx.viewer.id)))
      .where(and(eq(spaces.communityId, ctx.viewer.communityId), isNull(spaces.deletedAt)))
      .orderBy(asc(spaces.position), asc(spaces.createdAt)),
  ]);
  const staff = isStaff(ctx);
  const scoped = ctx.viewer.scopes?.spaceIds;
  const joinedOnly = community?.sidebarJoinedOnly ?? false;
  const visible = rows.filter(({ space, memberRole }) => {
    if (scoped && !scoped.includes(space.id)) return false;
    if (staff || memberRole) return true;
    return space.visibility !== "secret";
  });
  const groupInSidebar = new Map(
    groups.map((g) => [g.id, !g.hideFromNonMembers || visible.some((r) => r.space.groupId === g.id && r.memberRole !== null)]),
  );
  const unread = await spaceUnreadCounts(ctx, visible.map((r) => r.space));
  return {
    sidebarJoinedOnly: joinedOnly,
    groups: groups
      .filter((g) => staff || visible.some((r) => r.space.groupId === g.id))
      .map((g) => ({ id: g.id, name: g.name, position: g.position, hideFromNonMembers: g.hideFromNonMembers, inSidebar: groupInSidebar.get(g.id)! })),
    spaces: visible.map(({ space, memberRole }) => ({
      ...spaceSummary(space),
      isMember: memberRole !== null,
      unreadCount: unread.get(space.id) ?? 0,
      inSidebar:
        !space.hiddenFromSidebar && (!joinedOnly || memberRole !== null) && (space.groupId ? (groupInSidebar.get(space.groupId) ?? true) : true),
    })),
  };
}

export const spaceSummary = (space: typeof spaces.$inferSelect) => ({
  id: space.id,
  groupId: space.groupId,
  type: space.type,
  slug: space.slug,
  name: space.name,
  emoji: space.emoji,
  description: space.description,
  visibility: space.visibility,
  hiddenFromSidebar: space.hiddenFromSidebar,
  acceptsJoinRequests: space.acceptsJoinRequests,
  position: space.position,
  /** Posting (post spaces) or writing (chat spaces) unlocks at this gamification level; 1: everyone. */
  writeMinLevel: space.writeMinLevel,
  postSettings: postSettings(space),
  chatSettings: chatSettings(space),
  eventSettings: { rsvpMode: space.eventRsvpMode },
});

/** How a chat space works. */
export const chatSettings = (space: typeof spaces.$inferSelect) => ({
  /** Off: new members see messages from when they joined. */
  historyVisibleToNewMembers: space.chatHistoryVisible,
});

export type ChatSettings = ReturnType<typeof chatSettings>;

/** How a post space works: who posts, what a post has, where it shows up, and how it is sorted. */
export const postSettings = (space: typeof spaces.$inferSelect) => ({
  membersCanPost: space.membersCanPost,
  allowTitles: space.allowTitles,
  allowCover: space.allowCover,
  excludeFromFeed: space.excludeFromFeed,
  membersCanChooseSort: space.membersCanChooseSort,
  defaultSort: space.defaultSort,
  defaultCommentSort: space.defaultCommentSort,
  topicRequired: space.topicRequired,
});

export type PostSettings = ReturnType<typeof postSettings>;

/** People a non-member can turn to: the space's own admins, else the community's (humans only). */
async function spaceContacts(ctx: Ctx, spaceId: string) {
  const own = await ctx.db
    .select({ id: actors.id })
    .from(spaceMembers)
    .innerJoin(actors, eq(actors.id, spaceMembers.actorId))
    .where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.role, "admin"), eq(actors.kind, "human"), eq(actors.status, "active")));
  const ids = own.length
    ? own
    : await ctx.db
        .select({ id: actors.id })
        .from(actors)
        .where(and(eq(actors.communityId, ctx.viewer.communityId), eq(actors.role, "admin"), eq(actors.kind, "human"), eq(actors.status, "active")));
  const people = await loadActorSummaries(ctx, ids.slice(0, 5).map((a) => a.id));
  return [...people.values()];
}

/**
 * One space, for its header or its lock screen. Non-members of a private space get the description and a
 * lock describing what they can do (ask to join, or contact an admin). Secret and deleted spaces are 404
 * for non-members, exactly like a space that does not exist.
 * Paid access (buy a tier to unlock) is not offered yet; it will be another way out of the lock.
 */
export async function getSpace(ctx: Ctx, spaceId: string) {
  assertScope(ctx, "spaces.read", spaceId);
  const space = await findSpace(ctx, spaceId);
  if (!space) throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
  const membership = await spaceMembership(ctx, spaceId);
  const canView = isStaff(ctx) || !!membership || space.visibility === "open";
  if (!canView && space.visibility !== "private") throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
  const [{ n: memberCount }] = (await ctx.db.select({ n: count() }).from(spaceMembers).where(eq(spaceMembers.spaceId, spaceId))) as [{ n: number }];
  const canWrite = canView ? (await loadSpaceAccess(ctx, spaceId)).canWrite : false;
  const moderator = canView && (await moderatesSpace(ctx, spaceId));
  const levelGate = canWrite ? await levelLock(ctx, space.writeMinLevel) : null;
  let lock = null;
  if (!canView) {
    const request = await latestSpaceJoinRequest(ctx, spaceId);
    lock = {
      joinMode: space.acceptsJoinRequests ? ("request" as const) : ("contact_admin" as const),
      request: request ? publicSpaceJoinRequest(request) : null,
      contacts: await spaceContacts(ctx, spaceId),
    };
  }
  return {
    ...spaceSummary(space),
    isMember: !!membership,
    memberRole: membership?.role ?? null,
    canView,
    canWrite,
    /** Can start a post here: write access, and in announcement spaces only moderators. */
    canPost: canWrite && !levelGate && (space.type === "posts" || space.type === "events") && (space.membersCanPost || moderator),
    /** Moderates posts here (people only): pin, move, change author, topics, drafts and scheduling. */
    canModerate: moderator && ctx.viewer.kind === "human",
    memberCount,
    lock,
    /** Set when the viewer may write here but their level is too low yet ("Unlocks at level 3"). */
    levelLock: levelGate,
  };
}

/**
 * Joining yourself: open spaces only (also again after leaving or being removed). Private spaces take a
 * request (or an admin, an access group or an invite link adds you), including after you left or were
 * removed. Secret spaces do not exist for non-members. Community staff may join any space.
 */
export async function joinSpace(ctx: Ctx, spaceId: string) {
  assertScope(ctx, "spaces.join", spaceId);
  const space = await findSpace(ctx, spaceId);
  if (!space) throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
  if (await spaceMembership(ctx, spaceId)) return { ok: true as const };
  if (!isStaff(ctx)) {
    if (space.visibility === "secret") throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
    if (space.visibility === "private") throw new DomainError("FORBIDDEN", "This space is private; request to join or ask an admin to add you", "SPACE_PRIVATE_REQUEST_JOIN_ASK_ADMIN");
  }
  // A manual join, also after losing the space with an access group: the membership is the member's own ("manual").
  await ctx.db.transaction(async (tx) => {
    await tx.insert(spaceMembers).values({ spaceId, actorId: ctx.viewer.id, source: "manual" }).onConflictDoNothing();
    await audit(ctx, tx, "spaces.join", "space", spaceId, { access: [{ actorId: ctx.viewer.id, gained: [spaceId], lost: [] }] });
  });
  return { ok: true as const };
}

/** Leave a space. Spaces held through an access group cannot be left; an admin removes the member from the group instead. */
export async function leaveSpace(ctx: Ctx, spaceId: string) {
  assertScope(ctx, "spaces.leave", spaceId);
  await loadSpaceAccess(ctx, spaceId);
  const membership = await spaceMembership(ctx, spaceId);
  if (!membership) return { ok: true as const };
  const groups = (await accessGroupsGranting(ctx.db, ctx.viewer.id)).get(spaceId) ?? [];
  if (membership.source === "access_group" || groups.length) {
    const names = groups.map((g) => `"${g.name}"`).join(", ");
    throw names
      ? new DomainError("FORBIDDEN", `You have this space through the access group ${names}; ask an admin to change it`, "SPACE_VIA_NAMED_ACCESS_GROUP", {
          groups: groups.map((g) => g.name).join("」「"),
        })
      : new DomainError("FORBIDDEN", "You have this space through an access group; ask an admin to change it", "SPACE_VIA_ACCESS_GROUP");
  }
  await ctx.db.transaction(async (tx) => {
    await tx.delete(spaceMembers).where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.actorId, ctx.viewer.id)));
    await audit(ctx, tx, "spaces.leave", "space", spaceId, { access: [{ actorId: ctx.viewer.id, gained: [], lost: [spaceId] }] });
  });
  return { ok: true as const };
}

/** Members of a space, for anyone who can read it. */
export async function listSpaceMembers(ctx: Ctx, input: { spaceId: string; limit: number; cursor?: string }) {
  assertScope(ctx, "spaces.read", input.spaceId);
  await loadSpaceAccess(ctx, input.spaceId);
  const rows = await ctx.db
    .select({ actorId: spaceMembers.actorId, role: spaceMembers.role, source: spaceMembers.source, joinedAt: spaceMembers.joinedAt })
    .from(spaceMembers)
    .innerJoin(actors, eq(actors.id, spaceMembers.actorId))
    .where(and(eq(spaceMembers.spaceId, input.spaceId), eq(actors.status, "active"), input.cursor ? gt(spaceMembers.actorId, input.cursor) : undefined))
    .orderBy(asc(spaceMembers.actorId))
    .limit(input.limit + 1);
  const page = rows.slice(0, input.limit);
  const people = await loadActorSummaries(ctx, page.map((r) => r.actorId));
  return {
    items: page.map((r) => ({ actor: people.get(r.actorId)!, role: r.role, source: r.source, joinedAt: r.joinedAt })),
    nextCursor: rows.length > input.limit ? page.at(-1)!.actorId : null,
  };
}
