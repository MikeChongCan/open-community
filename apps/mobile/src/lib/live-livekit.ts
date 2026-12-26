import { AndroidAudioTypePresets, AudioSession, registerGlobals } from "@livekit/react-native";
import { LiveKitSessionCore, type LiveKitRoomLike } from "@terminus/client/live-livekit";
import { Room } from "livekit-client";
import { PermissionsAndroid } from "react-native";
import { client, streamClient } from "@/lib/api";
import { MediaStream } from "@/lib/webrtc";
import type { LiveRoom } from "./live-core";

// livekit-client runs on react-native-webrtc's globals. Loaded only for rooms on a LiveKit server.
registerGlobals();

async function androidPermissions() {
  if (process.env.EXPO_OS !== "android") return;
  const result = await PermissionsAndroid.requestMultiple([PermissionsAndroid.PERMISSIONS.CAMERA, PermissionsAndroid.PERMISSIONS.RECORD_AUDIO]);
  if (result[PermissionsAndroid.PERMISSIONS.RECORD_AUDIO] !== PermissionsAndroid.RESULTS.GRANTED) {
    throw Object.assign(new Error("permission denied"), { name: "NotAllowedError" });
  }
}

/** A live room on the deployment's LiveKit server, in the phone app (@livekit/react-native). */
export class LiveKitSession extends LiveKitSessionCore<MediaStream> {
  readonly transport = "livekit" as const;

  constructor(room: LiveRoom) {
    super(room, {
      api: { heartbeat: client.live.heartbeat, leave: client.live.leave, token: client.live.token, events: streamClient.live.events },
      // Tiles render MediaStreams in RTCView, which LiveKit's adaptive stream cannot see; keep it off.
      createRoom: () => new Room({ adaptiveStream: false, dynacast: true }) as unknown as LiveKitRoomLike,
      MediaStream,
      beforePublish: androidPermissions,
      // Speaker by default, as in the peer-to-peer room.
      audio: {
        start: async () => {
          await AudioSession.configureAudio({ android: { preferredOutputList: ["speaker"], audioTypeOptions: AndroidAudioTypePresets.communication }, ios: { defaultOutput: "speaker" } });
          await AudioSession.startAudioSession();
        },
        stop: () => AudioSession.stopAudioSession(),
      },
      cameraOptions: { facingMode: "user", resolution: { width: 1280, height: 720, frameRate: 30 } },
    });
  }
}
