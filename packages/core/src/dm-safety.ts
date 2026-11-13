import { and, desc, eq, inArray, or } from "drizzle-orm";
import { schema } from "@terminus/db";
import { DomainError, type Ctx } from "./context";
import { assertAdmin, assertScope } from "./permissions";
import { loadActorSummaries } from "./actors";
import { audit } from "./audit";

const { actorBlocks, actors, chatMessages, communities, memberPoints } = schema;

/**
 * Why a DM cannot be sent. Rules (issue #6, after other community platforms):
 * - Blocking stops 1:1 DMs both ways (group DMs are unaffected). Admins and moderators cannot be blocked.
 * - A member who turns DMs off (or whom an admin turned off, or the whole community when DMs are off)
 *   keeps only conversations with admins and moderators; the rest are hidden.
 * - "Agents may not DM me first": an agent may message a member only where the member wrote first.
 * - New members (fewer than N days in, a community setting) cannot start DMs with other members.
 * - Members below a gamification level (a community setting, anti-spam) cannot start DMs with other members.
 * Admins and moderators (people, not agents) are exempt from the DM switches on either side.
 */
export type DmRestriction =
  | "blocked_by_you"
  | "blocked_you"
  | "dms_off"
  | "their_dms_off"
  | "community_dms_off"
  | "dms_disabled"
  | "agent_not_invited"
  | "too_new"
  /** Below the community's level for DMs (or, in a chat space, the space's level for writing). */
  | "level_too_low"
  /** Chat spaces: an admin or moderator flagged this member "no chat". */
  | "chat_disabled"
  /** A person imported from another platform who has not signed in yet cannot receive messages. */
  | "recipient_unclaimed";

const MESSAGES: Record<DmRestriction, string> = {
  blocked_by_you: "You blocked this person; unblock them to send messages",
  blocked_you: "This person is not accepting messages from you",
  dms_off: "You turned off direct messages",
  their_dms_off: "This person has turned off direct messages",
  community_dms_off: "Direct messages are turned off in this community",
  dms_disabled: "An admin turned off direct messages for you",
  agent_not_invited: "This member only hears from agents they messaged first",
  too_new: "New members can send direct messages after a few days",
  level_too_low: "This unlocks at a higher level; earn points when members like your posts and comments",
  chat_disabled: "An admin or moderator turned off chat for you",
  recipient_unclaimed: "This member has not claimed their account yet, so they cannot receive messages",
};

const REASONS = {
  blocked_by_you: "DM_BLOCKED_BY_YOU",
  blocked_you: "DM_BLOCKED_YOU",
  dms_off: "DM_DMS_OFF",
  their_dms_off: "DM_THEIR_DMS_OFF",
  community_dms_off: "DM_COMMUNITY_DMS_OFF",
  dms_disabled: "DM_DMS_DISABLED",
  agent_not_invited: "DM_AGENT_NOT_INVITED",
  too_new: "DM_TOO_NEW",
  level_too_low: "DM_LEVEL_TOO_LOW",
  chat_disabled: "DM_CHAT_DISABLED",
  recipient_unclaimed: "DM_RECIPIENT_UNCLAIMED",
} as const satisfies Record<DmRestriction, string>;

export const restrictionError = (code: DmRestriction) => new DomainError("FORBIDDEN", MESSAGES[code], REASONS[code]);

export type DmProfile = Pick<
  typeof actors.$inferSelect,
  "id" | "kind" | "role" | "status" | "allowDms" | "allowAgentDms" | "dmsDisabledByAdmin" | "joinedAt" | "userId" | "importedFrom"
> & { level: number };
export type DmCommunity = { dmsEnabled: boolean; dmMinDaysSinceJoin: number; dmMinLevel: number };

/** Admins and moderators who are people. Agents never get the staff exemptions. */
export const isHumanStaff = (a: Pick<DmProfile, "kind" | "role">) => a.kind === "human" && (a.role === "admin" || a.role === "moderator");

