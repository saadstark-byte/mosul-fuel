// Service worker: serves every app file from the on-phone cache so the app works with no internet.
// Files are put in the cache by js/offline.js (so the app can show download progress).
const CACHE = "mfuel-data";
const NEXT = "mfuel-next";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

// If an update was fully downloaded but the app closed while moving it into place, finish the move
// before opening, so old and new files are never mixed. Same steps as Offline.commit().
async function finishUpdate() {
  if (!(await caches.has(NEXT))) return;
  const next = await caches.open(NEXT);
  const manifest = await next.match(new URL("files.json", self.registration.scope).href);
  if (!manifest) return; // still downloading: keep using the current version
  const live = await caches.open(CACHE);
  for (const req of await next.keys()) {
    if (!req.url.endsWith("/files.json")) await live.put(req, await next.match(req));
  }
  await live.put(new URL("files.json", self.registration.scope).href, manifest);
  await caches.delete(NEXT);
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Downloads made by the updater must reach the network.
  if (url.searchParams.has("fresh")) return;

  e.respondWith((async () => {
    if (req.mode === "navigate") { try { await finishUpdate(); } catch {} }
    const cache = await caches.open(CACHE);
    let res = await cache.match(req, { ignoreSearch: true });
    if (!res && req.mode === "navigate") res = await cache.match(new URL("index.html", self.registration.scope).href);
    if (res) return res;
    return fetch(req);
  })());
});
