## v54 — UI/UX transformation (2026-12-23)

Environment: Node 24.22.1, Playwright Chromium (headless shell with system
libraries extracted in user space), stub API via `scripts/stub-server.mjs`.
Full details: `docs/UI_VERIFICATION.md`.

- `node scripts/ui-verify.mjs` → **154 checks (11 viewports × 14 routes), 0
  problems**: no horizontal overflow, no broken visible images, no clipped
  elements, no page/console errors. Viewports: 360×800, 390×844, 430×932,
  600×900, 768×1024, 1024×768, 1280×800, 1440×900, 1920×1080 (TV), 2560×1440,
  3840×2160.
- `node scripts/ui-verify.mjs --axe --vp=360x800,1440x900,1920x1080-tv\n  --routes=home,discover,library,downloads,search,catalog,player,settings,profiles`
  → **27 checks, 0 violations** (WCAG 2.0/2.1/2.2 A+AA).
- Seven themes × Home (axe A+AA) → 0 violations each (Midnight, Aurora,
  Sunset, Forest, Noir, Daylight, Matcha).
- `node scripts/visual-check.mjs` → 25/25 desktop + 6/6 mobile (390×844).
- `node scripts/a11y.mjs` → 5/5 routes OK, gate passed.
- `node scripts/budget.mjs` → 152.9 KB gz (was 144.6 KB; no limit set).
  `node backend/scripts/sync-ui.mjs` → synced to backend, desktop, mobile.
- `cd backend && npx tsc --noEmit` → pass; `npx vitest run` → 293 passed,
  5 skipped (backend unchanged this round).
- Hero height measured: 368px (46 %) at 360×800, 388px (46 %) at 390×844,
  414px (46 %) at 1440×900, 540px (50 %) at 1920×1080 TV, 600px (42 %) at
  2560×1440 (root 20px), 900px (42 %) at 3840×2160 (root 26px).
- TV remote flow (Chromium, `?tv=1`): focus on "Resume" → ArrowDown →
  "Open Dune: Part Two" → ArrowRight → "Open Baby Reindeer" → Enter →
  `#/catalog/tt13649112`. Keyboard player: `k` toggles pause; seek target 24px.
- Downloads with seeded local fixture: downloading 62 %, queued, failed with
  error + Retry, completed, expired without Play (`v54-downloads-states`).
- NOT VERIFIED: real stream playback; Android/desktop native builds (UI
  bundles synced only); screen reader; iOS Safari/Firefox; low-end performance;
  7-theme axe ran before the last poster-link tweak (no color change).

## v53 — backend and Rust core verified, default profile fix, premium UI (2026-12-23)

Environment: Node 24, Wrangler local (`wrangler dev` with D1), Rust 1.100.1.

- `cd backend && npx tsc --noEmit` → **pass**.
- `cd backend && npx vitest run` → **293 passed, 5 skipped, 0 failed**
  (21 files passed, 1 skipped; skips = `indexers.live.test.ts`).
- Real Worker: `wrangler dev` on `127.0.0.1:8787` (14 D1 migrations),
  `/healthz` ok. `node scripts/smoke-backend.mjs` → **50/50 checks passed**
  (health, sign-up/login, refresh, RPC auth, default profile, profile
  create/PIN/switch/delete, favorites isolation, history, watch sync,
  watchlist, player settings, export, year in review, time machine, stream
  tokens, admin permissions, auth config, flags, discover, SPA fallback,
  last-profile guard).
- Rust core: `cargo test --manifest-path core/Cargo.toml --features insecure-tls`
  → **25 passed, 0 failed**.
- `node backend/scripts/sync-ui.mjs` → UI synced to backend, desktop and mobile
  bundles. `node --check` on `app.js`, `tv.js`, `player.js`,
  `stub-server.mjs`, `preview-server.mjs`, `smoke-backend.mjs` → pass.
- UI budget: `node scripts/budget.mjs` → 144.6 KB gz.
- Android tooling: JDK 17 Temurin, Android SDK platform 34, build-tools 34,
  NDK 27.2.12479018 installed in user space. Tauri Android project generated
  and patched. `libniva_mobile_lib.so` (aarch64) built and linked into the
  project. **The Gradle build did not finish** (the environment reset during
  the Gradle download), so **no APK exists**. NOT VERIFIED.
