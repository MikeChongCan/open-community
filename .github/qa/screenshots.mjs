// Signs in as the seeded admin and screenshots key web pages.
// Usage: BASE_URL=http://localhost:3000 OUT_DIR=screenshots node screenshots.mjs (needs the `playwright` package)
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

const base = process.env.BASE_URL ?? "http://localhost:3000";
const outDir = process.env.OUT_DIR ?? "screenshots";
const login = { email: process.env.QA_EMAIL ?? "admin@demo.test", password: process.env.QA_PASSWORD ?? "password123" };

const pages = [
  ["home", "/"],
  ["spaces", "/spaces"],
  ["members", "/members"],
  ["events", "/events"],
  ["courses", "/courses"],
  ["messages", "/messages"],
  ["notifications", "/notifications"],
  ["search", "/search"],
  ["settings", "/settings"],
  ["admin-community", "/admin/community"],
  ["admin-members", "/admin/members"],
  ["admin-agents", "/admin/agents"],
];

await mkdir(outDir, { recursive: true });
const browser = await chromium.launch();
const failures = [];

async function shoot(context, name, path) {
  const page = await context.newPage();
  page.on("pageerror", (e) => failures.push(`${name}: page error: ${e.message}`));
  const res = await page.goto(base + path, { waitUntil: "load" });
  // Signed-in pages keep a live-update stream open, so the network never goes fully idle.
  await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(1000);
  if (!res || res.status() >= 400) failures.push(`${name}: HTTP ${res?.status()}`);
  if (path !== "/login" && new URL(page.url()).pathname === "/login") failures.push(`${name}: redirected to /login (not signed in)`);
  await page.screenshot({ path: `${outDir}/${name}.png`, fullPage: true });
  console.log(`${name}: ${path} -> ${page.url().replace(base, "")}`);
  await page.close();
}

for (const viewport of [{ label: "desktop", width: 1280, height: 800 }, { label: "mobile", width: 390, height: 844 }]) {
  const context = await browser.newContext({ viewport, locale: "zh-CN" });
  await shoot(context, `${viewport.label}-login`, "/login");
  const signIn = await context.request.post(`${base}/api/auth/sign-in/email`, { data: login, headers: { origin: base } });
  if (!signIn.ok()) throw new Error(`sign-in failed: ${signIn.status()} ${await signIn.text()}`);
  for (const [name, path] of pages) await shoot(context, `${viewport.label}-${name}`, path);
  await context.close();
}

await browser.close();
if (failures.length) {
  console.error(failures.join("\n"));
  process.exit(1);
}