export async function loadDmProfiles(ctx: Ctx, ids: string[]) {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map<string, DmProfile>();
  const rows = await ctx.db
    .select({
      id: actors.id,
      kind: actors.kind,
      role: actors.role,
      status: actors.status,
      allowDms: actors.allowDms,
      allowAgentDms: actors.allowAgentDms,
      dmsDisabledByAdmin: actors.dmsDisabledByAdmin,
      joinedAt: actors.joinedAt,
      userId: actors.userId,
      importedFrom: actors.importedFrom,
      level: memberPoints.level,
    })
    .from(actors)
    .leftJoin(memberPoints, eq(memberPoints.actorId, actors.id))
    .where(and(inArray(actors.id, unique), eq(actors.communityId, ctx.viewer.communityId)));
  return new Map(rows.map((r) => [r.id, { ...r, level: r.level ?? 1 }]));
}

export async function loadDmCommunity(ctx: Ctx): Promise<DmCommunity> {
  const [c] = await ctx.db
    .select({ dmsEnabled: communities.dmsEnabled, dmMinDaysSinceJoin: communities.dmMinDaysSinceJoin, dmMinLevel: communities.dmMinLevel })
    .from(communities)
    .where(eq(communities.id, ctx.viewer.communityId));
  return c ?? { dmsEnabled: true, dmMinDaysSinceJoin: 0, dmMinLevel: 1 };
}

/** Blocks between the viewer and the given people, as "blocker:blocked" pairs. */
export async function blockPairs(ctx: Ctx, otherIds: string[]) {
  const ids = [...new Set(otherIds)];
  if (ids.length === 0) return new Set<string>();
  const me = ctx.viewer.id;
  const rows = await ctx.db
    .select()
    .from(actorBlocks)
    .where(or(and(eq(actorBlocks.blockerId, me), inArray(actorBlocks.blockedId, ids)), and(eq(actorBlocks.blockedId, me), inArray(actorBlocks.blockerId, ids))));
  return new Set(rows.map((r) => `${r.blockerId}:${r.blockedId}`));
}

/** A person imported from another platform who has no login yet: nobody can message them, staff included. */
export const isUnclaimed = (a: Pick<DmProfile, "kind" | "userId" | "importedFrom">) => a.kind === "human" && !a.userId && !!a.importedFrom;

/** The person's own reason not to use DMs with someone who is not staff, if any. */
export function ownDmBlock(a: DmProfile, community: DmCommunity): DmRestriction | null {
  if (isHumanStaff(a)) return null;
  if (!community.dmsEnabled) return "community_dms_off";
  if (a.dmsDisabledByAdmin) return "dms_disabled";
  if (!a.allowDms) return "dms_off";
  return null;
}

/** Why `from` may not message `to` 1:1, or null. `toHasWritten`: `to` already wrote in their conversation. */
export function dmRestriction(from: DmProfile, to: DmProfile, community: DmCommunity, opts: { blocks: Set<string>; toHasWritten: boolean }): DmRestriction | null {
  if (isUnclaimed(to)) return "recipient_unclaimed";
  if (opts.blocks.has(`${from.id}:${to.id}`) && !isHumanStaff(to)) return "blocked_by_you";
  if (opts.blocks.has(`${to.id}:${from.id}`) && !isHumanStaff(from)) return "blocked_you";
  if (!isHumanStaff(to)) {
    const own = ownDmBlock(from, community);
    if (own) return own;
    const days = community.dmMinDaysSinceJoin;
    if (days > 0 && from.kind === "human" && !isHumanStaff(from) && to.kind === "human" && Date.now() - from.joinedAt.getTime() < days * 86_400_000) {
      return "too_new";
    }
    if (community.dmMinLevel > 1 && from.kind === "human" && !isHumanStaff(from) && to.kind === "human" && from.level < community.dmMinLevel) return "level_too_low";
  }
  if (!isHumanStaff(from)) {
    const theirs = ownDmBlock(to, community);
    if (theirs) return theirs === "community_dms_off" ? theirs : "their_dms_off";
  }
  if (from.kind === "agent" && to.kind === "human" && !to.allowAgentDms && !opts.toHasWritten) return "agent_not_invited";
  return null;
}

