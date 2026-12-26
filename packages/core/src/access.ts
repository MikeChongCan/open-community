import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { schema, type Conn } from "@terminus/db";
import { scheduleWelcomeDm } from "./onboarding";

const { accessGroups, accessGroupMembers, accessGroupSpaces, spaceMembers, spaces } = schema;

type GrantSource = (typeof schema.accessGrantSource.enumValues)[number];

/** Spaces an access group controls: listed spaces plus every space currently in its space groups. */
export async function accessGroupSpaceIds(db: Conn, accessGroupIds: string[]) {
  if (accessGroupIds.length === 0) return [];
  const targets = await db.select().from(accessGroupSpaces).where(inArray(accessGroupSpaces.accessGroupId, accessGroupIds));
  const direct = targets.flatMap((t) => (t.spaceId ? [t.spaceId] : []));
  const groupIds = targets.flatMap((t) => (t.spaceGroupId ? [t.spaceGroupId] : []));
  const dynamic = groupIds.length
    ? (await db.select({ id: spaces.id }).from(spaces).where(inArray(spaces.groupId, groupIds))).map((s) => s.id)
    : [];
  return [...new Set([...direct, ...dynamic])];
}

/** One member's change in space access, recorded in the audit payload (`access`) for their Access history. */
export type AccessChange = { actorId: string; gained: string[]; lost: string[] };

/**
 * How lasting a grant source is. A member holds one row per group, so a weaker source is replaced by a stronger one
 * (a buyer later added by an admin keeps the group when the subscription ends), never the reverse: self-joined (free) <
 * bought (`purchase`, `paywall`: ends with the payment) < given (manual, default, invite, import).
 */
const SOURCE_RANK = sql`(case ${accessGroupMembers.source} when 'self' then 0 when 'purchase' then 1 when 'paywall' then 1 else 2 end)`;
const sourceRank = (source: GrantSource) => (source === "self" ? 0 : source === "purchase" || source === "paywall" ? 1 : 2);

/** Adds a member to an access group and to its spaces. Spaces they already belong to keep their source. */
export async function addToAccessGroup(db: Conn, input: { accessGroupId: string; actorId: string; source?: GrantSource }) {
  const source = input.source ?? "manual";
  await db
    .insert(accessGroupMembers)
    .values({ accessGroupId: input.accessGroupId, actorId: input.actorId, source })
    .onConflictDoUpdate({ target: [accessGroupMembers.accessGroupId, accessGroupMembers.actorId], set: { source }, setWhere: sql`${SOURCE_RANK} < ${sourceRank(source)}` });
  const spaceIds = await accessGroupSpaceIds(db, [input.accessGroupId]);
  const gained = spaceIds.length
    ? await db
        .insert(spaceMembers)
        .values(spaceIds.map((spaceId) => ({ spaceId, actorId: input.actorId, source: "access_group" as const })))
        .onConflictDoNothing()
        .returning({ spaceId: spaceMembers.spaceId })
    : [];
  return { spaceIds, gainedSpaceIds: gained.map((g) => g.spaceId) };
}

/**
 * Takes away the given spaces from a member where an access group was the only reason they had them.
 * Spaces joined manually, imported, or still granted by one of their (remaining) groups are kept.
 */
async function revokeGroupSpaces(db: Conn, actorId: string, spaceIds: string[]) {
  if (spaceIds.length === 0) return [];
  const groups = await db
    .select({ id: accessGroupMembers.accessGroupId })
    .from(accessGroupMembers)
    .where(eq(accessGroupMembers.actorId, actorId));
  const stillGranted = await accessGroupSpaceIds(db, groups.map((g) => g.id));
  const removable = spaceIds.filter((id) => !stillGranted.includes(id));
  if (removable.length === 0) return [];
  const removed = await db
    .delete(spaceMembers)
    .where(and(eq(spaceMembers.actorId, actorId), eq(spaceMembers.source, "access_group"), inArray(spaceMembers.spaceId, removable)))
    .returning({ spaceId: spaceMembers.spaceId });
  return removed.map((r) => r.spaceId);
}

/**
 * Removes a member from an access group and from the spaces only that group gave them.
 * Spaces joined manually, imported, or still granted by another group are kept.
 */
