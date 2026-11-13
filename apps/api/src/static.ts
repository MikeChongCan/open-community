import { existsSync, statSync } from "node:fs";
import path from "node:path";
import type { Context } from "hono";

/** API surfaces the web app must never shadow, even for paths that do not exist there. */
const RESERVED = ["/rpc", "/api", "/mcp", "/health", "/ready", "/files"];
const reserved = (p: string) => RESERVED.some((r) => p === r || p.startsWith(`${r}/`));

/** What a static file's extension looks like (.js, .png, .woff2, .webmanifest), as opposed to the tail of a token. */
const FILE_EXTENSION = /^\.[a-z0-9]{1,11}$/i;

/** The built web app next to this package (apps/web/dist), unless WEB_DIST points elsewhere; undefined when it is not built. */
export function defaultWebDist(): string | undefined {
  const dir = process.env.WEB_DIST || path.resolve(import.meta.dirname, "../../web/dist");
  return existsSync(path.join(dir, "index.html")) ? dir : undefined;
}

/**
 * Serves the built web app (Vite output) from `dir`: real files as they are, any other path without a file extension falls
 * back to index.html so client routes load on refresh. Vite's hashed files under /assets are cached for a year; index.html
 * and everything else is revalidated on each load, so a new release shows up right away.
 */
export function serveWeb(dir: string) {
  const root = path.resolve(dir);
  const index = path.join(root, "index.html");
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
    return new Response(c.req.method === "HEAD" ? null : Bun.file(index), {
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" },
    });
  };
}
