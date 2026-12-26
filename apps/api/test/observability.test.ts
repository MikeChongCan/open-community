import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { os, ORPCError } from "@orpc/server";
import { recordWorkerHeartbeat } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { eq, inArray } from "drizzle-orm";
import { createApp } from "../src/app";
import { clientAddress, redactPath, sentryReporter, type ErrorContext } from "../src/observability";
import { seed } from "../src/seed";

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const reported: { error: unknown; context?: ErrorContext }[] = [];
const reporter = { capture: (error: unknown, context?: ErrorContext) => void reported.push({ error, context }), flush: async () => {} };
const failing = {
  id: "obs-test",
  name: "Observability test",
  router: {
    crash: os.handler(() => {
      throw new Error("kaboom");
    }),
    refuse: os.handler(() => {
      throw new ORPCError("FORBIDDEN", { message: "no" });
    }),
  },
};
let app: ReturnType<typeof createApp>;
let key: string;

beforeAll(async () => {
  const s = await seed(db, `obs-${Date.now()}`);
  key = s.keys.admin;
  app = createApp(db, [failing], { reporter, logRequests: true });
  app.get("/boom", () => {
    throw new Error("route exploded");
  });
});
afterAll(async () => {
  await db.delete(schema.workerHeartbeats).where(inArray(schema.workerHeartbeats.name, ["obs-test-worker"]));
  await db.$client.end();
});

const captureLogs = async <T>(run: () => T | Promise<T>) => {
  const lines: string[] = [];
  const out = spyOn(console, "log").mockImplementation((line: string) => void lines.push(line));
  const err = spyOn(console, "error").mockImplementation((line: string) => void lines.push(line));
  try {
    return { result: await run(), lines: lines.map((l) => JSON.parse(l) as Record<string, unknown>) };
  } finally {
    out.mockRestore();
    err.mockRestore();
  }
};

test("every response carries a request id; a sane incoming one is kept", async () => {
  const { result: fresh } = await captureLogs(() => app.fetch(new Request("http://test/health")));
  expect(fresh.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  const { result: kept } = await captureLogs(() => app.fetch(new Request("http://test/health", { headers: { "x-request-id": "edge-123" } })));
  expect(kept.headers.get("x-request-id")).toBe("edge-123");
  const { result: replaced } = await captureLogs(() => app.fetch(new Request("http://test/health", { headers: { "x-request-id": "bad id\n" } })));
  expect(replaced.headers.get("x-request-id")).not.toBe("bad id\n");
});

test("request logs are JSON lines without query strings, cookies or secret tokens", async () => {
  const { lines } = await captureLogs(async () => {
    await app.fetch(new Request("http://test/api/public/calendar/secret-feed-token?space=x&token=qrs-query-secret", { headers: { cookie: "session=s3cret" } }));
    await app.fetch(new Request("http://test/health"));
  });
  expect(lines).toHaveLength(1); // a passing liveness probe is not logged
  const line = lines[0]!;
  expect(line).toMatchObject({ level: "info", msg: "request", method: "GET", path: "/api/public/calendar/:token", status: 404 });
  expect(typeof line.requestId).toBe("string");
  expect(typeof line.durationMs).toBe("number");
  const raw = JSON.stringify(line);
  for (const secret of ["secret-feed-token", "qrs-query-secret", "s3cret", "space="]) expect(raw).not.toContain(secret);
  expect(redactPath("/api/public/invites/tok123")).toBe("/api/public/invites/:token");
  expect(redactPath("/api/auth/reset-password/tok123")).toBe("/api/auth/reset-password/:token");
  expect(redactPath("/api/v1/posts/abc")).toBe("/api/v1/posts/abc");
});

test("unexpected errors are reported with the request id and answer a generic 500", async () => {
  reported.length = 0;
  const { result: res, lines } = await captureLogs(() => app.fetch(new Request("http://test/boom")));
  expect(res.status).toBe(500);
  const body = (await res.json()) as { code: string; message: string; requestId: string };
  expect(body.code).toBe("INTERNAL_SERVER_ERROR");
  expect(body.message).not.toContain("route exploded");
  expect(body.requestId).toBe(res.headers.get("x-request-id")!);
  expect(reported).toHaveLength(1);
  expect((reported[0]!.error as Error).message).toBe("route exploded");
  expect(reported[0]!.context).toMatchObject({ requestId: body.requestId, method: "GET", path: "/boom" });
  expect(lines.find((l) => l.msg === "request")).toMatchObject({ level: "error", status: 500 });
});

test("procedure crashes are reported, expected API errors are not", async () => {
  reported.length = 0;
  const call = (path: string) =>
    captureLogs(() =>
      app.fetch(new Request(`http://test/rpc/obs-test/${path}`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: "{}" })),
    );
  const crash = (await call("crash")).result;
  expect(crash.status).toBe(500);
  expect(reported).toHaveLength(1);
  expect(reported[0]!.context).toMatchObject({ procedure: "obs-test.crash", requestId: crash.headers.get("x-request-id")! });
  expect((await call("refuse")).result.status).toBe(403);
  expect(reported).toHaveLength(1);
});

