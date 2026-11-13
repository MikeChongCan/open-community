import { createHmac } from "node:crypto";
import { and, asc, eq, gt, isNull, lt, ne, or, sql } from "drizzle-orm";
import { schema, type Conn } from "@terminus/db";
import { DomainError, type Ctx } from "./context";
import { loadActorSummaries } from "./actors";
import { canManage, loadEvent } from "./community-events";
import { assertScope } from "./permissions";
import { isLiveEvent, type LiveEvent } from "./realtime";

/**
 * Live rooms: an event's small video room on WebRTC between the participants' browsers (a mesh, no media server).
 * The host, and at most one guest the host invites on stage, send camera and microphone to everyone; viewers only
 * watch. The server keeps the roster and relays signaling (offers, answers, ICE candidates) through `live_signals`:
 * realtime events only say a signal is waiting, and the recipient fetches it, so events never carry content.
 *
 * Presence is lazy: participants heartbeat, rows not seen for STALE_MS leave the roster on the next read, and a
 * room whose host has been gone for HOST_GRACE_MS ends on the next read.
 */

const { liveParticipants, liveRooms, liveSignals } = schema;

/** Everyone sends to or receives from the host and the guest over separate connections, so rooms stay small. */
export const LIVE_MAX_PARTICIPANTS = 6;
export const LIVE_MAX_GUESTS = 1;
const STALE_MS = 30_000;
const HOST_GRACE_MS = 2 * 60_000;
const SIGNAL_TTL_MS = 60_000;
/**
 * Signal ids are time-ordered but a row can commit just after a later one was read; `signals` re-sends the last
 * few seconds below the cursor and clients skip ids they have handled.
 */
const SIGNAL_REPLAY_MS = 5_000;

type Room = typeof liveRooms.$inferSelect;
export type LiveRole = (typeof schema.liveRole.enumValues)[number];
export type IceServer = { urls: string[]; username?: string; credential?: string };
export type LiveSignalPayload =
  | { description: { type: "offer" | "answer"; sdp: string } }
  | { candidate: { candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null; usernameFragment?: string | null } | null };

const ago = (ms: number) => sql`now() - make_interval(secs => ${ms / 1000})`;

/**
 * STUN/TURN servers for participants: LIVE_ICE_SERVERS (a JSON array of RTCIceServer; anything in it is visible to
 * participants), else a public STUN server. With LIVE_TURN_SECRET and LIVE_TURN_URLS, also a TURN server with
 * credentials valid for an hour (the TURN REST scheme coturn's `use-auth-secret` checks), so the secret stays here.
 */
export function iceServersFromEnv(actorId: string, env: Record<string, string | undefined> = process.env, now = Date.now()): IceServer[] {
  const servers: IceServer[] = env.LIVE_ICE_SERVERS ? JSON.parse(env.LIVE_ICE_SERVERS) : [{ urls: ["stun:stun.l.google.com:19302"] }];
  if (env.LIVE_TURN_SECRET && env.LIVE_TURN_URLS) {
    const username = `${Math.floor(now / 1000) + 3600}:${actorId}`;
    const credential = createHmac("sha1", env.LIVE_TURN_SECRET).update(username).digest("base64");
    servers.push({ urls: env.LIVE_TURN_URLS.split(",").map((u) => u.trim()), username, credential });
  }
  return servers;
}

function publish(ctx: Ctx, event: LiveEvent) {
  ctx.realtime?.publish(ctx.viewer.communityId, event);
}

/** People who manage the event (its hosts, the author, the space's admins and moderators) run its live room. */
async function mayHost(ctx: Ctx, event: Parameters<typeof canManage>[1], post: Parameters<typeof canManage>[2]) {
  return ctx.viewer.kind === "human" && (await canManage(ctx, event, post));
}

function assertPerson(ctx: Ctx, spaceId: string) {
  assertScope(ctx, "events.live", spaceId);
  if (ctx.viewer.kind !== "human") throw new DomainError("FORBIDDEN", "Live rooms are for people", "LIVE_PEOPLE_ONLY");
}

