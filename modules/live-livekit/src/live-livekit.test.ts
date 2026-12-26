import { afterAll, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { AccessToken, ServerError, TokenVerifier, TrackSource } from "livekit-server-sdk";
import { createApp } from "@terminus/api/app";
import { seed } from "@terminus/api/seed";
import { createDb, schema } from "@terminus/db";
import { createLiveLivekitModule, roomName, TOKEN_TTL_SECONDS, type RoomService } from "./index";
import { liveLivekitRooms, liveLivekitWebhookEvents } from "./schema";

// Apply core + module migrations first (bun --filter @terminus/edition-hosted migrate). LiveKit's room service is a
// fake that records calls; tokens are real JWTs (checked with LiveKit's verifier) and webhooks are signed the way the
// LiveKit server signs them. integration.test.ts runs the same flows against a real LiveKit server.
setDefaultTimeout(60_000);
const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const KEY = "APItestkey";
const SECRET = "test-secret-at-least-32-characters-long-xx";
const ENV = { LIVEKIT_URL: "wss://live.example.test", LIVEKIT_API_KEY: KEY, LIVEKIT_API_SECRET: SECRET, LIVEKIT_MAX_GUESTS: "2" };
const LIVE_KEYS = ["live.livekitUrl", "live.livekitPublicUrl", "live.livekitApiKey", "live.livekitApiSecret", "live.maxParticipants", "live.maxGuests"];

type Call = { method: string; args: unknown[] };
const calls: Call[] = [];
let failCreate = false;
let failKick = false;
let failSetRole = false;
let failListRooms = false;
let sids = 0;
/** Who LiveKit says is connected now: identity → connection sid. */
const connected = new Map<string, string>();
const unavailable = () => new ServerError("unavailable", "server unavailable", 503, "unavailable");
const fake: RoomService = {
  createRoom: async (...args) => {
    calls.push({ method: "createRoom", args });
    if (failCreate) throw new Error("connect ECONNREFUSED");
    return { sid: `RM_${++sids}` } as never;
  },
  getParticipant: async (_room, identity) => {
    const sid = connected.get(identity);
    if (!sid) throw new ServerError("not_found", "participant not found", 404, "not_found");
    return { identity, sid } as never;
  },
  deleteRoom: async (...args) => {
    calls.push({ method: "deleteRoom", args });
    throw new ServerError("not_found", "room not found", 404, "not_found");
  },
  listRooms: async (...args) => {
    calls.push({ method: "listRooms", args });
    if (failListRooms) throw new Error("connect ECONNREFUSED");
    return [{}, {}] as never;
  },
  updateParticipant: (async (...args: unknown[]) => {
    calls.push({ method: "updateParticipant", args });
    if (failSetRole) throw unavailable();
    return {} as never;
  }) as RoomService["updateParticipant"],
  removeParticipant: async (...args) => {
    calls.push({ method: "removeParticipant", args });
    if (failKick) throw unavailable();
    // Not connected (yet): the module must treat it as done.
    throw new ServerError("not_found", "participant not found", 404, "not_found");
  },
};
const configs: { apiUrl: string }[] = [];
const module = createLiveLivekitModule((config) => {
  configs.push(config);
  return fake;
});

let s: Awaited<ReturnType<typeof seed>>;
let app: ReturnType<typeof createApp>;
let n = 0;
const doc = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

async function call(key: string, method: string, path: string, body?: unknown) {
  const res = await app.fetch(
    new Request(`http://test/api/v1${path}`, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }),
  );
  return { status: res.status, json: (await res.json()) as any };
}

async function event() {
  const space = await call(s.keys.admin, "POST", "/spaces", { type: "events", name: `LiveKit ${n++}`, visibility: "open" });
  const res = await call(s.keys.admin, "POST", "/events", {
    spaceId: space.json.id,
    title: "LiveKit 直播",
    body: doc("多人连麦"),
    startsAt: new Date(Date.now() + 3_600_000).toISOString(),
    endsAt: new Date(Date.now() + 7_200_000).toISOString(),
    timezone: "Asia/Shanghai",
    location: { type: "online", url: "https://example.test/live" },
  });
  expect(res.status).toBe(200);
  return res.json.id as string;
}

