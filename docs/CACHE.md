# Niva cache policy (UPDATE 4)

All caching is backed by the **D1 `kv` table** through
`backend/src/lib/cache.ts` (`getOrFetch`) — no Cloudflare KV, no Cache API
dependency. Media never enters this layer.

## TTL table

| Namespace | Key | TTL | SWR | Notes |
|---|---|---|---|---|
| title | `v1:title:{imdb_id}` | 24 h | yes | metadata incl. MPAA, runtime (OMDb) |
| search | `v1:search:{query_hash}:{s}:{e}` | 1 h | yes | multi-indexer merge |
| imdb suggest | `v1:search:imdb:{query}` | 24 h | yes | canonical tt ids for the search box |
| fingerprint | `v1:fingerprint:{imdb_id}` | none | — | weighted Jaccard vector; persistent, overwritten on recompute |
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
