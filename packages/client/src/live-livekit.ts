import { i18n } from "@lingui/core";
import type { Client } from "./index";

/**
 * The client side of a live room on a LiveKit server (`room.transport === "livekit"`), shared by the web app and the
 * phone app. The API stays the source of truth for who is in the room and who may speak: the session heartbeats and
 * follows the room's roster events as in a peer-to-peer room, connects to LiveKit with the token from `live.token`,
 * and publishes camera and microphone only while the roster says it is on stage and LiveKit has granted publishing
 * (the server changes that grant when the host invites or moves someone, on the same connection).
 *
 * LiveKit's own `Room` (livekit-client, which @livekit/react-native also uses) is injected, described here only by the
 * parts used, so this package does not depend on it. Media is handed to the UI as one MediaStream per participant
 * (the platform's MediaStream class is injected too): the screen share when there is one, else the camera, plus audio.
 */

export type LiveRoom = Awaited<ReturnType<Client["live"]["get"]>>;
type Role = LiveRoom["participants"][number]["role"];
const publishes = (role: Role) => role === "host" || role === "guest";

type MediaTrack = { kind: string; enabled?: boolean; _switchCamera?: () => void };
type LkTrack = { kind: string; mediaStreamTrack: MediaTrack; isMuted?: boolean; restartTrack?: (options?: { facingMode?: string }) => Promise<void> };
type LkPublication = { track?: LkTrack; source: string; isMuted?: boolean };
type LkParticipant = { identity: string; trackPublications: Map<string, LkPublication> };
type LkLocalParticipant = LkParticipant & {
  permissions?: { canPublish?: boolean };
  isCameraEnabled: boolean;
  isMicrophoneEnabled: boolean;
  isScreenShareEnabled: boolean;
  setCameraEnabled(enabled: boolean, options?: Record<string, unknown>): Promise<unknown>;
  setMicrophoneEnabled(enabled: boolean): Promise<unknown>;
  setScreenShareEnabled(enabled: boolean): Promise<unknown>;
};
/** The parts of livekit-client's `Room` the session uses. */
export type LiveKitRoomLike = {
  localParticipant: LkLocalParticipant;
  remoteParticipants: Map<string, LkParticipant>;
  on(event: string, listener: (...args: any[]) => void): unknown;
  connect(url: string, token: string): Promise<void>;
  disconnect(): Promise<void>;
};

export type LiveKitSessionDeps<M> = {
  api: Pick<Client["live"], "heartbeat" | "leave" | "token" | "events">;
  /** A new, unconnected livekit-client `Room`. */
  createRoom: () => LiveKitRoomLike;
  /** The platform's MediaStream (the browser's, or react-native-webrtc's on phones). */
  MediaStream: new (tracks: any[]) => M;
  /** Asks for the platform permissions before the camera and microphone open (Android); throws when refused. */
  beforePublish?: () => Promise<void>;
  /** Starts and stops the phone's audio session around a connection. */
  audio?: { start(): Promise<void> | void; stop(): Promise<void> | void };
  /** Camera options for the platform (e.g. resolution and facing mode on phones). */
  cameraOptions?: Record<string, unknown>;
  heartbeatIntervalMs?: number;
  /** Retry delays after LiveKit drops the connection for good (its own short reconnects come first). */
  reconnectDelaysMs?: number[];
};

/** livekit-client's event names (RoomEvent) the session listens to. */
const EV = {
  trackSubscribed: "trackSubscribed",
  trackUnsubscribed: "trackUnsubscribed",
  trackMuted: "trackMuted",
  trackUnmuted: "trackUnmuted",
  localTrackPublished: "localTrackPublished",
  localTrackUnpublished: "localTrackUnpublished",
  participantDisconnected: "participantDisconnected",
  participantPermissionsChanged: "participantPermissionsChanged",
  reconnecting: "reconnecting",
  reconnected: "reconnected",
  disconnected: "disconnected",
} as const;

const SOURCE = { camera: "camera", microphone: "microphone", screen: "screen_share", screenAudio: "screen_share_audio" } as const;

