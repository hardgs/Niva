// Cloudflare Cache API integration (v49) — for PUBLIC, cacheable GET responses
// served by the Worker.
//
// What belongs here: keyless public endpoints where every visitor sees the
// same bytes (currently /api/coming, /api/auth/config, /api/flags). What must
// NEVER land here: anything authenticated or per-profile — sessions, RPC,
// personalized recommendations, stream tokens. Workers Cache is keyed by URL
// only, so a private response cached here would leak across users.
//
// Behavior:
//  - cache.put stores the Response with Cache-Control derived from ttl
//  - stale-while-revalidate: on hit within the SWR window, serve cached and
//    refresh in the background via waitUntil
//  - errors from the origin never poison the cache (only 2xx cached)
//  - Cache API failures are swallowed — a broken cache degrades to origin

export interface EdgeCacheOpts {
  /** Seconds the response stays fresh. */
  ttl: number;
  /** Extra seconds a stale response may still be served while revalidating. */
  swr?: number;
  /** Optional cache-key qualifier (e.g. query params that matter). */
  vary?: string;
}

function cacheUrl(req: Request, vary?: string): URL {
  const url = new URL(req.url);
  if (vary) url.searchParams.set("__v49", vary);
  return url;
}

function cacheControl(o: EdgeCacheOpts): string {
  const swr = o.swr ?? Math.max(300, o.ttl);
  return `public, max-age=${o.ttl}, stale-while-revalidate=${swr}`;
}

export async function withEdgeCache(
  req: Request,
  execCtx: { waitUntil: (p: Promise<unknown>) => void } | null,
  opts: EdgeCacheOpts,
  origin: () => Promise<Response>,
): Promise<Response> {
  if (req.method !== "GET" && req.method !== "HEAD") return origin();
  let cache: Cache | null = null;
  try {
    cache = caches.default;
  } catch {
    cache = null;
  }
  const key = new Request(cacheUrl(req, opts.vary).toString(), { method: "GET" });
  const cc = cacheControl(opts);

  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) {
        // Cache API does not expose Age — we stamp x-niva-cached-at on write.
        const cachedAt = Number(hit.headers.get("x-niva-cached-at") ?? 0);
        const age = cachedAt ? Math.floor(Date.now() / 1000) - cachedAt : 0;
        const swr = opts.swr ?? Math.max(300, opts.ttl);
        if (age <= opts.ttl) {
          return withHeaders(hit, cc);
        }
        // Stale within SWR window: serve cached, refresh in background.
        if (age <= opts.ttl + swr && execCtx) {
          execCtx.waitUntil(
            refresh(req, cache, key, opts, origin).catch(() => {}),
          );
          return withHeaders(hit, cc);
        }
      }
    } catch {
      /* cache read failed — go to origin */
    }
  }

  const res = await origin();
  if (res.status === 200) {
    // Cache the body for subsequent reads; keep the origin response intact.
    try {
      const headers = new Headers(res.headers);
      headers.set("Cache-Control", cc);
      headers.set("x-niva-cached-at", String(Math.floor(Date.now() / 1000)));
      const body = await res.arrayBuffer();
      const ageable = new Response(body, { status: res.status, headers });
      if (cache) await cache.put(key, ageable.clone());
      return new Response(body, { status: res.status, headers: sanitized(headers) });
    } catch {
      /* cache write is best-effort */
    }
  }
  return withHeaders(res, res.status === 200 ? cc : "no-store");
}

async function refresh(
  req: Request,
  cache: Cache,
  key: Request,
  opts: EdgeCacheOpts,
  origin: () => Promise<Response>,
): Promise<void> {
  const res = await origin();
  if (res.status !== 200) return;
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", cacheControl(opts));
  headers.set("x-niva-cached-at", String(Math.floor(Date.now() / 1000)));
  const body = await res.arrayBuffer();
  await cache.put(key, new Response(body, { status: res.status, headers }));
}

/** Strips internal-only headers from the response we hand to the client. */
function sanitized(headers: Headers): Headers {
  const out = new Headers(headers);
  out.delete("x-niva-cached-at");
  return out;
}

function withHeaders(res: Response, cacheControlValue: string): Response {
  const out = new Response(res.body, res);
  out.headers.set("Cache-Control", cacheControlValue);
  // v49 FIX: `x-niva-cached-at` is the freshness stamp the SWR logic above
  // reads back from the cache — it was only stripped on the origin path, so
  // cache HITS leaked it to clients. Strip it on every outgoing response.
  out.headers.delete("x-niva-cached-at");
  return out;
}
