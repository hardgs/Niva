// Niva service worker (v48 — range-aware streaming cache).
//  - Precache shell + icons.
//  - v48 CACHE-WHILE-STREAMING: Range requests to /stream/* are cached as
//    bounded byte-range pieces (niva-vrange-v1) when the user setting is ON.
//    Media identity = the stream PATH (never the rotating ?t= token);
//    content identity = the Worker ETag. Bounded pieces, byte-budgeted,
//    LRU eviction by media, playback entries never evicted mid-stream.
//    A partially cached stream is NEVER a download — the ?dl=1 media cache
//    (explicit downloads) is a separate cache and a separate product surface.
//  - Cache-first for /stream/* ONLY on 200 full-file reads of a downloaded
//    title (the download flow adds &dl=1).
//  - v47 THUMBNAILS: posters/stills get stale-while-revalidate image caching
//    (niva-img-v1, capped at 400 entries with FIFO trim).
//  - Never cache: auth, refresh, RPC POSTs, WS, internal endpoints.
importScripts("/vrange.js");
const VERSION = "niva-static-v48"; // v48: range-aware streaming cache + storage manager + perf profiles + native network settings.
const CORE = [
  "/",
  "/index.html",
  "/styles.css",
  "/app.js",
  "/player.js",
  "/tv.js",
  "/icons.js",
  "/vrange.js",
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
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== VERSION && k !== "niva-media-v1" && k !== "niva-img-v1" && k !== "niva-vrange-v1")
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

const NETWORK_ONLY = /^\/(api\/(session|refresh|logout|incoming|calendar|export|ops|admin|backup|handoff|trakt|sessions|report|vocab|notifications|flags)|auth\/|niva\.v1\.Api\/|ws\/|internal)/;
const MEDIA_CACHE = "niva-media-v1";
const IMG_CACHE = "niva-img-v1";
const IMG_CACHE_MAX = 400;
const VRANGE_CACHE = "niva-vrange-v1";
const VRANGE_INDEX_KEY = "__niva-vrange-index__";
// Defaults until a client posts its setting; the client ALSO sends every
// stream URL with `sc=0` when the setting is off, so the disabled mode is
// authoritative even before this worker sees a message.
const streamCache = {
  enabled: true,
  maxBytes: 512 * 1024 * 1024,
  sessionOff: false, // flipped on quota rejection; serving keeps working
};

// Clients keep the worker's view of the setting in sync (boot + change).
self.addEventListener("message", (event) => {
  const msg = event.data || {};
  if (msg.type === "niva:streamcache") {
    if (typeof msg.enabled === "boolean") streamCache.enabled = msg.enabled;
    if (Number.isFinite(msg.maxBytes) && msg.maxBytes >= 64 * 1024 * 1024) {
      streamCache.maxBytes = msg.maxBytes;
    }
    if (msg.enabled === false) {
      // Genuine disabled mode: drop everything already cached too, so an
      // "off" setting leaves NO reusable media behind (spec Part 3).
      event.waitUntil(caches.delete(VRANGE_CACHE));
    }
  }
});

/** Poster/still hosts: IMDb CDN (catalog + suggestions) and TVMaze (episodes).
 *  Episode stills come back from `image.tmdb.org`? No — TVMaze only. Keep the
 *  list tight: caching arbitrary third-party images would let any site fill
 *  the user's storage through this SW. */
const IMG_HOSTS = /^(m\.media-amazon\.com|ia\.media-imdb\.com|static\.tvmaze\.com)$/;

/** Trim a cache to the newest N entries (insertion order ≈ LRU for a
 *  rotate-through SWR cache; oldest keys are the coldest). */
async function trimCache(cache, max) {
  const keys = await cache.keys();
  if (keys.length <= max) return;
  for (const req of keys.slice(0, keys.length - max)) {
    await cache.delete(req).catch(() => {});
  }
}

