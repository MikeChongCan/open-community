import { describe, expect, test } from "bun:test";
import { LiveSessionCore, isPolite, mediaErrorKind, wantedPeers, type LiveRoom } from "./live-core";

const room = {
  roomId: "room",
  eventId: "event",
  state: "live",
  maxParticipants: 6,
  canHost: false,
  kicked: false,
  me: { participantId: "viewer", role: "viewer" },
  iceServers: [],
  removed: [],
  participants: [
    { id: "host", role: "host" },
    { id: "guest", role: "guest" },
    { id: "viewer", role: "viewer" },
    { id: "other", role: "viewer" },
  ],
} as unknown as LiveRoom;

describe("live mesh", () => {
  test("selects peers and the polite side", () => {
    expect(wantedPeers(room, "viewer", false)).toEqual(["host", "guest"]);
    expect(wantedPeers(room, "host", true)).toEqual(["guest", "viewer", "other"]);
    expect(isPolite("a", "b")).toBe(true);
    expect(isPolite("b", "a")).toBe(false);
    expect(mediaErrorKind({ name: "NotAllowedError" })).toBe("denied");
    expect(mediaErrorKind(new Error("missing device"))).toBe("unavailable");
  });
  test("sends heartbeats while camera permissions are pending", async () => {
    const hostRoom = { ...room, me: { ...room.me!, participantId: "host", role: "host" as const } };
    let heartbeatSent!: () => void;
    const heartbeat = new Promise<void>((resolve) => {
      heartbeatSent = resolve;
    });
    const deps: any = {
      api: {
        heartbeat: async () => {
          heartbeatSent();
          return hostRoom;
        },
        events: async () => ({ async *[Symbol.asyncIterator]() {} }),
      },
      rtc: { getUserMedia: () => new Promise(() => {}) },
      setSpeaker: () => {},
      heartbeatIntervalMs: 10,
    };
    const session = new LiveSessionCore(hostRoom, deps);
    void session.start();
    try {
      const result = await Promise.race([
        heartbeat.then(() => "heartbeat"),
        new Promise<string>((resolve) => setTimeout(() => resolve("timeout"), 500)),
      ]);
      expect(result).toBe("heartbeat");
    } finally {
      session.close();
    }
  });
  test("answers offers, ignores end-of-candidates and closes on replacement or end", async () => {
    const peers: FakePC[] = [];
    const sent: any[] = [];
    let items: any[] = [
      { id: "1", from: "host", payload: { description: { type: "offer", sdp: "offer" } } },
      { id: "2", from: "host", payload: { candidate: null } },
      { id: "3", from: "new-host", payload: { description: { type: "offer", sdp: "new offer" } } },
    ];
    class FakePC {
      signalingState = "stable";
      localDescription: any = null;
      iceConnectionState = "new";
      closed = false;
      constructor() {
        peers.push(this);
      }
      addEventListener() {}
      getSenders() {
        return [];
      }
      close() {
        this.closed = true;
      }
      async setRemoteDescription() {}
      async setLocalDescription() {
        this.localDescription = { type: "answer", sdp: "answer" };
      }
      async addIceCandidate() {
        throw new Error("null candidate should not be passed");
      }
    }
    const deps: any = {
      api: {
        signal: async (v: any) => {
          sent.push(v);
        },
        signals: async () => {
          const result = items;
          items = [];
          return { participantId: "viewer", items: result };
        },
        heartbeat: async () => ({ ...room, me: { ...room.me!, participantId: "elsewhere" } }),
        events: async () => ({ async *[Symbol.asyncIterator]() {} }),
        leave: async () => room,
      },
      rtc: { RTCPeerConnection: FakePC, MediaStream: class {}, getUserMedia: async () => null },
      setSpeaker: () => {},
      joinedElsewhere: () => "You joined this live room somewhere else",
    };
    const session = new LiveSessionCore(room, deps);
    await session.start();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sent).toContainEqual({
      roomId: "room",
      to: "host",
      payload: { description: { type: "answer", sdp: "answer" } },
    });
    expect(sent).toContainEqual({
      roomId: "room",
      to: "new-host",
      payload: { description: { type: "answer", sdp: "answer" } },
    });
    await session.heartbeat();
    expect(session.error).toBe("You joined this live room somewhere else");
    expect(peers.every((p) => p.closed)).toBe(true);
    const another = new LiveSessionCore(room, deps);
    await another.start();
    await another.sync({ ...room, state: "ended" });
    expect(peers.every((p) => p.closed)).toBe(true);
  });
  test("heartbeat NOT_FOUND ends and closes the session", async () => {
    const peers: { closed: boolean }[] = [];
    class FakePC {
      signalingState = "stable";
      localDescription: any = null;
      iceConnectionState = "new";
      closed = false;
      constructor() {
        peers.push(this);
      }
      addEventListener() {}
      getSenders() {
        return [];
      }
      close() {
        this.closed = true;
      }
    }
    const deps: any = {
      api: {
        heartbeat: async () => {
          throw Object.assign(new Error("Event not found"), { code: "NOT_FOUND" });
        },
        signals: async () => ({ participantId: "viewer", items: [] }),
        events: async () => ({ async *[Symbol.asyncIterator]() {} }),
      },
      rtc: { RTCPeerConnection: FakePC, MediaStream: class {}, getUserMedia: async () => null },
      setSpeaker: () => {},
      joinedElsewhere: () => "elsewhere",
    };
    const session = new LiveSessionCore(room, deps);
    await session.start();
    expect(peers.length).toBeGreaterThan(0);
    expect(peers.every((p) => !p.closed)).toBe(true);
    await session.heartbeat();
    expect(session.room.state).toBe("ended");
    expect(session.room.me).toBeNull();
    expect(peers.every((p) => p.closed)).toBe(true);
  });
});
