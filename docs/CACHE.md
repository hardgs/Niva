# Niva cache policy (UPDATE 4 / v49)

Caching is TWO-TIER since v49: an optional **real Cloudflare Workers KV**
namespace (`KV` binding) sits in front of the durable **D1 `kv` table**;
both are managed by `backend/src/lib/kv.ts`, and the request cache
(`getOrFetch`, stampede protection, SWR) lives in
`backend/src/lib/cache.ts`. Public, non-personalized GET responses are
additionally served from the **Cache API** (`lib/edge-cache.ts`). Media
never enters any of these layers.

## Tier rules (v49)

- D1 is the source of truth: EVERY write lands in the D1 `kv` table first
  (JSON envelope `{v, exp}`), so deployments without the KV binding behave
  exactly like v48.
- KV-eligible key prefixes (high-read, low-write, non-sensitive public
  metadata): `v2:tmdb:*`, `v2:fingerprint:*`, `v1:fingerprint:*`,
  `v2:catalog:*`, `v1:title:*`, `v1:search:imdb:*`, `v1:moods`,
  `v1:decide_fallbacks`, `v2:genres:*`, `v2:onboard-titles:*`,
  `v1:screenwise:*`, `v1:parents:*`. For these, reads try KV first (KV rows
  auto-expire, so any hit is fresh by construction) and fall back to the D1
  envelope on miss/expiration/error.
- Everything else — locks (`v1:lock:*`), flags (`v1:flags:global`), sealed
  tokens, rate-limit counters, per-profile prefs — is D1-only (transactional,
  tiny, no KV write budget).
- KV writes are BEST-EFFORT and happen on cache MISSES only:
  - TTLs are long (TMDB details 7 d, find-mappings 30 d, genres 7 d,
    discover 6 h, trending 3 h, fingerprints 30 d) so the Free-plan write
    budget (1k/day) is never the bottleneck.
  - Rows shorter than 60 s TTL or without TTL stay D1-only.
  - Quota errors ("too many writes") and outages are logged and swallowed —
    the D1 copy keeps serving; KV exhaustion degrades, never fails.
- Taste vectors (`v2:taste:{profile_id}`) live in D1 with a 5-minute
  read-through cache and are dropped (kvDel, both tiers) on invalidation.
- Recommendation snapshots (`rec_snapshots` table) are durable D1 rows, NOT
  kv entries — they are per-profile state, not a public cache.

## Cache API (edge) — v49

`withEdgeCache(req, ctx, {ttl}, origin)` caches PUBLIC, identical-for-everyone
GET responses at the Cloudflare edge: `/api/coming` (600 s + SWR),
`/api/auth/config` (300 s), `/api/flags` (120 s). Freshness uses a
`x-niva-cached-at` stamp (the Cache API does not expose `Age`); stale-within-
SWW serves cached + revalidates in `waitUntil`; only 2xx origins are stored.
Anything authenticated, user-specific or personalized is NEVER edge-cached —
the cache key is the URL, so a private response would leak across users.

## TTL table

