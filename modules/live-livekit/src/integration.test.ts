import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { RoomServiceClient } from "livekit-server-sdk";
import { createApp } from "@terminus/api/app";
import { seed } from "@terminus/api/seed";
import { createDb, schema } from "@terminus/db";
import liveLivekit, { roomName } from "./index";
import { liveLivekitWebhookEvents } from "./schema";

/**
 * Against a real LiveKit server. Skipped unless LIVEKIT_TEST_URL is set, e.g. a dev server:
 *   docker run --rm -p 7880:7880 -p 7881:7881 -p 50000-50100:50000-50100/udp livekit/livekit-server:v1.9 --dev --bind 0.0.0.0
 *   LIVEKIT_TEST_URL=http://localhost:7880 bun test src/integration.test.ts
 * LIVEKIT_TEST_KEY / LIVEKIT_TEST_SECRET default to the dev server's devkey / secret.
 *
 * Webhooks: with LIVEKIT_TEST_WEBHOOK_PORT the API listens on that port, and the server must be configured to send its
 * webhooks to http://<this machine>:<port>/api/webhooks/live-livekit/<any id> (compose.yaml's LIVEKIT_WEBHOOK_URL).
 * Real participants are LiveKit CLI clients run with Docker (`docker <LIVEKIT_TEST_DOCKER args> run livekit/livekit-cli`,
 * host network, so the server's URL must work from the Docker host).
 */
const URL_ = process.env.LIVEKIT_TEST_URL;
const KEY = process.env.LIVEKIT_TEST_KEY ?? "devkey";
const SECRET = process.env.LIVEKIT_TEST_SECRET ?? "secret";
const PORT = Number(process.env.LIVEKIT_TEST_WEBHOOK_PORT) || 0;
const DOCKER = (process.env.LIVEKIT_TEST_DOCKER ?? "").split(" ").filter(Boolean);

setDefaultTimeout(120_000);