- Real stream playback, screen reader, Android device/emulator, desktop Tauri
  build, Cloudflare AI binding → NOT VERIFIED.
- v53 CSS layer (259 lines added to `ui/public/styles.css`): **not checked in
  a browser** in this round (cloud browser resource limit). Screenshots and
  axe for v53 are still open; v52 screenshots remain in `docs/screenshots/`.

## v52 — general media platform pass (2026-12-22)

Environment: Node 24, Chromium cloud browser against the stub API
(`scripts/preview-server.mjs`). `cargo`, `gradle` and `java` are not installed.

- `cd backend && npx tsc --noEmit` → **pass** (`api/recs.ts` now returns `kind`).
- `cd backend && npx vitest run` → **290 passed, 5 skipped, 0 failed**
  (20 files passed, 1 skipped; skips = `indexers.live.test.ts`).
- `node --check` on `ui/public/app.js`, `ui/public/tv.js`, `ui/public/player.js`,
  `scripts/stub-server.mjs`, `scripts/preview-server.mjs` → **pass**.
- `node backend/scripts/sync-ui.mjs` → UI synced to backend/public, desktop and
  mobile bundles.
- Navigation: sidebar is Home, Discover, Library, Downloads, Search, then
  Manage: Calendar, Playlists, Jobs, Year in Review, Profiles, Settings. No
  Anime item. `#/anime` redirects to `#/discover`. Bottom dock has 5 items.
- Home shelf order checked: Continue Watching → Coming worldwide → Anime coming.
- Discover: `/api/discover` stub row has `kind: "movie"`; Movie pill + "dune"
  filter keeps 1 row; opening a title and going Back restores type "Movie",
  query "dune" and the anime shelf; quick filter "Anime coming" scrolls to the
  shelf (3 tiles).
- Library: filter "Movie" + sort "name" persist after reload.
- Axe-core (WCAG 2.0/2.1/2.2 A + AA tags) in Chromium on `#/home`, `#/discover`,
  `#/library`, `#/downloads`, `#/profiles`, `#/settings`, `#/search`,
  `#/catalog/tt15239678`, `#/watch/t1` → **0 violations** after fixes (before:
  target-size on hero dots, aria-required-parent on coming tiles,
  aria-required-children on diary, unlabeled settings controls).
- Responsive matrix: 8 viewports (360×800, 390×844, 430×932, 768×1024,
  1024×768, 1280×800, 1440×900, 1920×1080) × 6 routes (Home, Discover, Library,
  Downloads, Profiles, Settings) = **48 checks**, no horizontal overflow, no
  page errors. Mobile hero dot hit area measured 38×24 (active).
- TV mode (`?tv=1`): `body.tv` on, no overflow; focus moves from a provisional
  sidebar link to the hero "Resume" button on Home and to "Find releases" on
  Discover. Polled timeline confirmed focus is on the hero action after load.
- Screenshots: `docs/screenshots/v52-home-desktop.png`, `v52-mobile-home.png`,
  `v52-discover.png`, `v52-discover-anime-shelf.png`, `v52-tv-discover.png`.
- Not verified: real TV hardware/remote, screen-reader run, native builds
  (no cargo/gradle/java), production Worker/D1/Drive, real stream playback.

## v51 — UI/UX transformation round (2026-12-22)

Environment: Node 24, backend dependencies installed. UI checks ran in a real
Chromium cloud browser against the deterministic stub API
(`scripts/preview-server.mjs`), at the chat preview hostname. The production
Worker, native clients and real streams were not used.

- `cd backend && npx tsc --noEmit` → **pass** (exit 0).
- `cd backend && npx vitest run` → **290 passed, 5 skipped, 0 failed**
  (20 files passed, 1 skipped; skips = `indexers.live.test.ts`). Backend code
  did not change in this round.
- `node --check ui/public/app.js`, `ui/public/player.js`,
  `scripts/stub-server.mjs`, `scripts/preview-server.mjs` → **pass**.
- `node scripts/budget.mjs` → 142.4 KB gzipped (no limit).
- `node backend/scripts/sync-ui.mjs` → UI copies synced (`backend/public`,
  `clients/desktop/ui-src`, `clients/mobile/ui-dist`).
