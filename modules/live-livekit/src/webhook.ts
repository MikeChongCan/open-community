import { eq, lt, sql } from "drizzle-orm";
import { WebhookReceiver, type WebhookEvent } from "livekit-server-sdk";
import { applyLiveTransportEvent, publishLiveRoster, type LiveProvider, type LiveTransportEvent } from "@terminus/core";
import type { ModuleDeps } from "@terminus/sdk";
import { liveKitConfig, roomIdOf } from "./config";
import { notFound, type RoomServiceFactory } from "./provider";
import { liveLivekitRooms, liveLivekitWebhookEvents } from "./schema";

const KEEP_DAYS = 7;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The core participant a LiveKit connection is: its identity (see `issueToken`). */
function participantIdOf(event: WebhookEvent) {
  const identity = event.participant?.identity;
  return identity && UUID.test(identity) ? identity : null;
}

/** The core's view of a LiveKit event, or null for events the roster does not follow (tracks, egress, …). */
function toCoreEvent(event: WebhookEvent, roomId: string): LiveTransportEvent | null {
  if (event.event === "room_finished") return { type: "room_finished", roomId };
  const participantId = participantIdOf(event);
  if (!participantId) return null;
  if (event.event === "participant_joined") return { type: "participant_joined", roomId, participantId };
  if (event.event === "participant_left" || event.event === "participant_connection_aborted") return { type: "participant_left", roomId, participantId };
  return null;
}

/**
 * POST /api/webhooks/live-livekit/<community id>: LiveKit's webhooks (configure the server's `webhook.urls` with this
 * address and the same API key; the community id in the path is not used, rooms are found by name). The body is
 * accepted only with a valid signature from the configured API secret (`Authorization` is a JWT over the body's
 * SHA-256). Each event id is handled once: a redelivery is acknowledged without effect.
 *
 * Joins and leaves keep the roster in step; a join is also held to the roster (a removed member reconnecting with a
 * token that has not expired yet is disconnected again; a demoted guest loses publishing); a finished room ends the
 * live room. Webhooks arrive late and out of order, so a leave is ignored while that identity is connected again (a
 * reconnect replaced the old connection), and only the current room instance's `room_finished` ends the room (not one
 * from before the host went live again). When holding a connection fails, the event is not recorded and the answer
 * is 503, so LiveKit sends it again.
 */
export function createWebhookHandler(provider: LiveProvider, rooms: RoomServiceFactory) {
  return async (request: Request, deps: ModuleDeps & { communityId: string }): Promise<Response> => {
    const config = await liveKitConfig(deps.db);
    if (!config) return Response.json({ error: "LiveKit is not configured" }, { status: 404 });
    const body = await request.text();
    let event: WebhookEvent;
    try {
      // LiveKit's servers send `Authorization`; the JS SDK names the header `Authorize`.
      const auth = request.headers.get("authorization") ?? request.headers.get("authorize") ?? undefined;
      event = await new WebhookReceiver(config.apiKey, config.apiSecret).receive(body, auth);
    } catch {
      return Response.json({ error: "Invalid signature" }, { status: 401 });
    }
    if (!event.id || !event.event) return Response.json({ error: "Not a LiveKit event" }, { status: 400 });

    const name = event.room?.name ?? null;
    const roomId = roomIdOf(name ?? undefined);
    // A leave of an identity that is connected again is an old connection's (LiveKit replaced it): not a leave.
    let stillConnected = false;
    if (roomId && name && event.participant?.identity && (event.event === "participant_left" || event.event === "participant_connection_aborted")) {
      stillConnected = await rooms(config)
        .getParticipant(name, event.participant.identity)
        .then((p) => !event.participant?.sid || p.sid !== event.participant.sid)
        .catch((error) => (notFound(error) ? false : Promise.reject(error)));
    }
    const result = await deps.db.transaction(async (tx) => {
      const [fresh] = await tx
        .insert(liveLivekitWebhookEvents)
        .values({ id: event.id, event: event.event, roomName: name })
        .onConflictDoNothing()
        .returning({ id: liveLivekitWebhookEvents.id });
      if (!fresh) return { duplicate: true as const };
      if (!roomId) return { duplicate: false as const };
      const [known] = await tx.select({ sid: liveLivekitRooms.sid }).from(liveLivekitRooms).where(eq(liveLivekitRooms.roomId, roomId));
      const sid = event.room?.sid || null;
      // LiveKit made a new instance of the room (e.g. someone joined after it closed): it is the current one now.
      if (event.event === "room_started" && sid) await tx.update(liveLivekitRooms).set({ sid }).where(eq(liveLivekitRooms.roomId, roomId));
      const stale = event.event === "room_finished" && !!known?.sid && !!sid && known.sid !== sid;
      await tx
        .update(liveLivekitRooms)
        .set({ lastEventAt: sql`now()`, ...(event.event === "room_finished" && !stale ? { closedAt: sql`coalesce(${liveLivekitRooms.closedAt}, now())` } : {}) })
        .where(eq(liveLivekitRooms.roomId, roomId));
      const core = stale || stillConnected ? null : toCoreEvent(event, roomId);
      return { duplicate: false as const, applied: core ? await applyLiveTransportEvent(tx, "livekit", core) : null };
    });
    if (result.duplicate) return Response.json({ ok: true, duplicate: true });
    // A week of event ids is plenty to recognize LiveKit's retries.
    await deps.db.delete(liveLivekitWebhookEvents).where(lt(liveLivekitWebhookEvents.receivedAt, sql`now() - make_interval(days => ${KEEP_DAYS})`));
    const applied = "applied" in result ? result.applied : null;
    if (applied?.changed && applied.communityId && roomId) publishLiveRoster(deps.realtime, applied.communityId, roomId);
    if (applied?.enforce && roomId) {
      const { participantId, role } = applied.enforce;
      try {
        await (role === null ? provider.kick(deps.db, { roomId, participantId }) : provider.setRole(deps.db, { roomId, participantId, role }));
      } catch (error) {
        // Not done: forget the event so LiveKit's retry applies it again (applying a join twice is harmless).
        console.error("[live-livekit] could not hold a connection to the roster", error instanceof Error ? error.message : error);
        await deps.db.delete(liveLivekitWebhookEvents).where(eq(liveLivekitWebhookEvents.id, event.id));
        return Response.json({ error: "Could not apply the event; send it again" }, { status: 503 });
      }
    }
    return Response.json({ ok: true, duplicate: false });
  };
}