| Namespace | Key | TTL | SWR | Notes |
|---|---|---|---|---|
| tmdb details | `v2:tmdb:movie:{id}` / `v2:tmdb:tv:{id}` | 7 d | yes | normalized metadata + certification |
| tmdb find | `v2:tmdb:find:{imdb_id}` | 30 d | yes | IMDb → TMDB id mapping (never changes) |
| tmdb discover | `v2:tmdb:discover:{opts}` | 6 h | yes | discovery/onboarding feeds |
| tmdb trending | `v2:tmdb:trending:{kind}:{window}` | 3 h | yes | |
| genres | `v2:genres:all` | 7 d | yes | TMDB lists; static fallback without a token |
| onboard titles | `v2:onboard-titles:{profile}:{genres}` | 6 h | no | onboarding poster set (per profile) |
| taste | `v2:taste:{profile_id}` | 5 min | no | dropped on every bump; D1 authoritative |
| title | `v1:title:{imdb_id}` | 24 h | yes | metadata incl. MPAA, runtime (OMDb fallback) |
| search | `v1:search:{query_hash}:{s}:{e}` | 1 h | yes | multi-indexer merge |
| imdb suggest | `v1:search:imdb:{query}` | 24 h | yes | canonical tt ids for the search box |
| fingerprint | `v1:fingerprint:{imdb_id}` / `v2:fingerprint:…` | 30 d | — | v2 = TMDB entities; persistent, overwritten on recompute |
| recs | `v1:recs:{profile_id}:{seed_hash}` | 1 h | yes | profile-keyed |
| top | `v1:top:{list_kind}` | 1 h | yes | |
| screenwise | `v1:screenwise:{imdb_id}` | 24 h | yes | |
| parents | `v1:parents:{imdb_id}` | 24 h | yes | |
| skipdb | `v1:skipdb:{imdb_id}:{s}:{e}:{dur}` | 14 d | no | stable once published |
| introdb | `v1:introdb:{imdb_id}:{s}:{e}` | 14 d | no | intro fallback |
| scenes | `v1:scenes:{imdb_id}` | 7 d | yes | community data |
| dict | `v1:dict:{lang}:{word}` | 30 d | no | dictionary proxy |
| subtitle pairs | `v1:subtitle_pairs:{title_id}:{base}` | 14 d | no | dual subtitles; > 90 KB responses pass through uncached |
| player settings | `v1:profile:{profile_id}:player_settings` (plus other `v1:profile:{id}:…` prefs) | none | — | written by Get/SetPlayerSettings; read back directly |
| moods | `v1:moods` | none | — | seeded buckets (UPDATE 5e) |
| incoming (simkl) | — | — | — | **no-store**, per-isolate 5-min map only |
| new this week | — | ≤ 5 min | no | fresh episodes |
| auth / oauth / session / admin | — | — | — | **never** |

## Never-cache list (hard)

`assertCacheableRoute()` throws and `getOrFetch` refuses keys for:
`/auth/*`, `/niva.v1.Api/Auth*`, `/ws/jobs`, `/stream/*`,
`/internal/*`, `/api/incoming` (no-store; the "new this week" rows live only
in a per-isolate 5-minute map), `/api/session`,
`/api/refresh`, `/api/logout`, `/api/export`, `/api/ops/*`, `/api/admin/*`.

## Stampede protection

1. **Per-isolate single-flight** — an in-flight `Promise` map dedupes
   concurrent requests for the same key.
2. **Cross-isolate D1 lock row** — `v1:lock:<key>` taken with
   `INSERT … ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at
   WHERE kv.updated_at < ?`. D1 has a single writer per database, so this is
   a real atomic test-and-set. `meta.changes = 0` means a fresh lock is held
   elsewhere → wait 200–600 ms, re-read the cache, fall through if still
   missing. Locks older than 30 s are dead and can be taken over — a crashed
   fetcher can never deadlock a key.
3. **Per-namespace semaphore** — max 10 concurrent upstream fetches per
   isolate per namespace (e.g. skipdb).
4. **SWR** — title/search/recs/top/screenwise/parents/scenes serve stale and
   revalidate in the background via `ctx.waitUntil`.
5. **429 handling** — on upstream failure, stale cache is served for up to
   7 days (max_stale); logged as `{level:"warn", status:429, stale_served:true}`.
6. **Size guard** — values > 90 KB pass through uncached with a log line
   (D1 statement limit ~100 KB). Personalized rows are always
   profile-keyed; two profiles with the same input get different keys.

## Key versioning

`v1:` prefix everywhere. Bump to `v2:` on shape change — do NOT delete old
rows; TTL expiry plus the hourly sweep handle them. Document the bump in
CHANGELOG.md.

## Rollback

Forward-only. To invalidate a whole namespace: bump the version prefix,
redeploy, wait one max-TTL (or one sweep). Never bulk-delete ad hoc.

## CI gate

- `npm run cache-audit` — static coverage of getOrFetch call sites; fails
  when cacheable routes bypass the layer or the never-cache list is missing.
- Route tests assert: cacheable routes return a hit on the second call;
  never-cache routes always miss; personalized routes never collide across
  profile ids (`tests/cache.test.ts`).