/** The admin goes live and joins as host; the member joins as a viewer. */
async function liveRoom() {
  const eventId = await event();
  const started = await call(s.keys.admin, "POST", `/events/${eventId}/live/start`);
  expect(started.status).toBe(200);
  const roomId = started.json.roomId as string;
  const host = await call(s.keys.admin, "POST", `/live/${roomId}/join`);
  const viewer = await call(s.keys.member, "POST", `/live/${roomId}/join`);
  return { eventId, roomId, started: started.json, hostId: host.json.me.participantId as string, viewerId: viewer.json.me.participantId as string };
}

const verify = (token: string) => new TokenVerifier(KEY, SECRET).verify(token);

async function signed(body: unknown, secret = SECRET, key = KEY) {
  const text = JSON.stringify(body);
  const token = new AccessToken(key, secret);
  token.sha256 = createHash("sha256").update(text).digest("base64");
  return { text, auth: await token.toJwt() };
}

async function webhook(body: unknown, opts: { secret?: string; header?: string | null } = {}) {
  const { text, auth } = await signed(body, opts.secret);
  const headers: Record<string, string> = { "content-type": "application/webhook+json" };
  if (opts.header !== null) headers[opts.header ?? "authorization"] = auth;
  const res = await app.fetch(new Request(`http://test/api/webhooks/live-livekit/${s.communityId}`, { method: "POST", headers, body: text }));
  return { status: res.status, json: (await res.json()) as any };
}

const lkEvent = (event: string, roomId: string, identity?: string, opts: { roomSid?: string; sid?: string } = {}) => ({
  id: `EV_${crypto.randomUUID()}`,
  event,
  createdAt: String(Math.floor(Date.now() / 1000)),
  room: { name: roomName(roomId), ...(opts.roomSid ? { sid: opts.roomSid } : {}) },
  ...(identity ? { participant: { sid: opts.sid ?? `PA_${identity.slice(0, 8)}`, identity } } : {}),
});

function configure(on: boolean) {
  for (const [k, v] of Object.entries(ENV)) {
    if (on) process.env[k] = v;
    else delete process.env[k];
  }
}

beforeAll(async () => {
  const slug = `livekit-${Date.now()}`;
  s = await seed(db, slug);
  app = createApp(db, [module], { communitySlug: slug });
});

beforeEach(() => {
  configure(true);
  failCreate = false;
  failKick = false;
  failSetRole = false;
  failListRooms = false;
  connected.clear();
  calls.length = 0;
});

afterAll(async () => {
  configure(false);
  await db.delete(schema.instanceSettings).where(inArray(schema.instanceSettings.key, LIVE_KEYS));
  await db.delete(schema.communities).where(eq(schema.communities.id, s.communityId)).catch(() => {});
  await db.$client.end();
});

test("a room going live opens a LiveKit room with the configured limits", async () => {
  const { roomId, started } = await liveRoom();
  expect(started).toMatchObject({ transport: "livekit", maxParticipants: 100, maxGuests: 2, iceServers: [] });
  const create = calls.find((c) => c.method === "createRoom")!;
  expect(create.args[0]).toMatchObject({ name: `terminus-${roomId}`, maxParticipants: 100, emptyTimeout: 120, departureTimeout: 120 });
  // The API calls the room service over https; the apps connect over wss.
  expect(configs.at(-1)!.apiUrl).toBe("https://live.example.test");
  const [row] = await db.select().from(liveLivekitRooms).where(eq(liveLivekitRooms.roomId, roomId));
  expect(row).toMatchObject({ name: `terminus-${roomId}`, closedAt: null });
});

test("before going live, the room shows what a go-live would use", async () => {
  const eventId = await event();
  expect((await call(s.keys.member, "GET", `/events/${eventId}/live`)).json).toMatchObject({ state: "scheduled", transport: "livekit", maxParticipants: 100, maxGuests: 2 });
  configure(false);
  expect((await call(s.keys.member, "GET", `/events/${eventId}/live`)).json).toMatchObject({ state: "scheduled", transport: "mesh", maxParticipants: 6, maxGuests: 1 });
  expect(calls).toEqual([]);
});

