# Niva v50 Audit — feature status and implemented improvements

Date: 2026-12-22. Base code: v49.1 (the repository did not contain v50 code
despite the mission text referring to v50.1).

Everything below was checked against source code. "Verified" means a test or
check ran in this environment. "Not verified" means the code exists but was
not executed here (no browser, Cargo, Gradle, or Cloudflare account).

## Feature status matrix

| Feature | Status | Evidence | Notes |
| --- | --- | --- | --- |
| Password sign-in, refresh rotation | Implemented, tested | `auth/session.ts`, `auth/jwt.ts`, `tests/jwt.test.ts`, `tests/util.test.ts` | Uses PBKDF2-SHA256 100k iterations. |
| Profile PIN (set, switch, verify) | Implemented, not verified | `lib/gate.ts` (`hashPin`/`verifyPin`), `rpc/api.ts`, `auth/session.ts` | PIN is checked on the server. No browser flow test. |
| Kids / Moral content gate | **Was broken → fixed** | `lib/gate.ts`, `tests/gate.test.ts` (22 tests) | Rules were ignored, Screenwise bypassed category limits, partial data was treated as safe. |
| Parents Guide data | **Was partial → fixed** | `lib/meta.ts` `parseParentsGuide` | Now returns 7 categories; unreported categories stay `unknown`. Upstream may be dead; UI shows unknown. |
| Parents Guide UI | **Was missing → added** | `ui/public/app.js` catalog detail card | Calls existing `/api/parents/:id` and `/api/screenwise/:id`. Not visually verified. |
| Community advisory submissions + moderation | Missing | no table or route | Not implemented. Would need a schema, endpoints, and a review queue. |
| RPC ↔ wire schema ↔ `.proto` | **Was inconsistent → fixed** | `proto/niva/v1/wire.json`, `niva.proto`, `tests/rpc-schema.test.ts` | 12 recommendation/onboarding RPCs were missing from wire + proto. 67 unary methods now match. |
| Binary protobuf codec | Implemented, tested | `rpc/proto.ts`, `tests/rpc-schema.test.ts` | New round-trip tests for recommendation messages. |
| Recommendations (taste vector, MMR, explanations) | Implemented, tested | `recs/*.ts`, `tests/recs-engine.test.ts` (26 tests) | Onboarding answers feed `tasteFromOnboarding`. |
| Restricted-profile recommendations | **Was broken → fixed** | `recs/engine.ts`, `rpc/api-recs-v49.ts` | Rows without an IMDb id bypassed the gate; full policy is now loaded and cold start is gated. |
| TMDB artwork | **Was partial → fixed** | `jobs/enrich.ts`, `recs/engine.ts` | Enrichment now fills `titles.poster_url`; recs fall back to it. |
| Missing-artwork fallback | Implemented | `ui/public/app.js` `.art-initial`, CSS `.art.v1..v6` | Colored initials tile. |
| Artwork selector / metadata editor | Missing | — | Library has no metadata/artwork editing API. |
| `/api/coming` mixed TV + anime | **Was unfair → fixed** | `api/coming.ts` `mergeComingItems`, `tests/coming.test.ts` | Anime gets a reserved share of the cap. |
| Anime episode matching | Implemented, tested | `adapters/episodes.ts`, `tests/episode-filter.test.ts` (47 tests) | Seasonal, packs, daily, absolute, specials. |
| Indexers (18 adapters) | Implemented, live tests skipped | `adapters/*.ts`, `tests/adapters.test.ts`, `indexers.live.test.ts` (5 skipped) | Live checks need `NIVA_LIVE=1` and network. |
| Streaming Range + signed tokens | Implemented, tested | `stream/index.ts`, `tests/stream.test.ts` | 206/416, suffix ranges. |
| Stream edge cache headers | Implemented, tested | `lib/edge-cache.ts`, `tests/edge-cache.test.ts` | Internal `x-niva-cached-at` header is stripped. |
| D1 KV two-tier cache | Implemented, tested | `lib/kv.ts`, `tests/kv.test.ts`, `tests/kv-tier.test.ts` | KV failures fall back to D1. |
| Background enrichment cron | Implemented, not verified at runtime | `jobs/enrich.ts`, `index.ts` scheduled handler | Wired into hourly/nightly. No Cloudflare scheduled run tested. |
| Library (local rows, playlists, history) | Implemented, tested | `rpc/api.ts`, `tests/updates.test.ts` | Cloud library listing reads D1 `titles`. |
| Library metadata editing | Missing | — | No edit API/RPC. |
| Downloads (PWA cache + native commands) | Implemented, partially verified | `ui/public/app.js` downloads store, `sw.js`, `core/src/downloader.rs` | Web logic exists; Android/desktop execution not tested here. |
| Offline playback / sidecar | Implemented, not verified | `core/src/offline.rs`, `sync.rs` | No native build/test executed. |
| Player (web) | Implemented, tested by syntax only | `ui/public/player.js` | Subtitle/audio/skip features exist; UI not visually checked. |
| Desktop client (Tauri + mpv) | Implemented, not verified | `clients/desktop/*` | Cargo not run in this environment. |
| Android client | Implemented, not verified | `clients/mobile/*` | Gradle/SDK not available here. |
| TV interface | Partially implemented | `ui/public/tv.js`, CSS `body.tv` | Spatial navigation + larger cards/focus added; not tested on a TV. |
| Appearance Studio | **Was minimal → expanded** | `ui/public/app.js`, `styles.css`, `index.html` | Theme, accent (contrast-checked), density, poster size, radius, text size, reduced motion, reset, persistence; new Aurora theme and Nova identity layer. |
| Responsive design | Implemented, not visually verified | `styles.css` media queries | Breakpoints exist; no screenshots captured in this run. |
| Accessibility | Implemented, gate not run | `scripts/a11y.mjs`, labels/focus CSS | axe gate needs Playwright; not run here. |
| GitHub Actions runners | **Optimized** | `acquire.yml`, `subtitle.yml` | Shallow sparse checkout (`backend/actions` only) for all runner jobs. |
| Workflows release/deploy | **Optimized** | `release.yml`, `deploy.yml` | `fetch-depth: 1` checkouts. |
| Tests (backend) | 290 passed / 5 skipped | `npm test` | Includes new gate, RPC schema, and coming tests. |

