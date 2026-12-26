import { createHmac } from "node:crypto";
import { and, asc, eq, gt, isNull, lt, ne, or, sql } from "drizzle-orm";
import { schema, type Conn, type Db } from "@terminus/db";
import { DomainError, type Ctx } from "./context";
import { loadActorSummaries } from "./actors";
import { canManage, loadEvent } from "./community-events";
import { assertScope } from "./permissions";
import { assertSettingsAdmin } from "./settings";
import { isLiveEvent, type LiveEvent, type Realtime } from "./realtime";
import { notify } from "./audit";

/**
 * Live rooms: an event's video room. The server keeps the roster (who is in, with which role) and the room's state;
 * media flows over a transport (a `LiveProvider`):
 *
 * - `mesh` (built in, the default): WebRTC between the participants' browsers, no media server. The host, and at most
 *   one guest the host invites on stage, send camera and microphone to everyone; viewers only watch. The server relays
 *   signaling (offers, answers, ICE candidates) through `live_signals`: realtime events only say a signal is waiting,
 *   and the recipient fetches it, so events never carry content.
 * - a media server supplied by a module (`TerminusModule.liveProvider`, e.g. modules/live-livekit), when it is
 *   configured: larger rooms and a configurable stage. Participants fetch a token (`live.token`) whose grants follow
 *   their role; role changes and removals are applied on the media server too.
 *
 * The transport is chosen each time a room goes live and kept until it ends.
 *
 * Presence is lazy: participants heartbeat, rows not seen for STALE_MS leave the roster on the next read, and a
 * room whose host has been gone for HOST_GRACE_MS ends on the next read. A media server's webhooks also report
 * joins, leaves and the end of a room (`applyLiveTransportEvent`).
 */

const { actors, liveParticipants, liveRooms, liveSignals, spaceMembers } = schema;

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
export type LiveTransport = (typeof schema.liveTransport.enumValues)[number];
export type IceServer = { urls: string[]; username?: string; credential?: string };
export type LiveLimits = { maxParticipants: number; maxGuests: number };
/** How a participant connects to the room's media: ICE servers for the mesh, or a media server's address and token. */
export type LiveConnection = { transport: "mesh"; iceServers: IceServer[] } | { transport: "livekit"; url: string; token: string; expiresAt: Date };

/**
 * A live room transport (issue #20 V1.5, #27). The mesh is the built-in one; a module supplies a media server's
 * (`TerminusModule.liveProvider`). The core calls it after its own checks and database changes, so a provider only
 * mirrors decisions already made: it never decides who may join or speak. Its webhooks arrive through the module's
 * `webhook` and report back with `applyLiveTransportEvent`.
 */
export type LiveProvider = {
  transport: LiveTransport;
  /** Configured and usable: when false, a room going live uses the mesh instead. */
  available(db: Db): Promise<boolean>;
  /** Room size and how many guests may be on stage at once, for rooms on this transport. */
  limits(db: Db): Promise<LiveLimits>;
  /** The room went live on this transport. */
  createRoom(db: Db, room: { roomId: string; communityId: string; maxParticipants: number }): Promise<void>;
  /** The room ended: disconnect everyone. Must not throw when it is already gone. */
  closeRoom(db: Db, room: { roomId: string }): Promise<void>;
  /**
   * Credentials for a participant who is in the roster with this role. A participant is one join (`participantId`):
   * joining again is a new participant, so it is the connection's identity on the media server.
   */
  issueToken(db: Db, input: { roomId: string; participantId: string; actorId: string; name: string; role: LiveRole }): Promise<LiveConnection>;
  /** The participant's role changed: what they may send changes without reconnecting. Must not throw when they are not connected. */
  setRole(db: Db, input: { roomId: string; participantId: string; role: LiveRole }): Promise<void>;
  /** The participant is out (removed by the host, or a connection the roster no longer has): disconnect it. Must not throw when it is not connected. */
  kick(db: Db, input: { roomId: string; participantId: string }): Promise<void>;
  /** For the settings page: whether the configuration reaches the media server. */
  check?(db: Db, communityId?: string): Promise<{ ok: boolean; rooms?: number; lastWebhookAt?: string | null; error: { code: string; message: string } | null }>;
};