export async function hasWrittenIn(ctx: Ctx, roomId: string | null, actorId: string) {
  if (!roomId) return false;
  const [row] = await ctx.db
    .select({ id: chatMessages.id })
    .from(chatMessages)
    .where(and(eq(chatMessages.roomId, roomId), eq(chatMessages.authorId, actorId)))
    .limit(1);
  return !!row;
}

/**
 * The viewer's state in DMs and group DMs: hidden (their DMs are off and the conversation is not with
 * staff), or why they cannot write. Group DMs: blocks do not apply; a group started by staff stays usable.
 */
export async function dmStates(ctx: Ctx, rooms: { id: string; kind: "dm" | "group"; createdById: string | null; participantIds: string[] }[]) {
  const out = new Map<string, { hidden: boolean; restriction: DmRestriction | null }>();
  if (rooms.length === 0) return out;
  const everyone = [ctx.viewer.id, ...rooms.flatMap((r) => [...r.participantIds, ...(r.createdById ? [r.createdById] : [])])];
  const [profiles, community, blocks] = await Promise.all([
    loadDmProfiles(ctx, everyone),
    loadDmCommunity(ctx),
    blockPairs(ctx, rooms.filter((r) => r.kind === "dm").flatMap((r) => r.participantIds)),
  ]);
  const me = profiles.get(ctx.viewer.id)!;
  const own = ownDmBlock(me, community);
  for (const room of rooms) {
    if (room.kind === "group") {
      const creator = room.createdById ? profiles.get(room.createdById) : undefined;
      const staffRoom = !!creator && isHumanStaff(creator);
      out.set(room.id, { hidden: !!own && !staffRoom, restriction: staffRoom ? null : own });
      continue;
    }
    const other = profiles.get(room.participantIds.find((id) => id !== ctx.viewer.id) ?? "");
    if (!other) {
      out.set(room.id, { hidden: false, restriction: "their_dms_off" });
      continue;
    }
    const hidden = !!own && !isHumanStaff(other);
    const toHasWritten = me.kind === "agent" && other.kind === "human" && !other.allowAgentDms ? await hasWrittenIn(ctx, room.id, other.id) : true;
    const restriction = other.status !== "active" ? "their_dms_off" : dmRestriction(me, other, community, { blocks, toHasWritten });
    out.set(room.id, { hidden, restriction });
  }
  return out;
}

// --- Blocking ------------------------------------------------------------------------------------

export async function listBlocks(ctx: Ctx) {
  assertScope(ctx, "chat.read");
  const rows = await ctx.db.select().from(actorBlocks).where(eq(actorBlocks.blockerId, ctx.viewer.id)).orderBy(desc(actorBlocks.createdAt));
  const people = await loadActorSummaries(ctx, rows.map((r) => r.blockedId));
  return { items: rows.map((r) => ({ actor: people.get(r.blockedId)!, createdAt: r.createdAt })) };
}

/** Block a member or an agent. They are not told; admins and moderators cannot be blocked. */
export async function blockActor(ctx: Ctx, actorId: string) {
  assertScope(ctx, "chat.write");
  if (actorId === ctx.viewer.id) throw new DomainError("BAD_REQUEST", "You cannot block yourself", "CANNOT_BLOCK_YOURSELF");
  const [target] = (await loadDmProfiles(ctx, [actorId])).values();
  if (!target) throw new DomainError("NOT_FOUND", "Member not found", "MEMBER_NOT_FOUND");
  if (isHumanStaff(target)) throw new DomainError("FORBIDDEN", "Admins and moderators cannot be blocked", "ADMINS_MODERATORS_CANNOT_BLOCKED");
  await ctx.db.transaction(async (tx) => {
    const added = await tx.insert(actorBlocks).values({ blockerId: ctx.viewer.id, blockedId: actorId }).onConflictDoNothing().returning();
    if (added.length) await audit(ctx, tx, "members.block", "actor", actorId);
  });
  return { ok: true as const };
}

