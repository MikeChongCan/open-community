import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createAuth } from "@terminus/auth";
import { DEFAULT_BRAND } from "@terminus/config/brand";
import { compileTailwind, LANDING_CSP, localStorage, sanitizeLandingDocument, sanitizeSvg } from "@terminus/core";
import { createDb } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/**
 * Admin-defined landing pages: sanitizing (scripts, handlers, off-allowlist resources), Tailwind compiled on the server,
 * placeholders, the strict CSP, which page "/" serves to whom (language fallback, signed-in people get the app), admin
 * previews, versions and rollback, image assets, and that the `landing` tools are for admins only.
 */

setDefaultTimeout(60_000);
const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const origin = "http://localhost:5173";
const dist = mkdtempSync(path.join(tmpdir(), "terminus-landing-web-"));
const files = mkdtempSync(path.join(tmpdir(), "terminus-landing-files-"));
const slug = `landing-${Date.now()}`;
const brand = { ...DEFAULT_BRAND, name: "Acme", webUrl: "https://acme.test", defaultLocale: "en" as const };
const SPA = "<!doctype html><html><head><title>App</title><!-- brand --></head><body><div id=root></div></body></html>";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);

let app: ReturnType<typeof createApp>;
let s: Awaited<ReturnType<typeof seed>>;
let adminCookie: string;
let memberCookie: string;

const cookieOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
const page = (p: string, headers: Record<string, string> = {}, method = "GET") => app.fetch(new Request(`http://test${p}`, { method, headers }));
async function call(key: string, method: string, p: string, body?: unknown) {
  const res = await app.fetch(
    new Request(`http://test/api/v1${p}`, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }),
  );
  return { status: res.status, json: (await res.json()) as any };
}
async function mcp(key: string, method: string, params: unknown) {
  const res = await app.fetch(
    new Request("http://test/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  return (await res.json()) as any;
}
const save = (locale: string, html: string, extra: Record<string, unknown> = {}) => call(s.keys.admin, "POST", `/landing/${locale}/draft`, { html, ...extra });

beforeAll(async () => {
  writeFileSync(path.join(dist, "index.html"), SPA);
  s = await seed(db, slug);
  const auth = createAuth({ db, baseURL: "http://test", secret: "test-secret-test-secret-test-secret", trustedOrigins: [origin], communitySlug: slug, sendEmail: () => {} });
  app = createApp(db, [], {
    auth,
    corsOrigins: [origin],
    webDist: dist,
    communitySlug: slug,
    brand,
    files: { storage: localStorage({ dir: files, baseUrl: "http://test", secret: "upload-secret" }), baseUrl: "http://test" },
  });
  const signIn = (login: { email: string; password: string }) =>
    app.fetch(new Request("http://test/api/auth/sign-in/email", { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(login) }));
  adminCookie = cookieOf(await signIn(s.logins.admin));
  memberCookie = cookieOf(await signIn(s.logins.member));
});

afterAll(async () => {
  // Test files share one database: an app without a community slug serves the oldest community, which may be this one.
  for (const locale of ["en", "fr", "zh-TW"]) await call(s.keys.admin, "POST", `/landing/${locale}/unpublish`, {});
  rmSync(dist, { recursive: true, force: true });
  rmSync(files, { recursive: true, force: true });
  await db.$client.end();
});

test("the sanitizer strips scripts, handlers, javascript: URLs and resources off the allowlists, and says what it removed", async () => {
  const out = await sanitizeLandingDocument(`<!doctype html><html><head>
    <title>Spring &amp; summer</title><meta name="description" content="Learn things"><meta property="og:image" content="https://cdn.example.com/og.png">
    <script>alert(1)</script><base href="https://evil.example/"><meta http-equiv="refresh" content="0;url=https://evil.example">
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter"><link rel="stylesheet" href="https://evil.example/x.css">
    <style>.a{background:url(javascript:alert(1))} .b{width:expression(alert(1))} @import url(https://evil.example/a.css); .c{color:red}</style>
    </head><body>
    <h1 onclick="alert(1)">Hello</h1>
    <img src=x onerror=alert(1)><a href="javascript:alert(1)">bad</a><a href="JaVaScRiPt:alert(1)">bad2</a>
    <a href="https://example.com" target="_blank">ok</a>
    <svg><script>alert(1)</script><circle r="2"/></svg>
    <iframe src="https://evil.example/"></iframe><iframe src="https://www.youtube-nocookie.com/embed/abc"></iframe>
    <form action="https://evil.example/steal"><input name="pw"></form>
    <object data="x.swf"></object><embed src="x.swf">
    <noscript><p title="</noscript><img src=x onerror=alert(2)>"></p></noscript>
    <p style="background:url(javascript:alert(3))">styled</p>
    <style>.d{color:blue}</style><p>end</style><script>alert(4)</script></p>
    </body></html>`);
  for (const bad of ["<script", "onerror", "onclick", "javascript:", "evil.example", "<object", "<embed", "<base", "http-equiv", "expression("]) {
    expect([bad, out.html.toLowerCase().includes(bad.toLowerCase())]).toEqual([bad, false]);
  }
  // Style text is CSS (raw text inside <style>): it cannot close the element or run script URLs.
  for (const bad of ["</style", "javascript:", "evil.example", "expression("]) expect([bad, out.styles.toLowerCase().includes(bad)]).toEqual([bad, false]);
  expect(out.html).toContain('<iframe src="https://www.youtube-nocookie.com/embed/abc"></iframe>');
  expect(out.html).toContain('target="_blank" rel="noopener noreferrer"');
  expect(out.html).toContain("<h1>Hello</h1>");
  expect(out.styles).toStartWith('@import url("https://fonts.googleapis.com/css2?family=Inter");');
  expect(out.styles).toContain(".c{color:red}");
  expect(out.styles).toContain(".d{color:blue}");
  expect(out).toMatchObject({ title: "Spring & summer", description: "Learn things", ogImageUrl: "https://cdn.example.com/og.png" });
  const warned = out.warnings.join("\n");
  for (const w of ["<script>", "event handler onclick", "event handler onerror", "javascript: URL", "evil.example", "<base>", "<object>", "CSS expression()"]) expect(warned).toContain(w);

  // Namespace-confusion (mXSS) markup: what parses as a style element stays CSS text, nothing becomes an element.
  const mxss = await sanitizeLandingDocument(`<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>`);
  expect(mxss.html).not.toContain("<img");
  expect(mxss.html).not.toContain("onerror");

  // A nested block placeholder cannot reassemble inside an attribute.
  const nested = await sanitizeLandingDocument(`<p title="{{waitlist_{{courses}}form}}">x</p>`);
  expect(nested.html).toContain('<p title="">x</p>');

  // <template> content is a separate fragment the checks do not reach: templates are removed whole.
  const templated = await sanitizeLandingDocument(`<template><p title="{{waitlist_form}}">t</p><iframe src="https://evil.example/"></iframe></template><p>kept</p>`);
  expect(templated.html).not.toContain("template");
  expect(templated.html).not.toContain("evil.example");
  expect(templated.html).toContain("<p>kept</p>");
  expect(templated.warnings.join("\n")).toContain("<template>");

  // An allowlisted stylesheet URL cannot carry markup out of the style element.
  const viaLink = await sanitizeLandingDocument(`<link rel="stylesheet" href='https://fonts.googleapis.com/</style><meta http-equiv=refresh content="0;url=https://evil.example">'><p>x</p>`);
  expect(viaLink.styles.toLowerCase()).not.toContain("</style");
  expect(viaLink.styles).not.toContain("<meta");

  // A stylesheet's own `</style>` cannot break out of the style element.
  const breakout = await sanitizeLandingDocument(`<style>.x{content:"</style><script>alert(1)</script>"}</style><p>x</p>`);
  expect(breakout.html).not.toContain("<script");
  expect(breakout.styles.toLowerCase()).not.toContain("</style");
});

test("SVG images lose scripts, handlers, foreignObject and external references", async () => {
  const out = (await sanitizeSvg(
    `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script><a xlink:href="javascript:alert(1)"><circle r="1"/></a><image href="https://evil.example/x.png"/><foreignObject><div>x</div></foreignObject><use href="#a"/></svg>`,
  ))!;
  expect(out.svg).toStartWith('<svg xmlns="http://www.w3.org/2000/svg"');
  for (const bad of ["onload", "<script", "javascript:", "evil.example", "foreignobject"]) expect(out.svg.toLowerCase()).not.toContain(bad);
  expect(out.svg).toContain("<circle");
  expect(out.warnings.length).toBeGreaterThan(0);
  expect(await sanitizeSvg("not an svg")).toBeNull();
});

test("Tailwind classes compile to static CSS on the server, with the page's @theme; the CDN script is dropped", async () => {
  const css = await compileTailwind(["p-4", "md:flex", "hover:underline", "not-a-class"]);
  expect(css).toContain(".p-4");
  expect(css).toMatch(/@media \(width >= 48rem\)\s*{\s*\.md\\:flex/);
  expect(css).not.toContain("not-a-class");

  const out = await sanitizeLandingDocument(`<html><head><script src="https://cdn.tailwindcss.com"></script><script>tailwind.config = { theme: {} }</script>
    <style type="text/tailwindcss">@theme { --color-brand: #123456; } @plugin "evil";</style></head>
    <body class="bg-gray-50"><h1 class="text-brand text-3xl font-bold">Hi</h1></body></html>`);
  expect(out.html).toContain('<div data-landing-body="" class="bg-gray-50">');
  expect(out.html).not.toContain("<script");
  expect(out.styles).toContain("--color-brand: #123456");
  for (const cls of [".text-brand", ".text-3xl", ".font-bold", ".bg-gray-50"]) expect(out.styles).toContain(cls);
  expect(out.styles).not.toContain("@plugin");
  expect(out.warnings.join("\n")).toContain("tailwind.config");
  expect(out.warnings.join("\n")).toContain("Compiled 4 Tailwind classes");
});

test("only admins manage landing pages, over the API and over MCP", async () => {
  expect((await call(s.keys.member, "GET", "/landing")).status).toBe(403);
  expect((await call(s.keys.member, "POST", "/landing/en/draft", { html: "<p>x</p>" })).status).toBe(403);
  expect((await call(s.keys.member, "GET", "/landing/en/preview")).status).toBe(403);
  expect((await call(s.keys.agent, "GET", "/landing")).status).toBe(403);

  // The agent key sees tools but the landing ones refuse it; the admin's key authors a page through them.
  const denied = await mcp(s.keys.agent, "tools/call", { name: "landing_list", arguments: {} });
  expect(denied.result.isError).toBe(true);
  const tools = (await mcp(s.keys.admin, "tools/list", {})).result.tools.map((t: any) => t.name);
  for (const name of ["landing_list", "landing_get", "landing_saveDraft", "landing_publish", "landing_unpublish", "landing_versions", "landing_version", "landing_preview", "landing_uploadAsset", "landing_listAssets"]) expect(tools).toContain(name);
  const saved = await mcp(s.keys.admin, "tools/call", { name: "landing_saveDraft", arguments: { locale: "zh-TW", html: "<p onclick=x>MCP draft</p>" } });
  expect([saved.result.isError ?? false, saved.result.content[0].text.slice(0, 300)]).toEqual([false, expect.any(String)]);
  const body = JSON.parse(saved.result.content[0].text);
  expect(body.version.html).toBe("<p>MCP draft</p>");
  expect(body.warnings.join(" ")).toContain("onclick");
});

test("drafts, publishing, the CSP, placeholders and which page '/' serves", async () => {
  // Nothing published: everyone gets the app.
  expect(await (await page("/")).text()).toContain("<div id=root>");

  const html = `<html><head><title>Acme school</title><meta name="description" content="Learn with Acme"><script src="https://cdn.tailwindcss.com"></script></head><body>
    <h1 class="text-4xl">Welcome to {{brand.name}}</h1><p>Lang {{locale}}, {{year}}</p>
    <a href="{{login_url}}">Sign in</a> <a href="{{signup_url}}">Sign up</a> <img src="{{brand.logo_url}}" alt="">
    <section>{{waitlist_form}}</section><section>{{courses}}</section></body></html>`;
  const saved = await save("en", html, { note: "first" });
  expect(saved.status).toBe(200);
  expect(saved.json.version).toMatchObject({ locale: "en", source: html, title: "Acme school", description: "Learn with Acme", note: "first" });
  // A draft is not public yet.
  expect(await (await page("/")).text()).toContain("<div id=root>");
  expect((await call(s.keys.admin, "GET", "/landing")).json.items.find((i: any) => i.locale === "en").status).toBe("draft");

  const published = await call(s.keys.admin, "POST", "/landing/en/publish", {});
  expect(published.json).toMatchObject({ locale: "en", status: "published", publishedVersionId: saved.json.versionId });

  const res = await page("/");
  expect(res.status).toBe(200);
  expect(res.headers.get("content-security-policy")).toBe(LANDING_CSP);
  expect(LANDING_CSP).toContain("script-src 'none'");
  expect(LANDING_CSP).toContain("form-action 'self'");
  expect(LANDING_CSP).toContain("frame-src https://www.youtube.com");
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  expect(res.headers.get("vary")).toContain("Accept-Language");
  const text = await res.text();
  expect(text).toContain("<title>Acme school</title>");
  expect(text).toContain("Welcome to Acme</h1>");
  expect(text).toContain(`Lang en, ${new Date().getFullYear()}`);
  expect(text).toContain('<a href="/login">Sign in</a>');
  expect(text).toContain('<a href="/login?mode=signUp">Sign up</a>');
  expect(text).toContain('<link rel="canonical" href="https://acme.test/">');
  expect(text).toContain('hreflang="x-default"');
  expect(text).not.toContain("{{");
  expect(text).not.toMatch(/<script(?! type="application\/ld\+json")/);
  expect(text).toContain(".text-4xl");
  // Open sign-ups: the form placeholder is a sign-up button; the course list is there (empty here).
  expect(text).toContain('class="tm-button"');
  expect(text).toContain("tm-courses");
  expect((await page("/", {}, "HEAD")).status).toBe(200);

  // Signed-in people always get the app.
  expect(await (await page("/", { cookie: memberCookie })).text()).toContain("<div id=root>");

  // Language: ?lang > cookie > Accept-Language > the default; a language without a page gets the default one.
  expect(await (await page("/?lang=fr")).text()).toContain("Lang en");
  const fr = await save("fr", "<h1>Bienvenue {{locale}}</h1>");
  await call(s.keys.admin, "POST", "/landing/fr/publish", { versionId: fr.json.versionId });
  expect(await (await page("/", { "accept-language": "fr-FR,fr;q=0.9" })).text()).toContain("Bienvenue fr");
  expect(await (await page("/", { cookie: "lang=fr" })).text()).toContain("Bienvenue fr");
  expect(await (await page("/?lang=en", { cookie: "lang=fr" })).text()).toContain("Lang en");
  expect(await (await page("/", { "accept-language": "es" })).text()).toContain("Lang en");
  const both = await (await page("/")).text();
  expect(both).toContain('<link rel="alternate" hreflang="fr" href="https://acme.test/?lang=fr">');

  // The sitemap lists "/" with the published languages.
  const sitemap = await (await page("/sitemap.xml")).text();
  expect(sitemap).toContain('hreflang="fr"');

  // A newer draft marks the page changed; publishing an older version rolls back.
  const second = await save("en", "<h1>Second</h1>");
  expect((await call(s.keys.admin, "GET", "/landing")).json.items.find((i: any) => i.locale === "en").status).toBe("changed");
  expect(await (await page("/")).text()).toContain("Welcome to Acme");
  await call(s.keys.admin, "POST", "/landing/en/publish", {});
  expect(await (await page("/")).text()).toContain("<h1>Second</h1>");
  const versions = (await call(s.keys.admin, "GET", "/landing/en/versions")).json.items;
  expect(versions.map((v: any) => v.id)).toEqual([second.json.versionId, saved.json.versionId]);
  expect(versions[0]).toMatchObject({ isPublished: true, isDraft: true });
  await call(s.keys.admin, "POST", "/landing/en/publish", { versionId: saved.json.versionId });
  expect(await (await page("/")).text()).toContain("Welcome to Acme");
  // Any version's source can be loaded back into the editor.
  const old = (await call(s.keys.admin, "GET", `/landing/en/versions/${saved.json.versionId}`)).json;
  expect(old).toMatchObject({ id: saved.json.versionId, source: html, note: "first" });
  expect((await call(s.keys.admin, "GET", `/landing/fr/versions/${saved.json.versionId}`)).status).toBe(404);
  const got = (await call(s.keys.admin, "GET", "/landing/en")).json;
  expect(got.published.id).toBe(saved.json.versionId);
  expect(got.draft.id).toBe(second.json.versionId);

  // Unpublishing French sends French visitors to the English page; unpublishing English too gives back the app.
  await call(s.keys.admin, "POST", "/landing/fr/unpublish", {});
  expect(await (await page("/", { cookie: "lang=fr" })).text()).toContain("Welcome to Acme");
  await call(s.keys.admin, "POST", "/landing/en/unpublish", {});
  expect(await (await page("/")).text()).toContain("<div id=root>");
  await call(s.keys.admin, "POST", "/landing/en/publish", { versionId: saved.json.versionId });
});

test("signed-out '/' falls back to the app (and reports) when the landing page cannot be loaded", async () => {
  // A database that refuses every connection: the landing lookup fails, the static app is still served.
  const down = createDb("postgres://terminus:terminus@127.0.0.1:1/none");
  const reported: unknown[] = [];
  const offline = createApp(down, [], { webDist: dist, brand, reporter: { capture: (error) => void reported.push(error), flush: async () => {} } });
  const res = await offline.fetch(new Request("http://test/"));
  expect(res.status).toBe(200);
  expect(await res.text()).toContain("<div id=root>");
  expect(reported.length).toBe(1);
  await down.$client.end();
});

test("previews: the API's HTML string and ?landing_preview= are for admins only, and noindex", async () => {
  const draft = await save("en", "<h1>Secret draft</h1>");
  const preview = await call(s.keys.admin, "GET", `/landing/en/preview?versionId=${draft.json.versionId}`);
  expect(preview.status).toBe(200);
  expect(preview.json.versionId).toBe(draft.json.versionId);
  expect(preview.json.html).toContain("<h1>Secret draft</h1>");
  expect(preview.json.html).toContain('<meta name="robots" content="noindex, nofollow">');

  const asAdmin = await page(`/?landing_preview=${draft.json.versionId}`, { cookie: adminCookie });
  expect(asAdmin.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  expect(asAdmin.headers.get("cache-control")).toBe("private, no-store");
  expect(asAdmin.headers.get("content-security-policy")).toBe(LANDING_CSP);
  expect(await asAdmin.text()).toContain("Secret draft");
  // Members and visitors never see an unpublished version through the parameter.
  for (const headers of [{ cookie: memberCookie }, {}] as Record<string, string>[]) {
    const text = await (await page(`/?landing_preview=${draft.json.versionId}`, headers)).text();
    expect(text).not.toContain("Secret draft");
  }
});

test("landing images: raster types are checked, SVG is sanitized, and the list has them", async () => {
  const png = await call(s.keys.admin, "POST", "/landing-assets", { filename: "hero.png", contentType: "image/png", dataBase64: Buffer.from(PNG).toString("base64") });
  expect(png.status).toBe(200);
  expect(png.json.asset).toMatchObject({ filename: "hero.png", contentType: "image/png", size: PNG.byteLength });
  const served = await app.fetch(new Request(new URL(png.json.asset.url, "http://test").href));
  expect(served.status).toBe(200);

  // Not what it claims to be.
  const fake = await call(s.keys.admin, "POST", "/landing-assets", { filename: "x.png", contentType: "image/png", dataBase64: Buffer.from("<svg/>").toString("base64") });
  expect(fake.status).toBe(400);
  expect((await call(s.keys.member, "POST", "/landing-assets", { filename: "x.png", contentType: "image/png", dataBase64: Buffer.from(PNG).toString("base64") })).status).toBe(403);

  const svg = await call(s.keys.admin, "POST", "/landing-assets", {
    filename: "logo.svg",
    contentType: "image/svg+xml",
    dataBase64: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script><rect width="1" height="1"/></svg>`).toString("base64"),
  });
  expect(svg.status).toBe(200);
  expect(svg.json.warnings.length).toBeGreaterThan(0);
  const stored = await (await app.fetch(new Request(new URL(svg.json.asset.url, "http://test").href))).text();
  expect(stored).not.toContain("script");
  expect(stored).not.toContain("onload");

  const listed = (await call(s.keys.admin, "GET", "/landing-assets")).json.items.map((a: any) => a.id);
  expect(listed).toContain(png.json.asset.id);
  expect(listed).toContain(svg.json.asset.id);

  // An uploaded image used on a page survives sanitizing.
  const withImage = await save("en", `<img src="${png.json.asset.url}" alt="Hero">`);
  expect(withImage.json.version.html).toContain(`src="${png.json.asset.url}"`);
});
