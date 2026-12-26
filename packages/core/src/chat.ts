import { and, asc, desc, eq, gt, gte, ilike, inArray, isNotNull, isNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import { previewText } from "@terminus/contract/richtext";
import { schema, type Db } from "@terminus/db";
import { DomainError, type Ctx } from "./context";
import { assertScope, isStaff, levelLock, loadSpaceAccess, moderatesSpace, spaceAudience, viewableSpaceIds } from "./permissions";
import { loadActorSummaries } from "./actors";
import { summarizeReactions } from "./reactions";
import { audit, notify } from "./audit";
import { linkMentions } from "./mentions";
import { groupMentions, mentionedActorIds, toPlainText, validateRichText } from "./richtext";
import { blockPairs, dmRestriction, dmStates, hasWrittenIn, isHumanStaff, isUnclaimed, loadDmCommunity, loadDmProfiles, ownDmBlock, restrictionError, type DmRestriction } from "./dm-safety";
import { agentDmNeedsApproval } from "./agents";
import { isLiveEvent, type ChatEvent, type ViewerChatEvent } from "./realtime";
import { assertNoBlockedWords, memberRestrictions } from "./moderation";
import { savedIds } from "./saved-flags";
import { blockedByViewer, notBlockedByViewer } from "./blocks";

const { actors, chatMessages, chatParticipants, chatReadStates, chatRooms, chatThreadFollows, notifications, spaceMembers, spaces } = schema;
type RoomRow = typeof chatRooms.$inferSelect;
type MessageRow = typeof chatMessages.$inferSelect;
type SpaceRow = typeof spaces.$inferSelect;
type RichText = MessageRow["body"];

/** A group DM holds at most this many people, its creator included. */
export const GROUP_DM_MAX = 10;

/** What the viewer may do in a room they can read. */
export type RoomAccess = {
  room: RoomRow;
  space: SpaceRow | null;
  /** Ids of the people in a DM or group DM (empty for chat spaces). */
  participantIds: string[];
  canWrite: boolean;
  /** Moderates the room: deletes others' messages, pins (chat spaces: community or space admins and moderators, people only). */
  canModerate: boolean;
  /** DMs: why the viewer cannot write (blocked, DMs off, …). */
  restriction: DmRestriction | null;
  /** With `level_too_low`: the level that unlocks writing here. */
  requiredLevel?: number | null;
  /** Chat spaces that hide history from new members: the viewer sees messages from this time on. */
  since: Date | null;
};

type SpaceRoomAccess = Pick<RoomAccess, "canWrite" | "canModerate" | "since">;

/**
 * Chat-space access on top of the space's: with "new members can see history" off, members see what
 * was written after they joined (moderators see everything; visitors of an open space, from now on).
 */
async function spaceRoomAccess(ctx: Ctx, space: SpaceRow, canWrite: boolean): Promise<SpaceRoomAccess> {
  const canModerate = ctx.viewer.kind === "human" && (await moderatesSpace(ctx, space.id));
  let since: Date | null = null;
  if (!space.chatHistoryVisible && !canModerate) {
    const [m] = await ctx.db
      .select({ joinedAt: spaceMembers.joinedAt })
      .from(spaceMembers)
      .where(and(eq(spaceMembers.spaceId, space.id), eq(spaceMembers.actorId, ctx.viewer.id)));
    since = m?.joinedAt ?? new Date();
  }
  return { canWrite, canModerate, since };
}

const visibleSince = (access: Pick<RoomAccess, "since">): SQL | undefined => (access.since ? gte(chatMessages.createdAt, access.since) : undefined);

export const dmKey = (a: string, b: string) => [a, b].sort().join(":");

function publish(ctx: Ctx, event: Omit<ChatEvent, "actorId">) {
  ctx.realtime?.publish(ctx.viewer.communityId, { ...event, actorId: ctx.viewer.id });
}

/** The room of a chat space, created the first time anyone needs it. */
export async function spaceRoomFor(ctx: Ctx, space: SpaceRow) {
  if (space.type !== "chat") throw new DomainError("BAD_REQUEST", "This space is not a chat space", "SPACE_NOT_CHAT_SPACE");
  await ctx.db.insert(chatRooms).values({ communityId: space.communityId, kind: "space", spaceId: space.id }).onConflictDoNothing();
  const [room] = await ctx.db.select().from(chatRooms).where(eq(chatRooms.spaceId, space.id));
  return room!;
}

/**
 * A room the viewer may read. Chat spaces follow the space (open, joined, or staff; private spaces answer
 * FORBIDDEN and secret ones NOT_FOUND, as everywhere). DMs and group DMs are for their participants only,
 * and look like nothing at all to anyone else.
 */
export async function loadRoom(ctx: Ctx, roomId: string): Promise<RoomAccess> {
  const [room] = await ctx.db.select().from(chatRooms).where(and(eq(chatRooms.id, roomId), eq(chatRooms.communityId, ctx.viewer.communityId)));
  if (!room) throw new DomainError("NOT_FOUND", "Conversation not found", "CONVERSATION_NOT_FOUND");
  if (room.kind === "space") {
    assertScope(ctx, "chat.read", room.spaceId!);
    const access = await loadSpaceAccess(ctx, room.spaceId!);
    const roomAccess = await spaceRoomAccess(ctx, access.space, access.canWrite);
    const gate = await chatGate(ctx, access.space, access.canWrite);
    return { room, space: access.space, participantIds: [], ...roomAccess, ...gate, canWrite: roomAccess.canWrite && !gate.restriction };
  }
  assertScope(ctx, "chat.read");
  const participants = await ctx.db.select({ actorId: chatParticipants.actorId }).from(chatParticipants).where(eq(chatParticipants.roomId, room.id));
  const participantIds = participants.map((p) => p.actorId);
  if (!participantIds.includes(ctx.viewer.id)) throw new DomainError("NOT_FOUND", "Conversation not found", "CONVERSATION_NOT_FOUND");
  const state = (await dmStates(ctx, [{ id: room.id, kind: room.kind, createdById: room.createdById, participantIds }])).get(room.id)!;
  // Turning DMs off hides conversations (except those with admins and moderators).
  if (state.hidden) throw new DomainError("NOT_FOUND", "Conversation not found", "CONVERSATION_NOT_FOUND");
  return { room, space: null, participantIds, canWrite: !state.restriction, canModerate: false, restriction: state.restriction, since: null };
}

/**
 * Why a member who may write in a chat space cannot right now: flagged "no chat" (they still read it; staff
 * are never flagged), or below the space's level gate.
 */
async function chatGate(ctx: Ctx, space: SpaceRow, canWrite: boolean): Promise<Pick<RoomAccess, "restriction" | "requiredLevel">> {
  if (!canWrite) return { restriction: null, requiredLevel: null };
  if (!isStaff(ctx) && (await memberRestrictions(ctx.db, ctx.viewer.id)).chatDisabled) return { restriction: "chat_disabled", requiredLevel: null };
  const lock = await levelLock(ctx, space.writeMinLevel);
  return lock ? { restriction: "level_too_low", requiredLevel: lock.requiredLevel } : { restriction: null, requiredLevel: null };
}

export async function loadWritableRoom(ctx: Ctx, roomId: string) {
  const access = await loadRoom(ctx, roomId);
  assertScope(ctx, "chat.write", access.room.spaceId ?? undefined);
  if (access.restriction) throw restrictionError(access.restriction);
  if (!access.canWrite) throw new DomainError("FORBIDDEN", "Join the space to chat", "JOIN_SPACE_CHAT");
  return access;
}

async function getMessageRow(ctx: Ctx, messageId: string) {
  const [message] = await ctx.db.select().from(chatMessages).where(eq(chatMessages.id, messageId));
  if (!message) throw new DomainError("NOT_FOUND", "Message not found", "MESSAGE_NOT_FOUND");
  const access = await loadRoom(ctx, message.roomId);
  if (access.since && message.createdAt < access.since) throw new DomainError("NOT_FOUND", "Message not found", "MESSAGE_NOT_FOUND");
  return { message, access };
}

// --- Conversations -------------------------------------------------------------------------------

/** Unread messages per room: written by others after the viewer's read marker. */
async function unreadCounts(ctx: Ctx, roomIds: string[], since: Map<string, Date> = new Map()) {
  if (roomIds.length === 0) return new Map<string, number>();
  const limited = [...since.entries()];
  const rows = await ctx.db
    .select({ roomId: chatMessages.roomId, n: sql<number>`count(*)::int` })
    .from(chatMessages)
    .leftJoin(chatReadStates, and(eq(chatReadStates.roomId, chatMessages.roomId), eq(chatReadStates.actorId, ctx.viewer.id)))
    .where(
      and(
        inArray(chatMessages.roomId, roomIds),
        ne(chatMessages.authorId, ctx.viewer.id),
        isNull(chatMessages.deletedAt),
        notBlockedByViewer(ctx, chatMessages.authorId),
        or(isNull(chatReadStates.lastReadMessageId), gt(chatMessages.id, chatReadStates.lastReadMessageId)),
        // Messages from before a hidden history do not count.
        ...limited.map(([roomId, from]) => or(ne(chatMessages.roomId, roomId), gte(chatMessages.createdAt, from))),
      ),
    )
    .groupBy(chatMessages.roomId);
  return new Map(rows.map((r) => [r.roomId, r.n]));
}

type RoomState = Pick<RoomAccess, "canWrite" | "canModerate" | "since" | "restriction" | "requiredLevel">;

async function hydrateRooms(ctx: Ctx, rooms: RoomRow[], access: Map<string, RoomState>) {
  const ids = rooms.map((r) => r.id);
  const spaceIds = rooms.map((r) => r.spaceId).filter((id): id is string => !!id);
  const [participants, lastMessages, unread, spaceRows] = await Promise.all([
    ids.length ? ctx.db.select().from(chatParticipants).where(inArray(chatParticipants.roomId, ids)) : [],
    ids.length
      ? ctx.db
          .selectDistinctOn([chatMessages.roomId])
          .from(chatMessages)
          .where(and(inArray(chatMessages.roomId, ids), isNull(chatMessages.parentId), isNull(chatMessages.deletedAt), notBlockedByViewer(ctx, chatMessages.authorId)))
          .orderBy(chatMessages.roomId, desc(chatMessages.id))
      : [],
    unreadCounts(ctx, ids, new Map([...access].filter(([, a]) => a.since).map(([id, a]) => [id, a.since!]))),
    spaceIds.length
      ? ctx.db
          .select({ id: spaces.id, name: spaces.name, emoji: spaces.emoji, visibility: spaces.visibility })
          .from(spaces)
          .where(inArray(spaces.id, spaceIds))
      : [],
  ]);
  const actorMap = await loadActorSummaries(ctx, [...participants.map((p) => p.actorId), ...lastMessages.map((m) => m.authorId)]);
  const profiles = await loadDmProfiles(ctx, participants.map((p) => p.actorId));
  // DMs below the community's level gate say which level unlocks them.
  const dmMinLevel = [...access.values()].some((a) => a.restriction === "level_too_low" && !a.requiredLevel) ? (await loadDmCommunity(ctx)).dmMinLevel : null;
  const spaceMap = new Map(spaceRows.map((s) => [s.id, s]));
  const lastMap = new Map(lastMessages.map((m) => [m.roomId, m]));
  return rooms.map((r) => {
    const state = access.get(r.id);
    const lastRow = lastMap.get(r.id);
    const last = lastRow && (!state?.since || lastRow.createdAt >= state.since) ? lastRow : undefined;
    const people = participants.filter((p) => p.roomId === r.id);
    const unreadCount = unread.get(r.id) ?? 0;
    return {
      id: r.id,
      kind: r.kind,
      title: r.title,
      space: r.spaceId ? (spaceMap.get(r.spaceId) ?? null) : null,
      participants: people.map((p) => ({ ...actorMap.get(p.actorId)!, role: p.role, staff: !!profiles.get(p.actorId) && isHumanStaff(profiles.get(p.actorId)!) })),
      lastMessage: last ? { id: last.id, author: actorMap.get(last.authorId)!, excerpt: previewText(last.bodyText).slice(0, 140), createdAt: last.createdAt } : null,
      lastMessageAt: r.lastMessageAt,
      unreadCount,
      muted: people.some((p) => p.actorId === ctx.viewer.id && p.mutedAt !== null),
      // The automatic welcome DM stays on top of the inbox until it is read.
      pinned: unreadCount > 0 && people.some((p) => p.actorId === ctx.viewer.id && p.pinnedUntilRead),
      canWrite: state?.canWrite ?? false,
      canModerate: state?.canModerate ?? false,
      restriction: state?.restriction ?? null,
      requiredLevel: state?.restriction === "level_too_low" ? (state.requiredLevel ?? dmMinLevel) : null,
      createdAt: r.createdAt,
    };
  });
}

export type Conversation = Awaited<ReturnType<typeof hydrateRooms>>[number];

export async function getConversation(ctx: Ctx, roomId: string) {
  const access = await loadRoom(ctx, roomId);
  const [conversation] = await hydrateRooms(ctx, [access.room], new Map([[roomId, access]]));
  return conversation!;
}

/**
 * The viewer's inbox: their DMs and group DMs, and the chat spaces they belong to, most recent first.
 * `agents` keeps conversations with an agent in them; `unread` those with unread messages.
 */
export async function listConversations(ctx: Ctx, input: { filter?: "all" | "unread" | "agents" } = {}) {
  assertScope(ctx, "chat.read");
  const chatSpaces = await ctx.db
    .select({ space: spaces })
    .from(spaceMembers)
    .innerJoin(spaces, eq(spaces.id, spaceMembers.spaceId))
    .where(
      and(eq(spaceMembers.actorId, ctx.viewer.id), eq(spaces.type, "chat"), eq(spaces.communityId, ctx.viewer.communityId), isNull(spaces.deletedAt)),
    );
  // API keys limited to some spaces see only those chat spaces.
  const allowed = chatSpaces.filter(({ space }) => !ctx.viewer.scopes?.spaceIds || ctx.viewer.scopes.spaceIds.includes(space.id));
  const spaceRooms = await Promise.all(allowed.map(({ space }) => spaceRoomFor(ctx, space)));
  const dmRooms = await ctx.db
    .select({ room: chatRooms })
    .from(chatParticipants)
    .innerJoin(chatRooms, eq(chatRooms.id, chatParticipants.roomId))
    .where(and(eq(chatParticipants.actorId, ctx.viewer.id), eq(chatRooms.communityId, ctx.viewer.communityId)));
  const states = await spaceRoomStates(ctx, spaceRooms, new Map(allowed.map(({ space }) => [space.id, space])));
  const participants = dmRooms.length
    ? await ctx.db.select().from(chatParticipants).where(inArray(chatParticipants.roomId, dmRooms.map((r) => r.room.id)))
    : [];
  const dm = await dmStates(
    ctx,
    dmRooms.map(({ room }) => ({
      id: room.id,
      kind: room.kind as "dm" | "group",
      createdById: room.createdById,
      participantIds: participants.filter((p) => p.roomId === room.id).map((p) => p.actorId),
    })),
  );
  for (const [id, d] of dm) states.set(id, { canWrite: !d.restriction, canModerate: false, since: null, restriction: d.restriction });
  // Conversations hidden by turning DMs off stay out of the inbox.
  const rooms = [...spaceRooms, ...dmRooms.map((r) => r.room).filter((r) => !dm.get(r.id)?.hidden)];
  const items = (await hydrateRooms(ctx, rooms, states))
    .filter((c) => {
      if (input.filter === "unread") return c.unreadCount > 0;
      if (input.filter === "agents") return c.participants.some((p) => p.kind === "agent" && p.id !== ctx.viewer.id);
      return true;
    })
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || (b.lastMessageAt ?? b.createdAt).getTime() - (a.lastMessageAt ?? a.createdAt).getTime());
  return { items, unreadTotal: items.reduce((n, c) => n + (c.muted ? 0 : c.unreadCount), 0) };
}