async function loadRoom(ctx: Ctx, roomId: string) {
  const [room] = await ctx.db
    .select()
    .from(liveRooms)
    .where(and(eq(liveRooms.id, roomId), eq(liveRooms.communityId, ctx.viewer.communityId)));
  if (!room) throw new DomainError("NOT_FOUND", "Live room not found", "LIVE_NOT_FOUND");
  const { event, post } = await loadEvent(ctx, room.eventId);
  return { room, event, post };
}

async function assertHost(ctx: Ctx, loaded: Awaited<ReturnType<typeof loadRoom>>) {
  assertPerson(ctx, loaded.event.spaceId);
  if (!(await mayHost(ctx, loaded.event, loaded.post))) throw new DomainError("FORBIDDEN", "Only the event's hosts, admins and moderators can run its live room", "LIVE_HOSTS_ONLY");
}

function assertLive(room: Room) {
  if (room.state !== "live") throw new DomainError("CONFLICT", "The live room is not live", "LIVE_NOT_LIVE");
}

async function finish(conn: Conn, roomId: string) {
  const [ended] = await conn
    .update(liveRooms)
    .set({ state: "ended", endedAt: sql`now()` })
    .where(and(eq(liveRooms.id, roomId), eq(liveRooms.state, "live")))
    .returning();
  if (!ended) return null;
  await conn.update(liveParticipants).set({ leftAt: sql`now()` }).where(and(eq(liveParticipants.roomId, roomId), isNull(liveParticipants.leftAt)));
  await conn.delete(liveSignals).where(eq(liveSignals.roomId, roomId));
  return ended;
}

async function settle(ctx: Ctx, room: Room) {
  if (room.state !== "live") return room;
  const dropped = await ctx.db
    .update(liveParticipants)
    .set({ leftAt: liveParticipants.lastSeenAt })
    .where(and(eq(liveParticipants.roomId, room.id), isNull(liveParticipants.leftAt), lt(liveParticipants.lastSeenAt, ago(STALE_MS))))
    .returning({ id: liveParticipants.id });
  const hostSeen = sql`(select max(${liveParticipants.lastSeenAt}) from ${liveParticipants} where ${liveParticipants.roomId} = ${room.id} and ${liveParticipants.role} = 'host')`;
  const [gone] = await ctx.db
    .select({ id: liveRooms.id })
    .from(liveRooms)
    .where(and(eq(liveRooms.id, room.id), sql`greatest(${liveRooms.startedAt}, ${hostSeen}) < ${ago(HOST_GRACE_MS)}`));
  const ended = gone ? await finish(ctx.db, room.id) : null;
  if (dropped.length || ended) publish(ctx, { type: "live.roster", roomId: room.id });
  return ended ?? room;
}

async function present(ctx: Ctx, eventId: string, room: Room | null, canHost: boolean) {
  const rows = room
    ? await ctx.db
        .select()
        .from(liveParticipants)
        .where(and(eq(liveParticipants.roomId, room.id), or(isNull(liveParticipants.leftAt), eq(liveParticipants.kicked, true))))
        .orderBy(asc(liveParticipants.joinedAt))
    : [];
  const active = rows.filter((r) => !r.leftAt);
  const kickedIds = [...new Set(rows.filter((r) => r.kicked).map((r) => r.actorId))];
  const people = await loadActorSummaries(ctx, [room?.hostActorId ?? null, ...rows.map((r) => r.actorId)]);
  const rank: Record<LiveRole, number> = { host: 0, guest: 1, viewer: 2 };
  const me = active.find((r) => r.actorId === ctx.viewer.id);
  return {
    eventId,
    roomId: room?.id ?? null,
    state: room?.state ?? ("scheduled" as const),
    startedAt: room?.startedAt ?? null,
    endedAt: room?.endedAt ?? null,
    host: room ? (people.get(room.hostActorId) ?? null) : null,
    participants: active
      .sort((a, b) => rank[a.role] - rank[b.role])
      .flatMap((r) => {
        const actor = people.get(r.actorId);
        return actor ? [{ id: r.id, actor, role: r.role, joinedAt: r.joinedAt }] : [];
      }),
    me: me ? { participantId: me.id, role: me.role } : null,
    canHost,
    kicked: kickedIds.includes(ctx.viewer.id),
    removed: canHost ? kickedIds.flatMap((id) => people.get(id) ?? []) : [],
    maxParticipants: LIVE_MAX_PARTICIPANTS,
    iceServers: me ? iceServersFromEnv(ctx.viewer.id) : [],
  };
}

