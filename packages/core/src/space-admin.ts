import { and, eq, inArray, isNotNull, isNull, lt, max, sql } from "drizzle-orm";
import { schema, type Conn } from "@terminus/db";
import { DomainError, type Ctx } from "./context";
import { accessGroupsGranting, applyAccessGroupsToSpace, syncAccessGroupsForSpace, type AccessChange } from "./access";
import { audit, notify } from "./audit";
import { assertAdmin, assertScope, findSpace, isStaff, spaceMembership } from "./permissions";
import { slugify } from "./richtext";
import { applyEventRsvpMode } from "./community-events";
import { getSpace, spaceSummary, type ChatSettings, type PostSettings } from "./spaces";

const { actors, communities, spaces, spaceGroups, spaceMembers } = schema;

/**
 * Admin management of spaces and space groups: create, edit, delete (to a 30-day trash) and restore,
 * reorder, and who is in a space. Community admins, or agents whose key names `spaces.manage`.
 * Adding and removing members is a people decision: human community admins or the space's own admins.
 */

/** Deleted spaces can be restored for this long, then the worker removes them for good. */
export const SPACE_RESTORE_DAYS = 30;
const DAY = 86_400_000;

type Visibility = "open" | "private" | "secret";
type SpaceType = (typeof schema.spaceType.enumValues)[number];

async function loadGroup(ctx: Ctx, groupId: string) {
  const [group] = await ctx.db
    .select()
    .from(spaceGroups)
    .where(and(eq(spaceGroups.id, groupId), eq(spaceGroups.communityId, ctx.viewer.communityId)));
  if (!group) throw new DomainError("NOT_FOUND", "Space group not found", "SPACE_GROUP_NOT_FOUND");
  return group;
}

export async function freeSlug(ctx: Ctx, base: string, exceptId?: string) {
  for (let i = 0; ; i++) {
    const slug = i === 0 ? base : `${base}-${i + 1}`;
    const [taken] = await ctx.db
      .select({ id: spaces.id })
      .from(spaces)
      .where(and(eq(spaces.communityId, ctx.viewer.communityId), eq(spaces.slug, slug)));
    if (!taken || taken.id === exceptId) return slug;
  }
}

export async function createSpace(
  ctx: Ctx,
  input: {
    name: string;
    type: SpaceType;
    visibility: Visibility;
    slug?: string;
    emoji?: string | null;
    description?: string | null;
    groupId?: string | null;
    hiddenFromSidebar?: boolean;
    acceptsJoinRequests?: boolean;
    writeMinLevel?: number;
    postSettings?: Partial<PostSettings>;
    chatSettings?: Partial<ChatSettings>;
    eventSettings?: { rsvpMode?: "self" | "auto" | "invited" };
  },
) {
  assertAdmin(ctx, "spaces.manage");
  if (input.groupId) await loadGroup(ctx, input.groupId);
  const slug = await freeSlug(ctx, slugify(input.slug ?? input.name));
  const [last] = await ctx.db
    .select({ n: max(spaces.position) })
    .from(spaces)
    .where(and(eq(spaces.communityId, ctx.viewer.communityId), input.groupId ? eq(spaces.groupId, input.groupId) : isNull(spaces.groupId)));
  const id = await ctx.db.transaction(async (tx) => {
    const [space] = await tx
      .insert(spaces)
      .values({
        communityId: ctx.viewer.communityId,
        groupId: input.groupId ?? null,
        type: input.type,
        slug,
        name: input.name.trim(),
        emoji: input.emoji ?? null,
        description: input.description?.trim() || null,
        visibility: input.visibility,
        hiddenFromSidebar: input.hiddenFromSidebar ?? false,
        acceptsJoinRequests: input.acceptsJoinRequests ?? true,
        writeMinLevel: input.writeMinLevel ?? 1,
        ...input.postSettings,
        chatHistoryVisible: input.chatSettings?.historyVisibleToNewMembers,
        eventRsvpMode: input.eventSettings?.rsvpMode,
        position: (last?.n ?? -1) + 1,
      })
      .returning();
    // The creator runs the space.
    await tx.insert(spaceMembers).values({ spaceId: space!.id, actorId: ctx.viewer.id, role: "admin", source: "manual" });
    const gained = await applyAccessGroupsToSpace(tx, space!.id);
    const access: AccessChange[] = [ctx.viewer.id, ...gained].map((actorId) => ({ actorId, gained: [space!.id], lost: [] }));
    await audit(ctx, tx, "spaces.create", "space", space!.id, { name: space!.name, visibility: space!.visibility, access });
    return space!.id;
  });
  return getSpace(ctx, id);
}