test("token grants follow the role: the host and guests publish, viewers only subscribe", async () => {
  const { roomId, hostId, viewerId } = await liveRoom();

  const host = await call(s.keys.admin, "POST", `/live/${roomId}/token`);
  expect(host.status).toBe(200);
  expect(host.json).toMatchObject({ transport: "livekit", url: "wss://live.example.test" });
  const hostClaims = await verify(host.json.token);
  expect(hostClaims.sub).toBe(hostId);
  expect(hostClaims.name).toBe(s.actors.admin.displayName);
  expect(hostClaims.video).toMatchObject({ roomJoin: true, room: `terminus-${roomId}`, canPublish: true, canSubscribe: true, canPublishData: true });
  // Sources travel as their lowercase names in the JWT.
  expect(hostClaims.video!.canPublishSources as unknown as string[]).toEqual(["camera", "microphone", "screen_share", "screen_share_audio"]);
  expect(hostClaims.exp! - hostClaims.nbf!).toBeLessThanOrEqual(TOKEN_TTL_SECONDS);

  const viewer = await call(s.keys.member, "POST", `/live/${roomId}/token`);
  const viewerClaims = await verify(viewer.json.token);
  expect(viewerClaims.sub).toBe(viewerId);
  expect(viewerClaims.video).toMatchObject({ roomJoin: true, room: `terminus-${roomId}`, canPublish: false, canSubscribe: true, canPublishData: false });

  // Taking the stage changes permissions on the live connection, and later tokens carry them.
  const up = await call(s.keys.admin, "PUT", `/live/${roomId}/participants/${s.actors.member.id}/role`, { role: "guest" });
  expect(up.status).toBe(200);
  const update = calls.find((c) => c.method === "updateParticipant")!;
  expect(update.args.slice(0, 2)).toEqual([`terminus-${roomId}`, viewerId]);
  expect(update.args[2]).toMatchObject({ permission: { canPublish: true, canSubscribe: true, canPublishSources: [TrackSource.CAMERA, TrackSource.MICROPHONE, TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO] } });
  expect((await verify((await call(s.keys.member, "POST", `/live/${roomId}/token`)).json.token)).video!.canPublish).toBe(true);

  calls.length = 0;
  await call(s.keys.admin, "PUT", `/live/${roomId}/participants/${s.actors.member.id}/role`, { role: "viewer" });
  expect(calls.find((c) => c.method === "updateParticipant")!.args[2]).toMatchObject({ permission: { canPublish: false, canSubscribe: true } });
});

test("the stage size is configurable", async () => {
  const { roomId } = await liveRoom();
  const extra = [];
  for (let i = 0; i < 2; i++) {
    const [actor] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", handle: `lk${n}x${i}`, displayName: `LK ${i}` }).returning();
    const { issueApiKey } = await import("@terminus/core");
    extra.push({ id: actor!.id, key: await issueApiKey(db, { actorId: actor!.id, name: "t", scopes: { actions: ["*"] } }) });
  }
  for (const x of extra) expect((await call(x.key, "POST", `/live/${roomId}/join`)).status).toBe(200);
  expect((await call(s.keys.admin, "PUT", `/live/${roomId}/participants/${s.actors.member.id}/role`, { role: "guest" })).status).toBe(200);
  expect((await call(s.keys.admin, "PUT", `/live/${roomId}/participants/${extra[0]!.id}/role`, { role: "guest" })).status).toBe(200);
  const third = await call(s.keys.admin, "PUT", `/live/${roomId}/participants/${extra[1]!.id}/role`, { role: "guest" });
  expect(third.status).toBe(409);
  expect(third.json.data).toEqual({ reason: "LIVE_ONE_GUEST", params: { max: 2 } });
});

test("only participants get a token; a removed member is disconnected and refused", async () => {
  const { roomId, viewerId } = await liveRoom();
  // Joined nobody: no token. Agents cannot join live rooms at all.
  const outsider = await call(s.keys.agent, "POST", `/live/${roomId}/token`);
  expect(outsider.status).toBe(403);

  const removed = await call(s.keys.admin, "DELETE", `/live/${roomId}/participants/${s.actors.member.id}`);
  expect(removed.status).toBe(200);
  expect(calls.filter((c) => c.method === "removeParticipant").map((c) => c.args)).toEqual([[`terminus-${roomId}`, viewerId]]);
  const refused = await call(s.keys.member, "POST", `/live/${roomId}/token`);
  expect(refused.status).toBe(403);
  expect(refused.json.data.reason).toBe("LIVE_NOT_PARTICIPANT");
  expect((await call(s.keys.member, "POST", `/live/${roomId}/join`)).json.data.reason).toBe("LIVE_REMOVED");
});