// ---- v48: range-aware streaming cache -------------------------------------

async function loadIndex(cache) {
  const raw = await cache.match(VRANGE_INDEX_KEY);
  if (!raw) return {};
  try {
    return NivaVRange.indexFrom(JSON.parse(await raw.text()));
  } catch (e) {
    return {}; // corrupt index → recover as empty
  }
}

async function saveIndex(cache, index) {
  await cache.put(
    VRANGE_INDEX_KEY,
    new Response(JSON.stringify(index), { headers: { "content-type": "application/json" } }),
  );
}

/** Serve a fully-cached Range request as a real 206 response. */
async function serveFromCache(cache, decision, contentType, etag) {
  const buffers = [];
  let length = 0;
  for (const piece of decision.pieces) {
    const stored = await cache.match(piece.key);
    if (!stored) return null; // piece vanished (evicted/trimmed) → go to network
    const buf = await stored.arrayBuffer();
    buffers.push(buf.slice(piece.sliceStart, piece.sliceEnd + 1));
    length += piece.sliceEnd - piece.sliceStart + 1;
  }
  const body = new Blob(buffers);
  const headers = new Headers();
  headers.set("content-type", contentType || "application/octet-stream");
  headers.set("content-length", String(length));
  headers.set("content-range", `bytes ${decision.start}-${decision.end}/${decision.size}`);
  headers.set("accept-ranges", "bytes");
  if (etag) headers.set("etag", etag);
  headers.set("x-niva-cache", "vrange");
  return new Response(body, { status: 206, headers });
}

