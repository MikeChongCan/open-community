import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq, sql } from "drizzle-orm";
import { createDb, schema } from "@terminus/db";
import { issueApiKey } from "@terminus/core";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const app = createApp(db, [], {});
let s: Awaited<ReturnType<typeof seed>>;
let other: Awaited<ReturnType<typeof seed>>;
const extra: { id: string; key: string }[] = [];
let n = 0;

async function call(key: string, method: string, path: string, body?: unknown) {
  const res = await app.fetch(
    new Request(`http://test/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, json: (await res.json()) as any };
}

const doc = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
const HOUR = 3_600_000;
const offer = { description: { type: "offer", sdp: "v=0\r\n" } };

async function event(visibility: "open" | "secret" = "open", key = s.keys.admin) {
  const space = await call(key, "POST", "/spaces", { type: "events", name: `直播 ${n++}`, visibility });
  expect(space.status).toBe(200);
  const res = await call(key, "POST", "/events", {
    spaceId: space.json.id,
    title: "直播答疑",
    body: doc("一起聊聊"),
    startsAt: new Date(Date.now() + HOUR).toISOString(),
    endsAt: new Date(Date.now() + 2 * HOUR).toISOString(),
    timezone: "Asia/Shanghai",
    location: { type: "online", url: "https://zoom.example/j/1" },
  });
  expect(res.status).toBe(200);
  return res.json.id as string;
}

async function live(eventId: string) {
  const res = await call(s.keys.admin, "POST", `/events/${eventId}/live/start`);
  expect(res.status).toBe(200);
  const joined = await call(s.keys.admin, "POST", `/live/${res.json.roomId}/join`);
  expect(joined.status).toBe(200);
  return { roomId: res.json.roomId as string, host: joined.json.me.participantId as string };
}

const join = (key: string, roomId: string) => call(key, "POST", `/live/${roomId}/join`);

beforeAll(async () => {
  s = await seed(db, `live-${Date.now()}`);
  other = await seed(db, `live-other-${Date.now()}`);
  for (let i = 0; i < 6; i++) {
    const [actor] = await db
      .insert(schema.actors)
      .values({ communityId: s.communityId, kind: "human", handle: `viewer${i}`, displayName: `Viewer ${i}` })
      .returning();
    extra.push({ id: actor!.id, key: await issueApiKey(db, { actorId: actor!.id, name: "dev", scopes: { actions: ["*"] } }) });
  }
}, 120_000);

afterAll(async () => {
  for (const x of [s, other]) await db.delete(schema.communities).where(eq(schema.communities.id, x.communityId)).catch(() => {});
  await db.$client.end();
});

test("only the event's hosts, admins and moderators start and end it, and both are idempotent", async () => {
  const eventId = await event();
  const before = await call(s.keys.member, "GET", `/events/${eventId}/live`);
  expect(before.json).toMatchObject({ state: "scheduled", roomId: null, canHost: false });

  expect((await call(s.keys.member, "POST", `/events/${eventId}/live/start`)).json.data.reason).toBe("LIVE_HOSTS_ONLY");
  const first = await call(s.keys.admin, "POST", `/events/${eventId}/live/start`);
  const again = await call(s.keys.admin, "POST", `/events/${eventId}/live/start`);
  expect(first.json).toMatchObject({ state: "live", canHost: true, host: { id: s.actors.admin.id } });
  expect(again.json.roomId).toBe(first.json.roomId);
  expect(again.json.startedAt).toBe(first.json.startedAt);

  expect((await call(s.keys.member, "POST", `/events/${eventId}/live/end`)).status).toBe(403);
  const ended = await call(s.keys.admin, "POST", `/events/${eventId}/live/end`);
  expect(ended.json).toMatchObject({ state: "ended", roomId: first.json.roomId });
  expect((await call(s.keys.admin, "POST", `/events/${eventId}/live/end`)).json.state).toBe("ended");
  expect((await join(s.keys.member, first.json.roomId)).json.data.reason).toBe("LIVE_NOT_LIVE");

  const restarted = await call(s.keys.admin, "POST", `/events/${eventId}/live/start`);
  expect(restarted.json).toMatchObject({ state: "live", roomId: first.json.roomId, endedAt: null });
});

test("viewers need read access to the event", async () => {
  const eventId = await event("secret");
  const { roomId } = await live(eventId);
  expect((await call(s.keys.member, "GET", `/events/${eventId}/live`)).status).toBe(404);
  expect((await join(s.keys.member, roomId)).status).toBe(404);

  const open = await event();
  const room = await live(open);
  const joined = await join(s.keys.member, room.roomId);
  expect(joined.json.me).toMatchObject({ role: "viewer" });
  expect(joined.json.iceServers.length).toBeGreaterThan(0);
  expect(joined.json.participants.map((p: any) => [p.actor.id, p.role])).toEqual([
    [s.actors.admin.id, "host"],
    [s.actors.member.id, "viewer"],
  ]);
  const looking = await call(extra[0]!.key, "GET", `/events/${open}/live`);
  expect(looking.json).toMatchObject({ me: null, iceServers: [] });
});

test("a seventh participant is refused, and a rejoin replaces the earlier connection", async () => {
  const { roomId } = await live(await event());
  const keys = [s.keys.member, ...extra.map((x) => x.key)];
  const results = await Promise.all(keys.slice(0, 6).map((key) => join(key, roomId)));
  expect(results.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 200, 409]);
  expect(results.find((r) => r.status === 409)!.json.data).toMatchObject({ reason: "LIVE_FULL", params: { max: 6 } });

  const inside = keys.find((_, i) => results[i]!.status === 200)!;
  const first = await join(inside, roomId);
  const second = await join(inside, roomId);
  expect(second.status).toBe(200);
  expect(second.json.me.participantId).not.toBe(first.json.me.participantId);
  expect(second.json.participants).toHaveLength(6);
});

test("the host invites at most one guest on stage, and moves them back", async () => {
  const { roomId } = await live(await event());
  await join(s.keys.member, roomId);
  await join(extra[0]!.key, roomId);

  expect((await call(s.keys.member, "PUT", `/live/${roomId}/participants/${extra[0]!.id}/role`, { role: "guest" })).status).toBe(403);
  const promoted = await call(s.keys.admin, "PUT", `/live/${roomId}/participants/${s.actors.member.id}/role`, { role: "guest" });
  expect(promoted.json.participants.map((p: any) => p.role)).toEqual(["host", "guest", "viewer"]);
  const second = await call(s.keys.admin, "PUT", `/live/${roomId}/participants/${extra[0]!.id}/role`, { role: "guest" });
  expect(second.json.data.reason).toBe("LIVE_ONE_GUEST");
  expect((await call(s.keys.admin, "PUT", `/live/${roomId}/participants/${s.actors.admin.id}/role`, { role: "viewer" })).json.data.reason).toBe("LIVE_CANNOT_CHANGE_HOST");

  await call(s.keys.admin, "PUT", `/live/${roomId}/participants/${s.actors.member.id}/role`, { role: "viewer" });
  const swapped = await call(s.keys.admin, "PUT", `/live/${roomId}/participants/${extra[0]!.id}/role`, { role: "guest" });
  expect(swapped.status).toBe(200);
  expect(swapped.json.participants.find((p: any) => p.role === "guest").actor.id).toBe(extra[0]!.id);
});

test("signals go only between current participants of the same room", async () => {
  const a = await live(await event());
  const b = await live(await event());
  const viewer = (await join(s.keys.member, a.roomId)).json.me.participantId as string;
  const elsewhere = (await join(extra[1]!.key, b.roomId)).json.me.participantId as string;

  const sent = await call(s.keys.admin, "POST", `/live/${a.roomId}/signals`, { to: viewer, payload: offer });
  expect(sent.status).toBe(200);
  const inbox = await call(s.keys.member, "GET", `/live/${a.roomId}/signals`);
  expect(inbox.json).toMatchObject({ participantId: viewer, items: [{ id: sent.json.id, from: a.host, payload: offer }] });
  expect((await call(s.keys.admin, "GET", `/live/${a.roomId}/signals`)).json.items).toEqual([]);

  expect((await call(s.keys.admin, "POST", `/live/${a.roomId}/signals`, { to: elsewhere, payload: offer })).status).toBe(404);
  expect((await call(extra[1]!.key, "POST", `/live/${a.roomId}/signals`, { to: a.host, payload: offer })).json.data.reason).toBe("LIVE_NOT_PARTICIPANT");
  expect((await call(extra[1]!.key, "GET", `/live/${a.roomId}/signals`)).status).toBe(403);
  expect((await call(s.keys.admin, "POST", `/live/${a.roomId}/signals`, { to: viewer, payload: { description: { type: "offer", sdp: "x".repeat(40_000) } } })).status).toBe(400);

  await call(s.keys.member, "POST", `/live/${a.roomId}/leave`);
  expect((await call(s.keys.admin, "POST", `/live/${a.roomId}/signals`, { to: viewer, payload: offer })).json.data.reason).toBe("LIVE_PEER_GONE");
});

test("a removed member cannot rejoin until the host allows it", async () => {
  const { roomId } = await live(await event());
  await join(s.keys.member, roomId);
  expect((await call(s.keys.admin, "DELETE", `/live/${roomId}/participants/${s.actors.admin.id}`)).status).toBe(400);
  const removed = await call(s.keys.admin, "DELETE", `/live/${roomId}/participants/${s.actors.member.id}`);
  expect(removed.json.participants.map((p: any) => p.actor.id)).toEqual([s.actors.admin.id]);
  expect(removed.json.removed.map((a: any) => a.id)).toEqual([s.actors.member.id]);

  expect((await join(s.keys.member, roomId)).json.data.reason).toBe("LIVE_REMOVED");
  expect((await call(s.keys.member, "GET", `/live/${roomId}/signals`)).status).toBe(403);
  const seen = await call(s.keys.member, "POST", `/live/${roomId}/heartbeat`);
  expect(seen.json).toMatchObject({ me: null, kicked: true, removed: [] });

  await call(s.keys.admin, "POST", `/live/${roomId}/participants/${s.actors.member.id}/allow`);
  expect((await join(s.keys.member, roomId)).status).toBe(200);
});

test("participants unseen for 30 s drop out, and a room whose host has been gone for 2 minutes ends", async () => {
  const eventId = await event();
  const { roomId } = await live(eventId);
  await join(s.keys.member, roomId);
  await db.execute(sql`update live_participants set last_seen_at = now() - interval '40 seconds' where room_id = ${roomId} and actor_id = ${s.actors.member.id}`);
  const roster = await call(s.keys.admin, "POST", `/live/${roomId}/heartbeat`);
  expect(roster.json.participants.map((p: any) => p.actor.id)).toEqual([s.actors.admin.id]);
  expect((await call(s.keys.member, "POST", `/live/${roomId}/heartbeat`)).json.me).toBeNull();

  await db.execute(sql`update live_participants set last_seen_at = now() - interval '3 minutes' where room_id = ${roomId}`);
  await db.execute(sql`update live_rooms set started_at = now() - interval '5 minutes' where id = ${roomId}`);
  const after = await call(s.keys.member, "GET", `/events/${eventId}/live`);
  expect(after.json).toMatchObject({ state: "ended", participants: [] });
});

test("live rooms stay inside their community", async () => {
  const eventId = await event();
  const { roomId, host } = await live(eventId);
  expect((await call(other.keys.admin, "GET", `/events/${eventId}/live`)).status).toBe(404);
  expect((await call(other.keys.admin, "POST", `/events/${eventId}/live/start`)).status).toBe(404);
  expect((await join(other.keys.admin, roomId)).status).toBe(404);
  expect((await call(other.keys.admin, "POST", `/live/${roomId}/signals`, { to: host, payload: offer })).status).toBe(404);
  expect((await call(other.keys.admin, "DELETE", `/live/${roomId}/participants/${s.actors.member.id}`)).status).toBe(404);
});

test("deleting a live event ends its live room", async () => {
  const postEventId = await event();
  const postLive = await live(postEventId);
  expect((await call(s.keys.admin, "DELETE", `/posts/${postEventId}`)).status).toBe(200);
  const [postRoom] = await db.select().from(schema.liveRooms).where(eq(schema.liveRooms.id, postLive.roomId));
  expect(postRoom).toMatchObject({ state: "ended" });
  expect(postRoom!.endedAt).toBeInstanceOf(Date);

  const canceledEventId = await event();
  const canceledLive = await live(canceledEventId);
  expect((await call(s.keys.admin, "DELETE", `/events/${canceledEventId}`)).status).toBe(200);
  const [canceledRoom] = await db.select().from(schema.liveRooms).where(eq(schema.liveRooms.id, canceledLive.roomId));
  expect(canceledRoom).toMatchObject({ state: "ended" });
  expect(canceledRoom!.endedAt).toBeInstanceOf(Date);
});
