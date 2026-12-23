# Niva v50 Audit — feature status and implemented improvements

Date: 2026-12-22. Base code: v49.1 (the repository did not contain v50 code
despite the mission text referring to v50.1).

Everything below was checked against source code. "Verified" means a test or
check ran in this environment. "Not verified" means the code exists but was
not executed here (no browser, Cargo, Gradle, or Cloudflare account).

## v53 — backend/core verification and fixes (2026-12-23)

| Item | Previous behavior | Defect | Change | Status |
| --- | --- | --- | --- | --- |
| Default profile | New user had no profile row; UI used synthetic id `""` | Profile-scoped writes stored with `profile_id = ''` and vanished | `ensureDefaultProfile()` creates "Main" and adopts legacy `''` rows; wired into signup, session, watch, credentials, RPC | VERIFIED: unit tests + real Worker smoke |
| Last profile delete | Allowed | User left with no profile | `DeleteProfile` returns 400 `failed_precondition` | VERIFIED (real Worker smoke) |
| Stale UI profile | Kept the missing id | Writes failed after profile delete | UI falls back to first real profile | Code checked; browser NOT VERIFIED in v53 |
| Backend tests | 290 passed | — | +3 profile tests → 293 passed, 5 skipped | VERIFIED |
| Real Worker | Not tested | — | `scripts/smoke-backend.mjs`, 50 checks | VERIFIED 50/50 |
| Rust core | Not tested | — | `cargo test --features insecure-tls` | VERIFIED 25/25 |
| Premium CSS layer | — | — | 259-line layer (motion, depth, hero, hover, TV) | Budget and syntax VERIFIED; browser NOT VERIFIED |
| Android APK | Not tested | — | JDK 17, SDK 34, NDK r27c, Rust `.so` built | Gradle build did NOT finish; NOT VERIFIED |

## v52 — general platform pass (2026-12-22)

| Item | Previous behavior | Defect | Change | Status |
| --- | --- | --- | --- | --- |
| Anime scope | Own nav item, `#/anime` route, hub page | Anime treated as a separate pillar of a general platform | Removed nav item, route and hub; `#/anime` redirects to Discover; anime stays as "Anime coming" shelves in Home/Discover + Discover type pill | VERIFIED (nav, redirect, shelves) |
| Discover type pills | Filtered on `item.kind` | `/api/discover` rows had no `kind`; Movie/Series/Anime pills hid all real results | `handleDiscover` now returns `kind`; stub updated | VERIFIED (stub); backend typecheck only |
| Discover context | Reset on every visit | Type/mood/text filter lost after opening a title | Saved in `sessionStorage` (`niva.discover`), restored on render | VERIFIED (Back restored Movie + "dune" + 1 row) |
| Library context | Reset on every visit | Filter and sort lost after title/reload | Saved in `localStorage` (`niva.libfilter`, `niva.libsort`) | VERIFIED (reload kept Movie + name) |
| Home shelf order | Continue Watching below catalog shelves | Most common action buried | Continue Watching moved directly under hero | VERIFIED |
| Hero dots | 9 px targets | axe serious `target-size` (WCAG 2.5.8) | 24 px tall hit area around 10 px visual dot, focus ring | VERIFIED (axe 0; 38×24 active at 390 px) |
| Coming tiles | Nested `role="listitem"` | axe critical `aria-required-parent` on Discover/Home | Removed inner role; shelf wrapper keeps `listitem` | VERIFIED (axe 0) |
| Watch diary | `role="grid"` on buttons | axe critical `aria-required-children` | `role="group"` with label | VERIFIED (axe 0) |
| Settings labels | 3 AI selects, cache checkbox, backup passphrase unlabeled | axe critical `label` / `select-name` | `for`/`id` pairs for AI fields; `for` on passphrase; aria-label on cache checkbox | VERIFIED (axe 0 on Settings) |
| TV mode focus | Focus dropped to `<body>` after render | Remote users lost their place; Android TV guidance requires persistent focus | `tv.js` restores focus after render and prefers the hero action over the menu | VERIFIED with `?tv=1` in Chromium; real remote NOT VERIFIED |
| Real stream playback, native builds, screen reader | — | — | — | NOT VERIFIED (no stream duration, no cargo/gradle/java, no AT) |

Screenshots: `docs/screenshots/v52-*.png`. Research notes: `docs/RESEARCH.md`.

## v51 — UI/UX transformation round (2026-12-22)

Checked in a real Chromium browser against the deterministic stub API
(`scripts/preview-server.mjs`). Not checked against the production Worker.

| Item | Previous behavior | Defect | Change | Status |
| --- | --- | --- | --- | --- |
| Home / Library boot | Assigned undeclared `titleCache` in strict mode | Home and Library threw `titleCache is not defined` | Declared module-scope `titleCache` | VERIFIED (real browser) |
| Shell / navigation | 5 primary + 5 manage items, no Anime/Profiles, no collapse | First-class sections missing; no compact desktop nav | Added Anime + Profiles routes; collapsible sidebar persisted in `niva.sidebar`; aria-expanded, titles | VERIFIED |
| Home hero | One static hero | Catalog pick had a "Play" button that only opened details | 6-slide carousel: continue watching first, then vitrin; arrows, dots, swipe, arrow keys, paused auto-rotate, reduced motion, progress bar; honest CTAs | VERIFIED |
| Discover | Mood chips + text rows | No media type, no hero, no coming content, no stale guard | Type pills, name filter, quick filters, `/api/coming` hero + shelves, response sequence guard | VERIFIED |
| Anime | No route; shelf only | Anime not first-class | `#/anime` hub added in v51, then removed in v52 in favor of shelves inside Home/Discover | SUPERSEDED by v52 |
| Library diary | None | Watch history not used | Month grid from `ListHistory`, active days, per-day list, watched time, month nav | VERIFIED |
| Search | Submit-only; no debounce, no recents | One request per submit; stale results possible | 400 ms debounce, sequence guard, recents, hint, Ctrl/Cmd+K and `/` focus | VERIFIED |
| Profiles | Select in Settings | No chooser page; no PIN prompt outside Settings | `#/profiles` cards + PIN dialog using `SwitchProfile` | VERIFIED (UI only; PIN server path not re-run) |
| Appearance Studio | Pills, 5 themes, color input | Plain list; missing Sunset/Forest | Theme cards with preview strip, Sunset + Forest themes, 6 accent presets, 3:1 contrast check kept | VERIFIED |
| Player icons | Aspect/Stats buttons | Missing icon paths → empty SVG | Added `grid` and `info` paths; 11 buttons checked | VERIFIED |
| Player Escape / auto-hide | Escape only removed fullscreen; hide timer ignored focus | Overlay order wrong; controls could vanish while focused | Escape: sheet → fullscreen; help overlay closes on Escape; hide timer waits for focus | VERIFIED |
| Phone filter tabs | Horizontal scroll hid tabs | "Watched" hidden off-screen on phones | Wrap at ≤767 px in Library/Search | VERIFIED at 360/390/430 |
| Player real playback | — | — | — | NOT VERIFIED (stub stream has no duration) |
| TV remote, native builds, axe gate | — | — | — | NOT VERIFIED |

Screenshots: `docs/screenshots/v51-*.png`.

## Feature status matrix (v50)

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