/** Edit a space. Moving it to another group re-applies dynamic access groups (gained and lost access is recorded). */
export async function updateSpace(
  ctx: Ctx,
  input: {
    spaceId: string;
    name?: string;
    slug?: string;
    emoji?: string | null;
    description?: string | null;
    visibility?: Visibility;
    groupId?: string | null;
    hiddenFromSidebar?: boolean;
    acceptsJoinRequests?: boolean;
    writeMinLevel?: number;
    postSettings?: Partial<PostSettings>;
    chatSettings?: Partial<ChatSettings>;
    eventSettings?: { rsvpMode?: "self" | "auto" | "invited" };
  },
) {
  assertAdmin(ctx, "spaces.manage");
  const space = await findSpace(ctx, input.spaceId);
  if (!space) throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
  if (input.groupId) await loadGroup(ctx, input.groupId);
  const slug = input.slug !== undefined ? await freeSlug(ctx, slugify(input.slug), space.id) : undefined;
  const moved = input.groupId !== undefined && input.groupId !== space.groupId;
  await ctx.db.transaction(async (tx) => {
    await tx
      .update(spaces)
      .set({
        name: input.name?.trim(),
        slug,
        emoji: input.emoji,
        description: input.description === undefined ? undefined : input.description?.trim() || null,
        visibility: input.visibility,
        groupId: input.groupId,
        hiddenFromSidebar: input.hiddenFromSidebar,
        acceptsJoinRequests: input.acceptsJoinRequests,
        writeMinLevel: input.writeMinLevel,
        ...input.postSettings,
        chatHistoryVisible: input.chatSettings?.historyVisibleToNewMembers,
        eventRsvpMode: input.eventSettings?.rsvpMode,
        updatedAt: new Date(),
      })
      .where(eq(spaces.id, space.id));
    const access = moved ? await syncAccessGroupsForSpace(tx, space.id) : [];
    const { spaceId: _, ...changed } = input;
    await audit(ctx, tx, "spaces.update", "space", space.id, { changed, ...(access.length ? { access } : {}) });
  });
  // Switching to auto-RSVP or invitations invites the members to upcoming events (once, from now on).
  if (input.eventSettings?.rsvpMode && input.eventSettings.rsvpMode !== space.eventRsvpMode) await applyEventRsvpMode(ctx.db, space.id);
  return getSpace(ctx, space.id);
}

/** Moves a space to the trash. Members keep their membership, so a restore brings everything back. */
export async function deleteSpace(ctx: Ctx, spaceId: string) {
  assertAdmin(ctx, "spaces.manage");
  const space = await findSpace(ctx, spaceId);
  if (!space) throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
  await ctx.db.transaction(async (tx) => {
    await tx.update(spaces).set({ deletedAt: new Date() }).where(eq(spaces.id, spaceId));
    await audit(ctx, tx, "spaces.delete", "space", spaceId, { name: space.name });
  });
  return { ok: true as const, restorableUntil: new Date(Date.now() + SPACE_RESTORE_DAYS * DAY) };
}