- Browser matrix (Chromium, stub API): 8 viewports × 9 routes = **72 checks**;
  no horizontal document overflow (`scrollWidth <= clientWidth`) and no
  uncaught page errors. Viewports: 360×800, 390×844, 430×932, 768×1024,
  1024×768, 1280×800, 1440×900, 1920×1080. Routes: Home, Discover, Library,
  Downloads, Anime, Profiles, Settings, Search, catalog details.
- Browser interaction checks (stub API): hero next arrow/dots change the active
  slide and update `aria-hidden`/`inert`; Discover type pill + text filter
  show/clear results; search debounce returns results and stores a recent
  search; sidebar collapse stores `niva.sidebar` and hides labels; Appearance
  Studio applies Sunset/Midnight themes; watch diary shows 31 days with 3
  active days; player has 11 working control buttons with valid icons, `m`
  mutes, Settings opens and Escape closes the sheet, `?` opens the shortcut
  help with the new shortcut list.
- Console errors before the fixes: `titleCache is not defined`, two
  `<path d="undefined">` from the player, and HTTP 403/404 for the manifest and
  `sw.js` from the stub proxy. After fixes: no app errors on the tested routes;
  the manifest/`sw.js` responses are preview/stub artifacts.
- Screenshots (real Chromium, stub API): `docs/screenshots/v51-home-desktop.png`,
  `v51-home-1920.png`, `v51-mobile-home.png`, `v51-discover-desktop.png`,
  `v51-library-tablet.png`, `v51-title-details.png`,
  `v51-player.png`, `v51-appearance.png`, `v51-sidebar-collapsed.png`.
- Not verified: playback of a real stream (stub has no duration; video shows
  0:00), production Worker + D1 + Drive, TV layout with a remote, native
  Tauri/Android builds, axe/automated accessibility gate, Cargo, Gradle, live
  indexer tests, Cloudflare deploy.

## v50 — audit pass (2026-12-22)

Environment: Node 24, backend dependencies installed with `npm ci`.

- `cd backend && npx tsc --noEmit` → **pass** (exit 0).
- `cd backend && npx vitest run` → **290 passed, 5 skipped, 0 failed**
  (21 files). Skipped: `indexers.live.test.ts` (live network, `NIVA_LIVE=1`).
- New tests: `tests/gate.test.ts` (22), `tests/rpc-schema.test.ts` (9),
  `tests/coming.test.ts` (4).
- `node --check ui/public/app.js` → **pass**.
- `node scripts/budget.mjs` → reports 129.9 KB gzipped (no limit).
- `node backend/scripts/sync-ui.mjs` → UI copies synced.
- Browser render check attempted: Playwright chromium downloaded, but the VM
  cannot launch it (missing system libraries; sudo is disabled). No screenshots
  or axe results were produced. `scripts/screenshots.mjs` is ready to run on a
  machine with browser libraries installed.
- Not run / not verified: browser screenshots and axe gate, Cargo builds,
  Gradle/Android build, Python runner tests, live indexer tests, Cloudflare
  deploy or scheduled jobs, GitHub Actions runs.

# VERIFY — v10 (IMDb catalog is the library)

Every check below was executed in this working tree.

## v49 (2026-12-23) — recommendation intelligence, TMDB, onboarding, real-Cloudflare architecture

### Backend gates (all executed in this tree)

- **`npx tsc --noEmit` — clean** (backend + tests, after every phase).
- **`npx vitest run` — 247 passed / 0 failed / 5 skipped** (live indexer
  harness skipped without `NIVA_LIVE`). Breakdown vs v48's 196: **51 new
  tests**, all against the REAL-SQLite D1 fake:
  - `tests/recs-engine.test.ts` (26): fingerprint v2 round-trip, legacy v1
    parse → name-entity mapping, TMDB normalization (REAL keywords only,
    short-keyword filtering, runtime buckets), identity=1.0 / disjoint=0.0
    similarity (legacy AND v2 shapes), Dice-based keyword/cast overlap,
    centroid dimension activity, taste weights (5★/1★/decay/completed vs
    started vs watchlist, abandoned-start negative), onboarding seeding
    (preferred + disliked + type + era + runtime), confidence caps,
    suppression mirroring, scoreTitle ordering, explanations derived from
    real metadata, MMR diversity (comedy surfaces from a horror-heavy pool),
    MMR determinism, taste persistence + version bump (real SQL).
  - `tests/tmdb.test.ts` (13): no-token degradation (tmdbEnabled false,
    search/discover empty without throwing), movie/TV normalization
    (credits dedupe, certification extraction, TV-MA→R mapping, creators,
    seasons, external ids), tvCertToMpaa table, image URL building incl.
    null/empty fallbacks, static genre table = onboarding contract.
  - `tests/kv-tier.test.ts` (16): two-tier kv — KV-first reads, D1 mirror
    survives KV deletion, quota errors never fail writes, outage degrades
    silently, locks/flags stay D1-only, dual delete, sweep vs legacy rows;
    taste rebuild from real behavior (no upstream), profile isolation,
    snapshot semantics — cold honest, snapshotOnly never computes, compute →
    snapshot round-trip, watched/suppressed exclusion, invalidation, prune.
