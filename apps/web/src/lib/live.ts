import { t } from "@lingui/core/macro";
import type { Client } from "@terminus/client";
import { client } from "@/lib/api";
import type { LiveKitSession } from "@/lib/live-livekit";

export type LiveRoom = Awaited<ReturnType<Client["live"]["get"]>>;
/** A joined live room: peer-to-peer (`LiveSession`) or on the deployment's LiveKit server (`LiveKitSession`). */
export type LiveRoomSession = LiveSession | LiveKitSession;

/** The session for the room's transport; LiveKit's client is only downloaded for LiveKit rooms. */
export async function openLiveSession(room: LiveRoom): Promise<LiveRoomSession> {
  if (room.transport === "livekit") {
    const { LiveKitSession } = await import("@/lib/live-livekit");
    return new LiveKitSession(room);
  }
  return new LiveSession(room);
}
type Payload = Parameters<Client["live"]["signal"]>[0]["payload"];
type Peer = { pc: RTCPeerConnection; polite: boolean; makingOffer: boolean; ignoreOffer: boolean; stream: MediaStream | null };

const publishes = (role: LiveRoom["participants"][number]["role"]) => role === "host" || role === "guest";

/**
 * The browser side of a live room: one RTCPeerConnection per pair where either side publishes (the host and the
 * guest send to everyone; viewers only receive), negotiated with the "perfect negotiation" pattern. Signals arrive
 * through `live.signals`, pulled when the room's event stream says one is waiting and on every heartbeat.
 */
export class LiveSession {
  readonly transport = "mesh" as const;
  room: LiveRoom;
  local: MediaStream | null = null;
  sharing = false;
  error: string | null = null;
  #peers = new Map<string, Peer>();
  #camera: MediaStreamTrack | null = null;
  #after: string | undefined;
  #seen = new Set<string>();
  #queue = Promise.resolve();
  #outbox: Promise<unknown> = Promise.resolve();
  #pulling = false;
  #pullAgain = false;
  #abort = new AbortController();
  #timer: ReturnType<typeof setInterval> | undefined;
  #listeners = new Set<() => void>();
  version = 0;

  /** This connection's participant: joining again elsewhere (another tab) replaces it, and this one stops. */
  readonly participantId: string;

