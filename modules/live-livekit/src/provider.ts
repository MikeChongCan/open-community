import { and, eq, isNull, max, sql } from "drizzle-orm";
import { AccessToken, RoomServiceClient, ServerError, TrackSource, type VideoGrant } from "livekit-server-sdk";
import type { LiveProvider, LiveRole } from "@terminus/core";
import type { Db } from "@terminus/db";
import { liveKitConfig, roomName, type LiveKitConfig } from "./config";
import { liveLivekitRooms } from "./schema";

/** The parts of LiveKit's room service this module calls (a fake in tests). */
export type RoomService = Pick<RoomServiceClient, "createRoom" | "deleteRoom" | "listRooms" | "getParticipant" | "updateParticipant" | "removeParticipant">;
export type RoomServiceFactory = (config: LiveKitConfig) => RoomService;

export const defaultRoomService: RoomServiceFactory = (c) => new RoomServiceClient(c.apiUrl, c.apiKey, c.apiSecret, { requestTimeout: 10 });

/**
 * A token is only for connecting: LiveKit refreshes it for a connected participant. It is short so a removed or
 * demoted member cannot reconnect with an old one for long; a reconnect inside that window is caught by the
 * participant_joined webhook, which holds the connection to the roster's current state.
 */
export const TOKEN_TTL_SECONDS = 5 * 60;
/** LiveKit closes a room nobody joined, or everyone left, after this long (the core's host grace period). */
const ROOM_TIMEOUT_SECONDS = 120;

const speaks = (role: LiveRole) => role === "host" || role === "guest";
const SPEAKER_SOURCES = [TrackSource.CAMERA, TrackSource.MICROPHONE, TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO];

/** What a role may do in the room: the host and guests publish camera, microphone and screen; viewers only subscribe. */
export function grantsFor(role: LiveRole, room: string): VideoGrant {
  const on = speaks(role);
  return {
    roomJoin: true,
    room,
    canSubscribe: true,
    canPublish: on,
    canPublishData: on,
    canPublishSources: on ? SPEAKER_SOURCES : [],
    canUpdateOwnMetadata: false,
  };
}

/** The same rights as a live permission update (raising a hand or going back to the audience, without reconnecting). */
export function permissionFor(role: LiveRole) {
  const on = speaks(role);
  return { canSubscribe: true, canPublish: on, canPublishData: on, canPublishSources: on ? SPEAKER_SOURCES : [], canUpdateMetadata: false };
}

/** LiveKit answers "not found" for a room that already closed or a participant who is not connected: nothing to do. */
export const notFound = (error: unknown) => error instanceof ServerError && (error.status === 404 || error.code === "not_found");
const ignoreNotFound = (error: unknown) => {
  if (!notFound(error)) throw error;
};

async function required(db: Db) {
  const config = await liveKitConfig(db);
  if (!config) throw new Error("LiveKit is not configured");
  return config;
}

async function lastWebhookTime(db: Db, communityId?: string): Promise<string | null> {
  const base = db.select({ at: max(liveLivekitRooms.lastEventAt) }).from(liveLivekitRooms);
  const [row] = communityId ? await base.where(eq(liveLivekitRooms.communityId, communityId)) : await base;
  return row?.at ? new Date(row.at).toISOString() : null;
}

export function createLiveKitProvider(rooms: RoomServiceFactory = defaultRoomService): LiveProvider {
  return {
    transport: "livekit",
    available: async (db) => !!(await liveKitConfig(db)),
    async limits(db) {
      const config = await liveKitConfig(db);
      return { maxParticipants: config?.maxParticipants ?? 100, maxGuests: config?.maxGuests ?? 3 };
    },
    async createRoom(db, room) {
      const config = await required(db);
      const name = roomName(room.roomId);
      const created = await rooms(config).createRoom({
        name,
        emptyTimeout: ROOM_TIMEOUT_SECONDS,
        departureTimeout: ROOM_TIMEOUT_SECONDS,
        maxParticipants: room.maxParticipants,
        metadata: JSON.stringify({ roomId: room.roomId }),
      });
      const sid = created?.sid || null;
      await db
        .insert(liveLivekitRooms)
        .values({ roomId: room.roomId, communityId: room.communityId, name, sid })
        .onConflictDoUpdate({ target: liveLivekitRooms.roomId, set: { sid, openedAt: sql`now()`, closedAt: null } });
    },
    async closeRoom(db, room) {
      await db.update(liveLivekitRooms).set({ closedAt: sql`now()` }).where(and(eq(liveLivekitRooms.roomId, room.roomId), isNull(liveLivekitRooms.closedAt)));
      const config = await liveKitConfig(db);
      if (config) await rooms(config).deleteRoom(roomName(room.roomId)).catch(ignoreNotFound);
    },
    async issueToken(db, input) {
      const config = await required(db);
      // One join is one identity: a rejoin is a new participant with a new token, so an old connection can be told apart.
      const token = new AccessToken(config.apiKey, config.apiSecret, {
        identity: input.participantId,
        name: input.name,
        ttl: TOKEN_TTL_SECONDS,
        metadata: JSON.stringify({ actorId: input.actorId }),
      });
      token.addGrant(grantsFor(input.role, roomName(input.roomId)));
      return { transport: "livekit", url: config.clientUrl, token: await token.toJwt(), expiresAt: new Date(Date.now() + TOKEN_TTL_SECONDS * 1000) };
    },
    async setRole(db, input) {
      const config = await required(db);
      await rooms(config).updateParticipant(roomName(input.roomId), input.participantId, { permission: permissionFor(input.role) }).catch(ignoreNotFound);
    },
    async kick(db, input) {
      const config = await required(db);
      await rooms(config).removeParticipant(roomName(input.roomId), input.participantId).catch(ignoreNotFound);
    },
    async check(db, communityId) {
      const [config, lastWebhookAt] = await Promise.all([liveKitConfig(db), lastWebhookTime(db, communityId)]);
      if (!config) return { ok: false, lastWebhookAt, error: { code: "NOT_CONFIGURED", message: "Set the server URL, API key and API secret" } };
      try {
        const list = await rooms(config).listRooms();
        return { ok: true, rooms: list.length, lastWebhookAt, error: null };
      } catch (error) {
        if (error instanceof ServerError && (error.status === 401 || error.status === 403)) {
          return { ok: false, lastWebhookAt, error: { code: "BAD_CREDENTIALS", message: "The server refused the API key or secret" } };
        }
        return { ok: false, lastWebhookAt, error: { code: "UNREACHABLE", message: `Could not reach ${config.apiUrl}` } };
      }
    },
  };
}
