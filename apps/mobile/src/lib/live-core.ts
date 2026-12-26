import type { Client } from "@terminus/client";
import type { RTCPeerConnection, MediaStream, MediaStreamTrack } from "@livekit/react-native-webrtc";

export type LiveRoom = Awaited<ReturnType<Client["live"]["get"]>>;
type Payload = Parameters<Client["live"]["signal"]>[0]["payload"];
type Role = LiveRoom["participants"][number]["role"];
export const publishes = (role: Role) => role === "host" || role === "guest";
export const wantedPeers = (room: LiveRoom, myId: string, sending: boolean) =>
  room.participants.filter((p) => p.id !== myId && (sending || publishes(p.role))).map((p) => p.id);
export const isPolite = (myId: string, otherId: string) => myId < otherId;
export const mediaErrorKind = (error: unknown): "denied" | "unavailable" => {
  const e = error as { name?: string; message?: string } | null;
  return e?.name === "NotAllowedError" || e?.name === "PermissionDeniedError" || /permission/i.test(e?.message ?? "")
    ? "denied"
    : "unavailable";
};
type Deps = {
  api: Pick<Client["live"], "heartbeat" | "leave" | "signal" | "signals" | "events">;
  rtc: {
    RTCPeerConnection: typeof RTCPeerConnection;
    MediaStream: typeof MediaStream;
    getUserMedia: (video: boolean) => Promise<MediaStream>;
  };
  setSpeaker: (on: boolean) => void;
  /** The message shown when this member joined the room on another device (translated by the app; see live-session.ts). */
  joinedElsewhere: () => string;
  heartbeatIntervalMs?: number;
};
type Peer = {
  pc: RTCPeerConnection;
  polite: boolean;
  makingOffer: boolean;
  ignoreOffer: boolean;
  stream: MediaStream | null;
};

