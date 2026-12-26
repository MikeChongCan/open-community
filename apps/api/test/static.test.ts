import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createDb } from "@terminus/db";
import { brandFromEnv } from "@terminus/config/brand";
import { canonicalHostRedirect, createApp } from "../src/app";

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

test("www and plain http on the public host redirect to the canonical https origin", async () => {
  const wired = await createApp(db, [], { webDist: dist, webUrl: "https://academy.example" }).fetch(
    new Request("http://www.academy.example/login?next=/home", { headers: { host: "www.academy.example" } }),
  );
  expect(wired.status).toBe(308);
  expect(wired.headers.get("location")).toBe("https://academy.example/login?next=/home");
  const redirect = (url: string, headers: Record<string, string>, method = "GET") =>
    canonicalHostRedirect(new Request(url, { method, headers }), "https://academy.example");
  const www = redirect("http://www.academy.example/login?next=/home", { host: "www.academy.example" });
  expect(www?.status).toBe(308);
  expect(www?.headers.get("location")).toBe("https://academy.example/login?next=/home");
  const httpApex = redirect("http://academy.example/login", { host: "academy.example", "x-forwarded-proto": "http" });
  expect(httpApex?.headers.get("location")).toBe("https://academy.example/login");
  expect(redirect("http://academy.example/login", { host: "academy.example", "x-forwarded-proto": "https" })).toBeNull();
  expect(redirect("http://academy.example/health", { host: "academy.example" })).toBeNull();
  expect(redirect("http://api:3000/health", { host: "api:3000" })).toBeNull();
  expect(redirect("http://www.academy.example/api/auth/email-otp/send-verification-otp", { host: "www.academy.example" }, "POST")).toBeNull();
  expect(canonicalHostRedirect(new Request("http://localhost:3000/login"), "http://localhost:5173")).toBeNull();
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

test("index.html, the manifest and /api/public/brand carry the deployment brand", async () => {
  const branded = path.join(dist, "branded");
  mkdirSync(branded);
  writeFileSync(path.join(branded, "index.html"), '<!doctype html><html lang="zh-CN"><head><title>Community</title>\n<!-- brand -->\n</head><div id=root></div></html>');
  const brand = brandFromEnv({ BRAND_NAME: "Acme Academy", BRAND_DEFAULT_LOCALE: "en", WEB_URL: "https://learn.example.com" });
  const brandedApp = createApp(db, [], { webDist: branded, brand });
  const fetchPath = (p: string) => brandedApp.fetch(new Request(`http://test${p}`));
  for (const p of ["/", "/index.html", "/courses/abc"]) {
    const html = await (await fetchPath(p)).text();
    expect(html).toContain("<title>Acme Academy</title>");
    expect(html).toContain('<html lang="en"');
    expect(html).toContain("window.__BRAND__=");
    expect(html).not.toContain("<!-- brand -->");
  }
  const manifest = await fetchPath("/manifest.webmanifest");
  expect(manifest.headers.get("content-type")).toContain("application/manifest+json");
  expect(await manifest.json()).toMatchObject({ name: "Acme Academy", start_url: "/" });
  expect(await (await fetchPath("/api/public/brand")).json()).toMatchObject({ name: "Acme Academy", domain: "learn.example.com" });
  // Without a brand the app stays neutral.
  expect(await (await get("/api/public/brand")).json()).toMatchObject({ name: "Community" });
});