  constructor(room: LiveRoom) {
    this.room = room;
    this.participantId = room.me!.participantId;
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #changed() {
    this.version++;
    for (const l of this.#listeners) l();
  }

  get me() {
    return this.room.me;
  }

  remoteStream(participantId: string) {
    return this.#peers.get(participantId)?.stream ?? null;
  }

  async start() {
    await this.sync(this.room);
    this.#timer = setInterval(() => void this.#heartbeat(), 10_000);
    void this.#listen();
    void this.#pull();
  }

  async leave() {
    this.close();
    if (this.room.roomId) this.room = await client.live.leave({ roomId: this.room.roomId });
    this.#changed();
  }

  close() {
    this.#abort.abort();
    clearInterval(this.#timer);
    for (const peer of this.#peers.values()) peer.pc.close();
    this.#peers.clear();
    for (const track of this.local?.getTracks() ?? []) track.stop();
    this.#camera?.stop();
    this.local = null;
    this.#camera = null;
  }

  toggle(kind: "audio" | "video") {
    for (const track of this.local?.getTracks() ?? []) if (track.kind === kind) track.enabled = !track.enabled;
    this.#changed();
  }

  enabled(kind: "audio" | "video") {
    return this.local?.getTracks().some((t) => t.kind === kind && t.enabled) ?? false;
  }

  /** Sends the screen instead of the camera, until sharing stops (here or from the browser's own bar). */
  async shareScreen(on: boolean) {
    if (!this.local) return;
    const current = this.local.getVideoTracks()[0];
    let next: MediaStreamTrack | null | undefined;
    if (on) {
      const display = await navigator.mediaDevices.getDisplayMedia({ video: true }).catch(() => null);
      next = display?.getVideoTracks()[0];
      if (!next) return;
      next.onended = () => void this.shareScreen(false);
      this.#camera = current ?? null;
    } else {
      next = this.#camera;
      this.#camera = null;
      if (current && current !== next) current.stop();
    }
    if (!next) return;
    if (current) this.local.removeTrack(current);
    this.local.addTrack(next);
    for (const peer of this.#peers.values()) {
      for (const sender of peer.pc.getSenders()) if (sender.track?.kind === "video") await sender.replaceTrack(next);
    }
    this.sharing = on;
    this.#changed();
  }

  async #heartbeat() {
    if (!this.room.roomId) return;
    const room = await client.live.heartbeat({ roomId: this.room.roomId }).catch((error) =>
      (error as { code?: string } | null)?.code === "NOT_FOUND" ? { ...this.room, state: "ended" as const, me: null } : null,
    );
    if (room) await this.sync(room);
    void this.#pull();
  }

  /** Applies a newer view of the room (after a heartbeat or a host action), in order with incoming signals. */
  sync(room: LiveRoom) {
    this.#queue = this.#queue.then(() => this.#apply(room)).catch((error) => console.warn("[live]", error));
    return this.#queue;
  }

  /** Brings the connections in line with the roster: who to connect to, and whether this side sends media. */
  async #apply(room: LiveRoom) {
    // Closed (left, ended, deleted): a heartbeat that started earlier must not bring the session back.
    if (this.#abort.signal.aborted) return;
    this.room = room;
    const me = room.me;
    if (!me || room.state !== "live" || me.participantId !== this.participantId) {
      if (me && me.participantId !== this.participantId) this.error = t`You joined this live room somewhere else, so this window was disconnected.`;
      this.room = { ...room, me: null };
      this.close();
      this.#changed();
      return;
    }
    const sending = publishes(me.role);
    if (sending && !this.local) {
      const media = navigator.mediaDevices;
      this.local = await media.getUserMedia({ video: true, audio: true }).catch(() => media.getUserMedia({ audio: true }).catch(() => null));
      this.error = this.local ? null : t`Can't open your camera or microphone. Check your browser's permissions.`;
    } else if (!sending && this.local) {
      for (const track of this.local.getTracks()) track.stop();
      this.#camera?.stop();
      this.#camera = null;
      this.local = null;
      this.sharing = false;
    }
    const wanted = new Set(room.participants.filter((p) => p.id !== me.participantId && (sending || publishes(p.role))).map((p) => p.id));
    for (const [id, peer] of this.#peers) {
      if (wanted.has(id)) continue;
      peer.pc.close();
      this.#peers.delete(id);
    }
    for (const id of wanted) {
      const { pc } = this.#peer(id);
      const senders = pc.getSenders();
      if (this.local) {
        for (const track of this.local.getTracks()) if (!senders.some((s) => s.track === track)) pc.addTrack(track, this.local);
      } else {
        for (const sender of senders) if (sender.track) pc.removeTrack(sender);
      }
    }
    this.#changed();
  }

  #peer(id: string) {
    const existing = this.#peers.get(id);
    if (existing) return existing;
    const pc = new RTCPeerConnection({ iceServers: this.room.iceServers });
    const peer: Peer = { pc, polite: this.room.me!.participantId < id, makingOffer: false, ignoreOffer: false, stream: null };
    pc.ontrack = ({ track, streams }) => {
      peer.stream = streams[0] ?? peer.stream ?? new MediaStream();
      if (!peer.stream.getTracks().includes(track)) peer.stream.addTrack(track);
      track.onunmute = () => this.#changed();
      this.#changed();
    };
    pc.onicecandidate = ({ candidate: c }) =>
      void this.#send(id, { candidate: c && { candidate: c.candidate, sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex, usernameFragment: c.usernameFragment } });
    pc.onnegotiationneeded = async () => {
      try {
        peer.makingOffer = true;
        await pc.setLocalDescription();
        await this.#send(id, { description: pc.localDescription!.toJSON() as { type: "offer" | "answer"; sdp: string } });
      } finally {
        peer.makingOffer = false;
      }
    };
    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === "failed") pc.restartIce();
      this.#changed();
    };
    this.#peers.set(id, peer);
    return peer;
  }

  /** One at a time, so a description is stored before the ICE candidates gathered right after it. */
  #send(to: string, payload: Payload) {
    const roomId = this.room.roomId;
    if (!roomId) return Promise.resolve();
    this.#outbox = this.#outbox.then(() => client.live.signal({ roomId, to, payload })).catch(() => {});
    return this.#outbox;
  }

  async #receive(from: string, payload: Payload) {
    const peer = this.#peer(from);
    const { pc } = peer;
    if ("description" in payload) {
      const description = payload.description;
      const collision = description.type === "offer" && (peer.makingOffer || pc.signalingState !== "stable");
      peer.ignoreOffer = !peer.polite && collision;
      if (peer.ignoreOffer) return;
      await pc.setRemoteDescription(description);
      if (description.type === "offer") {
        await pc.setLocalDescription();
        await this.#send(from, { description: pc.localDescription!.toJSON() as { type: "offer" | "answer"; sdp: string } });
      }
      return;
    }
    try {
      await pc.addIceCandidate(payload.candidate ?? undefined);
    } catch (error) {
      if (!peer.ignoreOffer) throw error;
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
        const { participantId, items } = await client.live.signals({ roomId, after: this.#after });
        if (participantId !== this.participantId) break;
        for (const item of items) {
          if (this.#seen.has(item.id)) continue;
          this.#seen.add(item.id);
          this.#after = item.id;
          this.#queue = this.#queue.then(() => this.#receive(item.from, item.payload)).catch((error) => console.warn("[live]", error));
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
        const stream = await client.live.events({ roomId }, { signal: this.#abort.signal });
        delay = 1000;
        for await (const event of stream) {
          if (event.type === "live.signal") void this.#pull();
          else void this.#heartbeat();
        }
      } catch {
      }
      if (this.#abort.signal.aborted) break;
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 2, 30_000);
    }
  }
}