async function spaceRoomStates(ctx: Ctx, rooms: RoomRow[], spaceById: Map<string, SpaceRow>) {
  const out = new Map<string, RoomState>();
  for (const room of rooms) {
    // Listed chat spaces are ones the viewer is a member of.
    const space = spaceById.get(room.spaceId!)!;
    const canWrite = (await loadSpaceAccess(ctx, space.id)).canWrite;
    const gate = await chatGate(ctx, space, canWrite);
    out.set(room.id, { ...(await spaceRoomAccess(ctx, space, canWrite)), ...gate, canWrite: canWrite && !gate.restriction });
  }
  return out;
}

/** A chat space's room, for anyone who can read the space. */
export async function getSpaceConversation(ctx: Ctx, spaceId: string) {
  assertScope(ctx, "chat.read", spaceId);
  const { space } = await loadSpaceAccess(ctx, spaceId);
  const room = await spaceRoomFor(ctx, space);
  return getConversation(ctx, room.id);
}

/** Active members and agents of the community, other than the viewer. */
async function activeActors(ctx: Ctx, ids: string[]) {
  if (ids.length === 0) return [];
  return ctx.db
    .select()
    .from(actors)
    .where(and(inArray(actors.id, ids), eq(actors.communityId, ctx.viewer.communityId), eq(actors.status, "active"), ne(actors.id, ctx.viewer.id)));
}

