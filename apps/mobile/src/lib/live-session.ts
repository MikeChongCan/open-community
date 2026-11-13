import { PermissionsAndroid } from "react-native";
import { client, streamClient } from "@/lib/api";
import { MediaStream, RTCPeerConnection, mediaDevices } from "@/lib/webrtc";
import { setSpeaker } from "../../modules/live-audio";
import { LiveSessionCore, type LiveRoom } from "./live-core";
export { publishes, wantedPeers, isPolite, mediaErrorKind, liveStatus, type LiveRoom } from "./live-core";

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
};
export class LiveSession extends LiveSessionCore {
  constructor(room: LiveRoom, overrides = deps) {
    super(room, overrides);
  }
}