export const mediaErrorKind = (error: unknown): "denied" | "unavailable" => {
  const e = error as { name?: string; message?: string } | null;
  return e?.name === "NotAllowedError" || e?.name === "PermissionDeniedError" || /permission/i.test(e?.message ?? "") ? "denied" : "unavailable";
};

export class LiveKitSessionCore<M> {
  room: LiveRoom;
  /** My own camera (or screen) and microphone, while I publish. */
  local: M | null = null;
  sharing = false;
  error: string | null = null;
  mediaError: "denied" | "unavailable" | null = null;
  audioOnly = false;
  facing: "user" | "environment" = "user";
  connection: "connecting" | "connected" | "reconnecting" | "disconnected" = "connecting";
  version = 0;
  /** This connection's participant: joining again elsewhere replaces it, and this one stops. */
  readonly participantId: string;
  #lk: LiveKitRoomLike | null = null;
  #streams = new Map<string, M>();
  #publishing = false;
  #queue: Promise<void> = Promise.resolve();
  #abort = new AbortController();
  #timer: ReturnType<typeof setInterval> | undefined;
  #listeners = new Set<() => void>();
  #reconnects = 0;

  constructor(
    room: LiveRoom,
    protected deps: LiveKitSessionDeps<M>,
  ) {
    this.room = room;
    this.participantId = room.me!.participantId;
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #changed() {
    this.version++;
    for (const listener of this.#listeners) listener();
  }

  get me() {
    return this.room.me;
  }

  get closed() {
    return this.#abort.signal.aborted;
  }

  /** A participant's media (their identity on LiveKit is their participant id). */
  remoteStream(participantId: string) {
    return this.#streams.get(participantId) ?? null;
  }

  async start() {
    if (this.closed) return;
    this.#timer = setInterval(() => void this.heartbeat(), this.deps.heartbeatIntervalMs ?? 10_000);
    void this.#listen();
    try {
      await this.#connect();
    } catch {
      if (this.closed) return;
      this.error = i18n._(/* i18n */ { id: "Couldn't connect to the live server. Please try again later." });
      this.connection = "disconnected";
      this.#changed();
      return;
    }
    await this.sync(this.room);
  }

  async #connect() {
    const roomId = this.room.roomId!;
    const connection = await this.deps.api.token({ roomId });
    if (connection.transport !== "livekit") throw new Error("This live room is not on LiveKit");
    if (this.closed) return;
    await this.deps.audio?.start();
    const lk = this.deps.createRoom();
    this.#wire(lk);
    this.#lk = lk;
    this.connection = "connecting";
    await lk.connect(connection.url, connection.token);
    if (this.closed) {
      await lk.disconnect();
      return;
    }
    this.connection = "connected";
    this.#reconnects = 0;
    this.#publishing = false;
    for (const p of lk.remoteParticipants.values()) this.#rebuild(p);
    this.#changed();
  }

