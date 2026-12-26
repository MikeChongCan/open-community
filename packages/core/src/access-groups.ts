import { and, asc, count, desc, eq, gt, inArray, or, sql } from "drizzle-orm";
import { schema } from "@terminus/db";
import { DomainError, type Ctx } from "./context";
import {
  addToAccessGroup,
  destroyAccessGroup,
  removeFromAccessGroup,
  setAccessGroupSpaces,
  spaceAccessSources,
  type AccessChange,
} from "./access";
import { loadActorSummaries } from "./actors";
import { audit, notify } from "./audit";
import { assertAdmin, assertScope } from "./permissions";

const { accessGroups, accessGroupMembers, accessGroupSpaces, actors, auditLog, spaceGroups, spaces } = schema;

type Targets = { spaceIds: string[]; spaceGroupIds: string[] };

async function loadGroup(ctx: Ctx, accessGroupId: string) {
  const [group] = await ctx.db
    .select()
    .from(accessGroups)
    .where(and(eq(accessGroups.id, accessGroupId), eq(accessGroups.communityId, ctx.viewer.communityId)));
  if (!group) throw new DomainError("NOT_FOUND", "Access group not found", "ACCESS_GROUP_NOT_FOUND");
  return group;
}

async function assertNameFree(ctx: Ctx, name: string, exceptId?: string) {
  const [taken] = await ctx.db
    .select({ id: accessGroups.id })
    .from(accessGroups)
    .where(and(eq(accessGroups.communityId, ctx.viewer.communityId), eq(accessGroups.name, name)));
  if (taken && taken.id !== exceptId) throw new DomainError("CONFLICT", `An access group named "${name}" already exists`, "ACCESS_GROUP_NAME_TAKEN", { name });
}

/** Spaces and space groups must belong to this community. */
async function assertTargets(ctx: Ctx, t: Targets) {
  const communityId = ctx.viewer.communityId;
  const spaceIds = [...new Set(t.spaceIds)];
  const groupIds = [...new Set(t.spaceGroupIds)];
  const [foundSpaces, foundGroups] = await Promise.all([
    spaceIds.length ? ctx.db.select({ id: spaces.id }).from(spaces).where(and(eq(spaces.communityId, communityId), inArray(spaces.id, spaceIds))) : [],
    groupIds.length
      ? ctx.db.select({ id: spaceGroups.id }).from(spaceGroups).where(and(eq(spaceGroups.communityId, communityId), inArray(spaceGroups.id, groupIds)))
      : [],
  ]);
  if (foundSpaces.length !== spaceIds.length) throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
  if (foundGroups.length !== groupIds.length) throw new DomainError("NOT_FOUND", "Space group not found", "SPACE_GROUP_NOT_FOUND");
}

async function present(ctx: Ctx, rows: (typeof accessGroups.$inferSelect)[]) {
  const ids = rows.map((r) => r.id);
  const [targets, counts] = await Promise.all([
    ids.length ? ctx.db.select().from(accessGroupSpaces).where(inArray(accessGroupSpaces.accessGroupId, ids)) : [],
    ids.length
      ? ctx.db
          .select({ id: accessGroupMembers.accessGroupId, n: count() })
          .from(accessGroupMembers)
          .where(inArray(accessGroupMembers.accessGroupId, ids))
          .groupBy(accessGroupMembers.accessGroupId)
      : [],
  ]);
  const memberCount = new Map(counts.map((c) => [c.id, c.n]));
  return rows.map((g) => {
    const mine = targets.filter((t) => t.accessGroupId === g.id);
    return {
      id: g.id,
      name: g.name,
      description: g.description,
      isDefault: g.isDefault,
      spaceIds: mine.flatMap((t) => (t.spaceId ? [t.spaceId] : [])),
      spaceGroupIds: mine.flatMap((t) => (t.spaceGroupId ? [t.spaceGroupId] : [])),
      memberCount: memberCount.get(g.id) ?? 0,
      createdAt: g.createdAt,
    };
  });
}

async function getAccessGroup(ctx: Ctx, accessGroupId: string) {
  const [group] = await present(ctx, [await loadGroup(ctx, accessGroupId)]);
  return group!;
}

/** Admins, or agents whose key explicitly has `accessGroups.read`. */
export async function listAccessGroups(ctx: Ctx) {
  assertAdmin(ctx, "accessGroups.read");
  const rows = await ctx.db
    .select()
    .from(accessGroups)
    .where(eq(accessGroups.communityId, ctx.viewer.communityId))
    .orderBy(asc(accessGroups.name));
  return { items: await present(ctx, rows) };
}

