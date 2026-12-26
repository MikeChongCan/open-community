import { PermissionsAndroid } from "react-native";
import { client, streamClient } from "@/lib/api";
import { MediaStream, RTCPeerConnection, mediaDevices } from "@/lib/webrtc";
import { setSpeaker } from "../../modules/live-audio";
import { LiveSessionCore, type LiveRoom } from "./live-core";
import type { LiveKitSession } from "./live-livekit";
import { t } from "@lingui/core/macro";
export { publishes, wantedPeers, isPolite, mediaErrorKind, type LiveRoom } from "./live-core";

/** The room's state for its header: live with how many are on stage, ended, or not started yet. */
export function liveStatus(room: LiveRoom) {
  const count = room.participants.length;
  const max = room.maxParticipants;
  if (room.state === "live") return t`Live · ${count}/${max} people`;
  return room.state === "ended" ? t`Live ended` : t`Not live yet`;
}

const deps = {
  api: {
    heartbeat: client.live.heartbeat,
    leave: client.live.leave,
    signal: client.live.signal,
    signals: client.live.signals,
    events: streamClient.live.events,
  },
  rtc: {
    RTCPeerConnection,
    MediaStream,
    getUserMedia: async (video: boolean) => {
      if (process.env.EXPO_OS === "android") {
        const result = await PermissionsAndroid.requestMultiple(
          video
            ? [PermissionsAndroid.PERMISSIONS.CAMERA, PermissionsAndroid.PERMISSIONS.RECORD_AUDIO]
            : [PermissionsAndroid.PERMISSIONS.RECORD_AUDIO],
        );
        if (
          result[PermissionsAndroid.PERMISSIONS.RECORD_AUDIO] !== PermissionsAndroid.RESULTS.GRANTED ||
          (video && result[PermissionsAndroid.PERMISSIONS.CAMERA] !== PermissionsAndroid.RESULTS.GRANTED)
        )
          throw Object.assign(new Error("permission denied"), { name: "NotAllowedError" });
      }
      return mediaDevices.getUserMedia(
        video
          ? { audio: true, video: { facingMode: "user", width: 1280, height: 720, frameRate: 30 } }
          : { audio: true, video: false },
      );
    },
  },
  setSpeaker,
  joinedElsewhere: () => t`You joined this live room somewhere else, so it was disconnected here`,
};
/** A peer-to-peer (mesh) live room. */
export class LiveSession extends LiveSessionCore {
  readonly transport = "mesh" as const;
  constructor(room: LiveRoom, overrides = deps) {
    super(room, overrides);
  }
}

/** A joined live room: peer-to-peer, or on the deployment's LiveKit server. */
export type LiveRoomSession = LiveSession | LiveKitSession;

/** The session for the room's transport; LiveKit's SDK is only loaded for LiveKit rooms. */
export async function openLiveSession(room: LiveRoom): Promise<LiveRoomSession> {
  if (room.transport === "livekit") {
    const { LiveKitSession } = await import("./live-livekit");
    return new LiveKitSession(room);
  }
  return new LiveSession(room);
}