  #wire(lk: LiveKitRoomLike) {
    const mine = () => this.#lk === lk && !this.closed;
    const remote = (participant: LkParticipant) => {
      if (!mine()) return;
      this.#rebuild(participant);
      this.#changed();
    };
    lk.on(EV.trackSubscribed, (_track, _pub, participant: LkParticipant) => remote(participant));
    lk.on(EV.trackUnsubscribed, (_track, _pub, participant: LkParticipant) => remote(participant));
    lk.on(EV.trackMuted, (_pub, participant: LkParticipant) => (participant === lk.localParticipant ? this.#localChanged(lk) : remote(participant)));
    lk.on(EV.trackUnmuted, (_pub, participant: LkParticipant) => (participant === lk.localParticipant ? this.#localChanged(lk) : remote(participant)));
    lk.on(EV.participantDisconnected, (participant: LkParticipant) => {
      if (!mine()) return;
      this.#streams.delete(participant.identity);
      this.#changed();
    });
    lk.on(EV.localTrackPublished, () => this.#localChanged(lk));
    lk.on(EV.localTrackUnpublished, () => this.#localChanged(lk));
    // The host invited me on stage or moved me back: LiveKit changed what I may send; follow it.
    lk.on(EV.participantPermissionsChanged, (_previous, participant?: LkParticipant) => {
      if (!mine() || (participant && participant !== lk.localParticipant)) return;
      void this.sync(this.room);
    });
    lk.on(EV.reconnecting, () => {
      if (!mine()) return;
      this.connection = "reconnecting";
      this.#changed();
    });
    lk.on(EV.reconnected, () => {
      if (!mine()) return;
      this.connection = "connected";
      this.#changed();
    });
    lk.on(EV.disconnected, () => {
      if (!mine()) return;
      this.connection = "disconnected";
      this.#streams.clear();
      this.local = null;
      this.#publishing = false;
      this.#changed();
      void this.#recover();
    });
  }

  /**
   * LiveKit gave up on the connection (a long network loss, the server removed me, the room closed). Ask the API: if I
   * am still in the room, connect again with a fresh token; if not, the roster update closes the session.
   */
  async #recover() {
    const delays = this.deps.reconnectDelaysMs ?? [1000, 3000, 10_000, 30_000];
    while (!this.closed && this.connection === "disconnected") {
      await this.heartbeat();
      if (this.closed || !this.room.me) return;
      const delay = delays[Math.min(this.#reconnects, delays.length - 1)]!;
      this.#reconnects++;
      if (this.#reconnects > delays.length + 2) {
        this.error = i18n._(/* i18n */ { id: "Lost connection to the live server" });
        this.#changed();
        return;
      }
      await this.#sleep(delay);
      if (this.closed) return;
      try {
        await this.#connect();
        await this.sync(this.room);
        return;
      } catch {
        this.connection = "disconnected";
      }
    }
  }

  #sleep(ms: number) {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.#abort.signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
    });
  }

  #rebuild(participant: LkParticipant) {
    const tracks = trackSet(participant);
    if (tracks.length) this.#streams.set(participant.identity, new this.deps.MediaStream(tracks));
    else this.#streams.delete(participant.identity);
  }

  #localChanged(lk: LiveKitRoomLike) {
    if (this.#lk !== lk || this.closed) return;
    const tracks = trackSet(lk.localParticipant);
    this.local = tracks.length ? new this.deps.MediaStream(tracks) : null;
    this.sharing = lk.localParticipant.isScreenShareEnabled;
    this.#changed();
  }

  async leave() {
    this.close();
    if (this.room.roomId) this.room = await this.deps.api.leave({ roomId: this.room.roomId });
    this.#changed();
    return this.room;
  }

  close() {
    if (this.closed) return;
    this.#abort.abort();
    clearInterval(this.#timer);
    const lk = this.#lk;
    this.#lk = null;
    void lk?.disconnect().catch(() => {});
    void Promise.resolve(this.deps.audio?.stop()).catch(() => {});
    this.#streams.clear();
    this.local = null;
    this.audioOnly = false;
    this.sharing = false;
    this.connection = "disconnected";
  }

  toggle(kind: "audio" | "video") {
    const local = this.#lk?.localParticipant;
    if (!local) return;
    const done = kind === "audio" ? local.setMicrophoneEnabled(!local.isMicrophoneEnabled) : local.setCameraEnabled(!local.isCameraEnabled, this.deps.cameraOptions);
    void done.catch(() => {}).then(() => this.#changed());
  }

  enabled(kind: "audio" | "video") {
    const local = this.#lk?.localParticipant;
    if (!local || !this.#publishing) return false;
    return kind === "audio" ? local.isMicrophoneEnabled : local.isCameraEnabled || local.isScreenShareEnabled;
  }

  /** Shares the screen next to the camera (viewers see the screen while it is on). */
  async shareScreen(on: boolean) {
    const local = this.#lk?.localParticipant;
    if (!local || !this.#publishing) return;
    await local.setScreenShareEnabled(on).catch(() => {});
    this.sharing = local.isScreenShareEnabled;
    this.#changed();
  }

  async switchCamera() {
    const camera = [...(this.#lk?.localParticipant.trackPublications.values() ?? [])].find((p) => p.source === SOURCE.camera)?.track;
    if (!camera) return;
    const next = this.facing === "user" ? "environment" : "user";
    try {
      if (!camera.restartTrack) throw new Error("no restartTrack");
      await camera.restartTrack({ facingMode: next });
    } catch {
      if (!camera.mediaStreamTrack._switchCamera) return;
      camera.mediaStreamTrack._switchCamera();
    }
    this.facing = next;
    this.#changed();
  }

  async heartbeat() {
    if (!this.room.roomId || this.closed) return;
    const room = await this.deps.api.heartbeat({ roomId: this.room.roomId }).catch((error) =>
      (error as { code?: string } | null)?.code === "NOT_FOUND" ? { ...this.room, state: "ended" as const, me: null } : null,
    );
    if (room) await this.sync(room);
  }

  /** Applies a newer view of the room (after a heartbeat, a roster event or a host action), in order. */
  sync(room: LiveRoom) {
    this.#queue = this.#queue.then(() => this.#apply(room)).catch((e) => console.warn("[live]", e));
    return this.#queue;
  }

  async #apply(room: LiveRoom) {
    if (this.closed) return;
    this.room = room;
    const me = room.me;
    if (!me || room.state !== "live" || me.participantId !== this.participantId) {
      if (me && me.participantId !== this.participantId) this.error = i18n._(/* i18n */ { id: "You joined this live somewhere else, so it was disconnected here" });
      this.room = { ...room, me: null };
      this.close();
      this.#changed();
      return;
    }
    const lk = this.#lk;
    if (!lk || this.connection !== "connected") return this.#changed();
    const local = lk.localParticipant;
    // On stage by the roster, and allowed by LiveKit (the grant may follow the roster by a moment).
    const speak = publishes(me.role) && local.permissions?.canPublish !== false;
    if (speak && !this.#publishing) {
      this.#publishing = true;
      await this.#publish(local);
    } else if (!publishes(me.role) && this.#publishing) {
      this.#publishing = false;
      this.audioOnly = false;
      this.mediaError = null;
      await Promise.allSettled([local.setScreenShareEnabled(false), local.setCameraEnabled(false), local.setMicrophoneEnabled(false)]);
      this.local = null;
      this.sharing = false;
    }
    this.#changed();
  }

  async #publish(local: LkLocalParticipant) {
    try {
      await this.deps.beforePublish?.();
    } catch (error) {
      this.mediaError = mediaErrorKind(error);
      return;
    }
    const [camera, mic] = await Promise.allSettled([local.setCameraEnabled(true, this.deps.cameraOptions), local.setMicrophoneEnabled(true)]);
    if (camera.status === "rejected" && mic.status === "rejected") {
      this.mediaError = mediaErrorKind(camera.reason) === "denied" || mediaErrorKind(mic.reason) === "denied" ? "denied" : "unavailable";
      this.#publishing = false;
      return;
    }
    this.mediaError = null;
    this.audioOnly = camera.status === "rejected";
    if (this.#lk) {
      const tracks = trackSet(local);
      this.local = tracks.length ? new this.deps.MediaStream(tracks) : null;
    }
  }

  async #listen() {
    const roomId = this.room.roomId!;
    let delay = 1000;
    while (!this.closed) {
      try {
        const stream = await this.deps.api.events({ roomId }, { signal: this.#abort.signal });
        delay = 1000;
        for await (const event of stream) if (event.type === "live.roster") void this.heartbeat();
      } catch {}
      if (this.closed) break;
      await this.#sleep(delay);
      delay = Math.min(delay * 2, 30_000);
    }
  }
}

/** One video (the screen share when on, else the camera) and the audio tracks a participant sends. */
function trackSet(participant: LkParticipant) {
  const by = new Map<string, LkPublication>();
  for (const pub of participant.trackPublications.values()) if (pub.track) by.set(pub.source, pub);
  const video = by.get(SOURCE.screen) ?? by.get(SOURCE.camera);
  const audio = [by.get(SOURCE.microphone), by.get(SOURCE.screenAudio)];
  return [video, ...audio].filter((p): p is LkPublication => !!p?.track).map((p) => p.track!.mediaStreamTrack);
}