async function loadDeleted(ctx: Ctx, spaceId: string) {
  const [space] = await ctx.db
    .select()
    .from(spaces)
    .where(and(eq(spaces.id, spaceId), eq(spaces.communityId, ctx.viewer.communityId), isNotNull(spaces.deletedAt)));
  if (!space || space.deletedAt!.getTime() < Date.now() - SPACE_RESTORE_DAYS * DAY) throw new DomainError("NOT_FOUND", "No deleted space to restore", "NO_DELETED_SPACE_RESTORE");
  return space;
}

export async function restoreSpace(ctx: Ctx, spaceId: string) {
  assertAdmin(ctx, "spaces.manage");
  const space = await loadDeleted(ctx, spaceId);
  await ctx.db.transaction(async (tx) => {
    await tx.update(spaces).set({ deletedAt: null, updatedAt: new Date() }).where(eq(spaces.id, spaceId));
    await audit(ctx, tx, "spaces.restore", "space", spaceId, { name: space.name });
  });
  return getSpace(ctx, spaceId);
}

/** The trash: spaces deleted in the last 30 days, newest first. */
export async function listDeletedSpaces(ctx: Ctx) {
  assertAdmin(ctx, "spaces.manage");
  const rows = await ctx.db
    .select()
    .from(spaces)
    .where(
      and(
        eq(spaces.communityId, ctx.viewer.communityId),
        isNotNull(spaces.deletedAt),
        sql`${spaces.deletedAt} > now() - make_interval(days => ${SPACE_RESTORE_DAYS})`,
      ),
    )
    .orderBy(sql`${spaces.deletedAt} desc`);
  return {
    items: rows.map((s) => ({ ...spaceSummary(s), deletedAt: s.deletedAt!, restorableUntil: new Date(s.deletedAt!.getTime() + SPACE_RESTORE_DAYS * DAY) })),
  };
}

/** Removes spaces that have been in the trash longer than the restore window, with their posts. Run by the worker. */
export async function purgeDeletedSpaces(db: Conn, now = new Date()) {
  const cutoff = new Date(now.getTime() - SPACE_RESTORE_DAYS * DAY);
  const purged = await db.delete(spaces).where(and(isNotNull(spaces.deletedAt), lt(spaces.deletedAt, cutoff))).returning({ id: spaces.id });
  return purged.length;
}

/** Puts spaces in this order inside a group (or outside any group), moving them there if needed. */
export async function reorderSpaces(ctx: Ctx, input: { groupId: string | null; spaceIds: string[] }) {
  assertAdmin(ctx, "spaces.manage");
  if (input.groupId) await loadGroup(ctx, input.groupId);
  const ids = [...new Set(input.spaceIds)];
  const rows = ids.length
    ? await ctx.db
        .select()
        .from(spaces)
        .where(and(eq(spaces.communityId, ctx.viewer.communityId), inArray(spaces.id, ids), isNull(spaces.deletedAt)))
    : [];
  if (rows.length !== ids.length) throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
  await ctx.db.transaction(async (tx) => {
    const access: AccessChange[] = [];
    for (const [position, id] of ids.entries()) {
      await tx.update(spaces).set({ position, groupId: input.groupId }).where(eq(spaces.id, id));
      if (rows.find((r) => r.id === id)!.groupId !== input.groupId) access.push(...(await syncAccessGroupsForSpace(tx, id)));
    }
    await audit(ctx, tx, "spaces.reorder", "space_group", input.groupId ?? ctx.viewer.communityId, {
      spaceIds: ids,
      ...(access.length ? { access } : {}),
    });
  });
  return { ok: true as const };
}