test("a rejoin disconnects the earlier connection on LiveKit", async () => {
  const { roomId, viewerId } = await liveRoom();
  const again = await call(s.keys.member, "POST", `/live/${roomId}/join`);
  expect(again.json.me.participantId).not.toBe(viewerId);
  expect(calls.filter((c) => c.method === "removeParticipant").map((c) => c.args[1])).toEqual([viewerId]);
});

test("mesh signaling is refused in a LiveKit room", async () => {
  const { roomId, hostId } = await liveRoom();
  const res = await call(s.keys.member, "POST", `/live/${roomId}/signals`, { to: hostId, payload: { description: { type: "offer", sdp: "v=0\r\n" } } });
  expect(res.json.data.reason).toBe("LIVE_NOT_MESH");
});

test("ending the room closes it on LiveKit (already gone is fine)", async () => {
  const { eventId, roomId } = await liveRoom();
  const ended = await call(s.keys.admin, "POST", `/events/${eventId}/live/end`);
  expect(ended.json.state).toBe("ended");
  expect(calls.filter((c) => c.method === "deleteRoom").map((c) => c.args)).toEqual([[`terminus-${roomId}`]]);
  const [row] = await db.select().from(liveLivekitRooms).where(eq(liveLivekitRooms.roomId, roomId));
  expect(row!.closedAt).toBeInstanceOf(Date);
});

test("webhooks need LiveKit's signature over the body", async () => {
  const { roomId, viewerId } = await liveRoom();
  const body = lkEvent("participant_left", roomId, viewerId);
  expect((await webhook(body, { header: null })).status).toBe(401);
  expect((await webhook(body, { secret: "another-secret-another-secret-another" })).status).toBe(401);
  // A body changed after signing fails the checksum.
  const { auth } = await signed(body);
  const tampered = await app.fetch(new Request(`http://test/api/webhooks/live-livekit/${s.communityId}`, { method: "POST", headers: { authorization: auth }, body: JSON.stringify({ ...body, event: "room_finished" }) }));
  expect(tampered.status).toBe(401);
  // Nothing was recorded or applied.
  expect(await db.select().from(liveLivekitWebhookEvents).where(eq(liveLivekitWebhookEvents.id, body.id))).toEqual([]);
  const room = await call(s.keys.member, "POST", `/live/${roomId}/heartbeat`);
  expect(room.json.me.participantId).toBe(viewerId);
  // Both header names LiveKit uses are accepted.
  expect((await webhook(lkEvent("track_published", roomId, viewerId), { header: "authorize" })).status).toBe(200);
});

test("webhooks are idempotent: a leave counts once, a redelivery has no effect", async () => {
  const { roomId, viewerId } = await liveRoom();
  const left = lkEvent("participant_left", roomId, viewerId);
  const first = await webhook(left);
  expect(first).toEqual({ status: 200, json: { ok: true, duplicate: false } });
  const after = await call(s.keys.admin, "POST", `/live/${roomId}/heartbeat`);
  expect(after.json.participants.map((p: any) => p.id)).not.toContain(viewerId);

  // The member joins again (a new participant); LiveKit redelivers the old leave: the new one stays.
  const back = await call(s.keys.member, "POST", `/live/${roomId}/join`);
  const again = await webhook(left);
  expect(again).toEqual({ status: 200, json: { ok: true, duplicate: true } });
  const stale = await webhook(lkEvent("participant_left", roomId, viewerId));
  expect(stale.status).toBe(200);
  const now = await call(s.keys.admin, "POST", `/live/${roomId}/heartbeat`);
  expect(now.json.participants.map((p: any) => p.id)).toContain(back.json.me.participantId);
  expect(await db.select().from(liveLivekitWebhookEvents).where(eq(liveLivekitWebhookEvents.id, left.id))).toHaveLength(1);
});