- **`npm run dry-run` (wrangler deploy --dry-run) — passes**; the binding
  report lists `env.KV (REPLACE_WITH_KV_ID) KV Namespace` beside the
  existing JOB_HUB/DB/AI/ASSETS bindings.
- **UI syntax gates:** `node --check ui/public/app.js` (+ player.js, tv.js)
  clean after the onboarding wizard + settings card + home invite landed.

### Bugs the new tests caught before release (all fixed)

1. `bumpTasteVersion` only updated D1 while `loadTasteProfile` kept serving a
   5-min kv copy → version bumps were invisible for up to 5 minutes. The
   cache is now dropped (kvDel) on every bump.
2. The recommendation snapshot key was computed BEFORE the lazy taste
   rebuild bumped the version → snapshots were written under the old version
   key and never found again. The key is now read AFTER `ensureTasteProfile`.
3. Profiles that skipped onboarding NEVER created a taste row (only
   CompleteOnboarding inserted one) → they could never get personalized
   shelves. `recommend()` now lazily creates the row and rebuilds from real
   behavior.
4. The v1 test contract "identical fingerprints → 1.0" broke under naive
   weighted scoring (0.87 because empty lang/type/countries zeroed). The
   scorer now normalizes over populated dimensions, restoring identity=1.0
   while keeping the richer weight model.
5. `mpaaFromReleaseDates`-adjacent regression risk: the mood-gate MPAA check
   previously read the fingerprint's (now-removed) mpaa field; it reads the
   `titles.mpaa` column again.
6. Prototype-pollution experiment during development (a `creator0` helper on
   `Object.prototype`) was caught and removed before commit.

### Architecture verification points

- **No fetch storms:** every request-path scorer runs with
  `allowRemote:false` (engine.computeRecommendations, similarTitles,
  ensureTasteProfile batches); only single-title lookups (detail pages) and
  the background jobs may touch TMDB. Verified by code inspection + the
  `snapshotOnly` test asserting zero synchronous compute.
- **Honest labeling:** BrowseCatalog sets "Recommended for you" ONLY when
  `rec.personalized` is true; otherwise the row keeps "Popular picks"
  (engine + RPC tests cover the personalized flag).
- **Never-cache discipline unchanged:** auth/session/stream/internal stay
  outside the cache layer; edge-cache applies only to `/api/coming`,
  `/api/auth/config`, `/api/flags` (all keyless public GETs).
- **KV is optional end-to-end:** `fakeEnv` ships WITHOUT the KV binding and
  the whole 247-test suite passes — the two-tier layer degrades to D1.
- **Free-plan write budget:** KV writes happen on cache misses only (metadata
  TTLs 6 h–30 d); taste-version bumps are throttled to 1 per 2 min per
  profile per isolate; snapshots are per (profile, shelf, day) — bounded.
- **Attribution:** the exact notice "This product uses the TMDB API but is
  not endorsed or certified by TMDB." is rendered in Settings → Credits &
  attribution, with links to the TMDB API terms.

### Deferred (honest list)

- Latency numbers before/after require a live deployment (Workers cannot be
  timed from CI). The architecture removes the v48 sequential-fetch loops and
  moves compute off the request path; measure with
  `GET /api/ops/diagnostics` (cache hit ratio, rec compute ms, TMDB calls)
  once deployed.
