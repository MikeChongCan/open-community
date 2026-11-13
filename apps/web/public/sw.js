/*
 * Offline shell. Caches the app's page and its built files (/assets/*) so a reload with no network still opens the
 * app, which then shows its own offline state. Data requests (/rpc, /api, /files) are never touched.
 * The build id below is stamped in at build time (vite.config.ts), so every release gets a fresh cache and drops the old one.
 */
const CACHE = "terminus-shell-__BUILD_ID__";
const SHELL = "/";

const isAsset = (url) => url.origin === self.location.origin && url.pathname.startsWith("/assets/");

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      const res = await fetch(SHELL, { cache: "reload" });
      await cache.put(SHELL, res.clone());
      // The files the page itself names (entry script, styles, preloaded chunks).
      const html = await res.text();
      const files = [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]))];
      await Promise.all(files.map((f) => cache.add(f).catch(() => {})));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key.startsWith("terminus-shell-") && key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

// The page tells us which built files it loaded (including route chunks), so they are there offline too.
self.addEventListener("message", (event) => {
  if (event.data?.type !== "cache-assets") return;
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      const urls = (event.data.urls || []).filter((u) => isAsset(new URL(u, self.location.origin)));
      await Promise.all(urls.map(async (u) => ((await cache.match(u)) ? undefined : cache.add(u).catch(() => {}))));
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Pages: the network first (always the latest), the cached shell when it is unreachable. The app routes on its own.
  if (req.mode === "navigate") {
    if (/^\/(rpc|api|files)(\/|$)/.test(url.pathname)) return;
    event.respondWith(
      fetch(req).catch(async () => (await caches.match(SHELL, { ignoreVary: true })) ?? Response.error()),
    );
    return;
  }
  // Built files carry a content hash in their name: cache first.
  if (isAsset(url)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        const hit = await cache.match(req, { ignoreVary: true });
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      })(),
    );
  }
});