/** People to start a conversation with: active members and agents, matched on name or handle. */
export async function listChatPeople(ctx: Ctx, input: { q?: string; limit: number }) {
  assertScope(ctx, "chat.read");
  const q = input.q?.trim();
  const pattern = q ? `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
  const rows = await ctx.db
    .select({ id: actors.id, kind: actors.kind, handle: actors.handle, displayName: actors.displayName, avatarUrl: actors.avatarUrl, headline: actors.headline })
    .from(actors)
    .where(
      and(
        eq(actors.communityId, ctx.viewer.communityId),
        eq(actors.status, "active"),
        ne(actors.id, ctx.viewer.id),
        or(isNotNull(actors.userId), isNull(actors.importedFrom)),
        // Members who chose not to be listed stay out of people search (except for staff); their profile can still message them.
        isStaff(ctx) ? undefined : eq(actors.showInDirectory, true),
        pattern ? or(ilike(actors.displayName, pattern), ilike(actors.handle, pattern)) : undefined,
      ),
    )
    .orderBy(asc(actors.displayName))
    .limit(input.limit);
  const [profiles, community, blocks] = await Promise.all([
    loadDmProfiles(ctx, [ctx.viewer.id, ...rows.map((r) => r.id)]),
    loadDmCommunity(ctx),
    blockPairs(ctx, rows.map((r) => r.id)),
  ]);
  const me = profiles.get(ctx.viewer.id)!;
  // A hint for pickers; opening the conversation re-checks (an agent may still write where the member wrote first).
  return {
    items: rows.map((r) => ({ ...r, restriction: dmRestriction(me, profiles.get(r.id)!, community, { blocks, toHasWritten: false }) })),
  };
}

/** The 1:1 conversation with someone (a member or an agent), started if there is none yet. */
export async function openDm(ctx: Ctx, input: { actorId: string }) {
  assertScope(ctx, "chat.write");
  if (input.actorId === ctx.viewer.id) throw new DomainError("BAD_REQUEST", "You cannot message yourself", "CANNOT_MESSAGE_YOURSELF");
  const [other] = await activeActors(ctx, [input.actorId]);
  if (!other) throw new DomainError("NOT_FOUND", "Member not found", "MEMBER_NOT_FOUND");
  const key = dmKey(ctx.viewer.id, other.id);
  const [existing] = await ctx.db.select().from(chatRooms).where(and(eq(chatRooms.communityId, ctx.viewer.communityId), eq(chatRooms.dmKey, key)));
  if (existing) {
    // An existing conversation opens even when nobody can write in it (it says why), unless it is hidden.
    const [me] = (await loadDmProfiles(ctx, [ctx.viewer.id])).values();
    const own = ownDmBlock(me!, await loadDmCommunity(ctx));
    if (own && !isHumanStaff(other)) throw restrictionError(own);
    return getConversation(ctx, existing.id);
  }
  const profiles = await loadDmProfiles(ctx, [ctx.viewer.id, other.id]);
  const restriction = dmRestriction(profiles.get(ctx.viewer.id)!, profiles.get(other.id)!, await loadDmCommunity(ctx), {
    blocks: await blockPairs(ctx, [other.id]),
    toHasWritten: false,
  });
  if (restriction) throw restrictionError(restriction);
  const roomId = await ctx.db.transaction(async (tx) => {
    const [room] = await tx
      .insert(chatRooms)
      .values({ communityId: ctx.viewer.communityId, kind: "dm", dmKey: key, createdById: ctx.viewer.id })
      .onConflictDoNothing()
      .returning();
    if (!room) return null; // Started by the other person at the same moment.
    await tx.insert(chatParticipants).values([
      { roomId: room.id, actorId: ctx.viewer.id },
      { roomId: room.id, actorId: other.id },
    ]);
    await audit(ctx, tx, "chat.dm_started", "chat_room", room.id, { with: other.id });
    return room.id;
  });
  if (roomId) return getConversation(ctx, roomId);
  const [raced] = await ctx.db.select().from(chatRooms).where(and(eq(chatRooms.communityId, ctx.viewer.communityId), eq(chatRooms.dmKey, key)));
  return getConversation(ctx, raced!.id);
}

/**
 * A group DM with up to nine other people. People add people: a member cannot pull an agent into a
 * group DM (agents talk 1:1). An agent may itself start a group, e.g. to connect members it helped.
 */
export async function createGroupDm(ctx: Ctx, input: { actorIds: string[]; title?: string | null }) {
  assertScope(ctx, "chat.write");
  const ids = [...new Set(input.actorIds)].filter((id) => id !== ctx.viewer.id);
  if (ids.length < 2) throw new DomainError("BAD_REQUEST", "A group DM needs at least two other people; message one person directly instead", "GROUP_DM_NEEDS_LEAST_TWO_OTHER");
  if (ids.length + 1 > GROUP_DM_MAX) throw new DomainError("BAD_REQUEST", `A group DM holds at most ${GROUP_DM_MAX} people`, "GROUP_DM_TOO_LARGE", { max: GROUP_DM_MAX });
  const others = await activeActors(ctx, ids);
  if (others.length !== ids.length) throw new DomainError("NOT_FOUND", "Member not found", "MEMBER_NOT_FOUND");
  if (others.some((a) => a.kind === "agent")) throw new DomainError("BAD_REQUEST", "Agents cannot be added to group DMs", "AGENTS_CANNOT_ADDED_GROUP_DMS");
  // Group DMs follow everyone's DM switches (blocks apply to 1:1 DMs only). A group started by staff reaches everyone.
  const [profiles, community] = await Promise.all([loadDmProfiles(ctx, [ctx.viewer.id, ...ids]), loadDmCommunity(ctx)]);
  const me = profiles.get(ctx.viewer.id)!;
  if (ids.some((id) => isUnclaimed(profiles.get(id)!))) throw restrictionError("recipient_unclaimed");
  if (!isHumanStaff(me)) {
    const own = ownDmBlock(me, community);
    if (own) throw restrictionError(own);
    if (me.kind === "human" && community.dmMinDaysSinceJoin > 0 && Date.now() - me.joinedAt.getTime() < community.dmMinDaysSinceJoin * 86_400_000) {
      throw restrictionError("too_new");
    }
    if (me.kind === "human" && community.dmMinLevel > 1 && me.level < community.dmMinLevel) throw restrictionError("level_too_low");
    for (const id of ids) {
      const p = profiles.get(id)!;
      if (ownDmBlock(p, community)) throw new DomainError("FORBIDDEN", "Someone in this group has turned off direct messages", "SOMEONE_GROUP_HAS_TURNED_OFF_DIRECT");
      if (me.kind === "agent" && !p.allowAgentDms) throw restrictionError("agent_not_invited");
    }
  }
  const roomId = await ctx.db.transaction(async (tx) => {
    const [room] = await tx
      .insert(chatRooms)
      .values({ communityId: ctx.viewer.communityId, kind: "group", title: input.title?.trim() || null, createdById: ctx.viewer.id })
      .returning();
    await tx.insert(chatParticipants).values([
      { roomId: room!.id, actorId: ctx.viewer.id, role: "admin" as const },
      ...others.map((a) => ({ roomId: room!.id, actorId: a.id })),
    ]);
    await audit(ctx, tx, "chat.group_created", "chat_room", room!.id, { with: ids });
    return room!.id;
  });
  publish(ctx, { type: "room.updated", roomId });
  return getConversation(ctx, roomId);
}

/** Leave a group DM. Its messages stay for the others. */
export async function leaveConversation(ctx: Ctx, roomId: string) {
  const { room } = await loadRoom(ctx, roomId);
  assertScope(ctx, "chat.write");
  if (room.kind !== "group") throw new DomainError("BAD_REQUEST", "Only group DMs can be left", "GROUP_DMS_LEFT");
  await ctx.db.transaction(async (tx) => {
    await tx.delete(chatParticipants).where(and(eq(chatParticipants.roomId, room.id), eq(chatParticipants.actorId, ctx.viewer.id)));
    await tx.delete(chatReadStates).where(and(eq(chatReadStates.roomId, room.id), eq(chatReadStates.actorId, ctx.viewer.id)));
    await audit(ctx, tx, "chat.group_left", "chat_room", room.id);
  });
  publish(ctx, { type: "room.updated", roomId: room.id });
  return { ok: true as const };
}

/** Only the caller's participant preference changes; muting never marks messages read. */
async function setConversationMuted(ctx: Ctx, roomId: string, muted: boolean) {
  const { room } = await loadRoom(ctx, roomId);
  assertScope(ctx, "chat.write");
  await ctx.db.transaction(async (tx) => {
    const [participant] = await tx.update(chatParticipants)
      .set({ mutedAt: muted ? new Date() : null })
      .where(and(eq(chatParticipants.roomId, room.id), eq(chatParticipants.actorId, ctx.viewer.id)))
      .returning({ actorId: chatParticipants.actorId });
    if (!participant) throw new DomainError("NOT_FOUND", "Conversation not found", "CONVERSATION_NOT_FOUND");
    await audit(ctx, tx, muted ? "chat.muted" : "chat.unmuted", "chat_room", room.id);
  });
  publish(ctx, { type: "room.updated", roomId: room.id });
  return { ok: true as const };
}

export const muteConversation = (ctx: Ctx, roomId: string) => setConversationMuted(ctx, roomId, true);
export const unmuteConversation = (ctx: Ctx, roomId: string) => setConversationMuted(ctx, roomId, false);

// --- Messages ------------------------------------------------------------------------------------

async function hydrateMessages(ctx: Ctx, rows: MessageRow[], access: RoomAccess) {
  const ids = rows.map((r) => r.id);
  const [actorMap, reactionMap, replies, saved] = await Promise.all([
    loadActorSummaries(ctx, rows.flatMap((r) => [r.authorId, r.viaAgentId])),
    summarizeReactions(ctx, "message", ids),
    ids.length
      ? ctx.db
          .select({ parentId: chatMessages.parentId, n: sql<number>`count(*)::int`, last: sql<string>`max(${chatMessages.createdAt})` })
          .from(chatMessages)
          .where(and(inArray(chatMessages.parentId, ids), isNull(chatMessages.deletedAt), notBlockedByViewer(ctx, chatMessages.authorId)))
          .groupBy(chatMessages.parentId)
      : [],
    savedIds(ctx, "message", ids),
  ]);
  const replyMap = new Map(replies.map((r) => [r.parentId!, r]));
  const empty: RichText = { type: "doc", content: [] };
  return rows.map((r) => {
    const deleted = r.deletedAt !== null;
    const reply = replyMap.get(r.id);
    return {
      id: r.id,
      roomId: r.roomId,
      parentId: r.parentId,
      // Deleted messages keep their place in the conversation, without their content.
      body: deleted ? empty : r.body,
      bodyText: deleted ? "" : r.bodyText,
      deleted,
      author: actorMap.get(r.authorId)!,
      viaAgent: r.viaAgentId ? (actorMap.get(r.viaAgentId) ?? null) : null,
      createdAt: r.createdAt,
      editedAt: r.editedAt,
      pinnedAt: r.pinnedAt,
      replyCount: reply?.n ?? 0,
      lastReplyAt: reply ? new Date(reply.last) : null,
      reactions: deleted ? [] : (reactionMap.get(r.id) ?? []),
      canEdit: !deleted && r.authorId === ctx.viewer.id && access.canWrite,
      canDelete: !deleted && (r.authorId === ctx.viewer.id || access.canModerate),
      bookmarked: saved.has(r.id),
    };
  });
}

export type ChatMessage = Awaited<ReturnType<typeof hydrateMessages>>[number];

/**
 * Top-level messages of a room, newest first (clients show them bottom-up); `cursor` pages back in time.
 * Deleted messages stay only when they started a thread.
 */
export async function listMessages(ctx: Ctx, input: { roomId: string; cursor?: string; limit: number }) {
  const access = await loadRoom(ctx, input.roomId);
  const hasReplies = sql`exists (select 1 from ${chatMessages} r where r.parent_id = ${chatMessages.id} and r.deleted_at is null)`;
  const rows = await ctx.db
    .select()
    .from(chatMessages)
    .where(
      and(
        eq(chatMessages.roomId, access.room.id),
        isNull(chatMessages.parentId),
        or(isNull(chatMessages.deletedAt), hasReplies),
        visibleSince(access),
        notBlockedByViewer(ctx, chatMessages.authorId),
        input.cursor ? lt(chatMessages.id, input.cursor) : undefined,
      ),
    )
    .orderBy(desc(chatMessages.id))
    .limit(input.limit + 1);
  const items = rows.slice(0, input.limit);
  return { items: await hydrateMessages(ctx, items, access), nextCursor: rows.length > input.limit ? items.at(-1)!.id : null };
}

/** A thread: the message it hangs off and its replies, oldest first. */
export async function getThread(ctx: Ctx, input: { messageId: string; cursor?: string; limit: number }) {
  const { message, access } = await getMessageRow(ctx, input.messageId);
  const root = message.parentId ? (await getMessageRow(ctx, message.parentId)).message : message;
  if (access.since && root.createdAt < access.since) throw new DomainError("NOT_FOUND", "Message not found", "MESSAGE_NOT_FOUND");
  if ((await blockedByViewer(ctx)).has(root.authorId)) throw new DomainError("NOT_FOUND", "Message not found", "MESSAGE_NOT_FOUND");
  const rows = await ctx.db
    .select()
    .from(chatMessages)
    .where(
      and(
        eq(chatMessages.parentId, root.id),
        isNull(chatMessages.deletedAt),
        visibleSince(access),
        notBlockedByViewer(ctx, chatMessages.authorId),
        input.cursor ? gt(chatMessages.id, input.cursor) : undefined,
      ),
    )
    .orderBy(asc(chatMessages.id))
    .limit(input.limit + 1);
  const replies = rows.slice(0, input.limit);
  const [[hydratedRoot, ...hydrated], [follow]] = await Promise.all([
    hydrateMessages(ctx, [root, ...replies], access),
    ctx.db
      .select({ following: chatThreadFollows.following })
      .from(chatThreadFollows)
      .where(and(eq(chatThreadFollows.rootId, root.id), eq(chatThreadFollows.actorId, ctx.viewer.id))),
  ]);
  return { root: hydratedRoot!, items: hydrated, nextCursor: rows.length > input.limit ? replies.at(-1)!.id : null, following: follow?.following ?? false };
}

/**
 * Who hears about a new message. DMs: the other people, once per batch of unread messages (no
 * notification while one is still unread). Everywhere: people @mentioned who can read the room, and
 * in threads, the thread's author and everyone who replied before.
 */
async function recipientsFor(ctx: Ctx, access: RoomAccess, body: RichText, root: MessageRow | null) {
  const { room, space } = access;
  const audience = async (ids: string[], opts: { membersOnly?: boolean } = {}) =>
    space ? spaceAudience(ctx, space, ids, opts) : ids.filter((id) => access.participantIds.includes(id) && id !== ctx.viewer.id);
  const mentioned = await audience(mentionedActorIds(body), { membersOnly: true });

  let replied: string[] = [];
  if (root) {
    const earlier = await ctx.db
      .selectDistinct({ authorId: chatMessages.authorId })
      .from(chatMessages)
      .where(and(eq(chatMessages.parentId, root.id), isNull(chatMessages.deletedAt)));
    // People who unfollowed the thread no longer hear about its replies (mentions still reach them).
    const unfollowed = await ctx.db
      .select({ actorId: chatThreadFollows.actorId })
      .from(chatThreadFollows)
      .where(and(eq(chatThreadFollows.rootId, root.id), eq(chatThreadFollows.following, false)));
    const quiet = new Set(unfollowed.map((u) => u.actorId));
    replied = (await audience([root.authorId, ...earlier.map((r) => r.authorId)])).filter((id) => !quiet.has(id));
  }

  let direct: string[] = [];
  if (room.kind !== "space") {
    const others = access.participantIds.filter((id) => id !== ctx.viewer.id);
    // Silent messages received while muted must not prevent the next message after unmuting
    // from notifying. Batch against notifications about unread messages, not silent history.
    const outstanding = others.length ? await ctx.db.selectDistinct({ recipientId: notifications.recipientId })
      .from(notifications)
      .innerJoin(chatMessages, eq(chatMessages.id, notifications.subjectId))
      .leftJoin(chatReadStates, and(eq(chatReadStates.roomId, room.id), eq(chatReadStates.actorId, notifications.recipientId)))
      .where(and(
        eq(chatMessages.roomId, room.id), isNull(chatMessages.deletedAt),
        eq(notifications.subjectType, "message"),
        or(isNull(chatReadStates.lastReadMessageId), gt(chatMessages.id, chatReadStates.lastReadMessageId)),
        inArray(notifications.recipientId, others),
        inArray(notifications.type, ["message.dm", "message.group", "message.mentioned", "message.group_mentioned", "message.replied"]),
      )) : [];
    const alreadyNotified = new Set(outstanding.map((n) => n.recipientId));
    direct = others.filter((id) => !alreadyNotified.has(id));
  }
  const skip = new Set([...mentioned, ...replied]);
  return { mentioned, replied: replied.filter((id) => !mentioned.includes(id)), direct: direct.filter((id) => !skip.has(id)) };
}

/**
 * @everyone / @all (chat spaces and group DMs) and @space (chat spaces) notify the whole room. They work
 * in top-level messages only, never in threads, and only for the people who run the room: in chat
 * spaces, community or space admins and moderators; in group DMs, the group's creator or community
 * admins and moderators. Agents cannot use them (mass messages need a person). Elsewhere (1:1 DMs)
 * the words are plain text. Members' mention preferences will apply once notification settings exist.
 */
async function groupMentionAudience(ctx: Ctx, access: RoomAccess, body: RichText, root: MessageRow | null) {
  const { room, space } = access;
  const used = groupMentions(body).filter((m) => (room.kind === "space" ? true : room.kind === "group" && m !== "space"));
  if (used.length === 0) return [];
  const label = `@${used[0]}`;
  if (root) throw new DomainError("BAD_REQUEST", `${label} only works in top-level messages, not in threads`, "GROUP_MENTION_TOP_LEVEL_ONLY", { mention: label });
  if (ctx.viewer.kind !== "human") throw new DomainError("FORBIDDEN", `Agents cannot use ${label}`, "AGENTS_CANNOT_USE_MENTION", { mention: label });
  const staff = isStaff(ctx);
  const allowed = room.kind === "space" ? access.canModerate : staff || room.createdById === ctx.viewer.id;
  if (!allowed) throw new DomainError("FORBIDDEN", `Only admins and moderators can use ${label}`, "STAFF_ONLY_MENTION", { mention: label });
  if (room.kind === "group") return access.participantIds.filter((id) => id !== ctx.viewer.id);
  const members = await ctx.db
    .select({ id: spaceMembers.actorId })
    .from(spaceMembers)
    .innerJoin(actors, eq(actors.id, spaceMembers.actorId))
    .where(and(eq(spaceMembers.spaceId, space!.id), eq(actors.status, "active"), ne(actors.id, ctx.viewer.id)));
  return members.map((m) => m.id);
}

/** As for posts (`postSentWith`). One deleted since comes back as the placeholder conversations show. */
async function messageSentWith(ctx: Ctx, clientKey: string | undefined) {
  if (!clientKey) return null;
  const [row] = await ctx.db.select().from(chatMessages).where(and(eq(chatMessages.authorId, ctx.viewer.id), eq(chatMessages.clientKey, clientKey)));
  if (!row) return null;
  const access = await loadRoom(ctx, row.roomId);
  assertScope(ctx, "chat.write", access.room.spaceId ?? undefined);
  const [message] = await hydrateMessages(ctx, [row], access);
  return message!;
}

/** A `clientKey` the viewer already used returns the message it created, and does nothing else. */
export async function sendMessage(ctx: Ctx, input: { roomId: string; parentId?: string; body: RichText; clientKey?: string }) {
  const sent = await messageSentWith(ctx, input.clientKey);
  if (sent) return sent;
  const access = await loadWritableRoom(ctx, input.roomId);
  const { room } = access;
  let root: MessageRow | null = null;
  if (input.parentId) {
    const [parent] = await ctx.db.select().from(chatMessages).where(and(eq(chatMessages.id, input.parentId), eq(chatMessages.roomId, room.id)));
    if (!parent || (parent.deletedAt && !parent.parentId)) throw new DomainError("NOT_FOUND", "Message not found", "MESSAGE_NOT_FOUND");
    // One level of threads: replying to a reply joins its thread.
    root = parent.parentId ? ((await ctx.db.select().from(chatMessages).where(eq(chatMessages.id, parent.parentId)))[0] ?? parent) : parent;
  }
  input = { ...input, body: await linkMentions(ctx.db, ctx.viewer.communityId, validateRichText(input.body)) };
  const bodyText = toPlainText(input.body);
  if (!bodyText) throw new DomainError("BAD_REQUEST", "Message is empty", "MESSAGE_EMPTY");
  await assertNoBlockedWords(ctx, bodyText, access.canModerate || isStaff(ctx));
  // Approval rule `chat.dm`: an agent writing to members who have not written to it first asks a person (an approval card).
  if (room.kind !== "space" && agentDmNeedsApproval(ctx)) {
    const others = access.participantIds.filter((id) => id !== ctx.viewer.id);
    for (const id of others) {
      if (!(await hasWrittenIn(ctx, room.id, id))) throw new DomainError("FORBIDDEN", "This agent's DMs need approval: ask with POST /agents/me/dm-requests", "AGENTS_DMS_NEED_APPROVAL_ASK_POST");
    }
  }
  const everyone = await groupMentionAudience(ctx, access, input.body, root);
  const who = await recipientsFor(ctx, access, input.body, root);

  const row = await ctx.db.transaction(async (tx) => {
    const [created] = await tx
      .insert(chatMessages)
      .values({ roomId: room.id, parentId: root?.id ?? null, authorId: ctx.viewer.id, viaAgentId: ctx.viewer.viaAgentId, body: input.body, bodyText, clientKey: input.clientKey })
      .onConflictDoNothing({ target: [chatMessages.authorId, chatMessages.clientKey], where: isNotNull(chatMessages.clientKey) })
      .returning();
    // The same request got here first.
    if (!created) return null;
    await tx.update(chatRooms).set({ lastMessageAt: created.createdAt }).where(eq(chatRooms.id, room.id));
    // Writing in a room means having read it.
    await tx
      .insert(chatReadStates)
      .values({ roomId: room.id, actorId: ctx.viewer.id, lastReadMessageId: created.id })
      .onConflictDoUpdate({ target: [chatReadStates.roomId, chatReadStates.actorId], set: { lastReadMessageId: created.id, updatedAt: new Date() } });
    await audit(ctx, tx, "messages.create", "message", created.id, { roomId: room.id, parentId: root?.id ?? null });
    if (root) await followOnReply(tx, root, created, ctx.viewer.id, who.mentioned);
    const data = { roomId: room.id, roomKind: room.kind, parentId: root?.id ?? null, excerpt: previewText(bodyText).slice(0, 140) };
    const base = { actorId: ctx.viewer.id, subjectType: "message", subjectId: created.id, data };
    const participants = room.kind === "space" ? [] : await tx.select({ actorId: chatParticipants.actorId, mutedAt: chatParticipants.mutedAt })
      .from(chatParticipants).where(eq(chatParticipants.roomId, room.id));
    const muted = new Set(participants.filter((p) => p.mutedAt !== null).map((p) => p.actorId));
    const direct = who.direct.filter((id) => !muted.has(id));
    await notify(tx, { ...base, recipientIds: direct, type: room.kind === "group" ? "message.group" : "message.dm" });
    await notify(tx, { ...base, recipientIds: who.mentioned, type: "message.mentioned" });
    await notify(tx, { ...base, recipientIds: everyone.filter((id) => !who.mentioned.includes(id) && !direct.includes(id)), type: "message.group_mentioned" });
    await notify(tx, { ...base, recipientIds: who.replied.filter((id) => !muted.has(id)), type: "message.replied" });
    return created;
  });
  if (!row) return (await messageSentWith(ctx, input.clientKey))!;
  publish(ctx, { type: "message.created", roomId: room.id, messageId: row.id, parentId: row.parentId });
  const [message] = await hydrateMessages(ctx, [row], access);
  return message!;
}

export async function editMessage(ctx: Ctx, input: { messageId: string; body: RichText }) {
  const { message, access } = await getMessageRow(ctx, input.messageId);
  assertScope(ctx, "chat.write", access.room.spaceId ?? undefined);
  if (message.authorId !== ctx.viewer.id || message.deletedAt) throw new DomainError("FORBIDDEN", "Only the author can edit a message", "AUTHOR_EDIT_MESSAGE");
  if (!access.canWrite) throw new DomainError("FORBIDDEN", "You can no longer write here", "NO_LONGER_WRITE_HERE");
  input = { ...input, body: await linkMentions(ctx.db, ctx.viewer.communityId, validateRichText(input.body)) };
  const bodyText = toPlainText(input.body);
  if (!bodyText) throw new DomainError("BAD_REQUEST", "Message is empty", "MESSAGE_EMPTY");
  await assertNoBlockedWords(ctx, bodyText, access.canModerate || isStaff(ctx));
  const row = await ctx.db.transaction(async (tx) => {
    const [updated] = await tx.update(chatMessages).set({ body: input.body, bodyText, editedAt: new Date() }).where(eq(chatMessages.id, message.id)).returning();
    await audit(ctx, tx, "messages.update", "message", message.id, { roomId: message.roomId });
    return updated!;
  });
  publish(ctx, { type: "message.updated", roomId: message.roomId, messageId: message.id, parentId: message.parentId });
  const [hydrated] = await hydrateMessages(ctx, [row], access);
  return hydrated!;
}

/** The author, or someone who moderates the room. The text is kept for moderation but never shown again. */
export async function deleteMessage(ctx: Ctx, messageId: string) {
  const { message, access } = await getMessageRow(ctx, messageId);
  assertScope(ctx, "chat.write", access.room.spaceId ?? undefined);
  if (message.deletedAt) return { ok: true as const };
  if (message.authorId !== ctx.viewer.id && !access.canModerate) throw new DomainError("FORBIDDEN", "You can only delete your own messages", "DELETE_OWN_MESSAGES");
  await ctx.db.transaction(async (tx) => {
    await tx.update(chatMessages).set({ deletedAt: new Date(), pinnedAt: null, pinnedById: null }).where(eq(chatMessages.id, message.id));
    await audit(ctx, tx, "messages.delete", "message", message.id, { roomId: message.roomId, authorId: message.authorId });
  });
  publish(ctx, { type: "message.deleted", roomId: message.roomId, messageId: message.id, parentId: message.parentId });
  return { ok: true as const };
}

/**
 * Pin or unpin a top-level message. Chat spaces: people who moderate the space (community or space
 * admins and moderators). DMs and group DMs: their participants. Agents never pin.
 */
export async function pinMessage(ctx: Ctx, input: { messageId: string; pinned: boolean }) {
  const { message, access } = await getMessageRow(ctx, input.messageId);
  assertScope(ctx, "chat.pin", access.room.spaceId ?? undefined);
  if (ctx.viewer.kind !== "human") throw new DomainError("FORBIDDEN", "Agents cannot pin messages", "AGENTS_CANNOT_PIN_MESSAGES");
  if (access.room.kind === "space" && !access.canModerate) throw new DomainError("FORBIDDEN", "Only admins and moderators can pin messages", "ADMINS_MODERATORS_PIN_MESSAGES");
  if (message.parentId || message.deletedAt) throw new DomainError("BAD_REQUEST", "Only top-level messages can be pinned", "TOP_LEVEL_MESSAGES_PINNED");
  const row = await ctx.db.transaction(async (tx) => {
    const [updated] = await tx
      .update(chatMessages)
      .set(input.pinned ? { pinnedAt: new Date(), pinnedById: ctx.viewer.id } : { pinnedAt: null, pinnedById: null })
      .where(eq(chatMessages.id, message.id))
      .returning();
    await audit(ctx, tx, input.pinned ? "messages.pin" : "messages.unpin", "message", message.id, { roomId: message.roomId });
    return updated!;
  });
  publish(ctx, { type: "message.updated", roomId: message.roomId, messageId: message.id });
  const [hydrated] = await hydrateMessages(ctx, [row], access);
  return hydrated!;
}

export async function listPinnedMessages(ctx: Ctx, roomId: string) {
  const access = await loadRoom(ctx, roomId);
  const rows = await ctx.db
    .select()
    .from(chatMessages)
    .where(
      and(
        eq(chatMessages.roomId, roomId),
        sql`${chatMessages.pinnedAt} is not null`,
        isNull(chatMessages.deletedAt),
        visibleSince(access),
        notBlockedByViewer(ctx, chatMessages.authorId),
      ),
    )
    .orderBy(desc(chatMessages.pinnedAt))
    .limit(50);
  return { items: await hydrateMessages(ctx, rows, access) };
}

// --- Threads -------------------------------------------------------------------------------------

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * A reply follows its thread for the writer (again, if they had unfollowed) and reads it up to the reply. The thread's
 * starter and people @mentioned in the reply follow it too, unless they unfollowed it before. Written in one statement
 * ordered by actor id so concurrent replies mentioning each other acquire row locks in the same order.
 */
async function followOnReply(tx: Tx, root: MessageRow, reply: MessageRow, writerId: string, mentioned: string[]) {
  const actorIds = [...new Set([writerId, root.authorId, ...mentioned])].sort();
  await tx
    .insert(chatThreadFollows)
    .values(actorIds.map((actorId) => ({ rootId: root.id, actorId, lastReadMessageId: actorId === writerId ? reply.id : null })))
    .onConflictDoUpdate({
      target: [chatThreadFollows.rootId, chatThreadFollows.actorId],
      set: {
        following: sql`case when excluded.actor_id = ${writerId} then true else ${chatThreadFollows.following} end`,
        lastReadMessageId: sql`case when excluded.actor_id = ${writerId} then greatest(${chatThreadFollows.lastReadMessageId}, excluded.last_read_message_id) else ${chatThreadFollows.lastReadMessageId} end`,
        updatedAt: sql`case when excluded.actor_id = ${writerId} then now() else ${chatThreadFollows.updatedAt} end`,
      },
    });
}

/** The top-level message of the thread a message belongs to, in a room the viewer can read. */
async function threadRoot(ctx: Ctx, messageId: string) {
  const { message, access } = await getMessageRow(ctx, messageId);
  const root = message.parentId ? (await getMessageRow(ctx, message.parentId)).message : message;
  return { root, access };
}

async function latestReplyId(ctx: Ctx, rootId: string) {
  const [latest] = await ctx.db.select({ id: chatMessages.id }).from(chatMessages).where(eq(chatMessages.parentId, rootId)).orderBy(desc(chatMessages.id)).limit(1);
  return latest?.id ?? null;
}

/** Follow (read up to now) or unfollow a thread. Unfollowing keeps it out of the thread inbox and quiets reply notifications. */
export async function followThread(ctx: Ctx, input: { messageId: string; following: boolean }) {
  const { root } = await threadRoot(ctx, input.messageId);
  const latest = await latestReplyId(ctx, root.id);
  if (root.deletedAt && input.following && !latest) throw new DomainError("NOT_FOUND", "Message not found", "MESSAGE_NOT_FOUND");
  await ctx.db
    .insert(chatThreadFollows)
    .values({ rootId: root.id, actorId: ctx.viewer.id, following: input.following, lastReadMessageId: latest })
    .onConflictDoUpdate({
      target: [chatThreadFollows.rootId, chatThreadFollows.actorId],
      set: {
        following: input.following,
        ...(input.following ? { lastReadMessageId: sql`greatest(${chatThreadFollows.lastReadMessageId}, excluded.last_read_message_id)` } : {}),
        updatedAt: new Date(),
      },
    });
  ctx.realtime?.publish(ctx.viewer.communityId, { type: "read", roomId: root.roomId, actorId: ctx.viewer.id, messageId: root.id });
  return { following: input.following };
}

/** Read a followed thread up to its latest reply (the marker never moves back). Threads the viewer does not follow have nothing to mark. */
export async function markThreadRead(ctx: Ctx, input: { messageId: string }) {
  const { root } = await threadRoot(ctx, input.messageId);
  const latest = await latestReplyId(ctx, root.id);
  const [follow] = await ctx.db
    .select({ lastRead: chatThreadFollows.lastReadMessageId })
    .from(chatThreadFollows)
    .where(and(eq(chatThreadFollows.rootId, root.id), eq(chatThreadFollows.actorId, ctx.viewer.id)));
  if (latest) {
    const [updated] = await ctx.db
      .update(chatThreadFollows)
      .set({ lastReadMessageId: sql`greatest(${chatThreadFollows.lastReadMessageId}, ${latest}::uuid)`, updatedAt: new Date() })
      .where(and(eq(chatThreadFollows.rootId, root.id), eq(chatThreadFollows.actorId, ctx.viewer.id)))
      .returning({ rootId: chatThreadFollows.rootId });
    if (updated) ctx.realtime?.publish(ctx.viewer.communityId, { type: "read", roomId: root.roomId, actorId: ctx.viewer.id, messageId: root.id });
  }
  return { ok: true as const, previous: follow?.lastRead ?? null };
}

/** How many followed threads the inbox considers (the most recently active ones). */
const THREAD_INBOX_MAX = 500;

async function roomOrNull(ctx: Ctx, roomId: string) {
  try {
    return await loadRoom(ctx, roomId);
  } catch (e) {
    if (e instanceof DomainError) return null;
    throw e;
  }
}

/** Followed top-level threads in this community whose starter the viewer has not blocked. */
const followedThreadWhere = (ctx: Ctx) =>
  and(
    eq(chatThreadFollows.actorId, ctx.viewer.id),
    eq(chatThreadFollows.following, true),
    eq(chatRooms.communityId, ctx.viewer.communityId),
    isNull(chatMessages.parentId),
    notBlockedByViewer(ctx, chatMessages.authorId),
  );

/** True when the thread has at least one live reply by someone else (not blocked) after the viewer's read marker. */
const hasUnreadReply = (ctx: Ctx) =>
  sql`exists (select 1 from ${chatMessages} r where r.parent_id = ${chatThreadFollows.rootId} and r.author_id <> ${ctx.viewer.id} and r.deleted_at is null and ${notBlockedByViewer(ctx, sql`r.author_id`)} and (${chatThreadFollows.lastReadMessageId} is null or r.id > ${chatThreadFollows.lastReadMessageId}))`;

/** How many followed threads the viewer can read now have unread replies (for the Threads badge). */
export async function countUnreadThreads(ctx: Ctx) {
  assertScope(ctx, "chat.read");
  const rows = await ctx.db
    .select({ roomId: chatMessages.roomId, createdAt: chatMessages.createdAt })
    .from(chatThreadFollows)
    .innerJoin(chatMessages, eq(chatMessages.id, chatThreadFollows.rootId))
    .innerJoin(chatRooms, eq(chatRooms.id, chatMessages.roomId))
    .where(and(followedThreadWhere(ctx), hasUnreadReply(ctx)));

  const rooms = new Map<string, RoomAccess | null>();
  let unreadThreads = 0;
  for (const r of rows) {
    if (!rooms.has(r.roomId)) rooms.set(r.roomId, await roomOrNull(ctx, r.roomId));
    const access = rooms.get(r.roomId);
    if (!access || (access.since && r.createdAt < access.since)) continue;
    unreadThreads++;
  }
  return { unreadThreads };
}

/**
 * The cross-room thread inbox: threads the viewer follows (started, replied in, was mentioned in, or followed), latest
 * reply first, in conversations they can read now (leaving a space or a group, or losing access to a private space,
 * hides its threads; hidden chat history hides threads that started before the viewer joined). Threads whose replies
 * were all deleted drop out. `unreadThreads` counts the visible threads with replies by others since the viewer last
 * read them.
 */
export async function listThreads(ctx: Ctx, input: { filter?: "all" | "unread"; cursor?: string; limit: number }) {
  assertScope(ctx, "chat.read");
  const lastReply = sql<string | null>`(select r.id from ${chatMessages} r where r.parent_id = ${chatThreadFollows.rootId} and r.deleted_at is null and ${notBlockedByViewer(ctx, sql`r.author_id`)} order by r.id desc limit 1)`;
  const candidates = await ctx.db
    .select({ root: chatMessages, lastReplyId: lastReply })
    .from(chatThreadFollows)
    .innerJoin(chatMessages, eq(chatMessages.id, chatThreadFollows.rootId))
    .innerJoin(chatRooms, eq(chatRooms.id, chatMessages.roomId))
    .where(and(followedThreadWhere(ctx), input.filter === "unread" ? hasUnreadReply(ctx) : undefined))
    .orderBy(sql`${lastReply} desc nulls last`)
    .limit(THREAD_INBOX_MAX);

  const rooms = new Map<string, RoomAccess | null>();
  const visible: { root: MessageRow; lastReplyId: string; access: RoomAccess }[] = [];
  for (const c of candidates) {
    if (!c.lastReplyId) continue;
    if (!rooms.has(c.root.roomId)) rooms.set(c.root.roomId, await roomOrNull(ctx, c.root.roomId));
    const access = rooms.get(c.root.roomId);
    if (!access || (access.since && c.root.createdAt < access.since)) continue;
    visible.push({ root: c.root, lastReplyId: c.lastReplyId, access });
  }

  const unreadRows = visible.length
    ? await ctx.db
        .select({ rootId: chatMessages.parentId, n: sql<number>`count(*)::int` })
        .from(chatMessages)
        .innerJoin(chatThreadFollows, and(eq(chatThreadFollows.rootId, chatMessages.parentId), eq(chatThreadFollows.actorId, ctx.viewer.id)))
        .where(
          and(
            inArray(chatMessages.parentId, visible.map((v) => v.root.id)),
            ne(chatMessages.authorId, ctx.viewer.id),
            isNull(chatMessages.deletedAt),
            notBlockedByViewer(ctx, chatMessages.authorId),
            or(isNull(chatThreadFollows.lastReadMessageId), gt(chatMessages.id, chatThreadFollows.lastReadMessageId)),
          ),
        )
        .groupBy(chatMessages.parentId)
    : [];
  const unread = new Map(unreadRows.map((r) => [r.rootId!, r.n]));
  const listed = visible.filter((v) => input.filter !== "unread" || (unread.get(v.root.id) ?? 0) > 0);
  // Ids are time-ordered, lowercase hex: string order is the database's order.
  const after = input.cursor ? listed.filter((v) => v.lastReplyId < input.cursor!) : listed;
  const page = after.slice(0, input.limit);

  const byRoom = new Map<string, { access: RoomAccess; roots: MessageRow[] }>();
  for (const v of page) {
    const group = byRoom.get(v.root.roomId) ?? { access: v.access, roots: [] };
    group.roots.push(v.root);
    byRoom.set(v.root.roomId, group);
  }
  const [hydratedRoots, conversations, lastRows] = await Promise.all([
    Promise.all([...byRoom.values()].map(({ access, roots }) => hydrateMessages(ctx, roots, access))).then((groups) => new Map(groups.flat().map((m) => [m.id, m]))),
    hydrateRooms(ctx, [...byRoom.values()].map((g) => g.access.room), new Map([...byRoom].map(([id, g]) => [id, g.access]))).then(
      (list) => new Map(list.map((c) => [c.id, c])),
    ),
    page.length ? ctx.db.select().from(chatMessages).where(inArray(chatMessages.id, page.map((v) => v.lastReplyId))) : [],
  ]);
  const lastById = new Map(lastRows.map((m) => [m.id, m]));
  const authors = await loadActorSummaries(ctx, lastRows.map((m) => m.authorId));
  return {
    items: page.map((v) => {
      const last = lastById.get(v.lastReplyId)!;
      const root = hydratedRoots.get(v.root.id)!;
      return {
        root,
        conversation: conversations.get(v.root.roomId)!,
        replyCount: root.replyCount,
        lastReply: { id: last.id, author: authors.get(last.authorId)!, excerpt: previewText(last.bodyText).slice(0, 140), createdAt: last.createdAt },
        unreadCount: unread.get(v.root.id) ?? 0,
      };
    }),
    nextCursor: after.length > input.limit ? page.at(-1)!.lastReplyId : null,
    unreadThreads: visible.filter((v) => (unread.get(v.root.id) ?? 0) > 0).length,
  };
}

// --- Saved messages (bookmarks) ------------------------------------------------------------------

/** A message the viewer may save: one they can read now that is not deleted. */
export async function messageForSaving(ctx: Ctx, messageId: string) {
  const { message, access } = await getMessageRow(ctx, messageId);
  if (message.deletedAt) throw new DomainError("NOT_FOUND", "Message not found", "MESSAGE_NOT_FOUND");
  return { id: message.id, spaceId: access.room.spaceId };
}

/**
 * Saved messages as the viewer may see them now, by message id: deleted ones, and ones in conversations they can no
 * longer read (or from before a hidden history), are left out. `title` names the conversation: the chat space, the
 * group DM's name, or the other people in it.
 */
export async function savedMessageViews(ctx: Ctx, messageIds: string[]) {
  const out = new Map<string, { message: MessageRow; space: SpaceRow | null; roomId: string; title: string; threadId: string | null }>();
  if (messageIds.length === 0) return out;
  const rows = await ctx.db
    .select()
    .from(chatMessages)
    .where(and(inArray(chatMessages.id, messageIds), isNull(chatMessages.deletedAt), notBlockedByViewer(ctx, chatMessages.authorId)));
  const rooms = new Map<string, RoomAccess | null>();
  const readable: { message: MessageRow; access: RoomAccess }[] = [];
  for (const message of rows) {
    if (!rooms.has(message.roomId)) rooms.set(message.roomId, await roomOrNull(ctx, message.roomId));
    const access = rooms.get(message.roomId);
    if (!access || (access.since && message.createdAt < access.since)) continue;
    readable.push({ message, access });
  }
  const topLevel = readable.filter((r) => !r.message.parentId).map((r) => r.message.id);
  const [withReplies, names] = await Promise.all([
    topLevel.length
      ? ctx.db
          .selectDistinct({ parentId: chatMessages.parentId })
          .from(chatMessages)
          .where(and(inArray(chatMessages.parentId, topLevel), isNull(chatMessages.deletedAt)))
          .then((r) => new Set(r.map((x) => x.parentId!)))
      : new Set<string>(),
    loadActorSummaries(ctx, readable.flatMap((r) => r.access.participantIds)),
  ]);
  for (const { message, access } of readable) {
    const others = access.participantIds.filter((id) => id !== ctx.viewer.id).map((id) => names.get(id)?.displayName ?? "");
    out.set(message.id, {
      message,
      space: access.space,
      roomId: access.room.id,
      title: access.space?.name ?? access.room.title ?? others.filter(Boolean).join(", "),
      threadId: message.parentId ?? (withReplies.has(message.id) ? message.id : null),
    });
  }
  return out;
}

// --- Read state ----------------------------------------------------------------------------------

async function setReadMarker(ctx: Ctx, roomId: string, messageId: string | null, forward: boolean) {
  const marker = forward
    ? sql`greatest(${chatReadStates.lastReadMessageId}, excluded.last_read_message_id)`
    : sql`excluded.last_read_message_id`;
  await ctx.db
    .insert(chatReadStates)
    .values({ roomId, actorId: ctx.viewer.id, lastReadMessageId: messageId })
    .onConflictDoUpdate({ target: [chatReadStates.roomId, chatReadStates.actorId], set: { lastReadMessageId: marker, updatedAt: new Date() } });
  ctx.realtime?.publish(ctx.viewer.communityId, { type: "read", roomId, actorId: ctx.viewer.id });
}

/**
 * Read up to a message (default: everything so far). The marker never moves back this way. `previous` is where it stood,
 * so an open conversation can show where the new messages start.
 */
export async function markRead(ctx: Ctx, input: { roomId: string; messageId?: string }) {
  const { room } = await loadRoom(ctx, input.roomId);
  let upTo = input.messageId ?? null;
  if (upTo) {
    const [m] = await ctx.db.select({ id: chatMessages.id }).from(chatMessages).where(and(eq(chatMessages.id, upTo), eq(chatMessages.roomId, room.id)));
    if (!m) throw new DomainError("NOT_FOUND", "Message not found", "MESSAGE_NOT_FOUND");
  } else {
    const [latest] = await ctx.db.select({ id: chatMessages.id }).from(chatMessages).where(eq(chatMessages.roomId, room.id)).orderBy(desc(chatMessages.id)).limit(1);
    upTo = latest?.id ?? null;
  }
  const [state] = await ctx.db
    .select({ lastRead: chatReadStates.lastReadMessageId })
    .from(chatReadStates)
    .where(and(eq(chatReadStates.roomId, room.id), eq(chatReadStates.actorId, ctx.viewer.id)));
  if (upTo) await setReadMarker(ctx, room.id, upTo, true);
  if (room.kind !== "space") {
    await ctx.db
      .update(chatParticipants)
      .set({ pinnedUntilRead: false })
      .where(and(eq(chatParticipants.roomId, room.id), eq(chatParticipants.actorId, ctx.viewer.id), eq(chatParticipants.pinnedUntilRead, true)));
  }
  return { ok: true as const, previous: state?.lastRead ?? null };
}

/** Mark a message and everything after it unread. */
export async function markUnread(ctx: Ctx, input: { roomId: string; messageId: string }) {
  const { room } = await loadRoom(ctx, input.roomId);
  const [m] = await ctx.db.select({ id: chatMessages.id }).from(chatMessages).where(and(eq(chatMessages.id, input.messageId), eq(chatMessages.roomId, room.id)));
  if (!m) throw new DomainError("NOT_FOUND", "Message not found", "MESSAGE_NOT_FOUND");
  const [before] = await ctx.db
    .select({ id: chatMessages.id })
    .from(chatMessages)
    .where(and(eq(chatMessages.roomId, room.id), lt(chatMessages.id, m.id)))
    .orderBy(desc(chatMessages.id))
    .limit(1);
  await setReadMarker(ctx, room.id, before?.id ?? null, false);
  return { ok: true as const };
}

/** Typing indicator: a live event only, nothing stored. */
export async function sendTyping(ctx: Ctx, roomId: string) {
  const { room } = await loadWritableRoom(ctx, roomId);
  publish(ctx, { type: "typing", roomId: room.id });
  return { ok: true as const };
}

// --- Used by reactions, notifications and the live stream ---------------------------------------

/** A message someone wants to react to: they must be able to write in its room. */
export async function messageForReaction(ctx: Ctx, messageId: string) {
  const { message, access } = await getMessageRow(ctx, messageId);
  if (message.deletedAt) throw new DomainError("NOT_FOUND", "Message not found", "MESSAGE_NOT_FOUND");
  if (access.restriction) throw restrictionError(access.restriction);
  if (!access.canWrite) throw new DomainError("FORBIDDEN", "Join the space to react", "JOIN_SPACE_REACT");
  return { authorId: message.authorId, roomId: message.roomId, parentId: message.parentId };
}

export function publishReaction(ctx: Ctx, message: { roomId: string; parentId: string | null }, messageId: string) {
  publish(ctx, { type: "reaction", roomId: message.roomId, messageId, parentId: message.parentId });
}

/**
 * Of the given messages, the ones the viewer can still read: chat-space messages in spaces they can
 * read, DM messages in conversations they are still part of.
 */
export async function readableMessageIds(ctx: Ctx, messageIds: string[]) {
  const ids = [...new Set(messageIds)];
  if (ids.length === 0) return new Set<string>();
  const rows = await ctx.db
    .select({ id: chatMessages.id, roomId: chatMessages.roomId })
    .from(chatMessages)
    .where(inArray(chatMessages.id, ids));
  const readable = new Set<string>();
  const byRoom = new Map<string, boolean>();
  for (const r of rows) {
    if (!byRoom.has(r.roomId)) byRoom.set(r.roomId, await canReadRoom(ctx, r.roomId));
    if (byRoom.get(r.roomId)) readable.add(r.id);
  }
  return readable;
}

async function canReadRoom(ctx: Ctx, roomId: string) {
  try {
    await loadRoom(ctx, roomId);
    return true;
  } catch (e) {
    if (e instanceof DomainError) return false;
    throw e;
  }
}

/**
 * Live chat events for the viewer: only rooms they can read, checked when a room is first seen and
 * again every minute (so leaving a space or being removed from a group stops the flow). Read-marker
 * events go to the reader's own other devices only.
 */
export async function* chatEvents(ctx: Ctx, signal?: AbortSignal): AsyncGenerator<ViewerChatEvent> {
  assertScope(ctx, "chat.read");
  if (!ctx.realtime) return;
  const seen = new Map<string, { ok: boolean; at: number }>();
  let blocked = { ids: await blockedByViewer(ctx), at: Date.now() };
  const canSee = async (event: ChatEvent) => {
    if (event.type !== "post.created") return canReadRoom(ctx, event.roomId);
    // New posts: only spaces the viewer can read (and, for agents, their key's spaces).
    if (!event.spaceId || (ctx.viewer.scopes?.spaceIds && !ctx.viewer.scopes.spaceIds.includes(event.spaceId))) return false;
    return (await viewableSpaceIds(ctx, [event.spaceId])).has(event.spaceId);
  };
  for await (const event of ctx.realtime.subscribe(ctx.viewer.communityId, signal)) {
    if (isLiveEvent(event)) continue;
    if (event.type === "read" && event.actorId !== ctx.viewer.id) continue;
    if (event.type === "typing" && event.actorId === ctx.viewer.id) continue;
    if (event.type === "message.created" || event.type === "message.updated" || event.type === "typing" || event.type === "post.created") {
      if (Date.now() - blocked.at > 60_000) blocked = { ids: await blockedByViewer(ctx), at: Date.now() };
      // A new post whose author is hidden comes through: staying away would tell the viewer who wrote it.
      if (blocked.ids.has(event.actorId) && !event.actorHidden) continue;
    }
    const key = `${event.type === "post.created" ? "space" : "room"}:${event.roomId}`;
    let entry = seen.get(key);
    if (!entry || Date.now() - entry.at > 60_000) {
      entry = { ok: await canSee(event), at: Date.now() };
      seen.set(key, entry);
    }
    if (!entry.ok) continue;
    const { actorHidden, ...visible } = event;
    yield actorHidden && event.actorId !== ctx.viewer.id ? { ...visible, actorId: null } : visible;
  }
}

/** A message the viewer can see, as it reads now, for a report. */
export async function messageForReport(ctx: Ctx, messageId: string) {
  const { message, access } = await getMessageRow(ctx, messageId);
  if (message.deletedAt) throw new DomainError("NOT_FOUND", "Message not found", "MESSAGE_NOT_FOUND");
  return {
    authorId: message.authorId,
    snapshot: {
      excerpt: message.bodyText.slice(0, 2000),
      roomId: message.roomId,
      roomKind: access.room.kind,
      spaceId: access.room.spaceId,
      parentId: message.parentId,
      sentAt: message.createdAt.toISOString(),
    },
  };
}
