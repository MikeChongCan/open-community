import { beforeEach, expect, test } from "bun:test";
import { i18n } from "@lingui/core";
import { LiveKitSessionCore, type LiveKitRoomLike, type LiveRoom } from "./live-livekit";

beforeEach(() => i18n.loadAndActivate({ locale: "en", messages: {} }));

const ROOM = "11111111-1111-4111-8111-111111111111";
const ME = "22222222-2222-4222-8222-222222222222";
const HOST = "33333333-3333-4333-8333-333333333333";
const actor = (id: string) => ({ id, displayName: id.slice(0, 4), handle: id.slice(0, 4), avatarUrl: null }) as never;

function room(role: "host" | "guest" | "viewer", over: Partial<LiveRoom> = {}): LiveRoom {
  return {
    eventId: ROOM,
    roomId: ROOM,
    state: "live",
    startedAt: new Date(),
    endedAt: null,
    host: actor(HOST),
    participants: [
      { id: HOST, actor: actor(HOST), role: "host", joinedAt: new Date() },
      { id: ME, actor: actor(ME), role, joinedAt: new Date() },
    ],
    me: { participantId: ME, role },
    canHost: role === "host",
    kicked: false,
    removed: [],
    transport: "livekit",
    maxParticipants: 100,
    maxGuests: 3,
    iceServers: [],
    ...over,
  };
}

class FakeStream {
  constructor(readonly tracks: { kind: string; id: string }[]) {}
}

type Pub = { source: string; track?: { kind: string; mediaStreamTrack: { kind: string; id: string } } };
const pub = (source: string, kind: string, id = source): Pub => ({ source, track: { kind, mediaStreamTrack: { kind, id } } });

function fakeLiveKit(canPublish: boolean) {
  const handlers = new Map<string, ((...args: any[]) => void)[]>();
  const calls: string[] = [];
  const local = {
    identity: ME,
    trackPublications: new Map<string, Pub>(),
    permissions: { canPublish },
    isCameraEnabled: false,
    isMicrophoneEnabled: false,
    isScreenShareEnabled: false,
    failCamera: false,
    async setCameraEnabled(on: boolean) {
      calls.push(`camera:${on}`);
      if (on && local.failCamera) throw Object.assign(new Error("no camera"), { name: "NotFoundError" });
      local.isCameraEnabled = on;
      if (on) local.trackPublications.set("cam", pub("camera", "video", "my-cam"));
      emit("localTrackPublished");
    },
    async setMicrophoneEnabled(on: boolean) {
      calls.push(`mic:${on}`);
      local.isMicrophoneEnabled = on;
      if (on) local.trackPublications.set("mic", pub("microphone", "audio", "my-mic"));
      emit("localTrackPublished");
    },
    async setScreenShareEnabled(on: boolean) {
      calls.push(`screen:${on}`);
      local.isScreenShareEnabled = on;
    },
  };
  const remote = new Map<string, { identity: string; trackPublications: Map<string, Pub> }>();
  const emit = (event: string, ...args: unknown[]) => {
    for (const h of handlers.get(event) ?? []) h(...args);
  };
  const lk: LiveKitRoomLike & { emit: typeof emit; calls: string[]; local: typeof local; remote: typeof remote; connected: { url: string; token: string }[] } = {
    localParticipant: local,
    remoteParticipants: remote,
    on(event, listener) {
      handlers.set(event, [...(handlers.get(event) ?? []), listener]);
      return lk;
    },
    connected: [],
    async connect(url, token) {
      lk.connected.push({ url, token });
    },
    async disconnect() {
      calls.push("disconnect");
    },
    emit,
    calls,
    local,
    remote,
  };
  return lk;
}

function session(initial: LiveRoom, opts: { canPublish?: boolean; heartbeat?: () => LiveRoom } = {}) {
  const rooms: ReturnType<typeof fakeLiveKit>[] = [];
  const tokens: string[] = [];
  let n = 0;
  const s = new LiveKitSessionCore(initial, {
    api: {
      token: (async () => {
        const token = `token-${++n}`;
        tokens.push(token);
        return { transport: "livekit", url: "wss://lk.test", token, expiresAt: new Date() };
      }) as never,
      heartbeat: (async () => opts.heartbeat?.() ?? s.room) as never,
      leave: (async () => ({ ...s.room, me: null })) as never,
      events: (async (_input: unknown, { signal }: { signal: AbortSignal }) =>
        (async function* () {
          await new Promise((r) => signal.addEventListener("abort", r, { once: true }));
        })()) as never,
    },
    createRoom: () => {
      const lk = fakeLiveKit(opts.canPublish ?? (initial.me!.role !== "viewer"));
      rooms.push(lk);
      return lk;
    },
    MediaStream: FakeStream,
    heartbeatIntervalMs: 60_000,
    reconnectDelaysMs: [1],
  });
  return { s, rooms, tokens };
}

test("a viewer connects with the API's token and never opens camera or microphone", async () => {
  const { s, rooms, tokens } = session(room("viewer"));
  await s.start();
  expect(rooms[0]!.connected).toEqual([{ url: "wss://lk.test", token: tokens[0]! }]);
  expect(rooms[0]!.calls).toEqual([]);
  expect(s.local).toBeNull();
  expect(s.enabled("audio")).toBe(false);
  s.close();
});

