import path from "node:path";
import { defineModule } from "@terminus/sdk";
import { createLiveKitProvider, defaultRoomService, type RoomServiceFactory } from "./provider";
import { createWebhookHandler } from "./webhook";

/**
 * Live rooms on a LiveKit server (issue #27): self-hosted (see compose.yaml) or LiveKit Cloud, chosen only by settings.
 *
 * Loading the module changes nothing until the settings center (or LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET)
 * names a server: until then, and if the server cannot be reached when a room goes live, rooms use the core's
 * peer-to-peer mesh. With a server, the core keeps the roster and decides who may join and speak; this module turns
 * that into LiveKit: tokens whose grants follow the role, permission updates when someone takes or leaves the stage,
 * disconnects on removal, closing the room when it ends, and webhooks that keep the roster in step.
 *
 * `livekit-server-sdk` stays here, on the server; the apps use LiveKit's client SDKs with the token from `live.token`.
 */
export function createLiveLivekitModule(rooms: RoomServiceFactory = defaultRoomService) {
  const liveProvider = createLiveKitProvider(rooms);
  return defineModule({
    id: "live-livekit",
    name: "LiveKit live rooms",
    description: "Live rooms through a LiveKit server: larger rooms, several guests on stage, server-side permissions.",
    migrations: { folder: path.resolve(import.meta.dirname, "../migrations") },
    liveProvider,
    webhook: createWebhookHandler(liveProvider, rooms),
  });
}

export default createLiveLivekitModule();
export { grantsFor, permissionFor, TOKEN_TTL_SECONDS, type RoomService, type RoomServiceFactory } from "./provider";
export { liveKitConfig, roomName, roomIdOf, type LiveKitConfig } from "./config";