test("a finished LiveKit room ends the live room once", async () => {
  const { eventId, roomId } = await liveRoom();
  const finished = lkEvent("room_finished", roomId);
  expect((await webhook(finished)).json).toEqual({ ok: true, duplicate: false });
  expect((await webhook(finished)).json).toEqual({ ok: true, duplicate: true });
  expect((await call(s.keys.member, "GET", `/events/${eventId}/live`)).json.state).toBe("ended");
  const [row] = await db.select().from(liveLivekitRooms).where(eq(liveLivekitRooms.roomId, roomId));
  expect(row!.closedAt).toBeInstanceOf(Date);
  // Rooms this deployment did not create are acknowledged and ignored.
  expect((await webhook({ ...lkEvent("room_finished", roomId), room: { name: "someone-else" } })).status).toBe(200);
});

test("only the current room instance's room_finished ends the room (not one from before going live again)", async () => {
  const { eventId, roomId } = await liveRoom();
  await call(s.keys.admin, "POST", `/events/${eventId}/live/end`);
  const [old] = await db.select().from(liveLivekitRooms).where(eq(liveLivekitRooms.roomId, roomId));
  // Live again at once: a new LiveKit room instance. The first one's room_finished arrives late.
  expect((await call(s.keys.admin, "POST", `/events/${eventId}/live/start`)).json.state).toBe("live");
  const [current] = await db.select().from(liveLivekitRooms).where(eq(liveLivekitRooms.roomId, roomId));
  expect(current!.sid).not.toBe(old!.sid);
  expect((await webhook(lkEvent("room_finished", roomId, undefined, { roomSid: old!.sid! }))).json.duplicate).toBe(false);
  expect((await call(s.keys.member, "GET", `/events/${eventId}/live`)).json.state).toBe("live");
  // A new instance LiveKit started by itself becomes the current one.
  await webhook(lkEvent("room_started", roomId, undefined, { roomSid: "RM_auto" }));
  expect((await webhook(lkEvent("room_finished", roomId, undefined, { roomSid: current!.sid! }))).status).toBe(200);
  expect((await call(s.keys.member, "GET", `/events/${eventId}/live`)).json.state).toBe("live");
  await webhook(lkEvent("room_finished", roomId, undefined, { roomSid: "RM_auto" }));
  expect((await call(s.keys.member, "GET", `/events/${eventId}/live`)).json.state).toBe("ended");
});

test("a late leave of a replaced connection does not drop the participant who reconnected", async () => {
  const { roomId, viewerId } = await liveRoom();
  // The client reconnected (same identity, new connection); the old connection's leave arrives afterwards.
  connected.set(viewerId, "PA_new");
  expect((await webhook(lkEvent("participant_left", roomId, viewerId, { sid: "PA_old" }))).status).toBe(200);
  expect((await call(s.keys.admin, "POST", `/live/${roomId}/heartbeat`)).json.participants.map((p: any) => p.id)).toContain(viewerId);
  // The current connection leaving does count.
  expect((await webhook(lkEvent("participant_left", roomId, viewerId, { sid: "PA_new" }))).status).toBe(200);
  connected.clear();
  expect((await webhook(lkEvent("participant_connection_aborted", roomId, viewerId, { sid: "PA_newer" }))).status).toBe(200);
  expect((await call(s.keys.admin, "POST", `/live/${roomId}/heartbeat`)).json.participants.map((p: any) => p.id)).not.toContain(viewerId);
});

test("a removal LiveKit could not apply is reported, and removing again disconnects them", async () => {
  const { roomId, viewerId } = await liveRoom();
  failKick = true;
  expect((await call(s.keys.admin, "DELETE", `/live/${roomId}/participants/${s.actors.member.id}`)).status).toBe(500);
  // They are out of the roster already (no new token); the retry reaches LiveKit.
  expect((await call(s.keys.member, "POST", `/live/${roomId}/token`)).status).toBe(403);
  failKick = false;
  calls.length = 0;
  expect((await call(s.keys.admin, "DELETE", `/live/${roomId}/participants/${s.actors.member.id}`)).status).toBe(200);
  expect(calls.filter((c) => c.method === "removeParticipant").map((c) => c.args[1])).toEqual([viewerId]);
});

