import { Room } from "livekit-client";
import { LiveKitSessionCore, type LiveKitRoomLike } from "@terminus/client/live-livekit";
import { client } from "@/lib/api";
import type { LiveRoom } from "@/lib/live";

/**
 * A live room on the deployment's LiveKit server, in the browser. Loaded only for such rooms (see `openLiveSession`),
 * so peer-to-peer rooms never download livekit-client.
 */
export class LiveKitSession extends LiveKitSessionCore<MediaStream> {
  readonly transport = "livekit" as const;

  constructor(room: LiveRoom) {
    super(room, {
      api: { heartbeat: client.live.heartbeat, leave: client.live.leave, token: client.live.token, events: client.live.events },
      // Tiles play MediaStreams in their own <video> elements, which LiveKit's adaptive stream cannot see; keep it off.
      createRoom: () => new Room({ adaptiveStream: false, dynacast: true }) as unknown as LiveKitRoomLike,
      MediaStream: globalThis.MediaStream,
    });
  }
}