export async function createAccessGroup(
  ctx: Ctx,
  input: { name: string; description?: string | null; isDefault?: boolean; spaceIds?: string[]; spaceGroupIds?: string[] },
) {
  assertAdmin(ctx, "accessGroups.write");
  const name = input.name.trim();
  await assertNameFree(ctx, name);
  const targets = { spaceIds: input.spaceIds ?? [], spaceGroupIds: input.spaceGroupIds ?? [] };
  await assertTargets(ctx, targets);
  const id = await ctx.db.transaction(async (tx) => {
    const [group] = await tx
      .insert(accessGroups)
      .values({ communityId: ctx.viewer.communityId, name, description: input.description ?? null, isDefault: input.isDefault ?? false })
      .returning();
    await setAccessGroupSpaces(tx, { accessGroupId: group!.id, ...targets });
    await audit(ctx, tx, "accessGroups.create", "access_group", group!.id, { name, isDefault: group!.isDefault, ...targets });
    return group!.id;
  });
  return getAccessGroup(ctx, id);
}

/** Rename, describe, or make a group default (default groups apply to newly admitted members, not existing ones). */
export async function updateAccessGroup(ctx: Ctx, input: { accessGroupId: string; name?: string; description?: string | null; isDefault?: boolean }) {
  assertAdmin(ctx, "accessGroups.write");
  const group = await loadGroup(ctx, input.accessGroupId);
  const name = input.name?.trim();
  if (name) await assertNameFree(ctx, name, group.id);
  const changes = {
    ...(name ? { name } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.isDefault !== undefined ? { isDefault: input.isDefault } : {}),
  };
  await ctx.db.transaction(async (tx) => {
    await tx.update(accessGroups).set({ ...changes, updatedAt: new Date() }).where(eq(accessGroups.id, group.id));
    await audit(ctx, tx, "accessGroups.update", "access_group", group.id, { name: name ?? group.name, changes });
  });
  return getAccessGroup(ctx, group.id);
}

/** Deleting a group takes away the spaces only it gave; manual memberships are kept. */
export async function deleteAccessGroup(ctx: Ctx, accessGroupId: string) {
  assertAdmin(ctx, "accessGroups.write");
  const group = await loadGroup(ctx, accessGroupId);
  await ctx.db.transaction(async (tx) => {
    const { changes } = await destroyAccessGroup(tx, group.id);
    await audit(ctx, tx, "accessGroups.delete", "access_group", group.id, { name: group.name, access: changes });
    await notifyChanges(ctx, tx, group, changes);
  });
  return { ok: true as const };
}

/** Pick static spaces and dynamic space groups (spaces added to the group later are included). */
export async function updateAccessGroupSpaces(ctx: Ctx, input: { accessGroupId: string } & Targets) {
  assertAdmin(ctx, "accessGroups.write");
  const group = await loadGroup(ctx, input.accessGroupId);
  await assertTargets(ctx, input);
  await ctx.db.transaction(async (tx) => {
    const { changes } = await setAccessGroupSpaces(tx, input);
    await audit(ctx, tx, "accessGroups.setSpaces", "access_group", group.id, {
      name: group.name,
      spaceIds: input.spaceIds,
      spaceGroupIds: input.spaceGroupIds,
      access: changes,
    });
    await notifyChanges(ctx, tx, group, changes);
  });
  return getAccessGroup(ctx, group.id);
}

type Tx = Parameters<Parameters<Ctx["db"]["transaction"]>[0]>[0];

async function notifyChanges(ctx: Ctx, tx: Tx, group: { id: string; name: string }, changes: AccessChange[]) {
  for (const type of ["access.granted", "access.revoked"] as const) {
    const recipients = changes.filter((c) => (type === "access.granted" ? c.gained : c.lost).length).map((c) => c.actorId);
    await notify(tx, { recipientIds: recipients, actorId: ctx.viewer.id, type, subjectType: "access_group", subjectId: group.id, data: { name: group.name } });
  }
}