export async function createSpaceGroup(ctx: Ctx, input: { name: string; hideFromNonMembers?: boolean }) {
  assertAdmin(ctx, "spaces.manage");
  const [last] = await ctx.db.select({ n: max(spaceGroups.position) }).from(spaceGroups).where(eq(spaceGroups.communityId, ctx.viewer.communityId));
  return ctx.db.transaction(async (tx) => {
    const [group] = await tx
      .insert(spaceGroups)
      .values({ communityId: ctx.viewer.communityId, name: input.name.trim(), hideFromNonMembers: input.hideFromNonMembers ?? false, position: (last?.n ?? -1) + 1 })
      .returning();
    await audit(ctx, tx, "spaceGroups.create", "space_group", group!.id, { name: group!.name });
    return presentGroup(group!);
  });
}

const presentGroup = (g: typeof spaceGroups.$inferSelect) => ({ id: g.id, name: g.name, position: g.position, hideFromNonMembers: g.hideFromNonMembers });

export async function updateSpaceGroup(ctx: Ctx, input: { spaceGroupId: string; name?: string; hideFromNonMembers?: boolean }) {
  assertAdmin(ctx, "spaces.manage");
  await loadGroup(ctx, input.spaceGroupId);
  return ctx.db.transaction(async (tx) => {
    const [group] = await tx
      .update(spaceGroups)
      .set({ name: input.name?.trim(), hideFromNonMembers: input.hideFromNonMembers })
      .where(eq(spaceGroups.id, input.spaceGroupId))
      .returning();
    const { spaceGroupId: _, ...changed } = input;
    await audit(ctx, tx, "spaceGroups.update", "space_group", group!.id, { changed });
    return presentGroup(group!);
  });
}

/** Only an empty group (including spaces in the trash) can be deleted, so no access is lost by accident. */
export async function deleteSpaceGroup(ctx: Ctx, spaceGroupId: string) {
  assertAdmin(ctx, "spaces.manage");
  const group = await loadGroup(ctx, spaceGroupId);
  const [inside] = await ctx.db.select({ id: spaces.id }).from(spaces).where(eq(spaces.groupId, spaceGroupId)).limit(1);
  if (inside) throw new DomainError("CONFLICT", "Move or delete the spaces in this group first (including ones in the trash)", "MOVE_DELETE_SPACES_GROUP_INCLUDING_ONES");
  await ctx.db.transaction(async (tx) => {
    await tx.delete(spaceGroups).where(eq(spaceGroups.id, spaceGroupId));
    await audit(ctx, tx, "spaceGroups.delete", "space_group", spaceGroupId, { name: group.name });
  });
  return { ok: true as const };
}

export async function reorderSpaceGroups(ctx: Ctx, spaceGroupIds: string[]) {
  assertAdmin(ctx, "spaces.manage");
  const ids = [...new Set(spaceGroupIds)];
  const found = ids.length
    ? await ctx.db.select({ id: spaceGroups.id }).from(spaceGroups).where(and(eq(spaceGroups.communityId, ctx.viewer.communityId), inArray(spaceGroups.id, ids)))
    : [];
  if (found.length !== ids.length) throw new DomainError("NOT_FOUND", "Space group not found", "SPACE_GROUP_NOT_FOUND");
  await ctx.db.transaction(async (tx) => {
    for (const [position, id] of ids.entries()) await tx.update(spaceGroups).set({ position }).where(eq(spaceGroups.id, id));
    await audit(ctx, tx, "spaceGroups.reorder", "community", ctx.viewer.communityId, { spaceGroupIds: ids });
  });
  return { ok: true as const };
}

/** Community-wide: the sidebar lists only joined spaces. */
export async function updateSidebarSettings(ctx: Ctx, input: { joinedOnly: boolean }) {
  assertAdmin(ctx, "spaces.manage");
  await ctx.db.transaction(async (tx) => {
    await tx.update(communities).set({ sidebarJoinedOnly: input.joinedOnly, updatedAt: new Date() }).where(eq(communities.id, ctx.viewer.communityId));
    await audit(ctx, tx, "spaces.sidebarSettings", "community", ctx.viewer.communityId, input);
  });
  return { joinedOnly: input.joinedOnly };
}