export async function removeFromAccessGroup(db: Conn, input: { accessGroupId: string; actorId: string; source?: GrantSource }) {
  const removed = await db
    .delete(accessGroupMembers)
    .where(and(eq(accessGroupMembers.accessGroupId, input.accessGroupId), eq(accessGroupMembers.actorId, input.actorId), input.source ? eq(accessGroupMembers.source, input.source) : undefined))
    .returning({ actorId: accessGroupMembers.actorId });
  if (!removed.length) return { removedSpaceIds: [] };
  const controlled = await accessGroupSpaceIds(db, [input.accessGroupId]);
  return { removedSpaceIds: await revokeGroupSpaces(db, input.actorId, controlled) };
}

/**
 * Replaces what an access group controls: listed spaces (static) and whole space groups (dynamic).
 * Current members gain the new spaces and lose the dropped ones, under the same rules as leaving the group.
 */
export async function setAccessGroupSpaces(db: Conn, input: { accessGroupId: string; spaceIds: string[]; spaceGroupIds: string[] }) {
  const before = await accessGroupSpaceIds(db, [input.accessGroupId]);
  await db.delete(accessGroupSpaces).where(eq(accessGroupSpaces.accessGroupId, input.accessGroupId));
  const targets = [
    ...[...new Set(input.spaceIds)].map((spaceId) => ({ accessGroupId: input.accessGroupId, spaceId })),
    ...[...new Set(input.spaceGroupIds)].map((spaceGroupId) => ({ accessGroupId: input.accessGroupId, spaceGroupId })),
  ];
  if (targets.length) await db.insert(accessGroupSpaces).values(targets);
  const after = await accessGroupSpaceIds(db, [input.accessGroupId]);
  const added = after.filter((id) => !before.includes(id));
  const dropped = before.filter((id) => !after.includes(id));
  const members = await db
    .select({ actorId: accessGroupMembers.actorId })
    .from(accessGroupMembers)
    .where(eq(accessGroupMembers.accessGroupId, input.accessGroupId));
  const changes: AccessChange[] = [];
  for (const { actorId } of members) {
    const gained = added.length
      ? await db
          .insert(spaceMembers)
          .values(added.map((spaceId) => ({ spaceId, actorId, source: "access_group" as const })))
          .onConflictDoNothing()
          .returning({ spaceId: spaceMembers.spaceId })
      : [];
    const lost = await revokeGroupSpaces(db, actorId, dropped);
    if (gained.length || lost.length) changes.push({ actorId, gained: gained.map((g) => g.spaceId), lost });
  }
  return { spaceIds: after, changes };
}

/** Deletes an access group; its members lose the spaces only it gave them. */
export async function destroyAccessGroup(db: Conn, accessGroupId: string) {
  const controlled = await accessGroupSpaceIds(db, [accessGroupId]);
  const members = await db
    .select({ actorId: accessGroupMembers.actorId })
    .from(accessGroupMembers)
    .where(eq(accessGroupMembers.accessGroupId, accessGroupId));
  await db.delete(accessGroups).where(eq(accessGroups.id, accessGroupId));
  const changes: AccessChange[] = [];
  for (const { actorId } of members) {
    const lost = await revokeGroupSpaces(db, actorId, controlled);
    if (lost.length) changes.push({ actorId, gained: [], lost });
  }
  return { changes };
}

/** Call after creating a space or moving it into a group: members of dynamic groups covering it get access. */
export async function applyAccessGroupsToSpace(db: Conn, spaceId: string) {
  const [space] = await db.select({ groupId: spaces.groupId }).from(spaces).where(eq(spaces.id, spaceId));
  if (!space) return [];
  const covering = await db
    .select({ id: accessGroupSpaces.accessGroupId })
    .from(accessGroupSpaces)
    .where(
      or(
        eq(accessGroupSpaces.spaceId, spaceId),
        space.groupId ? eq(accessGroupSpaces.spaceGroupId, space.groupId) : undefined,
      ),
    );
  if (covering.length === 0) return [];
  const members = await db
    .selectDistinct({ actorId: accessGroupMembers.actorId })
    .from(accessGroupMembers)
    .where(inArray(accessGroupMembers.accessGroupId, covering.map((c) => c.id)));
  if (members.length === 0) return [];
  const added = await db
    .insert(spaceMembers)
    .values(members.map((m) => ({ spaceId, actorId: m.actorId, source: "access_group" as const })))
    .onConflictDoNothing()
    .returning({ actorId: spaceMembers.actorId });
  return added.map((a) => a.actorId);
}