## What changed in v50

1. **Content gate pipeline** rewritten with explicit outcomes and rules.
2. **12 missing RPC schemas** added to `wire.json` and `niva.proto` plus a
   contract test.
3. **Restricted profiles** now use the full policy everywhere, gate rows
   without IMDb ids, and skip TMDB-only cards.
4. **Anime fairness** in `/api/coming` (reserved share + dedupe).
5. **Artwork pipeline**: enrichment writes `poster_url`, recs fall back to it.
6. **Parents Guide** with 7 categories and a title-details card.
7. **Appearance Studio** with real, app-wide settings and a pre-paint script.
8. **Visual identity**: deep navy default palette, indigo/violet signature,
   ambient light, glass chrome, cinematic hero, new Aurora theme, TV focus
   sizing. Replaces the charcoal/orange default.
9. **Workflow waste reduction**: shallow/sparse checkout for runner jobs and
   shallow checkout for release/deploy.
10. Removed two dead JS helpers; removed the static payload hard limit (budget
    script is now informational).

## Known limitations and risks

- Repository was v49.1, not v50.1. Some v50 items named in the mission
  (community advisories, metadata editing, artwork selector) had no code and
  were not built here.
- No rendered UI screenshots were captured in this environment. Layout claims
  are from CSS/source review, not visual inspection.
- Native clients were not built or tested (no Cargo/Gradle run).
- Live indexer tests were skipped (`NIVA_LIVE=1` not set).
- Parents Guide and Screenwise upstreams are external and may be unavailable;
  the UI reports unknown data instead of guessing.
- New themes use `color-mix()` with fallbacks; older browsers get flat colors.
- Workflow changes are YAML edits only; no GitHub Actions run was executed.
