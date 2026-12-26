import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { DEFAULT_BRAND, injectBrand, type Brand, type PageMeta } from "@terminus/config/brand";
import { LOCALE_COOKIE, LOCALE_QUERY, negotiateLocale, type Locale } from "@terminus/i18n";

/** API surfaces the web app must never shadow, even for paths that do not exist there. */
const RESERVED = ["/rpc", "/api", "/mcp", "/health", "/ready", "/files"];
const reserved = (p: string) => RESERVED.some((r) => p === r || p.startsWith(`${r}/`));

/** What a static file's extension looks like (.js, .png, .woff2, .webmanifest), as opposed to the tail of a token. */
const FILE_EXTENSION = /^\.[a-z0-9]{1,11}$/i;

/** Per-path head tags and status for index.html (server-side SEO) in the request's language; null keeps the brand-only page. */
export type PageMetaResolver = (path: string, origin: string, brand: Brand, locale: Locale) => Promise<{ status?: number; meta?: PageMeta } | null>;

/**
 * The language a page request is served in before the app knows who is signed in: `?lang=`, the `lang` cookie the
 * language picker sets, Accept-Language, then the brand's default (the web app negotiates the same way, then applies
 * the member's own choice).
 */
export const requestLocale = (c: Context, brand: Brand): Locale =>
  negotiateLocale({ query: c.req.query(LOCALE_QUERY), cookie: getCookie(c, LOCALE_COOKIE), accept: c.req.header("accept-language"), fallback: brand.defaultLocale });

/** The built web app next to this package (apps/web/dist), unless WEB_DIST points elsewhere; undefined when it is not built. */
export function defaultWebDist(): string | undefined {
  const dir = process.env.WEB_DIST || path.resolve(import.meta.dirname, "../../web/dist");
  return existsSync(path.join(dir, "index.html")) ? dir : undefined;
}

/**
 * Serves the built web app (Vite output) from `dir`: real files as they are, any other path without a file extension falls
 * back to index.html so client routes load on refresh. Vite's hashed files under /assets are cached for a year; index.html
 * and everything else is revalidated on each load, so a new release shows up right away. index.html goes out with the
 * deployment's brand injected (title, manifest, `window.__BRAND__`; see `injectBrand`) and `<html lang>` in the request's language
 * (`requestLocale`), re-read when the file changes.
 * `pageMeta` may give a client route its own head tags and status (public course pages); those pages are rendered per request.
 */
export function serveWeb(dir: string, brand: Brand | (() => Promise<Brand>) = DEFAULT_BRAND, options: { pageMeta?: PageMetaResolver } = {}) {
  const root = path.resolve(dir);
  const index = path.join(root, "index.html");
  const currentBrand = typeof brand === "function" ? brand : async () => brand;
  const cached = new Map<Locale, { mtimeMs: number; brand: string; html: string }>();
  // Re-rendered when the file or the brand (which may follow the settings center) changes; one copy per language.
  const indexHtml = async (b: Brand, locale: Locale) => {
    const { mtimeMs } = statSync(index);
    const key = JSON.stringify(b);
    let hit = cached.get(locale);
    if (hit?.mtimeMs !== mtimeMs || hit.brand !== key) cached.set(locale, (hit = { mtimeMs, brand: key, html: injectBrand(readFileSync(index, "utf8"), b, undefined, locale) }));
    return hit.html;
  };
  const sendIndex = async (c: Context) => {
    const b = await currentBrand();
    const locale = requestLocale(c, b);
    const page = options.pageMeta ? await options.pageMeta(c.req.path, new URL(c.req.url).origin, b, locale) : null;
    const html = page?.meta ? injectBrand(readFileSync(index, "utf8"), b, page.meta, locale) : await indexHtml(b, locale);
    return new Response(c.req.method === "HEAD" ? null : html, {
      status: page?.status ?? 200,
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache", vary: "Accept-Language, Cookie" },
    });
  };
  const isFile = (p: string) => {
    try {
      return statSync(p).isFile();
    } catch {
      return false;
    }
  };
  return (c: Context) => {
    const p = c.req.path;
    if (reserved(p)) return c.notFound();
    let rel: string;
    try {
      rel = decodeURIComponent(p);
    } catch {
      return c.notFound();
    }
    const file = path.resolve(root, `.${rel}`);
    if (file === index) return sendIndex(c);
    if (file.startsWith(root + path.sep) && isFile(file)) {
      const immutable = rel.startsWith("/assets/");
      return new Response(c.req.method === "HEAD" ? null : Bun.file(file), {
        headers: {
          "content-type": Bun.file(file).type,
          "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
        },
      });
    }
    // Missing files (a stale hashed asset, /favicon.png) are a 404; anything else is a client route, dots and all
    // (signed tokens in /unsubscribe/… links have one).
    if (FILE_EXTENSION.test(path.extname(rel))) return c.notFound();
    return sendIndex(c);
  };
}