/** The built-in transport: browsers connect to each other; the server only relays signaling. */
export const meshProvider: LiveProvider = {
  transport: "mesh",
  available: async () => true,
  limits: async () => ({ maxParticipants: LIVE_MAX_PARTICIPANTS, maxGuests: LIVE_MAX_GUESTS }),
  createRoom: async () => {},
  closeRoom: async () => {},
  issueToken: async (_db, { actorId }) => ({ transport: "mesh", iceServers: iceServersFromEnv(actorId) }),
  setRole: async () => {},
  kick: async () => {},
};

/** The transport a room going live now uses: the module's media server while it is configured, else the mesh. */
async function nextProvider(ctx: Pick<Ctx, "db" | "liveProvider">): Promise<LiveProvider> {
  return ctx.liveProvider && (await ctx.liveProvider.available(ctx.db).catch(() => false)) ? ctx.liveProvider : meshProvider;
}

/** The transport a room runs on. A room started on a provider the deployment no longer loads falls back to the mesh. */
function providerOf(ctx: Pick<Ctx, "liveProvider">, room: Pick<Room, "transport"> | null | undefined): LiveProvider {
  return room && room.transport !== "mesh" && ctx.liveProvider?.transport === room.transport ? ctx.liveProvider : meshProvider;
}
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

async function closeOnTransport(ctx: Pick<Ctx, "db" | "liveProvider">, room: Room) {
  await providerOf(ctx, room)
    .closeRoom(ctx.db, { roomId: room.id })
    .catch((error) => console.error("[live] closing the room on its media server failed", error instanceof Error ? error.message : error));
}

/** Ends the room and closes it on its transport (a media server that cannot be reached closes empty rooms itself). */
async function finishAndClose(ctx: Pick<Ctx, "db" | "liveProvider">, roomId: string) {
  const ended = await finish(ctx.db, roomId);
  if (ended) await closeOnTransport(ctx, ended);
  return ended;
}

/** Ends a live room for an event inside an existing transaction (used when the event post is deleted). */
export async function finishLiveForEvent(conn: Conn, eventId: string) {
  const [room] = await conn.select({ id: liveRooms.id }).from(liveRooms).where(and(eq(liveRooms.eventId, eventId), eq(liveRooms.state, "live")));
  return room ? finish(conn, room.id) : null;
}

/** Closes an already-ended room on its transport and notifies listeners (after the delete transaction commits). */
export async function closeEndedLiveRoom(ctx: Ctx, room: Room) {
  await closeOnTransport(ctx, room);
  publish(ctx, { type: "live.roster", roomId: room.id });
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
  const ended = gone ? await finishAndClose(ctx, room.id) : null;
  // In the background: a slow media server must not slow down reading the room.
  if (!ended && dropped.length) void disconnect(ctx, room, dropped.map((d) => d.id));
  if (dropped.length || ended) publish(ctx, { type: "live.roster", roomId: room.id });
  return ended ?? room;
}

/** Connections the roster no longer has (dropped, replaced by a new join) leave the media server too. */
async function disconnect(ctx: Pick<Ctx, "db" | "liveProvider">, room: Room, participantIds: string[]) {
  const provider = providerOf(ctx, room);
  if (provider === meshProvider) return;
  const results = await Promise.allSettled(participantIds.map((participantId) => provider.kick(ctx.db, { roomId: room.id, participantId })));
  for (const r of results) if (r.status === "rejected") console.error("[live] disconnecting a participant on the media server failed", r.reason instanceof Error ? r.reason.message : r.reason);
}