test("a stage change LiveKit refuses is undone in the roster", async () => {
  const { roomId, viewerId } = await liveRoom();
  failSetRole = true;
  expect((await call(s.keys.admin, "PUT", `/live/${roomId}/participants/${s.actors.member.id}/role`, { role: "guest" })).status).toBe(500);
  const room = await call(s.keys.admin, "POST", `/live/${roomId}/heartbeat`);
  expect(room.json.participants.find((p: any) => p.id === viewerId).role).toBe("viewer");
  expect((await verify((await call(s.keys.member, "POST", `/live/${roomId}/token`)).json.token)).video!.canPublish).toBe(false);
});

test("a join that cannot be held to the roster is not recorded, so LiveKit sends it again", async () => {
  const { roomId, viewerId } = await liveRoom();
  await call(s.keys.admin, "DELETE", `/live/${roomId}/participants/${s.actors.member.id}`);
  failKick = true;
  const joined = lkEvent("participant_joined", roomId, viewerId);
  expect((await webhook(joined)).status).toBe(503);
  expect(await db.select().from(liveLivekitWebhookEvents).where(eq(liveLivekitWebhookEvents.id, joined.id))).toEqual([]);
  failKick = false;
  calls.length = 0;
  expect((await webhook(joined)).json).toEqual({ ok: true, duplicate: false });
  expect(calls.filter((c) => c.method === "removeParticipant").map((c) => c.args[1])).toEqual([viewerId]);
});

test("a join with a token that outlived its place is held to the roster", async () => {
  const { roomId, viewerId } = await liveRoom();
  // Removed, then reconnecting with the old (still valid) token: disconnected again.
  await call(s.keys.admin, "DELETE", `/live/${roomId}/participants/${s.actors.member.id}`);
  calls.length = 0;
  await webhook(lkEvent("participant_joined", roomId, viewerId));
  expect(calls.filter((c) => c.method === "removeParticipant").map((c) => c.args)).toEqual([[`terminus-${roomId}`, viewerId]]);

  // A current participant's join is held to their role (a viewer cannot publish with an old guest token).
  const [actor] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", handle: `lkj${n++}`, displayName: "Joiner" }).returning();
  const { issueApiKey } = await import("@terminus/core");
  const key = await issueApiKey(db, { actorId: actor!.id, name: "t", scopes: { actions: ["*"] } });
  const joined = await call(key, "POST", `/live/${roomId}/join`);
  calls.length = 0;
  await webhook(lkEvent("participant_joined", roomId, joined.json.me.participantId));
  expect(calls.map((c) => [c.method, c.args[1], (c.args[2] as any)?.permission?.canPublish])).toEqual([["updateParticipant", joined.json.me.participantId, false]]);
});

test("unconfigured: rooms are peer-to-peer and nothing calls LiveKit", async () => {
  configure(false);
  const { roomId, started } = await liveRoom();
  expect(started).toMatchObject({ transport: "mesh", maxParticipants: 6, maxGuests: 1 });
  const token = await call(s.keys.member, "POST", `/live/${roomId}/token`);
  expect(token.json.transport).toBe("mesh");
  expect(token.json.iceServers.length).toBeGreaterThan(0);
  expect((await call(s.keys.member, "GET", `/live/${roomId}/signals`)).status).toBe(200);
  expect(calls).toEqual([]);
  // Webhooks are refused while no server is configured.
  expect((await webhook(lkEvent("room_finished", roomId))).status).toBe(404);
  const check = await call(s.keys.admin, "POST", "/settings/live/test");
  expect(check.json).toMatchObject({ ok: false, transport: "mesh", error: { code: "NOT_CONFIGURED" } });
});

test("an unreachable LiveKit server at go-live falls back to the mesh", async () => {
  failCreate = true;
  const { roomId, started } = await liveRoom();
  expect(started.transport).toBe("mesh");
  expect((await call(s.keys.member, "POST", `/live/${roomId}/token`)).json.transport).toBe("mesh");
  expect(await db.select().from(schema.liveRooms).where(and(eq(schema.liveRooms.id, roomId), eq(schema.liveRooms.transport, "mesh")))).toHaveLength(1);
});