/** Ordered signaling and roster updates for the same mesh used by the web client. */
export class LiveSessionCore {
  room: LiveRoom;
  local: MediaStream | null = null;
  error: string | null = null;
  mediaError: "denied" | "unavailable" | null = null;
  audioOnly = false;
  facing: "user" | "environment" = "user";
  version = 0;
  readonly participantId: string;
  #peers = new Map<string, Peer>();
  #after: string | undefined;
  #seen = new Set<string>();
  #queue: Promise<void> = Promise.resolve();
  #outbox: Promise<unknown> = Promise.resolve();
  #pulling = false;
  #pullAgain = false;
  #abort = new AbortController();
  #timer: ReturnType<typeof setInterval> | undefined;
  #listeners = new Set<() => void>();
  #speaker = false;
  constructor(
    room: LiveRoom,
    protected deps: Deps,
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
  #enableSpeaker() {
    if (!this.#speaker) {
      this.#speaker = true;
      this.deps.setSpeaker(true);
    }
  }
  get me() {
    return this.room.me;
  }
  remoteStream(id: string) {
    return this.#peers.get(id)?.stream ?? null;
  }
  async start() {
    if (this.#abort.signal.aborted) return;
    // Permission prompts can outlast the server timeout, so heartbeats must begin before media acquisition.
    this.#timer = setInterval(() => void this.heartbeat(), this.deps.heartbeatIntervalMs ?? 10_000);
    void this.#listen();
    await this.sync(this.room);
    if (!this.#abort.signal.aborted) void this.#pull();
  }
  async leave() {
    this.close();
    if (this.room.roomId) this.room = await this.deps.api.leave({ roomId: this.room.roomId });
    this.#changed();
    return this.room;
  }
  close() {
    this.#abort.abort();
    clearInterval(this.#timer);
    for (const peer of this.#peers.values()) peer.pc.close();
    this.#peers.clear();
    for (const track of this.local?.getTracks() ?? []) track.stop();
    this.local = null;
    this.audioOnly = false;
    this.deps.setSpeaker(false);
    this.#speaker = false;
  }
  toggle(kind: "audio" | "video") {
    for (const t of this.local?.getTracks() ?? []) if (t.kind === kind) t.enabled = !t.enabled;
    this.#changed();
  }
  enabled(kind: "audio" | "video") {
    return this.local?.getTracks().some((t) => t.kind === kind && t.enabled) ?? false;
  }
  async switchCamera() {
    const track = this.local?.getVideoTracks()[0] as (MediaStreamTrack & { _switchCamera?: () => void }) | undefined;
    if (!track) return;
    const next = this.facing === "user" ? "environment" : "user";
    try {
      await track.applyConstraints({ facingMode: next });
    } catch {
      if (!track._switchCamera) return;
      track._switchCamera();
    }
    this.facing = next;
    this.#changed();
  }
  async heartbeat() {
    if (!this.room.roomId || this.#abort.signal.aborted) return;
    const room = await this.deps.api.heartbeat({ roomId: this.room.roomId }).catch((error) =>
      (error as { code?: string } | null)?.code === "NOT_FOUND" ? { ...this.room, state: "ended" as const, me: null } : null,
    );
    if (room) await this.sync(room);
    void this.#pull();
  }
  sync(room: LiveRoom) {
    this.#queue = this.#queue.then(() => this.#apply(room)).catch((e) => console.warn("[live]", e));
    return this.#queue;
  }
  async #apply(room: LiveRoom) {
    if (this.#abort.signal.aborted) return;
    this.room = room;
    const me = room.me;
    if (!me || room.state !== "live" || me.participantId !== this.participantId) {
      if (me && me.participantId !== this.participantId) this.error = this.deps.joinedElsewhere();
      this.room = { ...room, me: null };
      this.close();
      this.#changed();
      return;
    }
    const sending = publishes(me.role);
    if (sending && !this.local) {
      try {
        this.local = await this.deps.rtc.getUserMedia(true);
      } catch (first) {
        try {
          this.local = await this.deps.rtc.getUserMedia(false);
        } catch (second) {
          this.mediaError =
            mediaErrorKind(first) === "denied" || mediaErrorKind(second) === "denied" ? "denied" : "unavailable";
        }
      }
      if (this.#abort.signal.aborted) {
        for (const track of this.local?.getTracks() ?? []) track.stop();
        this.local = null;
        return;
      }
      if (this.local) {
        this.mediaError = null;
        this.audioOnly = this.local.getVideoTracks().length === 0;
        this.#enableSpeaker();
      }
    } else if (!sending && this.local) {
      for (const track of this.local.getTracks()) track.stop();
      this.local = null;
      this.audioOnly = false;
      this.mediaError = null;
    }
    const wanted = new Set(wantedPeers(room, me.participantId, sending));
    for (const [id, peer] of this.#peers)
      if (!wanted.has(id)) {
        peer.pc.close();
        this.#peers.delete(id);
      }
    for (const id of wanted) {
      const { pc } = this.#peer(id);
      const senders = pc.getSenders();
      if (this.local)
        for (const track of this.local.getTracks()) {
          if (!senders.some((s) => s.track === track)) pc.addTrack(track, this.local);
        }
      else for (const sender of senders) if (sender.track) pc.removeTrack(sender);
    }
    this.#changed();
  }
  #peer(id: string) {
    const existing = this.#peers.get(id);
    if (existing) return existing;
    const pc = new this.deps.rtc.RTCPeerConnection({ iceServers: this.room.iceServers });
    const peer: Peer = {
      pc,
      polite: isPolite(this.participantId, id),
      makingOffer: false,
      ignoreOffer: false,
      stream: null,
    };
    pc.addEventListener("track", ({ track, streams }) => {
      if (!track) return;
      peer.stream = streams[0] ?? peer.stream ?? new this.deps.rtc.MediaStream();
      if (!peer.stream.getTracks().includes(track)) peer.stream.addTrack(track);
      if (track.kind === "audio") this.#enableSpeaker();
      this.#changed();
    });
    pc.addEventListener(
      "icecandidate",
      ({ candidate: c }) =>
        void this.#send(id, {
          candidate: c
            ? {
                candidate: c.candidate,
                sdpMid: c.sdpMid,
                sdpMLineIndex: c.sdpMLineIndex,
                usernameFragment: (c as typeof c & { usernameFragment?: string | null }).usernameFragment,
              }
            : null,
        }),
    );
    pc.addEventListener("negotiationneeded", () => {
      void (async () => {
        try {
          peer.makingOffer = true;
          await pc.setLocalDescription();
          await this.#sendDescription(id, pc);
        } finally {
          peer.makingOffer = false;
        }
      })().catch(() => {});
    });
    pc.addEventListener("iceconnectionstatechange", () => {
      if (pc.iceConnectionState === "failed") pc.restartIce();
      this.#changed();
    });
    this.#peers.set(id, peer);
    return peer;
  }
  #sendDescription(id: string, pc: RTCPeerConnection) {
    const d = pc.localDescription;
    if (!d || (d.type !== "offer" && d.type !== "answer")) return Promise.resolve();
    return this.#send(id, { description: { type: d.type, sdp: d.sdp ?? "" } });
  }
  #send(to: string, payload: Payload) {
    const roomId = this.room.roomId;
    if (!roomId) return Promise.resolve();
    this.#outbox = this.#outbox.then(() => this.deps.api.signal({ roomId, to, payload })).catch(() => {});
    return this.#outbox;
  }
  async #receive(from: string, payload: Payload) {
    if (this.#abort.signal.aborted) return;
    const peer = this.#peer(from);
    const { pc } = peer;
    if ("description" in payload) {
      const d = payload.description;
      const collision = d.type === "offer" && (peer.makingOffer || pc.signalingState !== "stable");
      peer.ignoreOffer = !peer.polite && collision;
      if (peer.ignoreOffer) return;
      await pc.setRemoteDescription(d);
      if (d.type === "offer") {
        await pc.setLocalDescription();
        await this.#sendDescription(from, pc);
      }
    } else if (payload.candidate?.candidate) {
      try {
        await pc.addIceCandidate(payload.candidate);
      } catch (e) {
        if (!peer.ignoreOffer) throw e;
      }
    }
  }
  async #pull() {
    const roomId = this.room.roomId;
    if (!roomId || !this.room.me || this.#abort.signal.aborted) return;
    if (this.#pulling) {
      this.#pullAgain = true;
      return;
    }
    this.#pulling = true;
    try {
      do {
        this.#pullAgain = false;
        const { participantId, items } = await this.deps.api.signals({ roomId, after: this.#after });
        if (participantId !== this.participantId || this.#abort.signal.aborted) break;
        for (const item of items) {
          if (this.#seen.has(item.id)) continue;
          this.#seen.add(item.id);
          this.#after = item.id;
          this.#queue = this.#queue
            .then(() => this.#receive(item.from, item.payload))
            .catch((e) => console.warn("[live]", e));
        }
      } while (this.#pullAgain);
    } catch {
    } finally {
      this.#pulling = false;
    }
  }
  async #listen() {
    const roomId = this.room.roomId!;
    let delay = 1000;
    while (!this.#abort.signal.aborted) {
      try {
        const stream = await this.deps.api.events({ roomId }, { signal: this.#abort.signal });
        delay = 1000;
        for await (const event of stream) {
          if (event.type === "live.signal") void this.#pull();
          else void this.heartbeat();
        }
      } catch {}
      if (this.#abort.signal.aborted) break;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, delay);
        this.#abort.signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
      delay = Math.min(delay * 2, 30_000);
    }
  }
}