/** Human community admins, or human admins of this space. */
async function assertCanManageMembers(ctx: Ctx, spaceId: string) {
  assertScope(ctx, "spaces.members", spaceId);
  const space = await findSpace(ctx, spaceId);
  const membership = space ? await spaceMembership(ctx, spaceId) : null;
  if (!space || (space.visibility === "secret" && !membership && !isStaff(ctx))) throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
  if (ctx.viewer.kind !== "human") throw new DomainError("FORBIDDEN", "Only people add or remove space members", "PEOPLE_ADD_REMOVE_SPACE_MEMBERS");
  if (ctx.viewer.role !== "admin" && membership?.role !== "admin") throw new DomainError("FORBIDDEN", "Only admins can add or remove members", "ADMINS_ADD_REMOVE_MEMBERS");
  return space;
}

/** The way into private and secret spaces besides access groups and invite links. */
export async function addSpaceMembers(ctx: Ctx, input: { spaceId: string; actorIds: string[]; role?: "admin" | "moderator" | "member" }) {
  const space = await assertCanManageMembers(ctx, input.spaceId);
  const ids = [...new Set(input.actorIds)];
  const people = ids.length
    ? await ctx.db
        .select({ id: actors.id })
        .from(actors)
        .where(and(eq(actors.communityId, ctx.viewer.communityId), inArray(actors.id, ids), eq(actors.status, "active")))
    : [];
  if (people.length !== ids.length) throw new DomainError("NOT_FOUND", "Member not found", "MEMBER_NOT_FOUND");
  await ctx.db.transaction(async (tx) => {
    const added = await tx
      .insert(spaceMembers)
      .values(ids.map((actorId) => ({ spaceId: space.id, actorId, role: input.role ?? "member", source: "manual" as const })))
      .onConflictDoNothing()
      .returning({ actorId: spaceMembers.actorId });
    if (input.role) {
      await tx.update(spaceMembers).set({ role: input.role }).where(and(eq(spaceMembers.spaceId, space.id), inArray(spaceMembers.actorId, ids)));
    }
    const gained = added.map((a) => a.actorId);
    await notify(tx, { recipientIds: gained, actorId: ctx.viewer.id, type: "space.added", subjectType: "space", subjectId: space.id, data: { spaceName: space.name } });
    await audit(ctx, tx, "spaces.addMembers", "space", space.id, { access: gained.map((actorId) => ({ actorId, gained: [space.id], lost: [] })) });
  });
  return { ok: true as const };
}

/**
 * Removes someone from a space. In private spaces they cannot come back by themselves (only by request,
 * an admin, an access group or an invite link); open spaces they may join again. Access held through an
 * access group has to be changed in the group.
 */
export async function removeSpaceMember(ctx: Ctx, input: { spaceId: string; actorId: string }) {
  const space = await assertCanManageMembers(ctx, input.spaceId);
  const groups = (await accessGroupsGranting(ctx.db, input.actorId)).get(space.id) ?? [];
  if (groups.length) {
    throw new DomainError(
      "CONFLICT",
      `This member has the space through the access group ${groups.map((g) => `"${g.name}"`).join(", ")}; remove them there`,
      "MEMBER_VIA_ACCESS_GROUP",
      { groups: groups.map((g) => `「${g.name}」`).join("、") },
    );
  }
  await ctx.db.transaction(async (tx) => {
    const removed = await tx
      .delete(spaceMembers)
      .where(and(eq(spaceMembers.spaceId, space.id), eq(spaceMembers.actorId, input.actorId)))
      .returning();
    if (removed.length === 0) throw new DomainError("NOT_FOUND", "Not a member of this space", "NOT_MEMBER_SPACE");
    await audit(ctx, tx, "spaces.removeMember", "space", space.id, { access: [{ actorId: input.actorId, gained: [], lost: [space.id] }] });
  });
  return { ok: true as const };
}