/**
 * Call after moving a space between space groups: members of dynamic access groups covering the new
 * group gain it, and members who held it only through the old group's access groups lose it.
 */
export async function syncAccessGroupsForSpace(db: Conn, spaceId: string) {
  const gained = await applyAccessGroupsToSpace(db, spaceId);
  const holders = await db
    .select({ actorId: spaceMembers.actorId })
    .from(spaceMembers)
    .where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.source, "access_group")));
  const changes: AccessChange[] = gained.map((actorId) => ({ actorId, gained: [spaceId], lost: [] }));
  for (const { actorId } of holders) {
    if ((await revokeGroupSpaces(db, actorId, [spaceId])).length) changes.push({ actorId, gained: [], lost: [spaceId] });
  }
  return changes;
}

/** Gives a newly admitted member the community's open spaces and default access groups, and schedules their welcome DM. */
export async function admitMember(db: Conn, actor: { id: string; communityId: string }) {
  await db.update(schema.actors).set({ joinedAt: new Date() }).where(eq(schema.actors.id, actor.id));
  const open = await db
    .select({ id: spaces.id })
    .from(spaces)
    .where(and(eq(spaces.communityId, actor.communityId), eq(spaces.visibility, "open"), isNull(spaces.deletedAt)));
  const gained = open.length
    ? (
        await db
          .insert(spaceMembers)
          .values(open.map((s) => ({ spaceId: s.id, actorId: actor.id })))
          .onConflictDoNothing()
          .returning({ spaceId: spaceMembers.spaceId })
      ).map((r) => r.spaceId)
    : [];
  const defaults = await db
    .select({ id: accessGroups.id })
    .from(accessGroups)
    .where(and(eq(accessGroups.communityId, actor.communityId), eq(accessGroups.isDefault, true)));
  for (const g of defaults) {
    gained.push(...(await addToAccessGroup(db, { accessGroupId: g.id, actorId: actor.id, source: "default" })).gainedSpaceIds);
  }
  // The automatic welcome DM goes out a few minutes later, from the worker.
  await scheduleWelcomeDm(db, actor);
  // For agents' wake-ups and workflows ("member joined").
  await db.insert(schema.outboxEvents).values({
    type: "member.joined",
    payload: { subjectType: "actor", subjectId: actor.id, actorId: actor.id, communityId: actor.communityId },
  });
  return { gainedSpaceIds: gained };
}

/** For each space, the access groups currently granting it to a member. */
export async function accessGroupsGranting(db: Conn, actorId: string) {
  const groups = await db
    .select({ id: accessGroups.id, name: accessGroups.name })
    .from(accessGroupMembers)
    .innerJoin(accessGroups, eq(accessGroups.id, accessGroupMembers.accessGroupId))
    .where(eq(accessGroupMembers.actorId, actorId));
  const grantedBy = new Map<string, { id: string; name: string }[]>();
  for (const g of groups) {
    for (const spaceId of await accessGroupSpaceIds(db, [g.id])) grantedBy.set(spaceId, [...(grantedBy.get(spaceId) ?? []), g]);
  }
  return grantedBy;
}

/** Where a member's access to each space comes from, for the member's Access page and the admin member view. */
export async function spaceAccessSources(db: Conn, actorId: string) {
  const rows = await db
    .select({ spaceId: spaceMembers.spaceId, source: spaceMembers.source, joinedAt: spaceMembers.joinedAt })
    .from(spaceMembers)
    .where(eq(spaceMembers.actorId, actorId));
  const grantedBy = await accessGroupsGranting(db, actorId);
  return rows.map((r) => ({ ...r, accessGroups: grantedBy.get(r.spaceId) ?? [] }));
}