export async function listAccessGroupMembers(ctx: Ctx, input: { accessGroupId: string; cursor?: string; limit: number }) {
  assertAdmin(ctx, "accessGroups.read");
  const group = await loadGroup(ctx, input.accessGroupId);
  const rows = await ctx.db
    .select()
    .from(accessGroupMembers)
    .where(and(eq(accessGroupMembers.accessGroupId, group.id), input.cursor ? gt(accessGroupMembers.actorId, input.cursor) : undefined))
    .orderBy(asc(accessGroupMembers.actorId))
    .limit(input.limit + 1);
  const page = rows.slice(0, input.limit);
  const people = await loadActorSummaries(ctx, page.map((r) => r.actorId));
  return {
    items: page.map((r) => ({ actor: people.get(r.actorId)!, source: r.source, addedAt: r.addedAt })),
    nextCursor: rows.length > input.limit ? page.at(-1)!.actorId : null,
  };
}

/** Add members by id or handle. They get the group's spaces; spaces they already had keep their source. */
export async function addAccessGroupMembers(ctx: Ctx, input: { accessGroupId: string; actorIds?: string[]; handles?: string[] }) {
  assertAdmin(ctx, "accessGroups.write");
  const group = await loadGroup(ctx, input.accessGroupId);
  const ids = input.actorIds ?? [];
  const handles = (input.handles ?? []).map((h) => h.trim().replace(/^@/, "")).filter(Boolean);
  if (ids.length === 0 && handles.length === 0) throw new DomainError("BAD_REQUEST", "Name at least one member", "NAME_LEAST_MEMBER");
  const found = await ctx.db
    .select({ id: actors.id, handle: actors.handle })
    .from(actors)
    .where(
      and(
        eq(actors.communityId, ctx.viewer.communityId),
        or(ids.length ? inArray(actors.id, ids) : undefined, handles.length ? inArray(actors.handle, handles) : undefined),
      ),
    );
  const missing = [...ids.filter((id) => !found.some((f) => f.id === id)), ...handles.filter((h) => !found.some((f) => f.handle === h))];
  if (missing.length) throw new DomainError("NOT_FOUND", `Member not found: ${missing.join(", ")}`, "MEMBERS_NOT_FOUND", { members: missing.join("、") });
  await ctx.db.transaction(async (tx) => {
    const changes: AccessChange[] = [];
    for (const actor of found) {
      const { gainedSpaceIds } = await addToAccessGroup(tx, { accessGroupId: group.id, actorId: actor.id });
      const change = { actorId: actor.id, gained: gainedSpaceIds, lost: [] };
      changes.push(change);
      await audit(ctx, tx, "accessGroups.addMember", "access_group", group.id, { name: group.name, actorId: actor.id, access: [change] });
    }
    await notifyChanges(ctx, tx, group, changes);
  });
  return getAccessGroup(ctx, group.id);
}

/** Removes the member from the group and from the spaces only this group gave them. */
export async function removeAccessGroupMember(ctx: Ctx, input: { accessGroupId: string; actorId: string }) {
  assertAdmin(ctx, "accessGroups.write");
  const group = await loadGroup(ctx, input.accessGroupId);
  const [row] = await ctx.db
    .select()
    .from(accessGroupMembers)
    .where(and(eq(accessGroupMembers.accessGroupId, group.id), eq(accessGroupMembers.actorId, input.actorId)));
  if (!row) throw new DomainError("NOT_FOUND", "Not a member of this access group", "NOT_MEMBER_ACCESS_GROUP");
  const removedSpaceIds = await ctx.db.transaction(async (tx) => {
    const { removedSpaceIds } = await removeFromAccessGroup(tx, { accessGroupId: group.id, actorId: input.actorId });
    const change = { actorId: input.actorId, gained: [], lost: removedSpaceIds };
    await audit(ctx, tx, "accessGroups.removeMember", "access_group", group.id, { name: group.name, actorId: input.actorId, access: [change] });
    await notifyChanges(ctx, tx, group, [change]);
    return removedSpaceIds;
  });
  return { removedSpaceIds };
}

/**
 * Records a change a member made to their own access groups without an admin (joining or leaving a free group, a
 * purchase or subscription starting or ending, written by a payment module), so their Access history shows it. The
 * member is the actor of the audit row.
 */