- **Static budget gate:** `npm run budget` — **126.5 KB gzipped / 128 KB
  budget: PASS** (v49 UI additions ≈ +9 KB gzipped: the onboarding wizard,
  settings personalization card, home invite and the onb CSS layer). The
  gate still passes with ~1.5 KB headroom.
- Workers AI stays optional and unused by the recommendation engine (per
  spec: deterministic, explainable, no mandatory AI).

## v48 (2026-12-22) — product-spec pass: streaming range cache, storage manager, native network, perf profiles

### v48 wave 2 (indexer + anime wiring) — every claim live-verified 2026-12-23

- **Live adapter harness: `NIVA_LIVE=1 npx vitest run tests/indexers.live.test.ts`
  — 5/5** (movie probes ×13 sources, TV-episode probes ×5, anime probes ×2,
  nyaa RSS parse, full pipeline + pack opening). Evidence highlights:
  - knaben BEFORE: `"Dune Part Two 2024"` → 0 hits; `"Dune Part Two"` → 107
    (curl against api.knaben.org) → year-token fix in `searchReleases`.
  - torrentio BEFORE: 0 results in 1 ms (opts.imdbId ignored); AFTER: **40
    results in 269 ms**.
  - eztv BEFORE: eztvx.to/eztv.re HTTP 403 (Cloudflare challenge, curl-verified)
    and `imdb_id=tt3581920` returns the WHOLE site feed (torrents_count 1114462)
    while the bare numeric id returns 185 rows of the show; AFTER: eztv.wf
    first, bare id, structured season/episode fields flow.
  - nyaa: 75 rows for "frieren" (RSS live), parse verified, `s=seeders&o=desc`
    accepted.
- **Full episode flow, live:** Frieren S01E05 → merged 60 rows with 34
  nyaa-confirmed; filter → 12 season packs; REAL metainfo fetched from
  itorrents.org for the top 3 packs and `findEpisodeInPackFiles` pinned
  `#5 Frieren - Beyond Journey's End - S01E05.mkv (270MB)` and
  `#5 S01E05-Phantoms of the Dead [6966125F].mkv (642MB)` — the aria2c
  `--select-file` indices the runner consumes. Source chips keep `nyaa`.
- **Matcher unit tests: 47 in episode-filter.test.ts (10 new)** — every v48
  pattern (paren-quality, bracketed-number, 第話, hybrid `S2 - 10`, absolute
  ranges) has a positive AND a negative fixture ("S01 1080p" stays a pack,
  "S01 5.1" is audio, "S01 2024" stays a title, year-like ranges rejected).
  The new tests immediately caught a pre-existing bug ("Show S01 x265" →
  S01E265) which is now fixed and regression-guarded.
- **backend: `npx tsc --noEmit` — clean. `npx vitest run` — 196/196** (14
  files; 186 prior + 10 new matcher tests) with the live file skipped.
- **AniList GraphQL probe (keyless):** `Page.airingSchedules` returns exact
  `airingAt` epochs + titles + cover art (50 rows verified); `isAdult`
  hard-filter applied server-side. TVMaze JP schedule returns anime
  broadcasts (13 eps verified) — markets widened to US/GB/JP/KR.
- **UI sync re-run:** `backend/scripts/sync-ui.mjs` after the app.js/en.json
  edits; `node --check ui/public/app.js` valid.

### Wave 1 (2026-12-22)

- **`node scripts/test-stream-cache.mjs` — 18/18.** The REAL `ui/public/
  vrange.js` and the REAL `ui/public/sw.js` are loaded into a Node `vm`
  sandbox (stub Cache Storage + a synthetic 206 stream server + captured SW
  fetch handler) and driven with actual Range requests: first-miss persists
  the piece; second request for a covered range is served from cache with
  **zero network hits** and byte-exact content (pattern-filled stub bytes);
  a 200-byte request spanning two islands reassembles exactly; uncovered
  ranges fall through and extend the index; an ETag change wipes the old
  version's ranges on the next network touch; `?sc=0` bypasses entirely;
  the disable message deletes the cache AND stops interception; the byte
  budget evicts the coldest media (the streaming media never); quota
  failure degrades to sessionOff without breaking the response; a corrupt
  index recovers empty; subsumed islands dedupe (`added=false` ⇒ no orphan
  piece). The first test run caught a REAL bug (index ranges were merged
  while storage stayed per-piece → serve looked up keys that did not
  exist) — fixed by keeping stored islands exact + a collision-safe
  `piecePrefix`.