/** Handle a /stream/ Range request through the vrange cache. */
async function handleStreamRange(event, cache, req, url) {
  const mediaKey = url.pathname;
  const index = await loadIndex(cache);
  const decision = NivaVRange.resolve(index, mediaKey, req.headers.get("range"));
  const entry = index[mediaKey];
  if (decision.kind === "serve") {
    const served = await serveFromCache(
      cache,
      decision,
      entry && entry.name,
      entry && entry.etag,
    );
    if (served) return served;
    // A piece disappeared between resolve and read — fall through to network.
  }

  // Network: forward the ORIGINAL Range so the Worker answers 206.
  const res = await fetch(req);
  if (!res.ok || res.status !== 206) return res; // only cache verified partial content

  const cr = NivaVRange.parseContentRange(res.headers.get("content-range"));
  const etag = res.headers.get("etag") || "";
  if (
    !streamCache.sessionOff &&
    streamCache.enabled &&
    NivaVRange.shouldPersist(res.status, res.headers.get("content-range"), req.headers.get("range"))
  ) {
    event.waitUntil(
      (async () => {
        try {
          const idx = await loadIndex(cache);
          const applied = NivaVRange.applyPersist(idx, mediaKey, {
            contentRange: cr,
            etag,
            name: res.headers.get("content-type") || "",
            now: Date.now(),
          });
          let next = applied.index;
          // The media was dropped for fragmentation → also delete its pieces.
          if (applied.fragmented) {
            const keys = await cache.keys();
            const prefix = NivaVRange.piecePrefix(mediaKey);
            await Promise.all(
              keys.filter((k) => k.url.startsWith(prefix)).map((k) => cache.delete(k)),
            );
            await saveIndex(cache, next);
            return;
          }
          // Byte budget: evict coldest media (never the one being streamed).
          const victims = NivaVRange.trimPlan(next, streamCache.maxBytes, mediaKey);
          if (victims.length) {
            for (const vk of victims) {
              const keys = await cache.keys();
              const prefix = NivaVRange.piecePrefix(vk);
              await Promise.all(
                keys.filter((k) => k.url.startsWith(prefix)).map((k) => cache.delete(k)),
              );
              delete next[vk];
            }
          }
          if (applied.added) {
            // Only store NEW islands — re-storing a covered range would
            // orphan pieces the index no longer references.
            await cache.put(NivaVRange.pieceKey(mediaKey, cr.start, cr.end), res.clone());
          }
          await saveIndex(cache, next);
        } catch (e) {
          // Quota or storage failure: stop persisting THIS session (serving
          // already-cached ranges still works), never break playback.
          streamCache.sessionOff = true;
        }
      })(),
    );
  }
  return res;
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // ---- v47: thumbnails (posters, backdrops, episode stills) -------------
  // SWR: answer from cache instantly, refresh in the background. Only image
  // sub-resources from the two known metadata CDNs are eligible.
  if (
    url.origin !== location.origin &&
    IMG_HOSTS.test(url.hostname) &&
    (req.destination === "image" || /\.(jpg|jpeg|png|webp|avif)$/i.test(url.pathname))
  ) {
    event.respondWith(
      caches.open(IMG_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        const refresh = fetch(req, { mode: "no-cors" })
          .then((res) => {
            // no-cors opaque responses (status 0) cache fine and serve fine.
            if (res.ok || res.type === "opaque") cache.put(req, res.clone());
          })
          .then(() => trimCache(cache, IMG_CACHE_MAX))
          .catch(() => {});
        if (cached) {
          event.waitUntil(refresh);
          return cached;
        }
        try {
          const net = await fetch(req, { mode: "no-cors" });
          if (net.ok || net.type === "opaque") await cache.put(req, net.clone());
          return net;
        } catch (e) {
          return cached || Response.error();
        } finally {
          event.waitUntil(refresh);
        }
      }),
    );
    return;
  }

  // ---- downloaded media: cache-first ------------------------------------
  if (url.origin === location.origin && url.pathname.startsWith("/stream/") && url.searchParams.get("dl") === "1" && !req.headers.has("range")) {
    event.respondWith(
      caches.open(MEDIA_CACHE).then(async (cache) => {
        const cached = await cache.match(url.pathname + "?dl=1", { ignoreSearch: false });
        if (cached) return cached;
        const res = await fetch(req);
        // A quota rejection must not fail an otherwise-successful download.
        if (res.ok && res.status === 200) await cache.put(url.pathname + "?dl=1", res.clone()).catch(() => {});
        return res;
      }),
    );
    return;
  }

  // ---- v48: cache-while-streaming (range-aware) --------------------------
  // Eligible: same-origin /stream/ GET WITH a Range header, NOT the download
  // flow (?dl=1), NOT the explicit opt-out (?sc=0 the player appends when
  // the user setting is off). 200 full responses are never persisted here —
  // a single one can be the entire movie.
  if (
    url.origin === location.origin &&
    url.pathname.startsWith("/stream/") &&
    url.searchParams.get("dl") !== "1" &&
    url.searchParams.get("sc") !== "0" &&
    req.headers.has("range")
  ) {
    if (!streamCache.enabled || streamCache.sessionOff) return; // genuine disabled mode: browser handles it directly
    event.respondWith(
      caches.open(VRANGE_CACHE).then((cache) => handleStreamRange(event, cache, req, url)),
    );
    return;
  }
  if (url.origin === location.origin && url.pathname.startsWith("/stream/")) return; // streaming is always live otherwise

  if (url.origin !== location.origin) return; // other third parties: browser handles it

  if (NETWORK_ONLY.test(url.pathname)) return;

  // Any other API or auth call is live only: never cache account data here.
  if (/^\/(api|auth)\//.test(url.pathname)) return;

  // App shell: network first, so a deploy shows up at once. The cache is only
  // the offline fallback.
  event.respondWith(
    caches.open(VERSION).then(async (cache) => {
      try {
        const res = await fetch(req, { cache: "no-cache" });
        if (res.ok) cache.put(req, res.clone()).catch(() => {});
        return res;
      } catch (e) {
        const cached = await cache.match(req);
        if (cached) return cached;
        throw e;
      }
    }),
  );
});