export async function recordOwnAccessGroupChange(
  tx: Tx,
  input: { actorId: string; communityId: string; accessGroupId: string; joined: boolean; gained: string[]; lost: string[]; source: string },
) {
  const [group] = await tx.select({ name: accessGroups.name }).from(accessGroups).where(eq(accessGroups.id, input.accessGroupId));
  const ctx: Ctx = { db: tx as unknown as Ctx["db"], viewer: { id: input.actorId, communityId: input.communityId, kind: "human", role: "member", status: "active" } };
  const change: AccessChange = { actorId: input.actorId, gained: input.gained, lost: input.lost };
  await audit(ctx, tx, input.joined ? "accessGroups.addMember" : "accessGroups.removeMember", "access_group", input.accessGroupId, {
    name: group?.name ?? "",
    actorId: input.actorId,
    source: input.source,
    access: [change],
  });
}

const HISTORY_LIMIT = 50;

/**
 * A member's Access view: each space with where access comes from, their access groups, and the history
 * of gained and lost access (from the audit log). Members see their own; admins (or agents with
 * `accessGroups.read`) can see anyone's.
 */
export async function getMemberAccess(ctx: Ctx, actorId = ctx.viewer.id) {
  if (actorId === ctx.viewer.id) assertScope(ctx, "access.read");
  else assertAdmin(ctx, "accessGroups.read");
  const people = await loadActorSummaries(ctx, [actorId]);
  const [target] = await ctx.db
    .select({ id: actors.id })
    .from(actors)
    .where(and(eq(actors.id, actorId), eq(actors.communityId, ctx.viewer.communityId)));
  if (!target) throw new DomainError("NOT_FOUND", "Member not found", "MEMBER_NOT_FOUND");

  const [sources, groups, history] = await Promise.all([
    spaceAccessSources(ctx.db, actorId),
    ctx.db
      .select({ id: accessGroups.id, name: accessGroups.name, source: accessGroupMembers.source, addedAt: accessGroupMembers.addedAt })
      .from(accessGroupMembers)
      .innerJoin(accessGroups, eq(accessGroups.id, accessGroupMembers.accessGroupId))
      .where(eq(accessGroupMembers.actorId, actorId))
      .orderBy(asc(accessGroups.name)),
    ctx.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.communityId, ctx.viewer.communityId),
          sql`${auditLog.payload}->'access' @> ${JSON.stringify([{ actorId }])}::jsonb`,
        ),
      )
      .orderBy(desc(auditLog.createdAt))
      .limit(HISTORY_LIMIT),
  ]);

  const changeOf = (payload: Record<string, unknown>) =>
    ((payload.access as AccessChange[] | undefined) ?? []).find((c) => c.actorId === actorId) ?? { actorId, gained: [], lost: [] };
  const spaceIds = [...new Set([...sources.map((s) => s.spaceId), ...history.flatMap((h) => [...changeOf(h.payload).gained, ...changeOf(h.payload).lost])])];
  const spaceRows = spaceIds.length
    ? await ctx.db
        .select({ id: spaces.id, name: spaces.name, emoji: spaces.emoji, visibility: spaces.visibility, position: spaces.position, deletedAt: spaces.deletedAt })
        .from(spaces)
        .where(inArray(spaces.id, spaceIds))
    : [];
  const spaceMap = new Map(spaceRows.map((s) => [s.id, s]));
  const ref = (id: string) => {
    const s = spaceMap.get(id);
    return s ? [{ id: s.id, name: s.name, emoji: s.emoji, visibility: s.visibility }] : [];
  };
  const by = await loadActorSummaries(ctx, history.flatMap((h) => [h.actorId, h.viaAgentId]));

  return {
    actor: people.get(actorId)!,
    spaces: sources
      .filter((s) => spaceMap.has(s.spaceId) && !spaceMap.get(s.spaceId)!.deletedAt)
      .sort((a, b) => spaceMap.get(a.spaceId)!.position - spaceMap.get(b.spaceId)!.position)
      .map((s) => ({
        space: ref(s.spaceId)[0]!,
        source: s.source,
        joinedAt: s.joinedAt,
        accessGroups: s.accessGroups,
        canLeave: s.source !== "access_group" && s.accessGroups.length === 0,
      })),
    accessGroups: groups,
    history: history.map((h) => {
      const change = changeOf(h.payload);
      return {
        id: h.id,
        action: h.action,
        at: h.createdAt,
        by: h.actorId ? (by.get(h.actorId) ?? null) : null,
        viaAgent: h.viaAgentId ? (by.get(h.viaAgentId) ?? null) : null,
        accessGroup: h.subjectType === "access_group" ? { id: h.subjectId, name: String(h.payload.name ?? "") } : null,
        gained: change.gained.flatMap(ref),
        lost: change.lost.flatMap(ref),
      };
    }),
  };
}