export type LiveRoomView = Awaited<ReturnType<typeof present>>;

async function presentRoom(ctx: Ctx, loaded: Awaited<ReturnType<typeof loadRoom>>, room: Room) {
  return present(ctx, loaded.event.postId, room, await mayHost(ctx, loaded.event, loaded.post));
}

/** An event's live room as the viewer sees it; `scheduled` until it first goes live. */
export async function getLive(ctx: Ctx, eventId: string) {
  const { event, post } = await loadEvent(ctx, eventId);
  const [room] = await ctx.db.select().from(liveRooms).where(eq(liveRooms.eventId, event.postId));
  return present(ctx, event.postId, room ? await settle(ctx, room) : null, await mayHost(ctx, event, post));
}

/** Goes live (again, after an end). Starting a live room is idempotent; whoever starts it is its host. */
export async function startLive(ctx: Ctx, eventId: string) {
  const { event, post } = await loadEvent(ctx, eventId);
  assertPerson(ctx, event.spaceId);
  if (!(await mayHost(ctx, event, post))) throw new DomainError("FORBIDDEN", "Only the event's hosts, admins and moderators can run its live room", "LIVE_HOSTS_ONLY");
  const room = await ctx.db.transaction(async (tx) => {
    await tx
      .insert(liveRooms)
      .values({ eventId: event.postId, communityId: ctx.viewer.communityId, hostActorId: ctx.viewer.id, state: "ended" })
      .onConflictDoNothing({ target: liveRooms.eventId });
    const [row] = await tx.select().from(liveRooms).where(eq(liveRooms.eventId, event.postId)).for("update");
    if (row!.state === "live") return row!;
    const [started] = await tx
      .update(liveRooms)
      .set({ state: "live", hostActorId: ctx.viewer.id, startedAt: sql`now()`, endedAt: null })
      .where(eq(liveRooms.id, row!.id))
      .returning();
    return started!;
  });
  publish(ctx, { type: "live.roster", roomId: room.id });
  return present(ctx, event.postId, room, true);
}

/** Ends the live room for everyone (idempotent). */
export async function endLive(ctx: Ctx, eventId: string) {
  const { event, post } = await loadEvent(ctx, eventId);
  assertPerson(ctx, event.spaceId);
  if (!(await mayHost(ctx, event, post))) throw new DomainError("FORBIDDEN", "Only the event's hosts, admins and moderators can run its live room", "LIVE_HOSTS_ONLY");
  const [room] = await ctx.db.select().from(liveRooms).where(eq(liveRooms.eventId, event.postId));
  if (!room) return present(ctx, event.postId, null, true);
  const ended = await finish(ctx.db, room.id);
  if (ended) publish(ctx, { type: "live.roster", roomId: room.id });
  return present(ctx, event.postId, ended ?? room, true);
}

/**
 * Enters the room: the host as host, everyone else as a viewer. Joining again (another tab, a reload) replaces the
 * viewer's earlier connection. At most LIVE_MAX_PARTICIPANTS are in, counted under the room's lock.
 */
export async function joinLive(ctx: Ctx, roomId: string) {
  const loaded = await loadRoom(ctx, roomId);
  assertPerson(ctx, loaded.event.spaceId);
  const room = await settle(ctx, loaded.room);
  assertLive(room);
  await ctx.db.transaction(async (tx) => {
    await tx.select({ id: liveRooms.id }).from(liveRooms).where(eq(liveRooms.id, room.id)).for("update");
    const mine = and(eq(liveParticipants.roomId, room.id), eq(liveParticipants.actorId, ctx.viewer.id));
    const [kicked] = await tx.select({ id: liveParticipants.id }).from(liveParticipants).where(and(mine, eq(liveParticipants.kicked, true))).limit(1);
    if (kicked) throw new DomainError("FORBIDDEN", "The host removed you from this live room", "LIVE_REMOVED");
    await tx.update(liveParticipants).set({ leftAt: sql`now()` }).where(and(mine, isNull(liveParticipants.leftAt)));
    const [inRoom] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(liveParticipants)
      .where(and(eq(liveParticipants.roomId, room.id), isNull(liveParticipants.leftAt)));
    if (inRoom!.n >= LIVE_MAX_PARTICIPANTS) throw new DomainError("CONFLICT", "The live room is full", "LIVE_FULL", { max: LIVE_MAX_PARTICIPANTS });
    await tx.insert(liveParticipants).values({ roomId: room.id, actorId: ctx.viewer.id, role: room.hostActorId === ctx.viewer.id ? "host" : "viewer" });
  });
  publish(ctx, { type: "live.roster", roomId: room.id });
  return presentRoom(ctx, loaded, room);
}