export async function unblockActor(ctx: Ctx, actorId: string) {
  assertScope(ctx, "chat.write");
  await ctx.db.transaction(async (tx) => {
    const removed = await tx.delete(actorBlocks).where(and(eq(actorBlocks.blockerId, ctx.viewer.id), eq(actorBlocks.blockedId, actorId))).returning();
    if (removed.length) await audit(ctx, tx, "members.unblock", "actor", actorId);
  });
  return { ok: true as const };
}

// --- Settings ------------------------------------------------------------------------------------

/** My DM settings, what admins decided for me, and the community's rules. */
export async function getDmSettings(ctx: Ctx) {
  assertScope(ctx, "chat.read");
  const [me, community, blocked] = await Promise.all([
    loadDmProfiles(ctx, [ctx.viewer.id]).then((m) => m.get(ctx.viewer.id)!),
    loadDmCommunity(ctx),
    ctx.db.$count(actorBlocks, eq(actorBlocks.blockerId, ctx.viewer.id)),
  ]);
  return {
    allowDms: me.allowDms,
    allowAgentDms: me.allowAgentDms,
    disabledByAdmin: me.dmsDisabledByAdmin,
    blockedCount: blocked,
    joinedAt: me.joinedAt,
    community,
    /** Why the viewer cannot start DMs with members right now, if they cannot. */
    restriction: ownDmBlock(me, community),
  };
}

export async function updateDmSettings(ctx: Ctx, input: { allowDms?: boolean; allowAgentDms?: boolean }) {
  assertScope(ctx, "chat.write");
  await ctx.db.transaction(async (tx) => {
    await tx.update(actors).set({ allowDms: input.allowDms, allowAgentDms: input.allowAgentDms, updatedAt: new Date() }).where(eq(actors.id, ctx.viewer.id));
    await audit(ctx, tx, "chat.settings_updated", "actor", ctx.viewer.id, input);
  });
  return getDmSettings(ctx);
}

/** Community-wide: DMs on or off, the new-member waiting period and the level that unlocks DMs (admins). */
export async function updateCommunityDmSettings(ctx: Ctx, input: { dmsEnabled?: boolean; dmMinDaysSinceJoin?: number; dmMinLevel?: number }) {
  assertAdmin(ctx, "chat.manage");
  await ctx.db.transaction(async (tx) => {
    await tx
      .update(communities)
      .set({ dmsEnabled: input.dmsEnabled, dmMinDaysSinceJoin: input.dmMinDaysSinceJoin, dmMinLevel: input.dmMinLevel, updatedAt: new Date() })
      .where(eq(communities.id, ctx.viewer.communityId));
    await audit(ctx, tx, "chat.community_settings_updated", "community", ctx.viewer.communityId, input);
  });
  return loadDmCommunity(ctx);
}

/** Turn DMs off (or back on) for one member (admins). Conversations with admins and moderators keep working. */
export async function setMemberDmsDisabled(ctx: Ctx, input: { actorId: string; disabled: boolean }) {
  assertAdmin(ctx, "chat.manage");
  const [target] = (await loadDmProfiles(ctx, [input.actorId])).values();
  if (!target) throw new DomainError("NOT_FOUND", "Member not found", "MEMBER_NOT_FOUND");
  await ctx.db.transaction(async (tx) => {
    await tx.update(actors).set({ dmsDisabledByAdmin: input.disabled, updatedAt: new Date() }).where(eq(actors.id, input.actorId));
    await audit(ctx, tx, input.disabled ? "members.dms_disabled" : "members.dms_enabled", "actor", input.actorId);
  });
  return { ok: true as const, disabled: input.disabled };
}
