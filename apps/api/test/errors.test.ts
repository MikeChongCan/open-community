import { afterAll, beforeAll, expect, test } from "bun:test";
import { createDb } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/**
 * Errors keep their English message for API and MCP consumers and carry a stable reason (with params) that the apps
 * translate (@terminus/client `errorMessage`), over RPC, REST and the public routes alike.
 */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const app = createApp(db, []);
let s: Awaited<ReturnType<typeof seed>>;
const missing = "01990000-0000-7000-8000-000000000000";

async function rest(method: string, path: string, body?: unknown) {
  const res = await app.fetch(
    new Request(`http://test/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${s.keys.admin}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, json: (await res.json()) as any };
}

async function rpc(path: string, input: unknown) {
  const res = await app.fetch(
    new Request(`http://test/rpc/${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${s.keys.admin}`, "content-type": "application/json" },
      body: JSON.stringify({ json: input }),
    }),
  );
  return { status: res.status, json: ((await res.json()) as any).json };
}

beforeAll(async () => {
  s = await seed(db, `errors-${Date.now()}`);
});

test("REST and RPC errors: English message, stable reason", async () => {
  const viaRest = await rest("GET", `/posts/${missing}`);
  expect(viaRest).toMatchObject({ status: 404, json: { code: "NOT_FOUND", message: "Post not found", data: { reason: "POST_NOT_FOUND" } } });
  const viaRpc = await rpc("posts/get", { postId: missing });
  expect(viaRpc).toMatchObject({ status: 404, json: { code: "NOT_FOUND", message: "Post not found", data: { reason: "POST_NOT_FOUND" } } });
});

test("params travel with the reason", async () => {
  const levels = [0, 10, 20, 20, 40, 50, 60, 70, 80].map((minPoints) => ({ name: null, minPoints }));
  const order = await rest("PUT", "/gamification/settings", { levels });
  expect(order.status).toBe(400);
  expect(order.json.message).toBe("Level 4 needs more points than level 3");
  expect(order.json.data).toEqual({ reason: "LEVEL_POINTS_ORDER", params: { level: 4, previous: 3 } });
  const past = await rest("POST", `/spaces/${s.spaces.general.id}/posts`, {
    title: "Late",
    body: { type: "doc", content: [] },
    publishAt: new Date(Date.now() - 60_000).toISOString(),
  });
  expect(past.json.data.reason).toBe("PUBLISH_TIME_HAS_ALREADY_PASSED_PICK");
});

test("validation errors keep zod's issues (code, path, limits) for field-level messages", async () => {
  const res = await rpc("spaces/create", { name: "", type: "posts" });
  expect(res.status).toBe(400);
  expect(res.json.message).toBe("Input validation failed");
  expect(res.json.data.issues).toContainEqual(expect.objectContaining({ code: "too_small", path: ["name"], minimum: 1 }));
});

test("public routes carry the reason too", async () => {
  const res = await app.fetch(new Request(`http://test/api/public/events/${missing}`));
  expect(res.status).toBe(404);
  expect(((await res.json()) as any).data.reason).toBeDefined();
});

// Test files share one Postgres; give the connections back for the files after this one.
afterAll(() => db.$client.end());
