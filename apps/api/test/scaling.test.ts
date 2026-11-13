import { afterAll, beforeAll, expect, test } from "bun:test";
import { RedisClient } from "bun";
import { createAuth } from "@terminus/auth";
import { drainOutbox, RedisRealtime, redisRateLimit, redisUrlFromEnv, withJobLock, type DomainEvent } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { inArray } from "drizzle-orm";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/**
 * Several API processes and workers at once: live chat events and sign-in rate limits shared through Redis, the
 * outbox drained by two workers, scheduled tasks in one worker at a time. The Redis tests need REDIS_URL (CI sets it).
 */

const url = process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus";
// Two connection pools, as two processes would have.
const db = createDb(url);
const db2 = createDb(url);
const redisUrl = redisUrlFromEnv();
const clients: RedisClient[] = [];
const realtimes: RedisRealtime[] = [];

/** A Redis client of its own, as a separate process would have. */
function redis() {
  const client = new RedisClient(redisUrl!);
  clients.push(client);
  return client;
}

async function waitFor(check: () => boolean, ms = 3000) {
  for (const end = Date.now() + ms; !check() && Date.now() < end; ) await Bun.sleep(20);
  return check();
}

let s: Awaited<ReturnType<typeof seed>>;
beforeAll(async () => {
  s = await seed(db, `scaling-${Date.now()}`);
});

test.skipIf(!redisUrl)("a chat message sent to one API process reaches a live subscriber on another", async () => {
  const realtimeA = new RedisRealtime(redis());
  const realtimeB = new RedisRealtime(redis());
  realtimes.push(realtimeA, realtimeB);
  const appA = createApp(db, [], { realtime: realtimeA });
  const appB = createApp(db2, [], { realtime: realtimeB });
  const call = (app: typeof appA, key: string, method: string, path: string, body?: unknown) =>
    app.fetch(new Request(`http://test/api/v1${path}`, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }));

  const room = (await (await call(appA, s.keys.admin, "POST", "/conversations/dm", { actorId: s.actors.member.id })).json()) as any;

  // Mia listens on process B.
  const controller = new AbortController();
  const events: any[] = [];
  const res = await appB.fetch(new Request("http://test/api/v1/chat/events", { headers: { authorization: `Bearer ${s.keys.member}`, accept: "text/event-stream" }, signal: controller.signal }));
  expect(res.status).toBe(200);
  const reading = (async () => {
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value);
      for (const line of buffer.split("\n")) if (line.startsWith("data: ")) events.push(JSON.parse(line.slice(6)));
      buffer = buffer.slice(buffer.lastIndexOf("\n") + 1);
    }
  })().catch(() => {});

  // The subscription is made asynchronously: typing pings (which carry nothing) until one comes through.
  expect(
    await waitFor(() => {
      void call(appA, s.keys.admin, "POST", `/conversations/${room.id}/typing`);
      return events.some((e) => e.type === "typing");
    }),
  ).toBe(true);

  // The admin writes on process A.
  const sent = (await (await call(appA, s.keys.admin, "POST", `/conversations/${room.id}/messages`, { body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }] } })).json()) as any;
  expect(sent.id).toBeString();
  expect(await waitFor(() => events.some((e) => e.type === "message.created" && e.messageId === sent.id))).toBe(true);
  expect(events.find((e) => e.messageId === sent.id)).toEqual(expect.objectContaining({ roomId: room.id, actorId: s.actors.admin.id }));
  controller.abort();
  await reading;
});

test.skipIf(!redisUrl)("sign-in rate limits count across API processes", async () => {
  const prefix = `terminus:test:${Date.now()}:`;
  const auth = () =>
    createAuth({
      db,
      baseURL: "http://test",
      secret: "test-secret-test-secret-test-secret",
      trustedOrigins: ["http://test"],
      rateLimit: { storage: redisRateLimit(redis(), prefix), enabled: true },
    });
  const [a, b] = [auth(), auth()];
  const ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const signIn = (instance: typeof a) =>
    instance.handler(
      new Request("http://test/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://test", "x-terminus-client-ip": ip },
        body: JSON.stringify({ email: "nobody@scaling.test", password: "wrong-password" }),
      }),
    );
  // Better Auth allows 3 sign-in attempts per 10 seconds and address; in memory each process would allow 3.
  const statuses = [];
  for (const instance of [a, b, a, b]) statuses.push((await signIn(instance)).status);
  expect(statuses.slice(0, 3)).not.toContain(429);
  expect(statuses[3]).toBe(429);
  // Counted in Redis (Better Auth's memory store is per process: in one test process it would pass too).
  expect(await redis().send("KEYS", [`${prefix}*`])).toEqual([`${prefix}${ip}|/sign-in/email`]);
});

test.skipIf(!redisUrl)("the Redis rate limit is a fixed window and says when to retry", async () => {
  const limit = redisRateLimit(redis(), `terminus:test:${Date.now()}:`);
  const rule = { window: 60, max: 2 };
  expect(await limit.consume("k", rule)).toEqual({ allowed: true, retryAfter: null });
  expect(await limit.consume("k", rule)).toEqual({ allowed: true, retryAfter: null });
  const denied = await limit.consume("k", rule);
  expect(denied.allowed).toBe(false);
  expect(denied.retryAfter).toBeGreaterThan(55);
  expect(denied.retryAfter).toBeLessThanOrEqual(60);
  expect((await limit.consume("other", rule)).allowed).toBe(true);
});

test("two workers draining the outbox together deliver each event once", async () => {
  const type = `scaling.test.${Date.now()}`;
  const rows = await db
    .insert(schema.outboxEvents)
    .values(Array.from({ length: 60 }, (_, i) => ({ type, payload: { subjectType: "test", subjectId: String(i), actorId: s.actors.admin.id, communityId: s.communityId } })))
    .returning({ id: schema.outboxEvents.id });
  const ids = rows.map((r) => r.id);
  const delivered: { worker: string; id: string }[] = [];
  const handlers = (worker: string) => ({
    [type]: [
      async (event: DomainEvent) => {
        delivered.push({ worker, id: event.id });
        await Bun.sleep(2);
      },
    ],
  });
  const work = async (worker: string, conn: typeof db) => {
    while ((await drainOutbox(conn, handlers(worker), 10)) > 0);
  };
  await Promise.all([work("a", db), work("b", db2), work("c", db)]);

  expect(delivered.map((d) => d.id).sort()).toEqual([...ids].sort());
  const processed = await db.select({ processedAt: schema.outboxEvents.processedAt }).from(schema.outboxEvents).where(inArray(schema.outboxEvents.id, ids));
  expect(processed.every((r) => r.processedAt)).toBe(true);
}, 30_000);

test("a scheduled task runs in one worker at a time", async () => {
  let running = 0;
  let runs = 0;
  const task = async () => {
    running++;
    runs++;
    expect(running).toBe(1);
    await Bun.sleep(100);
    running--;
    return "done";
  };
  const name = `scaling-test-${Date.now()}`;
  const results = await Promise.all([withJobLock(db, name, task), withJobLock(db2, name, task), withJobLock(db, name, task)]);
  expect(runs).toBe(1);
  expect(results.filter((r) => r === "done")).toHaveLength(1);
  // Once it is done, the next turn runs it again.
  expect(await withJobLock(db2, name, task)).toBe("done");
});

afterAll(async () => {
  for (const r of realtimes) await r.close();
  for (const c of clients) c.close();
  await db.$client.end();
  await db2.$client.end();
});