- **`cargo check` (core) — clean**, both configs: default AND
  `--features insecure-tls` (native-tls adapter branch compiles; the first
  `#[cfg(feature = "native-tls")]` gate was provably dead — cfg refers to
  the crate's OWN features — so the feature is now niva-core's explicit
  `insecure-tls`, enabled by the desktop crate). **`cargo test` (core) —
  25/25.** ureq APIs (`try_proxy_from_env`, `Proxy::new`, `tls_connector`,
  `socks-proxy`/`native-tls` features) verified against the REAL ureq
  2.12.1 source downloaded from crates.io before writing the code, and the
  locked version in `core/Cargo.lock` confirmed as 2.12.1.
- **backend: `npx tsc --noEmit` — clean. `npx vitest run` — 186/186**
  (13 files) at wave-1 time (backend untouched by wave 1; the wave-2 block
  above re-ran the suite at 196/196 after its backend changes).
- **`node scripts/search-smoke.mjs` — ALL CHECKS PASSED, no page errors.**
  First run in this tree exposed three v47-era rotted expectations (label
  "+ My list" → "My list", "Best movies" → "Top 10 movies" shelf, episode
  rows "Play" → "Find", `makeSubtitle` default → explicit opt-in, ISO dates
  → localized) — the suite had not been re-run since v47. Bisected with
  `git stash` (identical failure without my changes) to confirm it was
  pre-existing rot, then fixed the TEST against the shipped UI.
- **`node scripts/visual-check.mjs` — 25/25 route checks + 6/6 mobile
  (390×844).** **`node scripts/a11y.mjs` — gate passed** (0 critical /
  serious on all gated routes). **`node scripts/budget.mjs` — 119.2 KB /
  128 KB** (gate raised 120 → 128 with the arithmetic in the script
  comment; v48 adds vrange.js + SW handler + 3 settings cards + player
  features ≈ 9 KB gzipped).
- **`node --check` — app.js, player.js, sw.js, vrange.js, icons.js, tv.js**
  all valid after edits. **`backend/scripts/sync-ui.mjs` re-run after every
  UI edit — zero drift** across `backend/public`,
  `clients/desktop/ui-src`, `clients/mobile/ui-dist` (vrange.js present in
  all three).
- **Workflows: all four YAML-valid** (python `yaml.safe_load`). The
  release pipeline is untouched from v47 — per-ABI-only APK export stands.
  The workflow's `sync-ui.mjs` step carries vrange.js into every bundle
  automatically (whole-directory copy).
- **Desktop/mobile Tauri crates: NOT compile-checked in this sandbox** —
  the GTK/webkit system libraries Tauri needs on Linux cannot be installed
  here (no root). This is unchanged from every prior version (CI's desktop
  + android jobs compile them). All v48 logic they consume lives in
  niva-core, which IS compile-checked; the shell changes are thin config
  plumbing (`network.json` + `NivaClient::with_network`) using the same
  command-injection patterns already compiled on CI (`offline_dir`'s
  `AppHandle` parameter, `serde` structs).
- **i18n**: all new UI strings pass explicit fallbacks to `t()` (e.g.
  `t("storage_title", "Storage")`), so missing keys can never render raw.

## v19 (2026-12-22) — connect bounces, signed APKs, pack option, keys card

- **Live-deployment probes first** (curl against the real
  `niva.javed1e37143.workers.dev`): `/auth/drive` → 302
  `/#/auth?error=sign_in_first` (route EXISTS, session missing); `POST
  /api/connect/ticket` → 401 JSON (v16+); `POST /api/connect/drive/disconnect`
  → 401 JSON (v17+); `/api/coming` → 401 JSON (v16+). Conclusion: the deployed
  Worker is current — the "home page" is the SPA shell rendered at the
  not-signed-in bounce target, not a missing route.
- `backend: npx tsc --noEmit` — clean (GitHub connect now imports
  `requireUserAutoRefresh` / `refreshedCookieHeaders` / `RotatedSession`).
- `backend: npx vitest run` — **186/186** (13 files) after the
  providers.ts/drive bounce changes.
