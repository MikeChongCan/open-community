import { and, asc, count, desc, eq, inArray, or } from "drizzle-orm";
import { schema, type Conn } from "@terminus/db";
import { DomainError, type Ctx } from "./context";
import { loadActorSummaries } from "./actors";
import { audit, type Tx } from "./audit";
import { assertAdmin, assertScope } from "./permissions";

const { actors, memberTagAssignments, memberTags } = schema;

type TagRow = typeof memberTags.$inferSelect;
export type MemberTagRef = { id: string; name: string; emoji: string | null; imageUrl: string | null; color: string; isPublic: boolean };

/** Admin-only tags (and admin-only profile fields) are for human admins; agents never see them. */
export const seesAdminOnly = (ctx: Ctx) => ctx.viewer.kind === "human" && ctx.viewer.role === "admin";

const ref = (t: TagRow): MemberTagRef => ({ id: t.id, name: t.name, emoji: t.emoji, imageUrl: t.imageUrl, color: t.color, isPublic: t.isPublic });

/** Tags of the given members that the viewer may see, in the community's tag order. */
export async function tagsOfActors(ctx: Ctx, actorIds: string[]) {
  const ids = [...new Set(actorIds)];
  const result = new Map<string, MemberTagRef[]>();
  if (ids.length === 0) return result;
  const rows = await ctx.db
    .select({ actorId: memberTagAssignments.actorId, tag: memberTags })
    .from(memberTagAssignments)
    .innerJoin(memberTags, eq(memberTags.id, memberTagAssignments.tagId))
    .where(and(inArray(memberTagAssignments.actorId, ids), seesAdminOnly(ctx) ? undefined : eq(memberTags.isPublic, true)))
    .orderBy(asc(memberTags.position), asc(memberTags.createdAt));
  for (const r of rows) result.set(r.actorId, [...(result.get(r.actorId) ?? []), ref(r.tag)]);
  return result;
}

async function loadTag(ctx: Ctx, tagId: string) {
  const [tag] = await ctx.db
    .select()
    .from(memberTags)
    .where(and(eq(memberTags.id, tagId), eq(memberTags.communityId, ctx.viewer.communityId)));
  // Admin-only tags do not exist for anyone else.
  if (!tag || (!tag.isPublic && !seesAdminOnly(ctx))) throw new DomainError("NOT_FOUND", "Member tag not found", "MEMBER_TAG_NOT_FOUND");
  return tag;
}

/** Tags of this community; members see public ones, admins also admin-only ones and how many members carry each. */
export async function listMemberTags(ctx: Ctx) {
  assertScope(ctx, "members.directory");
  const rows = await ctx.db
    .select()
    .from(memberTags)
    .where(and(eq(memberTags.communityId, ctx.viewer.communityId), seesAdminOnly(ctx) ? undefined : eq(memberTags.isPublic, true)))
    .orderBy(asc(memberTags.position), asc(memberTags.createdAt));
  const ids = rows.map((r) => r.id);
  const counts = ids.length
    ? await ctx.db
        .select({ id: memberTagAssignments.tagId, n: count() })
        .from(memberTagAssignments)
        .where(inArray(memberTagAssignments.tagId, ids))
        .groupBy(memberTagAssignments.tagId)
    : [];
  const n = new Map(counts.map((c) => [c.id, c.n]));
  return { items: rows.map((t) => ({ ...ref(t), position: t.position, memberCount: n.get(t.id) ?? 0 })) };
}

type TagInput = { name?: string; emoji?: string | null; imageUrl?: string | null; color?: string; isPublic?: boolean };

function checkIcon(input: TagInput, current?: TagRow) {
  const emoji = input.emoji === undefined ? current?.emoji : input.emoji;
  const imageUrl = input.imageUrl === undefined ? current?.imageUrl : input.imageUrl;
  if (emoji && imageUrl) throw new DomainError("BAD_REQUEST", "A tag has an emoji or an image, not both", "TAG_HAS_EMOJI_IMAGE_NOT_BOTH");
}

export async function createMemberTag(ctx: Ctx, input: TagInput & { name: string }) {
  assertAdmin(ctx, "memberTags.write");
  checkIcon(input);
  const tag = await ctx.db.transaction(async (tx) => {
    const [last] = await tx
      .select({ position: memberTags.position })
      .from(memberTags)
      .where(eq(memberTags.communityId, ctx.viewer.communityId))
      .orderBy(desc(memberTags.position))
      .limit(1);
    const [tag] = await tx
      .insert(memberTags)
      .values({
        communityId: ctx.viewer.communityId,
        name: input.name.trim(),
        emoji: input.emoji || null,
        imageUrl: input.imageUrl || null,
        color: input.color ?? "#F3F1EC",
        isPublic: input.isPublic ?? true,
        position: (last?.position ?? -1) + 1,
      })
      .returning();
    await audit(ctx, tx, "memberTags.create", "member_tag", tag!.id, { name: tag!.name, isPublic: tag!.isPublic });
    return tag!;
  });
  return { ...ref(tag), position: tag.position, memberCount: 0 };
}