export async function leaveLive(ctx: Ctx, roomId: string) {
  const loaded = await loadRoom(ctx, roomId);
  const left = await ctx.db
    .update(liveParticipants)
    .set({ leftAt: sql`now()`, lastSeenAt: sql`now()` })
    .where(and(eq(liveParticipants.roomId, roomId), eq(liveParticipants.actorId, ctx.viewer.id), isNull(liveParticipants.leftAt)))
    .returning({ id: liveParticipants.id });
  if (left.length) publish(ctx, { type: "live.roster", roomId });
  return presentRoom(ctx, loaded, loaded.room);
}

/** Keeps the viewer in the roster (every ~10 s) and returns the room as it is now. */
export async function heartbeatLive(ctx: Ctx, roomId: string) {
  const loaded = await loadRoom(ctx, roomId);
  const room = await settle(ctx, loaded.room);
  await ctx.db
    .update(liveParticipants)
    .set({ lastSeenAt: sql`now()` })
    .where(and(eq(liveParticipants.roomId, roomId), eq(liveParticipants.actorId, ctx.viewer.id), isNull(liveParticipants.leftAt)));
  return presentRoom(ctx, loaded, room);
}

async function activeParticipant(conn: Conn, roomId: string, actorId: string) {
  const [row] = await conn
    .select()
    .from(liveParticipants)
    .where(and(eq(liveParticipants.roomId, roomId), eq(liveParticipants.actorId, actorId), isNull(liveParticipants.leftAt)));
  return row;
}

/** Invites someone in the room on stage (guest) or back to the audience (viewer). */
export async function setLiveRole(ctx: Ctx, input: { roomId: string; actorId: string; role: "guest" | "viewer" }) {
  const loaded = await loadRoom(ctx, input.roomId);
  await assertHost(ctx, loaded);
  assertLive(loaded.room);
  await ctx.db.transaction(async (tx) => {
    await tx.select({ id: liveRooms.id }).from(liveRooms).where(eq(liveRooms.id, input.roomId)).for("update");
    const target = await activeParticipant(tx, input.roomId, input.actorId);
    if (!target) throw new DomainError("NOT_FOUND", "They are not in the live room", "LIVE_PEER_GONE");
    if (target.role === "host") throw new DomainError("BAD_REQUEST", "The host's role cannot change", "LIVE_CANNOT_CHANGE_HOST");
    if (input.role === "guest") {
      const [guests] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(liveParticipants)
        .where(and(eq(liveParticipants.roomId, input.roomId), isNull(liveParticipants.leftAt), eq(liveParticipants.role, "guest"), ne(liveParticipants.id, target.id)));
      if (guests!.n >= LIVE_MAX_GUESTS) throw new DomainError("CONFLICT", "There is already a guest on stage", "LIVE_ONE_GUEST", { max: LIVE_MAX_GUESTS });
    }
    await tx.update(liveParticipants).set({ role: input.role }).where(eq(liveParticipants.id, target.id));
  });
  publish(ctx, { type: "live.roster", roomId: input.roomId });
  return presentRoom(ctx, loaded, loaded.room);
}