test("settings center: keys saved in the app, the secret encrypted and never shown", async () => {
  configure(false);
  const set = await call(s.keys.admin, "PUT", "/settings/live", { livekitUrl: "https://lk.example.test", livekitApiKey: KEY, livekitApiSecret: SECRET, maxGuests: "4" });
  expect(set.status).toBe(200);
  const items = Object.fromEntries(set.json.items.map((i: any) => [i.key, i]));
  expect(items["live.livekitApiSecret"]).toMatchObject({ kind: "secret", source: "db", value: `••••${SECRET.slice(-4)}` });
  expect(items["live.maxParticipants"]).toMatchObject({ kind: "integer", source: "default", value: "100" });
  const [stored] = await db.select().from(schema.instanceSettings).where(eq(schema.instanceSettings.key, "live.livekitApiSecret"));
  expect(stored!.encrypted).toBe(true);
  expect(stored!.value).not.toContain(SECRET);
  expect((await call(s.keys.admin, "PUT", "/settings/live", { maxGuests: "0" })).status).toBe(400);
  expect((await call(s.keys.admin, "PUT", "/settings/live", { livekitUrl: "ftp://x.test" })).status).toBe(400);
  expect((await call(s.keys.member, "GET", "/settings/live")).status).toBe(403);

  const check = await call(s.keys.admin, "POST", "/settings/live/test");
  expect(check.json).toMatchObject({ ok: true, transport: "livekit", rooms: 2, error: null });
  const { roomId, started } = await liveRoom();
  expect(started).toMatchObject({ transport: "livekit", maxGuests: 4 });
  // An https URL is turned into wss for the apps.
  expect((await call(s.keys.member, "POST", `/live/${roomId}/token`)).json.url).toBe("wss://lk.example.test");
  await call(s.keys.admin, "PUT", "/settings/live", Object.fromEntries(LIVE_KEYS.map((k) => [k.slice(5), null])));
});

test("leaving a live room disconnects the participant on LiveKit", async () => {
  const { roomId, viewerId } = await liveRoom();
  calls.length = 0;
  const left = await call(s.keys.member, "POST", `/live/${roomId}/leave`);
  expect(left.status).toBe(200);
  expect(calls.filter((c) => c.method === "removeParticipant").map((c) => c.args)).toEqual([[`terminus-${roomId}`, viewerId]]);
});

test("deleting a live event ends the room and closes it on LiveKit", async () => {
  const { eventId, roomId } = await liveRoom();
  calls.length = 0;
  expect((await call(s.keys.admin, "DELETE", `/posts/${eventId}`)).status).toBe(200);
  expect(calls.filter((c) => c.method === "deleteRoom").map((c) => c.args)).toEqual([[`terminus-${roomId}`]]);
  const [room] = await db.select().from(schema.liveRooms).where(eq(schema.liveRooms.id, roomId));
  expect(room!.state).toBe("ended");
});

test("settings check reports mesh transport when LiveKit is unreachable, and exposes lastWebhookAt", async () => {
  await db.update(liveLivekitRooms).set({ lastEventAt: null }).where(eq(liveLivekitRooms.communityId, s.communityId));
  const before = await call(s.keys.admin, "POST", "/settings/live/test");
  expect(before.json).toEqual({ ok: true, transport: "livekit", rooms: 2, lastWebhookAt: null, error: null });

  const { roomId, viewerId } = await liveRoom();
  expect((await webhook(lkEvent("participant_joined", roomId, viewerId))).status).toBe(200);
  const after = await call(s.keys.admin, "POST", "/settings/live/test");
  expect(after.json).toMatchObject({ ok: true, transport: "livekit", rooms: 2, error: null });
  expect(typeof after.json.lastWebhookAt).toBe("string");
  expect(Number.isNaN(Date.parse(after.json.lastWebhookAt))).toBe(false);

  failListRooms = true;
  const unreachable = await call(s.keys.admin, "POST", "/settings/live/test");
  expect(unreachable.json).toMatchObject({ ok: false, transport: "mesh", rooms: null, error: { code: "UNREACHABLE" } });
});