async function present(ctx: Ctx, eventId: string, room: Room | null, canHost: boolean) {
  // A live room shows its own transport; before going live (or after the end) what the next go-live would use.
  const provider = room?.state === "live" ? providerOf(ctx, room) : await nextProvider(ctx);
  const limits = await provider.limits(ctx.db);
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
    transport: provider.transport,
    maxParticipants: limits.maxParticipants,
    maxGuests: limits.maxGuests,
    iceServers: me && room?.state === "live" && provider.transport === "mesh" ? iceServersFromEnv(ctx.viewer.id) : [],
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
  await ctx.db
    .insert(liveRooms)
    .values({ eventId: event.postId, communityId: ctx.viewer.communityId, hostActorId: ctx.viewer.id, state: "ended" })
    .onConflictDoNothing({ target: liveRooms.eventId });
  const [existing] = await ctx.db.select().from(liveRooms).where(eq(liveRooms.eventId, event.postId));
  if (existing!.state === "live") return present(ctx, event.postId, existing!, true);
  // The configured media server, else the mesh; decided at go-live and kept until the room ends. The media server's
  // room is opened before the session is marked live on it, so nobody joins a room that does not exist there.
  let provider = await nextProvider(ctx);
  if (provider !== meshProvider) {
    try {
      const { maxParticipants } = await provider.limits(ctx.db);
      await provider.createRoom(ctx.db, { roomId: existing!.id, communityId: existing!.communityId, maxParticipants });
    } catch (error) {
      // The media server cannot be reached: this session runs on the mesh rather than not at all.
      console.error("[live] the media server could not open the room; using the mesh", error instanceof Error ? error.message : error);
      provider = meshProvider;
    }
  }
  const room = await ctx.db.transaction(async (tx) => {
    const [row] = await tx.select().from(liveRooms).where(eq(liveRooms.id, existing!.id)).for("update");
    // Someone else started it meanwhile: theirs stands (starting is idempotent).
    if (row!.state === "live") return row!;
    const [started] = await tx
      .update(liveRooms)
      .set({ state: "live", hostActorId: ctx.viewer.id, startedAt: sql`now()`, endedAt: null, transport: provider.transport })
      .where(eq(liveRooms.id, row!.id))
      .returning();
    // The event's space hears it went live (in-app and push by default; members turn it off with their activity row).
    const audience = await tx
      .select({ id: spaceMembers.actorId })
      .from(spaceMembers)
      .innerJoin(actors, eq(actors.id, spaceMembers.actorId))
      .where(and(eq(spaceMembers.spaceId, event.spaceId), eq(actors.status, "active"), eq(actors.kind, "human")));
    await notify(tx, {
      recipientIds: audience.map((a) => a.id),
      actorId: ctx.viewer.id,
      type: "live.started",
      subjectType: "event",
      subjectId: event.postId,
      spaceId: event.spaceId,
      data: { name: post.title ?? "" },
    });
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
  const ended = await finishAndClose(ctx, room.id);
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
  const { maxParticipants } = await providerOf(ctx, room).limits(ctx.db);
  const replaced = await ctx.db.transaction(async (tx) => {
    await tx.select({ id: liveRooms.id }).from(liveRooms).where(eq(liveRooms.id, room.id)).for("update");
    const mine = and(eq(liveParticipants.roomId, room.id), eq(liveParticipants.actorId, ctx.viewer.id));
    const [kicked] = await tx.select({ id: liveParticipants.id }).from(liveParticipants).where(and(mine, eq(liveParticipants.kicked, true))).limit(1);
    if (kicked) throw new DomainError("FORBIDDEN", "The host removed you from this live room", "LIVE_REMOVED");
    const replaced = await tx.update(liveParticipants).set({ leftAt: sql`now()` }).where(and(mine, isNull(liveParticipants.leftAt))).returning({ id: liveParticipants.id });
    const [inRoom] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(liveParticipants)
      .where(and(eq(liveParticipants.roomId, room.id), isNull(liveParticipants.leftAt)));
    if (inRoom!.n >= maxParticipants) throw new DomainError("CONFLICT", "The live room is full", "LIVE_FULL", { max: maxParticipants });
    await tx.insert(liveParticipants).values({ roomId: room.id, actorId: ctx.viewer.id, role: room.hostActorId === ctx.viewer.id ? "host" : "viewer" });
    return replaced;
  });
  await disconnect(ctx, room, replaced.map((r) => r.id));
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
  if (left.length) {
    await disconnect(ctx, loaded.room, left.map((r) => r.id));
    publish(ctx, { type: "live.roster", roomId });
  }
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
  const provider = providerOf(ctx, loaded.room);
  const { maxGuests } = await provider.limits(ctx.db);
  const target = await ctx.db.transaction(async (tx) => {
    await tx.select({ id: liveRooms.id }).from(liveRooms).where(eq(liveRooms.id, input.roomId)).for("update");
    const target = await activeParticipant(tx, input.roomId, input.actorId);
    if (!target) throw new DomainError("NOT_FOUND", "They are not in the live room", "LIVE_PEER_GONE");
    if (target.role === "host") throw new DomainError("BAD_REQUEST", "The host's role cannot change", "LIVE_CANNOT_CHANGE_HOST");
    if (input.role === "guest") {
      const [guests] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(liveParticipants)
        .where(and(eq(liveParticipants.roomId, input.roomId), isNull(liveParticipants.leftAt), eq(liveParticipants.role, "guest"), ne(liveParticipants.id, target.id)));
      if (guests!.n >= maxGuests) throw new DomainError("CONFLICT", "The stage is full", "LIVE_ONE_GUEST", { max: maxGuests });
    }
    await tx.update(liveParticipants).set({ role: input.role }).where(eq(liveParticipants.id, target.id));
    return target;
  });
  // Taking the stage changes what they may send on the same connection; back in the audience their tracks stop. If the
  // media server refuses, the roster goes back to what that connection may actually do, and the host can try again.
  try {
    await provider.setRole(ctx.db, { roomId: input.roomId, participantId: target.id, role: input.role });
  } catch (error) {
    await ctx.db.update(liveParticipants).set({ role: target.role }).where(and(eq(liveParticipants.id, target.id), eq(liveParticipants.role, input.role)));
    throw error;
  }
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
  // On a media server every connection of theirs is disconnected now (not connected is fine), and they cannot get a
  // new token until allowed back. A failure is reported, and removing them again retries it.
  const provider = providerOf(ctx, loaded.room);
  const kicks = await Promise.allSettled(removed.map(({ id }) => provider.kick(ctx.db, { roomId: input.roomId, participantId: id })));
  const failed = kicks.find((k) => k.status === "rejected");
  if (failed) {
    publish(ctx, { type: "live.roster", roomId: input.roomId });
    throw failed.reason;
  }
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
  if (room.transport !== "mesh") throw new DomainError("BAD_REQUEST", "This live room runs on a media server; connect with live.token", "LIVE_NOT_MESH");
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

/**
 * How the viewer's place in the room connects to its media: the mesh's ICE servers, or a media server token whose
 * grants follow their role (the host and guests may publish; viewers only subscribe). Only for participants who joined
 * and were not removed, while the room is live.
 */
export async function liveToken(ctx: Ctx, roomId: string): Promise<LiveConnection> {
  const loaded = await loadRoom(ctx, roomId);
  assertPerson(ctx, loaded.event.spaceId);
  const room = await settle(ctx, loaded.room);
  assertLive(room);
  const me = await activeParticipant(ctx.db, room.id, ctx.viewer.id);
  if (!me || me.kicked) throw new DomainError("FORBIDDEN", "You are not in this live room", "LIVE_NOT_PARTICIPANT");
  const provider = providerOf(ctx, room);
  if (provider.transport !== room.transport) throw new DomainError("CONFLICT", "This live room's media server is not available", "LIVE_TRANSPORT_UNAVAILABLE");
  const [actor] = await ctx.db.select({ displayName: schema.actors.displayName }).from(schema.actors).where(eq(schema.actors.id, ctx.viewer.id));
  return provider.issueToken(ctx.db, { roomId: room.id, participantId: me.id, actorId: ctx.viewer.id, name: actor?.displayName ?? "", role: me.role });
}

/** Settings page: what a room going live now would use, and whether the media server answers with these settings. */
export async function testLiveSettings(ctx: Ctx) {
  await assertSettingsAdmin(ctx, "settings.write");
  const provider = ctx.liveProvider;
  if (!provider) {
    return { ok: false, transport: "mesh" as const, rooms: null, lastWebhookAt: null, error: { code: "NO_MODULE", message: "This deployment does not load a live media server module; live rooms are peer-to-peer" } };
  }
  if (!(await provider.available(ctx.db).catch(() => false))) {
    return { ok: false, transport: "mesh" as const, rooms: null, lastWebhookAt: null, error: { code: "NOT_CONFIGURED", message: "Set the server URL, API key and API secret; until then live rooms are peer-to-peer" } };
  }
  const result = provider.check ? await provider.check(ctx.db, ctx.viewer.communityId) : { ok: true, error: null };
  return {
    ok: result.ok,
    transport: result.ok ? provider.transport : ("mesh" as const),
    rooms: "rooms" in result && typeof result.rooms === "number" ? result.rooms : null,
    lastWebhookAt: "lastWebhookAt" in result ? (result.lastWebhookAt ?? null) : null,
    error: result.error,
  };
}

/** What a media server reported about a room (its webhooks), after the module verified the signature. */
export type LiveTransportEvent =
  | { type: "participant_joined"; roomId: string; participantId: string }
  | { type: "participant_left"; roomId: string; participantId: string }
  | { type: "room_finished"; roomId: string };

/**
 * Applies a media server's report to the roster: a join counts as being seen, a leave takes that connection's
 * participant out of the roster (a later rejoin is a new participant and is not touched), and a finished room ends
 * if it is still live on that transport. Idempotent. Returns whether anything changed; then publish the roster with
 * `publishLiveRoster` (after the transaction that recorded the webhook commits).
 *
 * For a join it also returns what the connection must be held to (`enforce`), since a token stays valid for a few
 * minutes: `role: null` when that participant is no longer in the room (they left, joined again elsewhere, or were
 * removed), else their current role. The module applies it with `kick` or `setRole`.
 */
export async function applyLiveTransportEvent(
  conn: Conn,
  transport: LiveTransport,
  event: LiveTransportEvent,
): Promise<{ changed: boolean; communityId: string | null; enforce?: { participantId: string; role: LiveRole | null } }> {
  const [room] = await conn.select().from(liveRooms).where(eq(liveRooms.id, event.roomId));
  if (!room || room.transport !== transport) return { changed: false, communityId: room?.communityId ?? null };
  const participant = (participantId: string) => and(eq(liveParticipants.id, participantId), eq(liveParticipants.roomId, room.id), isNull(liveParticipants.leftAt));
  let changed = false;
  if (event.type === "participant_joined") {
    const [row] = await conn.select().from(liveParticipants).where(and(eq(liveParticipants.id, event.participantId), eq(liveParticipants.roomId, room.id)));
    const active = !!row && !row.leftAt && !row.kicked && room.state === "live";
    if (active) changed = (await conn.update(liveParticipants).set({ lastSeenAt: sql`now()` }).where(participant(event.participantId)).returning({ id: liveParticipants.id })).length > 0;
    return { changed, communityId: room.communityId, enforce: { participantId: event.participantId, role: active ? row.role : null } };
  } else if (event.type === "participant_left") {
    changed = (await conn.update(liveParticipants).set({ leftAt: sql`now()`, lastSeenAt: sql`now()` }).where(participant(event.participantId)).returning({ id: liveParticipants.id })).length > 0;
  } else {
    changed = !!(await finish(conn, room.id));
  }
  return { changed, communityId: room.communityId };
}

/** Tells the room's listeners its roster changed (after `applyLiveTransportEvent` changed something). */
export function publishLiveRoster(realtime: Realtime | undefined, communityId: string, roomId: string) {
  realtime?.publish(communityId, { type: "live.roster", roomId });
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