/** Removes someone from the room; they cannot come back until the host allows it. */
export async function removeFromLive(ctx: Ctx, input: { roomId: string; actorId: string }) {
  const loaded = await loadRoom(ctx, input.roomId);
  await assertHost(ctx, loaded);
  if (input.actorId === loaded.room.hostActorId || input.actorId === ctx.viewer.id) {
    throw new DomainError("BAD_REQUEST", "The host cannot be removed", "LIVE_CANNOT_CHANGE_HOST");
  }
  const removed = await ctx.db
    .update(liveParticipants)
    .set({ kicked: true, leftAt: sql`coalesce(${liveParticipants.leftAt}, now())` })
    .where(and(eq(liveParticipants.roomId, input.roomId), eq(liveParticipants.actorId, input.actorId)))
    .returning({ id: liveParticipants.id });
  if (!removed.length) throw new DomainError("NOT_FOUND", "They have not been in the live room", "LIVE_PEER_GONE");
  publish(ctx, { type: "live.roster", roomId: input.roomId });
  return presentRoom(ctx, loaded, loaded.room);
}

export async function allowIntoLive(ctx: Ctx, input: { roomId: string; actorId: string }) {
  const loaded = await loadRoom(ctx, input.roomId);
  await assertHost(ctx, loaded);
  await ctx.db
    .update(liveParticipants)
    .set({ kicked: false })
    .where(and(eq(liveParticipants.roomId, input.roomId), eq(liveParticipants.actorId, input.actorId)));
  return presentRoom(ctx, loaded, loaded.room);
}

export async function sendLiveSignal(ctx: Ctx, input: { roomId: string; to: string; payload: LiveSignalPayload }) {
  const { room } = await loadRoom(ctx, input.roomId);
  assertLive(room);
  const from = await activeParticipant(ctx.db, room.id, ctx.viewer.id);
  if (!from) throw new DomainError("FORBIDDEN", "You are not in this live room", "LIVE_NOT_PARTICIPANT");
  const [to] = await ctx.db
    .select()
    .from(liveParticipants)
    .where(and(eq(liveParticipants.id, input.to), eq(liveParticipants.roomId, room.id), isNull(liveParticipants.leftAt)));
  if (!to) throw new DomainError("NOT_FOUND", "They have left the live room", "LIVE_PEER_GONE");
  const [row] = await ctx.db.insert(liveSignals).values({ roomId: room.id, fromParticipantId: from.id, toParticipantId: to.id, payload: input.payload }).returning({ id: liveSignals.id });
  await ctx.db.delete(liveSignals).where(and(eq(liveSignals.roomId, room.id), lt(liveSignals.createdAt, ago(SIGNAL_TTL_MS))));
  publish(ctx, { type: "live.signal", roomId: room.id, toActorId: to.actorId });
  return { id: row!.id };
}

/** Signals waiting for the viewer's current connection, oldest first: those after `after`, and the last few seconds. */
export async function listLiveSignals(ctx: Ctx, input: { roomId: string; after?: string }) {
  const { room } = await loadRoom(ctx, input.roomId);
  const me = await activeParticipant(ctx.db, room.id, ctx.viewer.id);
  if (!me) throw new DomainError("FORBIDDEN", "You are not in this live room", "LIVE_NOT_PARTICIPANT");
  const rows = await ctx.db
    .select({ id: liveSignals.id, from: liveSignals.fromParticipantId, payload: liveSignals.payload })
    .from(liveSignals)
    .where(and(eq(liveSignals.toParticipantId, me.id), input.after ? or(gt(liveSignals.id, input.after), gt(liveSignals.createdAt, ago(SIGNAL_REPLAY_MS))) : undefined))
    .orderBy(asc(liveSignals.id))
    .limit(200);
  return { participantId: me.id, items: rows.map((r) => ({ ...r, payload: r.payload as LiveSignalPayload })) };
}

export async function* liveEvents(ctx: Ctx, roomId: string, signal?: AbortSignal): AsyncGenerator<LiveEvent> {
  await loadRoom(ctx, roomId);
  if (!ctx.realtime) return;
  for await (const event of ctx.realtime.subscribe(ctx.viewer.communityId, signal)) {
    if (!isLiveEvent(event) || event.roomId !== roomId) continue;
    if (event.type === "live.signal" && event.toActorId !== ctx.viewer.id) continue;
    yield event;
  }
}
