import { LiveKitSessionCore, type LiveKitRoomLike } from "@terminus/client/live-livekit";
import { Room } from "livekit-client";
import { client, streamClient } from "@/lib/api";
import type { LiveRoom } from "./live-core";

/** The app's web build: livekit-client on the browser's WebRTC. */
export class LiveKitSession extends LiveKitSessionCore<MediaStream> {
  readonly transport = "livekit" as const;

  constructor(room: LiveRoom) {
    super(room, {
      api: { heartbeat: client.live.heartbeat, leave: client.live.leave, token: client.live.token, events: streamClient.live.events },
      createRoom: () => new Room({ adaptiveStream: false, dynacast: true }) as unknown as LiveKitRoomLike,
      MediaStream: globalThis.MediaStream,
    });
  }
}