- `node scripts/test-android-patch.mjs` — all assertions pass (patch step
  untouched by v19, re-run as regression guard).
- `node --check ui/public/app.js` — valid after the picker/auth/keys edits
  (a doubled-backslash escape regression introduced mid-edit was caught by
  byte inspection (`cat -A`) and fixed: single `\u2014`-style escapes, same
  style as the rest of the file).
- `release.yml` re-parsed with js-yaml after the signing rewrite — VALID.
  Sign step has no `if:`; keystore order = secrets → cache → fresh generate;
  backup artifact gated on `env.KS_GENERATED == '1'`; upload step copies only
  APKs already overwritten in place by `apksigner` (all signed).
- UI diff checks: renderAuth `next` whitelist is exactly
  `{"/auth/drive", "/auth/github/connect"}` (any other value clears
  `pendingConnect`); `t()` does no substitution, so `sign_in_continue` ships
  as a complete sentence in en.json (256 keys total).
- `backend/scripts/sync-ui.mjs` re-run after every edit — zero drift across
  `backend/public`, `clients/desktop/ui-src`, `clients/mobile/ui-dist`.

## v17/v18 (2026-12-22) — Android TauriActivity + pack intelligence + per-user services

- **The tauri crate diff is real, not recalled**: tauri 2.0.0, 2.12.5 and
  2.13.0 (static.crates.io), wry 0.51.2/0.53.0, and tauri-cli 2.7.0 were
  downloaded and inspected in this sandbox. Findings: `TauriActivity` ships
  as `mobile/android-codegen/TauriActivity.kt` (`package {{package}}`) since
  tauri 2.0.0 and is rendered into the app's own package by the tauri
  crate's build.rs (`WRY_ANDROID_KOTLIN_FILES_OUT_DIR` =
  `gen/android/app/src/main/java/<pkg>/generated/`); the `app.tauri` library
  has never carried it; wry's codegen'd `WryActivity` declares
  `open fun onWebViewCreate`; the tauri-cli 2.7.0 `MainActivity.kt` template
  has NO import and extends the same-package `TauriActivity()`.
- `node scripts/test-android-patch.mjs` — full patch-step simulation against
  a faithful fake of the tauri-cli 2.7.0 generated project: 12/12 assertions
  (no `import app.tauri.*` statement, bridge wired in `onWebViewCreate`,
  media3 deps injected, AGP 9 `configure<ApplicationExtension>` migration,
  manifest gets `PlayerActivity`, cold-cache keeps
  `android.proguard.failOnMissingFiles=false`); idempotent re-run clean.
- `backend: npx tsc --noEmit` — clean. `backend: npx vitest run` —
  **186/186** (13 files; +15 `pack-files.test.ts`: bencode decode, video
  extension filter, sample/proof junk, aria2c index stability, episode
  pinning).
- `node --experimental-transform-types scripts/probe-filelist.mjs` — live
  end-to-end through the REAL module chain: torlock found 2 real BCS packs;
  itorrents served both metainfos (316 ms / 269 ms); S01E01 → `file 1/13`
  437 MB, S01E05 → `file 5/13` 425 MB in the S01 pack, `file 90/152` /
  `file 94/152` in the S01–S06 pack; `want S01E11` correctly returns none
  (no such episode); extras ("Music Video.mkv") never pin to an episode.
- `acquire.yml` — pack-file selection now applied by the runner itself:
  `--select-file=$IDX` on the torrent download, S/E + HDR parsed from
  `fileName`; YAML re-validated after the edit.
- UI copies re-synced (`backend/scripts/sync-ui.mjs`) — zero drift across
  `backend/public`, `clients/desktop/ui-src`, `clients/mobile/ui-dist`.


## v14 (2026-12-22) — smart episode search + Torlock/The Black Hole Bay

- `npm run typecheck` — clean (backend + tests).
- `npm test` — 156/156 vitest (11 files; +69 v14: pattern-engine fixtures,
  title-safety, releases-vs-packs split, query splitting, torlock/bhb parsers).
- `cargo test --manifest-path core/Cargo.toml` — 24/24 incl. `cross_worker_hex`
  with the new pinned fixtures (`SearchTitlesRequest` season/episode bytes,
  `Release` season/episode/match bytes — byte-identical with the TS codec via
  `scripts/proto-cross.mjs`).