test("the host publishes camera and microphone once connected", async () => {
  const { s, rooms } = session(room("host"));
  await s.start();
  expect(rooms[0]!.calls.sort()).toEqual(["camera:true", "mic:true"]);
  expect((s.local as unknown as FakeStream).tracks.map((t) => t.id)).toEqual(["my-cam", "my-mic"]);
  expect(s.enabled("video")).toBe(true);
  s.toggle("audio");
  await Bun.sleep(1);
  expect(s.enabled("audio")).toBe(false);
  s.close();
});

test("on stage: publishing waits for LiveKit's grant, and stops when moved back", async () => {
  const { s, rooms } = session(room("viewer"));
  await s.start();
  const lk = rooms[0]!;
  // The roster says guest before LiveKit's permission arrives: nothing is published yet.
  await s.sync(room("guest"));
  expect(lk.calls).toEqual([]);
  lk.local.permissions.canPublish = true;
  lk.emit("participantPermissionsChanged", { canPublish: false }, lk.local);
  await s.sync(s.room);
  expect(lk.calls.sort()).toEqual(["camera:true", "mic:true"]);
  // Back to the audience: tracks stop.
  lk.calls.length = 0;
  await s.sync(room("viewer"));
  expect(lk.calls.sort()).toEqual(["camera:false", "mic:false", "screen:false"]);
  expect(s.local).toBeNull();
  s.close();
});

test("no camera: the guest goes on audio only", async () => {
  const { s, rooms } = session(room("viewer"), { canPublish: true });
  await s.start();
  rooms[0]!.local.failCamera = true;
  await s.sync(room("guest"));
  expect(s.audioOnly).toBe(true);
  expect(s.mediaError).toBeNull();
  s.close();
});

test("remote media is keyed by participant id and prefers the screen share", async () => {
  const { s, rooms } = session(room("viewer"));
  await s.start();
  const lk = rooms[0]!;
  const host = { identity: HOST, trackPublications: new Map<string, Pub>([["c", pub("camera", "video", "host-cam")], ["m", pub("microphone", "audio", "host-mic")]]) };
  lk.remote.set(HOST, host);
  lk.emit("trackSubscribed", {}, {}, host);
  expect((s.remoteStream(HOST) as unknown as FakeStream).tracks.map((t) => t.id)).toEqual(["host-cam", "host-mic"]);
  host.trackPublications.set("s", pub("screen_share", "video", "host-screen"));
  lk.emit("trackSubscribed", {}, {}, host);
  expect((s.remoteStream(HOST) as unknown as FakeStream).tracks.map((t) => t.id)).toEqual(["host-screen", "host-mic"]);
  lk.emit("participantDisconnected", host);
  expect(s.remoteStream(HOST)).toBeNull();
  s.close();
});

test("joining again elsewhere, removal or the end of the room closes the session", async () => {
  const { s, rooms } = session(room("viewer"));
  await s.start();
  await s.sync(room("viewer", { me: { participantId: "44444444-4444-4444-8444-444444444444", role: "viewer" } }));
  expect(s.error).toBe("You joined this live somewhere else, so it was disconnected here");
  expect(s.closed).toBe(true);
  expect(rooms[0]!.calls).toContain("disconnect");

  const ended = session(room("viewer"));
  await ended.s.start();
  await ended.s.sync(room("viewer", { state: "ended", me: null }));
  expect(ended.s.closed).toBe(true);
  expect(ended.s.me).toBeNull();
});

test("a dropped connection reconnects with a fresh token while the roster still has me", async () => {
  const { s, rooms, tokens } = session(room("viewer"));
  await s.start();
  rooms[0]!.emit("disconnected");
  expect(s.connection).toBe("disconnected");
  for (let i = 0; i < 50 && rooms.length < 2; i++) await Bun.sleep(5);
  await Bun.sleep(5);
  expect(tokens).toEqual(["token-1", "token-2"]);
  expect(rooms[1]!.connected).toEqual([{ url: "wss://lk.test", token: "token-2" }]);
  expect(s.connection).toBe("connected");
  s.close();
});

test("a dropped connection after removal does not reconnect", async () => {
  const removed = room("viewer", { me: null, kicked: true });
  const { s, rooms, tokens } = session(room("viewer"), { heartbeat: () => removed });
  await s.start();
  rooms[0]!.emit("disconnected");
  await Bun.sleep(20);
  expect(tokens).toEqual(["token-1"]);
  expect(s.closed).toBe(true);
  expect(s.room.kicked).toBe(true);
});

test("heartbeat NOT_FOUND ends and closes the session", async () => {
  const { s, rooms } = session(room("viewer"), {
    heartbeat: () => {
      throw Object.assign(new Error("Event not found"), { code: "NOT_FOUND" });
    },
  });
  await s.start();
  await s.heartbeat();
  expect(s.closed).toBe(true);
  expect(s.room.state).toBe("ended");
  expect(s.me).toBeNull();
  expect(rooms[0]!.calls).toContain("disconnect");
});
