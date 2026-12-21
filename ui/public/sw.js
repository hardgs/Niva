// Niva service worker (UPDATE 1b hardening).
//  - Precache shell + icons.
//  - Runtime network-first for whitelisted read-only GET /api/* routes.
//  - Cache-first for /stream/* ONLY on 200 full-file reads of a downloaded
//    title (the download flow adds &dl=1); range requests never cache.
//  - Never cache: auth, refresh, RPC POSTs, WS, internal endpoints.
const VERSION = "niva-static-v11"; // v11: admin dashboard. v10: UPDATE 13 track menus in the player (audio/subtitle selects + per-track links)
const CORE = [
  "/",
  "/index.html",
  "/styles.css",
  "/app.js",
  "/player.js",
  "/tv.js",
  "/icons.js",
  "/manifest.webmanifest",
  "/favicon.svg",
  "/device.html",
  "/robots.txt",
  "/i18n/en.json",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => Promise.allSettled(CORE.map((u) => cache.add(u))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== "niva-media-v1").map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

const NETWORK_ONLY = /^\/(api\/(session|refresh|logout|incoming|calendar|export|ops|admin|backup|handoff|trakt|sessions|report|vocab|notifications|flags)|auth\/|niva\.v1\.Api\/|ws\/|internal)/;
// Read-only, non-personalized-safe GET endpoints cached network-first.
const NETWORK_FIRST = /^$/;
const MEDIA_CACHE = "niva-media-v1";

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  // Downloaded media: cache-first, only full-file 200 reads of a downloaded
  // title (the download flow appends &dl=1; players send Range, which never
  // enters the cache).
  if (url.pathname.startsWith("/stream/") && url.searchParams.get("dl") === "1" && !req.headers.has("range")) {
    event.respondWith(
      caches.open(MEDIA_CACHE).then(async (cache) => {
        const cached = await cache.match(url.pathname + "?dl=1", { ignoreSearch: false });
        if (cached) return cached;
        const res = await fetch(req);
        if (res.ok && res.status === 200) await cache.put(url.pathname + "?dl=1", res.clone());
        return res;
      }),
    );
    return;
  }
  if (url.pathname.startsWith("/stream/")) return; // streaming is always live

  if (NETWORK_ONLY.test(url.pathname)) return;

  if (NETWORK_FIRST.test(url.pathname)) {
    event.respondWith(
      caches.open(VERSION).then(async (cache) => {
        const cached = await cache.match(req);
        const refresh = fetch(req)
          .then((res) => {
            if (res && res.ok) cache.put(req, res.clone());
            return res;
          })
          .catch(() => cached);
        return cached || refresh;
      }),
    );
    return;
  }

  // Any other API or auth call is live only: never cache account data here.
  if (/^\/(api|auth)\//.test(url.pathname)) return;

  event.respondWith(
    caches.open(VERSION).then(async (cache) => {
      const cached = await cache.match(req, { ignoreSearch: false });
      const refresh = fetch(req)
        .then((res) => {
          if (res && res.ok) cache.put(req, res.clone());
          return res;
        })
        .catch(() => cached);
      return cached || refresh;
    }),
  );
});