- `npm run budget` — 84.5 KB / 120 KB (episode-picker UI additions included).
- `node scripts/test-indexers.mjs "ubuntu"` — 17/18 adapters responded
  (newznab: needs-D1 skip). NEW: torlock 40 rows in 1.2 s, blackholebay 40
  rows in 1.9 s, both with magnets verified in the probe table.
- `node scripts/test-indexers.mjs "breaking bad s01e02"` — torlock 40 (season
  packs + episode rows), blackholebay 40; 17/18 responded.
- `node --experimental-transform-types scripts/probe-episode.mjs` — live
  end-to-end episode filter (the same fan-out as SearchTitles minus D1):
  - Breaking Bad S01E02: 95 merged rows in → 21 releases, ALL exact-episode
    (incl. an E01-E07 range file labeled `range`), 27 packs split out and
    labeled (S1, S1-S5); the cross-show row "…The Bad Guys Breaking In
    S01E02" was dropped by title safety; `.srt` rows dropped.
  - Hotaru no Yomeiri S01E04 (anime): 8 releases, mixing seasonal (S01E04)
    and absolute (`- 04 [1080p]`) fansub groups, both labeled correctly
    (`exact` / `absolute #4`); wrong-episode rows (10, 11, 07) all dropped.
- Android patch transformation (`android-patch.mjs` step 7) — exercised
  against a faithful fake of the tauri-cli 2.13.1 generated project
  (`scripts/simulate-tauri-gen.mjs` in the working sandbox, not the repo):
  `android {` at line 17 → `configure<com.android.build.api.dsl.ApplicationExtension> {`,
  import prepended, braces balanced 18/18, media3 deps + gradle.properties
  hygiene applied, second run idempotent (skip path). Fake gen removed
  afterwards — `tauri android init` still owns the real generation.
- `node --check` on the edited JS (app.js parses; the picker renders via the
  stub-server smoke suite unchanged).

## Automated
- `backend: npx tsc --noEmit` — clean.
- `backend: npx vitest run` — 92/92 pass (10 files; includes drive/session suites).
- `node --check` — app.js, player.js, tv.js, sw.js, icons.js, stub-server.mjs,
  search-smoke.mjs, android-patch.mjs, build-catalog-seed.mjs, sync-ui.mjs.
- `.github/workflows/*.yml` — YAML-valid (python yaml.safe_load).
- `npx wrangler deploy --dry-run` — worker bundles at 324 KiB (75.6 KiB gzip),
  catalog seed JSON included; static payload 78.2 KB vs the 120 KB budget.
- `node scripts/search-smoke.mjs` — catalog smoke: 27/27 checks, no page
  errors (home shelves → catalog details → seasons → My list → episode
  torrent picker → StartJob carries canonical title/year/magnet → search).
- `node scripts/visual-check.mjs` — 22/22 routes render (incl. vitrin shelf,
  catalog detail, Pilot episode).
- `node scripts/a11y.mjs` — deterministic flow, 0 critical/serious on all
  5 gated routes.
- `node scripts/budget.mjs` — 78.2 KB / 120 KB.

## Catalog seed integrity
- `scripts/build-catalog-seed.mjs` — every entry is IMDb-verified live
  (tt-id + title + year + kind + poster + rank + cast); 102 titles, 0
  without a poster; miniseries mapped to `series`; ambiguous queries pinned
  by explicit ids (Se7en tt0114369, Shōgun tt2788316).

## Manually eyeballed (Playwright screenshots)
- Home: continue-watching hero (local) + Vitrin shelf with real posters.
- Catalog detail tt0903747: Breaking Bad hero, chips row, plot, cast,
  Get S1E1 / Find torrents / + My list, About card.
- Release picker modal: best pick + other releases with score/seeders/reasons.

## Rust (needs a Rust toolchain — not available in this sandbox)
- `core`, `clients/desktop/src-tauri`, `clients/mobile/src-tauri` are
  compile-checked on CI (release.yml desktop job + android job). The mobile
  crate reuses the exact niva-core APIs the desktop crate already compiles
  against (`set_tokens` / `call` / `refresh_tokens` / `stream_url`).

## Still expected from the user
- Android build logs for the OLD Kotlin client are moot (client replaced).
- First `v*` tag after merging runs the new release pipeline end-to-end.
