import { beforeAll, expect, test } from "bun:test";
import { createApp } from "@terminus/api/app";
import { composeEventHandlers } from "@terminus/api/modules";
import { seed } from "@terminus/api/seed";
import { drainOutbox } from "@terminus/core";
import { createDb } from "@terminus/db";
import newsletter from "./index";

// Requires core and module migrations: TERMINUS_MODULES=@terminus/newsletter bun --filter @terminus/api migrate
const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const app = createApp(db, [newsletter]);
let s: Awaited<ReturnType<typeof seed>>;

const call = async (key: string, method: string, path: string, body?: unknown) => {
  const res = await app.fetch(
    new Request(`http://test/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, json: (await res.json()) as any };
};

beforeAll(async () => {
  s = await seed(db, `nl-${Date.now()}`);
});

test("module procedures are mounted under its namespace", async () => {
  expect((await call(s.keys.member, "GET", "/newsletter/subscription")).json).toEqual({ subscribed: false });
  await call(s.keys.member, "PUT", "/newsletter/subscription");
  expect((await call(s.keys.member, "GET", "/newsletter/subscription")).json).toEqual({ subscribed: true });
});

test("module procedures are MCP tools", async () => {
  const res = await app.fetch(
    new Request("http://test/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${s.keys.admin}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    }),
  );
  const names = ((await res.json()) as any).result.tools.map((t: any) => t.name);
  expect(names).toContain("newsletter_subscribe");
  expect(names).toContain("posts_create");
});

test("core domain events reach the module", async () => {
  const post = await call(s.keys.member, "POST", `/spaces/${s.spaces.general.id}/posts`, {
    title: "Digest me",
    body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "hello" }] }] },
  });
  await drainOutbox(db, composeEventHandlers([newsletter]), 1000);
  const queue = await call(s.keys.admin, "GET", "/newsletter/digest");
  expect(queue.json.postIds).toContain(post.json.id);
  // The outbox is shared: this drain also works through what the API suites queue while running alongside.
}, 30_000);

test("agent keys need the module's scopes", async () => {
  const res = await call(s.keys.agent, "PUT", "/newsletter/subscription");
  expect(res.status).toBe(403);
});