describe.skipIf(!URL_)("live-livekit against a real LiveKit server", () => {
  const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
  // bun runs a skipped describe body to collect its tests: only build the client when a server is configured.
  const rooms = URL_ ? new RoomServiceClient(URL_, KEY, SECRET) : (undefined as unknown as RoomServiceClient);
  let s: Awaited<ReturnType<typeof seed>>;
  let app: ReturnType<typeof createApp>;
  let server: ReturnType<typeof Bun.serve> | undefined;
  const containers: string[] = [];
  let n = 0;

  const call = async (key: string, method: string, path: string, body?: unknown) => {
    const res = await app.fetch(new Request(`http://test/api/v1${path}`, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }));
    return { status: res.status, json: (await res.json()) as any };
  };

  async function liveRoom() {
    const space = await call(s.keys.admin, "POST", "/spaces", { type: "events", name: `LK real ${n++}`, visibility: "open" });
    const ev = await call(s.keys.admin, "POST", "/events", {
      spaceId: space.json.id,
      title: "真实 LiveKit",
      body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "x" }] }] },
      startsAt: new Date(Date.now() + 3_600_000).toISOString(),
      endsAt: new Date(Date.now() + 7_200_000).toISOString(),
      timezone: "Asia/Shanghai",
      location: { type: "online", url: "https://example.test/live" },
    });
    const started = await call(s.keys.admin, "POST", `/events/${ev.json.id}/live/start`);
    expect(started.json.transport).toBe("livekit");
    const roomId = started.json.roomId as string;
    const host = await call(s.keys.admin, "POST", `/live/${roomId}/join`);
    const viewer = await call(s.keys.member, "POST", `/live/${roomId}/join`);
    return { eventId: ev.json.id as string, roomId, hostId: host.json.me.participantId as string, viewerId: viewer.json.me.participantId as string };
  }

  async function until<T>(what: string, read: () => Promise<T>, ok: (v: T) => boolean, ms = 30_000) {
    const deadline = Date.now() + ms;
    let last: T;
    do {
      last = await read();
      if (ok(last)) return last;
      await Bun.sleep(500);
    } while (Date.now() < deadline);
    throw new Error(`timed out waiting for ${what}: ${JSON.stringify(last, (_k, v) => (typeof v === "bigint" ? String(v) : v))}`);
  }

  /** A real WebRTC participant (the LiveKit CLI) joining as a roster participant's identity. */
  async function joinAs(identity: string, room: string) {
    const name = `i27-lk-${crypto.randomUUID().slice(0, 8)}`;
    containers.push(name);
    const run = Bun.spawn(["docker", ...DOCKER, "run", "-d", "--rm", "--network", "host", "--name", name, "livekit/livekit-cli", "room", "join", "--url", URL_!, "--api-key", KEY, "--api-secret", SECRET, "--identity", identity, room], { stderr: "pipe", stdout: "pipe" });
    expect(await run.exited).toBe(0);
  }

  const participants = async (room: string) => (await rooms.listParticipants(room).catch(() => [])).map((p) => ({ identity: p.identity, canPublish: p.permission?.canPublish ?? null }));
  const hooks = (room: string, event: string) => db.select().from(liveLivekitWebhookEvents).where(and(eq(liveLivekitWebhookEvents.roomName, room), eq(liveLivekitWebhookEvents.event, event)));

  beforeAll(async () => {
    process.env.LIVEKIT_URL = URL_;
    process.env.LIVEKIT_API_KEY = KEY;
    process.env.LIVEKIT_API_SECRET = SECRET;
    const slug = `lk-real-${Date.now()}`;
    s = await seed(db, slug);
    app = createApp(db, [liveLivekit], { communitySlug: slug });
    if (PORT) server = Bun.serve({ port: PORT, hostname: "0.0.0.0", fetch: (req) => app.fetch(req) });
  });

  afterAll(async () => {
    for (const name of containers) await Bun.spawn(["docker", ...DOCKER, "rm", "-f", name], { stdout: "ignore", stderr: "ignore" }).exited;
    server?.stop(true);
    for (const k of ["LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET"]) delete process.env[k];
    await db.delete(schema.communities).where(eq(schema.communities.id, s.communityId)).catch(() => {});
    await db.$client.end();
  });

  test("go live opens the room on the server, the settings check sees it, ending deletes it", async () => {
    const { eventId, roomId } = await liveRoom();
    const [room] = await rooms.listRooms([roomName(roomId)]);
    expect(room).toMatchObject({ name: roomName(roomId), maxParticipants: 100, emptyTimeout: 120, departureTimeout: 120 });
    const check = await call(s.keys.admin, "POST", "/settings/live/test");
    expect(check.json).toMatchObject({ ok: true, transport: "livekit", error: null });
    expect(check.json.rooms).toBeGreaterThanOrEqual(1);
    expect((await call(s.keys.admin, "POST", `/events/${eventId}/live/end`)).json.state).toBe("ended");
    expect(await rooms.listRooms([roomName(roomId)])).toEqual([]);
  });

  test("a wrong secret is reported by the settings check", async () => {
    process.env.LIVEKIT_API_SECRET = "not-the-secret-not-the-secret-not-the";
    try {
      const check = await call(s.keys.admin, "POST", "/settings/live/test");
      expect(check.json).toMatchObject({ ok: false, error: { code: "BAD_CREDENTIALS" } });
    } finally {
      process.env.LIVEKIT_API_SECRET = SECRET;
    }
  });

  test.skipIf(!PORT)("real participants: webhooks hold connections to the roster, stage and removal apply live", async () => {
    const { eventId, roomId, viewerId } = await liveRoom();
    const name = roomName(roomId);
    // The CLI's own token may publish; the signed participant_joined webhook makes the module hold it to "viewer".
    await joinAs(viewerId, name);
    await until("the viewer to connect", () => participants(name), (ps) => ps.some((p) => p.identity === viewerId));
    await until("the join webhook to downgrade the viewer", () => participants(name), (ps) => ps.find((p) => p.identity === viewerId)?.canPublish === false);
    expect(await hooks(name, "participant_joined")).toHaveLength(1);

    // On stage: publishing allowed on the same connection; back to the audience: revoked.
    expect((await call(s.keys.admin, "PUT", `/live/${roomId}/participants/${s.actors.member.id}/role`, { role: "guest" })).status).toBe(200);
    await until("guest permissions", () => participants(name), (ps) => ps.find((p) => p.identity === viewerId)?.canPublish === true, 10_000);
    await call(s.keys.admin, "PUT", `/live/${roomId}/participants/${s.actors.member.id}/role`, { role: "viewer" });
    await until("viewer permissions", () => participants(name), (ps) => ps.find((p) => p.identity === viewerId)?.canPublish === false, 10_000);

    // Removed: disconnected by the server, and the leave webhook arrives (applied once).
    expect((await call(s.keys.admin, "DELETE", `/live/${roomId}/participants/${s.actors.member.id}`)).status).toBe(200);
    await until("the removed member to be gone", () => participants(name), (ps) => !ps.some((p) => p.identity === viewerId), 10_000);
    await until("the leave webhook", () => hooks(name, "participant_left"), (rows) => rows.length === 1);

    // A reconnect with a token minted before the removal is disconnected again by the join webhook.
    await joinAs(viewerId, name);
    await until("the stale reconnect to be kicked", async () => (await hooks(name, "participant_joined")).length, (count) => count === 2);
    await until("the stale connection to be gone", () => participants(name), (ps) => !ps.some((p) => p.identity === viewerId), 15_000);

    // Ending deletes the room; the room_finished webhook is applied once.
    await call(s.keys.admin, "POST", `/events/${eventId}/live/end`);
    await until("room_finished", () => hooks(name, "room_finished"), (rows) => rows.length === 1);
  });

  test.skipIf(!PORT)("an empty LiveKit room that finishes on its own ends the live room", async () => {
    const { eventId, roomId, hostId } = await liveRoom();
    const name = roomName(roomId);
    await joinAs(hostId, name);
    await until("the host to connect", () => participants(name), (ps) => ps.some((p) => p.identity === hostId));
    // Someone deletes the room on the server (or it empties out): the webhook ends the live room in the app.
    await rooms.deleteRoom(name);
    await until("the live room to end", async () => (await call(s.keys.member, "GET", `/events/${eventId}/live`)).json.state, (state) => state === "ended");
  });
});