export async function updateMemberTag(ctx: Ctx, input: TagInput & { tagId: string; position?: number }) {
  assertAdmin(ctx, "memberTags.write");
  const current = await loadTag(ctx, input.tagId);
  checkIcon(input, current);
  await ctx.db.transaction(async (tx) => {
    await tx
      .update(memberTags)
      .set({
        name: input.name?.trim(),
        emoji: input.emoji === undefined ? undefined : input.emoji || null,
        imageUrl: input.imageUrl === undefined ? undefined : input.imageUrl || null,
        color: input.color,
        isPublic: input.isPublic,
        position: input.position,
      })
      .where(eq(memberTags.id, current.id));
    await audit(ctx, tx, "memberTags.update", "member_tag", current.id, { name: input.name ?? current.name, isPublic: input.isPublic });
  });
  return (await listMemberTags(ctx)).items.find((t) => t.id === current.id)!;
}

export async function deleteMemberTag(ctx: Ctx, tagId: string) {
  assertAdmin(ctx, "memberTags.write");
  const tag = await loadTag(ctx, tagId);
  await ctx.db.transaction(async (tx) => {
    await tx.delete(memberTags).where(eq(memberTags.id, tag.id));
    await audit(ctx, tx, "memberTags.delete", "member_tag", tag.id, { name: tag.name });
  });
  return { ok: true as const };
}

/** Members carrying a tag, newest assignment first. */
export async function listMemberTagMembers(ctx: Ctx, input: { tagId: string; cursor?: string; limit: number }) {
  assertScope(ctx, "members.directory");
  const tag = await loadTag(ctx, input.tagId);
  const rows = await ctx.db
    .select({ actorId: memberTagAssignments.actorId, createdAt: memberTagAssignments.createdAt })
    .from(memberTagAssignments)
    .innerJoin(actors, eq(actors.id, memberTagAssignments.actorId))
    // Members hidden from the directory are listed only to admins.
    .where(and(eq(memberTagAssignments.tagId, tag.id), seesAdminOnly(ctx) ? undefined : eq(actors.showInDirectory, true)))
    .orderBy(desc(memberTagAssignments.createdAt))
    .limit(500);
  const people = await loadActorSummaries(ctx, rows.map((r) => r.actorId));
  return { items: rows.flatMap((r) => (people.has(r.actorId) ? [{ actor: people.get(r.actorId)!, assignedAt: r.createdAt }] : [])) };
}

/** Gives members a tag, by id or handle. */
export async function assignMemberTag(ctx: Ctx, input: { tagId: string; actorIds?: string[]; handles?: string[] }) {
  assertAdmin(ctx, "memberTags.write");
  const tag = await loadTag(ctx, input.tagId);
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
    const added = await addTags(tx, found.map((f) => f.id), [tag.id], ctx.viewer.id);
    if (added.length) await audit(ctx, tx, "memberTags.assign", "member_tag", tag.id, { name: tag.name, actorIds: added });
  });
  return { ok: true as const };
}

export async function unassignMemberTag(ctx: Ctx, input: { tagId: string; actorId: string }) {
  assertAdmin(ctx, "memberTags.write");
  const tag = await loadTag(ctx, input.tagId);
  await ctx.db.transaction(async (tx) => {
    const removed = await tx
      .delete(memberTagAssignments)
      .where(and(eq(memberTagAssignments.tagId, tag.id), eq(memberTagAssignments.actorId, input.actorId)))
      .returning();
    if (!removed.length) throw new DomainError("NOT_FOUND", "This member does not have the tag", "MEMBER_DOES_NOT_HAVE_TAG");
    await audit(ctx, tx, "memberTags.unassign", "member_tag", tag.id, { name: tag.name, actorId: input.actorId });
  });
  return { ok: true as const };
}

/** Adds tags to members (invite links, admins); returns the members who gained at least one. */
export async function addTags(tx: Tx | Conn, actorIds: string[], tagIds: string[], assignedById: string | null) {
  if (actorIds.length === 0 || tagIds.length === 0) return [];
  const rows = await tx
    .insert(memberTagAssignments)
    .values(actorIds.flatMap((actorId) => tagIds.map((tagId) => ({ tagId, actorId, assignedById }))))
    .onConflictDoNothing()
    .returning({ actorId: memberTagAssignments.actorId });
  return [...new Set(rows.map((r) => r.actorId))];
}

/** Tag ids must be this community's (invite links may carry admin-only tags too). */
export async function assertTags(ctx: Ctx, ids: string[]) {
  if (ids.length === 0) return;
  const found = await ctx.db
    .select({ id: memberTags.id })
    .from(memberTags)
    .where(and(eq(memberTags.communityId, ctx.viewer.communityId), inArray(memberTags.id, ids)));
  if (found.length !== ids.length) throw new DomainError("NOT_FOUND", "Member tag not found", "MEMBER_TAG_NOT_FOUND");
}