test("/ready checks the database and shows the worker's last drain", async () => {
  await recordWorkerHeartbeat(db, "obs-test-worker");
  const res = await app.fetch(new Request("http://test/ready"));
  expect(res.status).toBe(200);
  const body = (await res.json()) as { ok: boolean; db: string; workers: { name: string; lastDrainAt: string; ageSeconds: number; stale: boolean }[] };
  expect(body).toMatchObject({ ok: true, db: "ok" });
  const worker = body.workers.find((w) => w.name === "obs-test-worker")!;
  expect(worker.ageSeconds).toBeLessThan(5);
  expect(worker.stale).toBe(false);
  // Ten minutes without a drain is stale; the next heartbeat moves the same row forward.
  await db.update(schema.workerHeartbeats).set({ lastDrainAt: new Date(Date.now() - 600_000) }).where(eq(schema.workerHeartbeats.name, "obs-test-worker"));
  const stale = ((await (await app.fetch(new Request("http://test/ready"))).json()) as typeof body).workers.find((w) => w.name === "obs-test-worker")!;
  expect(stale.stale).toBe(true);
  await recordWorkerHeartbeat(db, "obs-test-worker");
  const fresh = ((await (await app.fetch(new Request("http://test/ready"))).json()) as typeof body).workers.find((w) => w.name === "obs-test-worker")!;
  expect(fresh.stale).toBe(false);
});

test("the readiness probe answers 503 when the database is unreachable", async () => {
  const broken = createDb("postgres://terminus:terminus@127.0.0.1:1/terminus");
  const errors: unknown[] = [];
  const down = createApp(broken, [], { reporter: { capture: (e) => void errors.push(e), flush: async () => {} } });
  const res = await down.fetch(new Request("http://test/ready"));
  expect(res.status).toBe(503);
  expect(await res.json()).toEqual({ ok: false, db: "unreachable" });
  expect(errors).toHaveLength(1);
  expect((await down.fetch(new Request("http://test/health"))).status).toBe(200);
  await broken.$client.end({ timeout: 0 });
});

test("the Sentry reporter posts an envelope with the error and context only", async () => {
  const sent: { url: string; headers: Headers; body: string }[] = [];
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (url: string, init: RequestInit) => {
    sent.push({ url: String(url), headers: new Headers(init.headers), body: String(init.body) });
    return new Response("{}");
  }) as unknown as typeof fetch);
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    const r = sentryReporter("https://pubkey@o1.ingest.sentry.io/4242", { source: "api", environment: "test", release: "abc" });
    r.capture(new TypeError("bad thing"), { requestId: "req-1", path: "/api/v1/posts" });
    await r.flush();
  } finally {
    fetchSpy.mockRestore();
    logged.mockRestore();
  }
  expect(sent).toHaveLength(1);
  expect(sent[0]!.url).toBe("https://o1.ingest.sentry.io/api/4242/envelope/");
  expect(sent[0]!.headers.get("x-sentry-auth")).toContain("sentry_key=pubkey");
  const [header, item, event] = sent[0]!.body.split("\n").map((l) => JSON.parse(l));
  expect(item).toEqual({ type: "event" });
  expect(header.event_id).toBe(event.event_id);
  expect(event).toMatchObject({ level: "error", environment: "test", release: "abc", tags: { source: "api" }, extra: { requestId: "req-1", path: "/api/v1/posts" } });
  expect(event.exception.values[0]).toMatchObject({ type: "TypeError", value: "bad thing" });
  expect(event.exception.values[0].stacktrace.frames.length).toBeGreaterThan(0);
});

test("client address for sign-in rate limits: the peer, or the hop a private proxy appended last", () => {
  expect(clientAddress("203.0.113.7", "1.2.3.4")).toBe("203.0.113.7");
  expect(clientAddress("127.0.0.1", "1.2.3.4, 198.51.100.9")).toBe("198.51.100.9");
  expect(clientAddress("172.18.0.3", "198.51.100.9")).toBe("198.51.100.9");
  expect(clientAddress("::1", null)).toBe("::1");
  expect(clientAddress(undefined, undefined)).toBeNull();
});

