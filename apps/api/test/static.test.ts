import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createDb } from "@terminus/db";
import { createApp } from "../src/app";

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const dist = mkdtempSync(path.join(tmpdir(), "terminus-web-"));
let app: ReturnType<typeof createApp>;
const get = (p: string, method = "GET") => app.fetch(new Request(`http://test${p}`, { method }));

beforeAll(() => {
  mkdirSync(path.join(dist, "assets"));
  writeFileSync(path.join(dist, "index.html"), "<!doctype html><div id=root></div>");
  writeFileSync(path.join(dist, "assets", "index-abc123.js"), "console.log(1)");
  writeFileSync(path.join(dist, "robots.txt"), "User-agent: *");
  writeFileSync(path.join(tmpdir(), "terminus-secret.txt"), "secret");
  app = createApp(db, [], { webDist: dist });
});
afterAll(async () => {
  rmSync(dist, { recursive: true, force: true });
  rmSync(path.join(tmpdir(), "terminus-secret.txt"), { force: true });
  await db.$client.end();
});

test("hashed assets are cached for a year, other files and index.html are revalidated", async () => {
  const asset = await get("/assets/index-abc123.js");
  expect(asset.status).toBe(200);
  expect(asset.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  expect(asset.headers.get("content-type")).toContain("javascript");
  expect(await asset.text()).toBe("console.log(1)");

  const robots = await get("/robots.txt");
  expect(robots.headers.get("cache-control")).toBe("no-cache");

  const index = await get("/");
  expect(index.headers.get("cache-control")).toBe("no-cache");
  expect(index.headers.get("content-type")).toContain("text/html");
  expect(await index.text()).toContain('id=root');
});

test("client routes fall back to index.html; missing files are 404", async () => {
  const route = await get("/posts/123");
  expect(route.status).toBe(200);
  expect(await route.text()).toContain("id=root");
  expect((await get("/spaces/abc/members", "HEAD")).status).toBe(200);
  expect((await get("/assets/index-old.js")).status).toBe(404);
  expect((await get("/favicon.png")).status).toBe(404);
  // Signed tokens have a dot; their links are client routes, not missing files.
  const unsubscribe = await get("/unsubscribe/MDFhMTM3ODktZjkx.W7ay_fhHu4Ob1C1ymP83wXDkJ3mTBHk-dG3btlbHwwc");
  expect(unsubscribe.status).toBe(200);
  expect(await unsubscribe.text()).toContain("id=root");
});

test("API paths are never shadowed and files outside the dist are not reachable", async () => {
  expect((await get("/health")).headers.get("content-type")).toContain("application/json");
  for (const p of ["/api/nope", "/api/v1/nope", "/rpc", "/mcp/x", "/api"]) {
    const res = await get(p);
    expect(res.headers.get("content-type") ?? "").not.toContain("text/html");
  }
  for (const p of ["/../terminus-secret.txt", "/%2e%2e/terminus-secret.txt", "/assets/..%2f..%2fterminus-secret.txt"]) {
    const res = await get(p);
    expect(await res.text()).not.toBe("secret");
  }
});
