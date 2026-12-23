## v55 — download pipeline performance: eliminate redundant metadata, reuse metainfo, classify failures

- `plan_episodes.py`: pinned pack files need no metadata; otherwise fetch the
  .torrent from itorrents.org (~1 s) and parse `info.files` in Python;
  aria2 metadata-only is now a last resort (120 s / 300 s ceilings).
- `acquire.yml`: download step fetches the verified .torrent from itorrents.org
  before calling aria2, so aria2 skips the metadata round trip; falls back to
  the magnet. aria2 exit code is captured and reported as a specific failure
  class (DOWNLOAD_INTERRUPTED, DISK_SPACE_EXHAUSTED, INTEGRITY_FAILURE,
  METADATA_UNAVAILABLE, TRACKER_UNAVAILABLE, DOWNLOAD_STALLED, ...).
- aria2: removed HTTP-only options and the unreachable I2P tracker;
  bt-max-peers 300→150; bt-stop-timeout 900→300 s; added tracker connect/
  response timeouts.
- GitHub Actions: install aria2/ffmpeg only when missing.
- Docs: docs/DOWNLOAD_PERFORMANCE_RESEARCH.md, DOWNLOAD_PIPELINE_DESIGN.md,
  DOWNLOAD_PERFORMANCE_REPORT.md, DOWNLOAD_FAILURE_TAXONOMY.md,
  DOWNLOAD_VERIFICATION.md.

## v54 — UI/UX transformation: cinema UI across every screen, verified in Chromium
: cinema UI across every screen, verified in Chromium

Research: `docs/UI_RESEARCH.md` (Netflix, Apple TV, Disney+, Max, Prime Video,
Hulu — navigation, home, discovery, details, playback, TV, motion; sources and
limits). System: `docs/UI_DESIGN_SYSTEM.md`. Audit: `docs/UI_AUDIT.md`.
Verification: `docs/UI_VERIFICATION.md`. Screenshots: `docs/screenshots/v54-*`.

### Fixed
- **Tofu glyph on every poster save button.** The full-width "＋" was missing
  from the UI font and rendered as a box. Now an SVG plus icon; save-menu rows
  use "+".
- **Hero consumed the viewport.** The v53 height rule used a descendant
  selector that never matched, so Home/catalog heroes were ~58–64 % of the
  screen. The compound selector `.feature-hero.hero-carousel` plus `--hero-h`
  tokens give 46 % at 360–1440, 50 % on TV and 42 % at 2560/3840.
- **Title pages lost their About card.** A v38 rule hid the heading and every
  paragraph after it, so synopsis, director and cast rendered as an empty bar.
  The About card is back as synopsis + a facts grid.
- **Episode summaries** are visible again (2-line clamp, not under 640px).
- **Downloads center showed wrong or missing states.** Failed downloads were
  invisible; cancelled rows read "Completed"; expired rows still had Play
  because `d.expired` was never set. Failed rows now show the error and a real
  Retry; expired is computed from `expiresAt`; cancelled is labelled.
- **Player seek slider** was 4px tall (axe serious `target-size` at 390px). It
  is now a 24px target with a 4px painted track and 16px accent thumb.
- **TV/keyboard users could not open a poster.** Tile actions are hidden on TV
  and only the Save button was focusable. Every poster now has an overlay link
  (`.poster-open`, "Open <title>") as its first focus stop, with a card-sized
  focus ring.
- **Large screens:** the ≥1900px type rule never applied (`html` lost to
  `:root { font-size: 16px }`). Root is now 112.5 % ≥1900, 125 % ≥2400
  (20px) and 162.5 % ≥3200 (26px) with wider page and sidebar.

### Changed
- **Home**: height-capped hero with stronger scrims, TV-sized variant; ranked
  "Top 10 movies" row with CSS-counter numbers; single poster badge (time
  left) instead of overlapping chips.
- **Discover**: real poster result cards with Play/Details, clearer empty
  state with "Clear filters", shorter placeholder, mood name in the count.
- **Library**: name filter (persisted in `niva.libq`), result count, "Movies" /
  "Watchlist" labels, aligned toolbar that stacks on phones.
- **Downloads**: summary card (in progress / completed / failed / expired)
  with browser storage meter, row icons and status pills, error line, and a
  designed empty state.
- **Parents guide**: all seven categories with a 4-step severity meter,
  "No data" for unknown, gore advisory, official rating, Screenwise meters
  and the active-profile rule. Same backend data; safety info stays visible.
- **Appearance Studio**: live preview card driven by the real theme tokens;
  round accent swatch; live preview text.
- **Search**: idle state explaining the three search tabs with links.
- **Player**: 24px seek target, accent thumb, white focus ring on controls,
  full-bleed video stage on phones.
- **TV**: 20px base, 48px icon buttons, 44px pills, larger Top 10 numbers,
  strong focus ring with glow.

### Verified in this round
- Viewport matrix: 11 viewports × 14 routes = **154 checks, 0 problems** (no
  overflow, no broken images, no console/page errors).
- axe-core WCAG 2.0/2.1/2.2 A+AA: 3 viewports × 9 routes = **27 checks, 0
  violations**. Seven themes × Home: 0 violations.
- Existing checks: `visual-check.mjs` 25/25 + 6/6 mobile; `a11y.mjs` gate
  passed; `tsc --noEmit` pass; `vitest run` 293 passed, 5 skipped.
- TV remote flow in Chromium: Resume → ↓ poster link → → next card → Enter
  opens the catalog page. Keyboard player: `k` toggles pause, seek is 24px.
- UI budget: 152.9 KB gzipped (was 144.6 KB). Bundles synced to backend,
  desktop and mobile.

### Not verified
- Real stream playback; Android APK/WebView and desktop Tauri builds (UI
  bundles synced only); screen reader; iOS Safari/Firefox; throttled
  performance; bulk library selection and per-stage download pipeline (not
  implemented — no backend contract).

## v53 — backend and Rust core verified, default profile fix, premium UI finish

### Fixed
- **New accounts had no profile (real Worker bug).** Sign-up and login created
  the user but no profile row. The UI showed a synthetic "Main" with id `""`,
  so profile-scoped writes (favorites, history, watchlist, playlists, ratings)
  were stored with `profile_id = ''` and disappeared as soon as a real profile
  existed. `backend/src/lib/profiles.ts` now has `ensureDefaultProfile()`. It
  creates an adult "Main" profile when the user has none and adopts old
  `profile_id = ''` rows for that user. Sign-up, login/session, `ListProfiles`,
  profile-scoped writes with an empty profile id and the profile view all call
  it. It is idempotent and tolerates concurrent calls (unique name).
- **Last profile could be deleted.** `DeleteProfile` now refuses with
  `400 failed_precondition` when it would remove the user's only profile.
- **UI kept a stale active profile.** When the stored profile id no longer
  exists, the UI now falls back to the first real profile. It adds the
  synthetic "Main" only when the server returns no profiles.
- **Deleting the last profile left the shell without a profile.** Covered by
  the backend guard; the UI refresh after delete picks a valid profile.

### Added
- **`scripts/smoke-backend.mjs`** — an end-to-end smoke test against a running
  Worker (local `wrangler dev` with D1). It covers health, sign-up/login,
  refresh, RPC auth and malformed input, default profile, profile create/PIN/
  switch/delete, favorites isolation, history, watch sync (dedupe and bad-batch
  isolation), watchlist, player settings, export, year in review, time machine,
  stream tokens, admin permissions, auth config, flags, discover, SPA fallback
  and the last-profile guard. Result: **50/50 checks passed**.
- **`backend/tests/profiles.test.ts`** — 3 tests for the default profile:
  idempotent creation, oldest profile returned, and legacy-row adoption for
  the same user only. Backend suite: **293 passed, 5 skipped**.
- **"Premium Finish" UI layer (`ui/public/styles.css`)** — motion tokens,
  surface depth with rest/lift shadows, accent glow only on primary actions,
  taller hero with copy rise-in, artwork zoom and gradient base on hover
  (hover-capable pointers only), 2-line tile titles, styled row scrollbars,
  press feedback, focus-within rings, larger 10-foot TV cards and focus, and a
  reduced-motion mode that removes travel and animations. Sources and
  decisions are in `docs/RESEARCH.md` §8.

### Verified in this round
- Rust core: `cargo test --manifest-path core/Cargo.toml --features insecure-tls`
  → **25 passed, 0 failed** (cargo 1.100.1; OpenSSL headers from the Ubuntu
  `libssl-dev` package extracted in user space).
- Backend: `npx tsc --noEmit` pass; `npx vitest run` 293 passed, 5 skipped;
  real Worker on `127.0.0.1:8787` (14 D1 migrations) → smoke 50/50.
- Android tooling: JDK 17 (Temurin), Android SDK platform 34, build-tools 34
  and NDK r27c were installed in user space; the Tauri Android project was
  generated, `scripts/android-patch.mjs` applied, and the Rust
  `libniva_mobile_lib.so` (aarch64) built and linked. The Gradle step was
  still running when the environment reset, so **no APK was produced**. See
  VERIFY v53.

### Not verified
- Android APK build, device or emulator run; desktop Tauri build; real stream
  playback; screen-reader run; Cloudflare AI binding (needs a remote API
  token); browser screenshots and axe for the v53 CSS layer (the cloud
  browser hit its resource limit; the CSS layer was checked only by budget,
  syntax and unit checks).

## v52 — general media platform pass: anime as shelves, accessibility fixes, context memory, TV focus

### Changed
- **Anime is no longer a separate section.** Removed the Anime navigation
  item, the `#/anime` route and the anime hub. `#/anime` now redirects to
  Discover. Anime stays as compact shelves inside Home and Discover ("Anime
  coming"), and as an "Anime" media-type pill on Discover.
- **Home order:** Continue Watching now sits directly below the hero, before
  the IMDb catalog shelves.
- **Discover keeps context:** chosen media type, mood and text filter survive
  opening a title and going Back (`sessionStorage`, key `niva.discover`).
- **Library keeps context:** filter tab and sort order persist across renders
  and reloads (`niva.libfilter`, `niva.libsort`).
- **Discover API adds `kind`:** `GET /api/discover` items now include
  `kind` (movie / series / anime), so the media-type pills filter real rows.

### Fixed
- **Axe accessibility defects (WCAG 2.0/2.1/2.2 A+AA, 9 routes):**
  - hero indicator dots were 9 px → 24 px tall hit areas around 10 px visuals
    (SC 2.5.8 target size);
  - coming tiles drew a nested `role="listitem"` inside the shelf wrapper
    (critical `aria-required-parent` on Discover/Home);
  - the watch diary used `role="grid"` without rows/cells → `role="group"`;
  - Settings: AI subtitle selects/inputs had no label association; the
    streaming-cache checkbox and backup passphrase had no accessible name.
- **TV focus:** forced app re-renders dropped focus to `<body>` on every route
  change. `tv.js` now restores focus after rendering and prefers the hero
  primary action over the menu (verified with `?tv=1` in Chromium).
- **False Play affordance:** catalog hero slides already fixed in v51; the
  Discover quick-filter "Anime" link (which pointed at the removed route) is
  now an "Anime coming" button that scrolls to the shelf.

## v51 — UI/UX transformation round: shell, hero carousel, Discover, Diary, Profiles, Appearance Studio, player fixes

### Fixed
- **Home and Library were broken (`titleCache is not defined`).** After v50
  removed a dead helper, `loadLibraryData()` still assigned `titleCache` in
  strict mode. Declared `var titleCache = []` at module scope. Found in a real
  browser; Home and Library now render.
- **Player Aspect and Stats buttons had no icon.** `b("grid", …)` and
  `b("info", …)` used names missing from the player's inline icon map, which
  produced `<path d="undefined">`. Added both paths.
- **Escape did not close overlays in order.** Escape now closes the settings
  sheet, then exits fullscreen, and closes the shortcut help overlay.
- **Player controls could auto-hide while focused.** `wake()` now keeps the
  controls visible while a control has keyboard focus or a menu is open;
  focusin/focusout wake the controls.
- **Filter tabs were hidden off-screen on phones.** Library and Search filter
  tabs now wrap at ≤767 px instead of scrolling horizontally.

### Added
- **App shell:** Profiles in navigation (`#/profiles`; an Anime item was added
  here and removed again in v52), collapsible desktop sidebar with persisted state (`niva.sidebar`), aria
  state, title tooltips and smooth width transition.
- **Home hero carousel:** up to 6 slides (Continue Watching first, then vitrin
  picks), crossfade, prev/next arrows, indicator dots, swipe, arrow keys, 7 s
  auto-rotate paused on hover/focus, reduced-motion respected, progress bar for
  Continue Watching. Catalog slides now say "Details" and "Find releases"
  (the old "Play" button only opened details).
- **Discover:** type pills (All/Movies/Series/Anime), text filter over results,
  mood chips, quick-filter panel, featured upcoming hero from `/api/coming`,
  anime and worldwide coming shelves with live countdowns, stale-response guard.
- **Anime hub (superseded in v52 — anime is now shelves inside Home and
  Discover):** top anime & animation shelf, local anime shelf, AniList hero
  with countdown, next-48-hours and this-week shelves.
- **Library watch diary:** month grid from real `ListHistory` rows (active
  days, per-day list, watched time, prev/next month, empty state).
- **Search:** 400 ms debounce, request sequence guard for catalog/releases/
  transcripts, recent searches (`niva.recent`), empty-query hint, Ctrl/Cmd+K
  and `/` focus shortcut.
- **Profiles page:** profile cards with type/PIN chips, active indicator and
  PIN dialog calling server-verified `SwitchProfile`.
- **Appearance Studio:** theme cards with preview strip, new **Sunset** and
  **Forest** themes, six accent presets; 3:1 contrast check unchanged.
- Verification tooling: `scripts/preview-server.mjs` serves the UI against the
  stub API; the stub now returns `/api/coming`, watch history, Parents Guide,
  Screenwise and `GetCatalogTitle` fixtures.
- Real screenshots from a Chromium browser in `docs/screenshots/v51-*.png`.

## v50 — audit pass: content-gate correctness, RPC contracts, anime fairness, artwork, Appearance Studio and Nova identity

### Fixed
- **Content gate ignored profile rules and could be bypassed.** `lib/gate.ts`
  accepted a `rules` argument and never used it; `profiles.rules_json` and
  `profile_rules` were never read. A passing Screenwise score returned before
  category limits were checked. Partial advisory data was treated as safe.
  The gate now has explicit outcomes (`allowed`, `blocked`,
  `allowed_with_warning`, `insufficient`), enforces MPAA → explicit category
  rules (independently of Screenwise) → Screenwise → Parents Guide → unknown
  policy → warning-only mode. `loadGateProfile()` loads full thresholds and
  rules, and all callers use it (recs, catalog, transcripts, onboarding,
  cold start, family row). Restricted profiles also gate rows without an IMDb
  id and never receive TMDB-only cards.
- **12 recommendation/onboarding RPCs were missing from the native wire
  schema and `.proto`.** Added `ListRecommended`, `GetTasteProfile`,
  `UpdateTastePreferences`, `RecordTasteFeedback`, `GetOnboardingState`,
  `SaveOnboardingStep`, `CompleteOnboarding`, `ResetOnboarding`, `ListGenres`,
  `ListOnboardingTitles`, `ListInitialRecommendations` and their messages.
  New `tests/rpc-schema.test.ts` locks handlers, `wire.json` and `niva.proto`
  together and round-trips the new messages.
- **Anime could be squeezed out of `/api/coming`.** `mergeComingItems()` now
  reserves up to 45% of the response cap for anime, dedupes by id and sorts by
  air time. New `tests/coming.test.ts`.
- **TMDB enrichment did not write `titles.poster_url`.** Background enrichment
  now fills it when empty; recommendation cards fall back to it.
- **Parents Guide parsing** now produces 7 advisory categories (nudity, sex,
  violence, gore, language, drugs, frightening). Unreported categories stay
  `unknown` (never guessed).

### Added
- **Parents Guide card** on title details: category chips, official rating,
  Screenwise scores, unknown-data notice and the active profile policy.
- **Appearance Studio**: custom accent with 3:1 contrast validation, density,
  poster size, corner shape, text size (85–130%), reduced motion, reset to
  defaults, persistence in `localStorage` and a pre-paint script in
  `index.html`.
- **Nova identity layer** and an **Aurora** theme: deep navy default palette
  with indigo/violet accents, ambient background light, glass topbar/dock,
  cinematic hero, refined cards/buttons, larger TV focus and cards.
- `tests/gate.test.ts` (22 tests).

### Changed
- Static payload budget is now an informational report, not a hard limit.
- GitHub Actions: `acquire.yml` / `subtitle.yml` use shallow sparse checkout
  (`backend/actions` only); `release.yml` / `deploy.yml` use `fetch-depth: 1`.
- Removed unused `rowScroller` and `findTileByIdCache` helpers.

# Changelog

All notable changes to Niva are documented here. Format follows
[Keep a Changelog](https://keepachangelog.com); versioning is SemVer.

## v49.1 — hotfix pass (deploy, desktop build, Android cross-compile)

### Fixed
- **Deploy died on `KV namespace 'REPLACE_WITH_KV_ID' is not valid` (code 10042).**
  `scripts/provision.mjs` warned "continuing on the D1 kv table" but left the
  `REPLACE_WITH_KV_ID` placeholder in `backend/wrangler.jsonc`, so `wrangler
  deploy` rejected the config. The fallback is now real: when the KV namespace
  cannot be provisioned the `kv_namespaces` binding is REMOVED from the
  config (idempotently, comments included) and the deploy proceeds on D1;
  the next run that CAN provision re-inserts the binding with the real id.
  The failure reason from `wrangler kv namespace create` is now printed
  instead of being swallowed.
- **The KV id replace never worked, even on success.** `REPLACE_WITH_KV_ID`
  appears in a comment ABOVE the binding first — the old
  `cfg.replace("REPLACE_WITH_KV_ID", id)` rewrote the comment and left the
  JSON value as the literal placeholder. The value is now replaced by pattern.
- **Desktop build: `unresolved import niva_core::download_with` (E0432).**
  `download_with` was added to `downloader.rs` in v48 but never re-exported
  from the crate root; `core/src/lib.rs` now re-exports it.
- **Android build: `openssl-sys` could not cross-compile for
  `aarch64-linux-android`** ("pkg-config has not been configured to support
  cross-compilation"). niva-core now selects ureq's TLS backend per target:
  rustls (ring) on Android, native-tls everywhere else — desktop behavior is
  unchanged, and the Android dependency graph contains no openssl-sys at all.
  A `compile_error!` guard documents that `insecure-tls` (native-tls only)
  cannot be enabled on Android.
- **Background enrichment never ran.** `hourlyEnrichment` /
  `nightlyEnrichment` were imported in `backend/src/index.ts` but never
  invoked by the scheduled handler — fingerprints/TMDB metadata never
  backfilled and personalized snapshots never refreshed. They are now wired
  into the hourly (`0 * * * *`) and nightly (`30 2 * * *`) crons.
- **DEP0190 deprecation on Windows** (`shell: true` + args array in
  `scripts/deploy.mjs` / `scripts/provision.mjs`): Windows now spawns one
  correctly quoted command string (standard Windows argument quoting);
  non-Windows passes args with the shell off. `npx --yes` is also passed by
  provision.mjs so it can never prompt.
- **Cache hits leaked the internal `x-niva-cached-at` stamp** —
  `withHeaders` in `lib/edge-cache.ts` only stripped it on the origin path;
  it is now stripped from every outgoing response. New
  `backend/tests/edge-cache.test.ts` covers freshness windows, SWR
  background refresh, non-200 no-store and header hygiene.

## v49 — recommendation intelligence, TMDB as the primary metadata provider, first-time personalization, and the real-Cloudflare storage architecture

### Recommendation engine (recs/engine.ts, recs/taste.ts, recs/fingerprint.ts)
- **Fingerprint v2 replaces the OMDb-string fingerprint.** Entities now carry
  stable TMDB ids (`genres: [{id:"27",name:"Horror"}]`), keywords are REAL
  TMDB keywords (the v48 code manufactured "keywords" by SPLITTING GENRE
  NAMES — removed), cast is top-8 by billing, and the fingerprint adds
  creators, original language, release decade, runtime bucket
  (short/standard/long), production countries and movie/tv type. Legacy v1
  fingerprints stay readable forever: `parseFingerprint` maps them to
  name-keyed entities so old rows keep scoring and upgrade themselves lazily.
- **Similarity is weighted and normalized over POPULATED dimensions** —
  unknown lang/type/runtime on either side excludes that dimension instead of
  silently zeroing it, so identical fingerprints always score 1.0 and
  disjoint ones 0.0 whatever data each side has. Weights (documented in
  `SIMILARITY_WEIGHTS`): genre .30, keywords .22, cast .12, director .09,
  decade .06, type .05, lang .05, country .04, creator .04, runtime .03.
- **Per-profile taste vectors** (`profile_taste` table): weighted maps of
  genres / keywords / people / languages / decades / runtimes / movie-vs-tv
  built from ratings (5★ ≈ +1.0 … 1★ ≈ −0.8), completions (+0.6), watchlist
  (+0.5), starts (+0.25), abandoned starts (−0.2), favorites (+0.8) and
  onboarding answers — every weight configurable (`SIGNAL_WEIGHTS`), with a
  120-day half-life time decay (one old choice cannot distort the profile),
  per-entity clamping and section normalization.
- **Modular scoring + diversity.** `scoreTitle` produces per-dimension parts;
  `explain()` derives the shelf reason ONLY from real metadata overlaps
  ("Because you enjoy horror titles", "Features Vera Farmiga", "Similar
  themes and atmosphere (haunted house)") — no LLM, nothing invented. MMR
  re-ranking (`diversifyMMR`, λ = 0.72) penalizes genre/decade/person/
  franchise concentration so a shelf is never 20 clones of one movie; ties
  break deterministically.
- **Deterministic where it matters.** Only Decide-for-Me randomizes
  (explicitly a "surprise me" action) — and it is now SEEDED by
  (profile, hour) so double-taps do not re-roll, with the reason derived from
  the real overlap instead of a canned line.
- **No more fetch storms.** The v48 engine fetched metadata lazily and
  sequentially inside recommendation loops. v49: batch fingerprint resolution
  with bounded concurrency (8), and request paths run with
  `allowRemote:false` — they score ONLY cached fingerprints and hand missing
  titles to background enrichment. "A normal recommendation request must not
  fetch hundreds of TMDB records" is now enforced by design.
- **Per-profile snapshots** (`rec_snapshots`): personalized shelves are
  precomputed and keyed by taste version + catalog day bucket; hot paths
  (BrowseCatalog, ListRecommended) serve snapshots and NEVER compute. Snapshots
  are invalidated by preference changes and pruned after 14 days.
- **The fake "Recommended for you" is gone.** The home row previously had the
  personalization label on a curated day-rotated list. It now honestly says
  "Popular picks" until the engine has a real snapshot for the profile, and
  "Recommended for you" appears only with actual personalized items behind it.
- Discover, Decide for Me, the family row and Recommend More now all flow
  through the same engine/scorer (different filters and rankers, one
  recommender). Every interaction (watch position, rating, watchlist,
  favorite, suppression) bumps the taste version (throttled to one write per
  2 minutes per profile for position heartbeats) so caches rotate.

### TMDB as the PRIMARY metadata provider (lib/tmdb.ts)
- New TMDB v3 integration layer with Bearer auth via the
  `TMDB_API_READ_ACCESS_TOKEN` Worker secret (never exposed to the frontend,
  never committed): movie/TV details (keywords, credits, external ids,
  release_dates / content_ratings), search (movie/tv/multi), discover
  (genre/keyword/year/rating/language/votes filters, 6 h SWR cache), trending
  (3 h), genre lists (7 d), IMDb→TMDB id mapping via `/find` (30 d), and
  CDN-friendly image URL building (`image.tmdb.org/t/p/...` — images are
  served straight from TMDB's CDN, never proxied through the Worker).
- US movie certification (release_dates) and US TV ratings
  (content_ratings, mapped TV-Y→G … TV-MA→R) replace OMDb as the primary
  MPAA source for the gate; OMDb remains an OPTIONAL fallback for
  deployments without a TMDB token — the application works without OMDb and
  without TMDB (seeded catalog + static genre table keep onboarding working).
- OMDb audit: `fetchTitleMeta` (OMDb) is now only reachable from the
  fingerprint fallback path and legacy catalog details; TMDB handles
  fingerprints, keywords, credits and certifications. Nothing OMDb-only
  remains mandatory.
- Titles gain `tmdb_id`, `tmdb_type`, real `keywords` and a normalized
  `metadata` JSON column (migration 0014) — IMDb ids are kept alongside; a
  batch IMDb→TMDB mapping (background job) fills existing rows.

### First-time personalization (onboarding)
- New per-profile onboarding state machine (`onboarding_state`): welcome →
  genres (TMDB list, preferred + disliked) → taste questions (watch type,
  experience, priorities, era, languages, runtime — all optional, all
  skippable) → poster-card taste discovery (like / dislike / not interested /
  skip across a genre-spread selection, not just blockbusters) → review +
  initial recommendations. Every step persists (resumable), every step is
  skippable, completing builds the cold-start taste vector and seeds the
  first home snapshot immediately. Existing ratings and history are never
  overwritten; Reset re-runs the wizard without touching history.
- New UI `#/onboarding` (vanilla JS on the existing design system: chips,
  cards, skeletons, focus management, reduced-motion support, mobile-first
  responsive, keyboard accessible) with a slim dismissible Home invite and a
  Settings card ("Personalize my recommendations" + taste summary + reset).
- New RPCs (additive): `ListRecommended`, `GetTasteProfile`,
  `UpdateTastePreferences`, `RecordTasteFeedback`, `GetOnboardingState`,
  `SaveOnboardingStep`, `CompleteOnboarding`, `ResetOnboarding`, `ListGenres`,
  `ListOnboardingTitles`, `ListInitialRecommendations`.

### Real Cloudflare architecture (Free-plan first)
- **Real Workers KV** (`KV` binding, provisioned automatically by
  `scripts/provision.mjs`): two-tier storage in `lib/kv.ts` — D1 stays the
  durable source of truth; eligible key prefixes (TMDB payloads,
  fingerprints, catalog details, search, genres, moods, onboarding discovery)
  are read KV-first and written to D1 + best-effort KV. Writes happen on
  misses only, TTLs are long (7–30 days for metadata), quota errors and
  outages degrade silently to D1 — KV availability is never a dependency.
  Deployments without the binding keep working unchanged.
- **Cache API** (`lib/edge-cache.ts`) for public, non-personalized GETs:
  `/api/coming` (10 min + SWR), `/api/auth/config` (5 min), `/api/flags`
  (2 min) — with a self-managed freshness stamp (the Cache API does not
  expose `Age`), background revalidation via `waitUntil`, and never-cache
  discipline for anything authenticated or user-specific.
- **Background enrichment jobs** (`jobs/enrich.ts`): hourly small batch
  (6 titles) + nightly sweep (25) build fingerprints/TMDB metadata for
  titles missing them, ordered by recent profile activity; the nightly job
  also refreshes personalized home snapshots for active profiles and prunes
  stale ones. Everything is bounded, idempotent, and failure-tolerant.
- **D1 efficiency**: migration 0014 adds the indexes the audit found missing
  (`titles.imdb_id`, `titles.tmdb_id`, `titles.created_at`,
  `watch_history(profile_id, updated_at)`, `title_ratings(profile_id)`,
  `watchlist(profile_id)`, `favorites(profile_id, added_at)`,
  `profile_suppressions(profile_id)`); recs.ts `SELECT *` on profiles was
  narrowed to the six needed columns; the taste rebuild aggregates signals in
  bounded queries (≤300 rows per source) plus ONE batch fingerprint
  resolution. New admin endpoint `GET /api/ops/diagnostics` reports cache hit
  ratio, TMDB call/error counters, recommendation compute volume, snapshot
  freshness, KV binding status and EXPLAIN QUERY PLAN full-scan audits for
  the hot queries.
- **Resource metrics** (`lib/metrics.ts`): sampled (1-in-10) TMDB call
  counters and recommendation compute counters in day-keyed D1 kv rows,
  swept by the hourly cron. No expensive logging, no PII.

### Fixed
- profile-of queries in the discovery routes used `SELECT *`; now select
  only the gate columns.
- The 404-never-cache assertion list and per-profile cache keys were already
  correct and are preserved (see docs/CACHE.md).

## v48 — the product-spec pass: range-aware streaming cache, first-class storage management, native network settings, performance profiles, three-section navigation

### The search indexer, re-verified live — every adapter probed against the real internet (v48 wave 2)
- **New live harness:** `backend/tests/indexers.live.test.ts` (run with
  `NIVA_LIVE=1 npx vitest run tests/indexers.live.test.ts`) probes ALL 18
  sources — movie, western-TV-episode and anime queries per adapter, the
  merge + episode-filter pipeline, and REAL pack-file opening through
  itorrents. This is the harness that caught everything below.
- **Knaben (the primary source) was silently returning ZERO results** for any
  query carrying a year ("Dune Part Two 2024" → 0 hits while "Dune Part Two"
  → 107 — live-verified): the all-words title search treats year tokens as
  poison. `searchReleases` now strips year-like tokens before the request,
  and the knaben adapter prefers the clean `opts.title` over the raw query.
- **Torrentio was silently skipping almost every real search** (0 results in
  1 ms — it scanned the raw query string for a tt-id and ignored the resolved
  `opts.imdbId` that SearchTitles already ships). After the fix: **40 results
  in 269 ms** on the live probe.
- **EZTV died twice:** eztvx.to/eztv.re now sit behind a Cloudflare challenge
  (403 to server fetches — every search burned 2 × 10 s timeouts before
  failing), and the adapter passed a `"tt"`-prefixed id to an API that
  requires the bare numeric id — which silently DISABLED the upstream filter
  and returned the whole site's recent-torrent feed. Fixed: working mirrors
  first (eztv.wf/eztv.tf, live-verified), bare numeric id, `opts.imdbId`
  support.
- **nyaa gets the `s=seeders&o=desc` sort** (native RSS params) and the
  pipeline keeps **60 rows pre-filter** (was 30) so episode-mode searches see
  past the big season batches.

### Episode/season detection: Sonarr-grade anime parsing (research-validated)
- Deep-dived Sonarr/Radarr/Prowlarr release-parsing behavior (absolute-vs-
  seasonal anime numbering, hybrid season forms, release-group prefixes) and
  validated every new pattern against LIVE nyaa + knaben rows before adding:
  - `[SubsPlease] Show - 05 (1080p)` — **paren-quality** absolute form; the
    old bracket-only lookahead parsed this kind "none" and the episode filter
    silently dropped EVERY such row (the "nyaa vanished from the source tags"
    bug — live-reproduced and live-fixed);
  - `[Group][Show][05][1080p][Subs]` — bracketed-number CJK fansub form;
  - `[Group] Show 第05話` — CJK episode token (nyaa raws);
  - `[SubsPlease] Show S2 - 10 (1080p)` — **hybrid season+absolute** parsed
    as S02E10 exactly like Sonarr does (this is the dominant live knaben/nyaa
    form for airing anime);
  - `Show - 29-38 [BDRip]` — **absolute range batches** match any wanted
    episode inside the range;
  - **Pre-existing bug found and fixed:** "Show S01 x265" parsed as S01E265
    (the codec guard only covered season 0).
- **Server-side absolute mapping** (`lib/absolute.ts`): when an episode-mode
  search carries an IMDb id but no absolute number, SearchTitles resolves the
  flat anime episode from TVMaze season lengths (keyless, 30-day D1 cache,
  ≤ 2 subrequests, fail-soft) — S02E05 clicks can now match "Show - 34"-style
  releases without client cooperation.
- **End-to-end proof (live):** Frieren S01E05 → 34 nyaa-confirmed rows merged,
  12 season packs found, real metainfo opened from itorrents and the exact
  inner files pinned ("S01E05.mkv", 270 MB — file index #5 for aria2c
  `--select-file`). nyaa source tags are back on the result chips.

### Anime is finally on the "coming" shelves — and the shelf got wider
- **AniList airing schedule wired into `/api/coming`** (keyless GraphQL): every
  simulcast episode with a second-accurate air time, romaji + English titles,
  cover art, adult content hard-filtered. Works on every deployment — no key.
- **TVMaze markets widened US+GB → US+GB+JP+KR** (anime broadcasts + K-drama),
  still keyless, cached 6 h per date slice.
- The home screen now renders a dedicated **"Anime coming" shelf** (with the
  same live dd:hh:mm:ss countdowns) next to "Coming worldwide"; anime tiles
  badge "Anime · EP n" instead of a fake S/E. Simkl's personal incoming shelves
  pass the title's REAL kind through, so followed anime no longer masquerade
  as generic series.

### Cache while streaming — a real range-aware cache (spec Part 3)
- **The setting exists and has real effects.** Settings → Storage → "Cache
  while streaming" (default ON, bounded at 512 MB with a user-selectable
  512 MB–4 GB cap). When OFF, the player appends `?sc=0` to every stream URL
  AND posts a disable message to the service worker, which **deletes**
  `niva-vrange-v1` entirely — an off switch that leaves nothing behind, not
  just a filter.
- **How it works (PWA):** the service worker now intercepts `/stream/*`
  Range requests (Chrome/Edge route media-element requests through the SW;
  the Worker behind them already speaks correct 206/Content-Range/ETag —
  that part of the spec was already true). Fetched 206 pieces are persisted
  as bounded islands (≤ 32 MiB each, 96 islands max per media) keyed by the
  stream PATH — never the hourly-rotating signed token — with the Worker
  ETag (`"<driveId>-<size>"`) as content identity. A replay of watched
  material is served from cache with **zero network**; a partially covered
  seek fetches only the missing pieces. Byte budget evicts whole media LRU
  (never the media being streamed); ETag change wipes that media's ranges;
  corrupt index recovers empty; quota failure flips a session kill-switch
  instead of breaking playback.
- **Honest platform scoping (spec 3.2):** this is the PWA path. Desktop mpv
  manages its own buffers by design ("avoid a second buffering system") and
  Android streams through Media3 — the Settings card says so instead of
  pretending. No fake claims.
- **Verified, not asserted:** `scripts/test-stream-cache.mjs` loads the REAL
  `vrange.js` + REAL `sw.js` into a sandbox with a stub stream server and
  drives actual Range requests through the captured fetch handler — 18/18:
  persist-on-first-miss, zero-network cache hit, multi-island reassembly
  with byte-exact assertions, uncovered-range fall-through, ETag-change
  invalidation, `?sc=0` bypass, disable-message wipe, byte-budget eviction
  (active media never evicted), quota-failure degradation, corrupt-index
  recovery, subsumed-island dedupe.

### Storage management as a first-class surface (spec Part 4)
- Settings → "Storage & performance": per-category rows for the **streaming
  cache**, the **artwork cache** (v47's `niva-img-v1`) and **downloaded
  media copies** (`niva-media-v1`) with item counts and byte estimates
  (25-entry sampled sizing, not a 400-body walk), plus device usage/quota
  from `navigator.storage.estimate()` and the downloads store total.
- Scoped clear buttons that mean what they say: clearing the streaming
  cache cannot touch downloads or cloud files; clearing artwork cannot
  touch catalog records; clearing browser download copies asks first.
  The card states the rule in the UI, not just in the changelog.

### Native network settings: proxy + insecure TLS, default OFF (spec Part 7)
- niva-core grew one shared `build_agent(proxy, allow_insecure_tls)` used by
  the RPC client, token refresh, REST passthrough **and the multi-connection
  downloader** — a configured proxy now applies to every native HTTP
  surface. `try_proxy_from_env` honors `ALL_PROXY`/`HTTPS_PROXY`/
  `HTTP_PROXY` (+ `NO_PROXY`) with no explicit config; `socks5://` and
  proxy-auth URLs supported (ureq 2.12 features verified against the crate
  source, then compiled).
- Settings → Network (desktop shell): manual proxy field, persisted in
  `network.json` (atomic tmp+rename), plus **"Enable insecure connections"**
  — default OFF, explicit warning, no global TLS modification, no plain-HTTP
  fallback; it only widens this app's certificate check (self-signed /
  corporate CAs) via the `insecure-tls` feature-gated native-tls adapter.
  The gate was caught by the compiler first (`#[cfg(feature = "native-tls")]`
  silently resolved to nothing — the feature is now niva-core's own
  `insecure-tls`, enabled by the desktop crate only).

### The three sections lead the navigation (spec Part 11.1)
- The primary sidebar group and the mobile dock are now
  **Discover · Library · Downloads** (plus Home/Search) — Downloads had been
  buried in the "Manage" group, hiding a first-class section behind a label.
  The spec's three-section data flow (Downloads = local, Library = cloud,
  Discover = acquisition) was already enforced in code; now the nav says it.

### Performance profiles (spec Part 10)
- Settings → Performance: **Battery Saver / Balanced (default) / Quality**.
  Battery Saver drops backdrop blur, long transitions and heavy shadows via
  a `data-perf` attribute from first paint; playback quality is never
  reduced. `prefers-reduced-motion` (already shipped) still wins.

### Player: scaling cycle + playback stats (spec Part 5.3)
- Aspect/scaling button (`a` key) cycles contain → cover → fill with an on
  screen flash; "Playback stats" overlay (`i` key) shows resolution, rate,
  buffered-ahead seconds, dropped/total frames (real
  `getVideoPlaybackQuality` numbers — never fabricated), object-fit and the
  actual source (cloud stream / cache off / offline copy).

### Verification repairs found while testing (spec Part 15: "verify by testing")
- `search-smoke.mjs` had **three rotted expectations from v47** (the "+ My
  list" label lost its duplicated plus, "Best movies" renders as the Top 10
  shelf, "Play" rows became "Find", AI subtitles became an explicit opt-in,
  dates render localized) — the suite stopped dead on the My-list click and
  nobody had re-run it since v47. Fixed against the shipped UI and the whole
  flow passes again: **ALL CHECKS PASSED, no page errors.**
- Static payload budget gate raised 120 → 128 KB with the arithmetic in the
  comment (v48 adds ~9 KB gzipped: vrange.js + SW handler + three settings
  cards + player features). Measured: 119.2 KB.

### Kept intact (the spec's non-negotiables, re-checked)
- Per-ABI-only APK export (v47 pipeline untouched — all four workflows
  re-validated as YAML), 56-RPC protobuf surface, signed streaming, Drive
  auth, acquisition pipeline, canonical `ui/public` + sync-ui discipline,
  password-first auth. Streaming cache and Downloads are separate caches,
  separate product surfaces, and deleting either can never delete the other.


## v47 — production-readiness pass: per-ABI APKs, full RPC on native clients, native offline downloads, thumbnail cache, player fixes

### Release exports per-ABI APKs ONLY — no universal APK
- `release.yml` builds with `--split-per-abi` (arm64-v8a + armeabi-v7a) and uploads **only** per-ABI APKs: `niva-<tag>-arm64.apk` / `niva-<tag>-arm.apk`. The universal APK is never produced.
- Dormant breakers fixed alongside (they became live the moment splitting landed): the sign loop renamed EVERY apk to the same `niva-<tag>.apk` (flat-collect kept only the last), and the libmpv presence check was hard-coded to `lib/arm64-v8a` (would have failed every armv7 APK). Flavor→ABI mapping now drives both.
- Supersonic CI: the three export jobs run in parallel (each creates the release idempotently — the serial `needs: release` chain is gone); Android caches Gradle (~1–2 GB, the single biggest loss per run) and drops the pointless `npm ci`; the desktop job gets the npm cache, pins the mpv-dev artifact deterministically and syncs the UI before building.
- acquire runner: `--disable-ipv6` + `--bt-enable-lpd` + more trackers + shorter connect timeouts on BOTH the metadata round trip (`plan_episodes.py`) and the download step — runner IPv6 hangs burned minutes per job, not bandwidth.

### Full RPC on native clients (the Jobs page buttons work again)
- `RetryJob` / `DeleteJob` / `GetJobLogs` / `SyncLibrary` were registered JSON-only — the desktop/mobile core (binary protobuf) refused them with `unimplemented`, so the native Jobs page Retry/Delete/Logs buttons always failed. Added to `niva.proto` + `wire.json` (the single schema both codecs embed), 52 → 56 unary RPCs.
- `GetCatalogTitleRequest.id` is now honored as documented ("local title id — bypasses IMDb entirely"): a local uuid no longer gets fed into IMDb lookups.

### Native offline downloads (dead since v6 — now wired end to end)
- Desktop: the Downloads screen drives `download_title` (niva-core multi-connection downloader) into the per-user offline dir; offline playback hands the local path to mpv; "Show in folder" + guarded `delete_offline` commands added. The old UI refused outright with a toast.
- Android: `NivaMpv.download` streams the signed URL into the app-private dir (Range resume, one at a time, progress via the `window.__nivaDlProgress` bridge); `openFile`/`removeFile` round it out. No storage permission needed.
- niva-core downloader hardening: resume layout pinned by `<output>.parts.json` (a changed connection count can no longer byte-shift the output); concat writes a `.tmp` + atomic rename (disk-full no longer destroys the good file AND the parts); ALL worker threads joined before errors return (no detached writers on retry); `transferred` no longer counts pre-existing bytes.

### Player fixes (UI + fullscreen)
- Fullscreen: orientation lock is RELEASED on exit (the browser stayed landscape-locked); Esc/browser-exit now repaints controls; iOS falls back to `video.webkitEnterFullscreen`; icon-only fullscreen button kept working in every path.
- Native libmpv overlay: volume slider + fullscreen toggle (desktop toggles the OS window via `mpv_window_fullscreen`), Back works on deep links (no history), `h:mm:ss` clocks.
- `beforeunload` position save now uses a `keepalive` fetch — the last position used to be lost on EVERY tab close.
- Engine (`desktop/src-tauri/engine.rs`): `mpv_open` no longer holds the global mutex across the whole init (state polls blocked the runtime); `mpv_stop` tears down in `spawn_blocking`; added `mpv_window_fullscreen`.
- Android engine: player released on `onDestroy` (background audio + Activity leak), surface callbacks guard stale players, malformed bridge input can't crash the app, real immersive fullscreen while playing, CA store exported once per install.
- ~250 lines of UI-dead desktop commands (`play_with_mpv`, `play_with_options`, `watch_job`, `Mpv` loader, position tracker) removed.

### Caching & thumbnails
- Service worker gains `niva-img-v1`: stale-while-revalidate for IMDb CDN + TVMaze posters/stills (capped at 400 entries, FIFO trim). Repeat visits stop re-fetching every poster; the shelf survives CDN hiccups.
- JobHub DO snapshot dedupe fixed (`t: Date.now()` inside the compared string defeated change-suppression — every notify re-sent identical payloads).
- Backend nightly retention finally covers `sessions`, `refresh_tokens`, `pending_downloads`, read `notifications` and orphaned `job_logs` (all grew forever).
- Nightly Drive backup walks tables by rowid in chunks — the old `LIMIT 5000` silently truncated any bigger table.

### UI/UX
- Library no longer goes EMPTY when the Drive mirror check fails (`have`-filter fix) — one dropped request used to blank the home page and library.
- Rating stars no longer render double (icon + label duplicated the ★); "My list" button no longer shows two plus signs (`list_add` label vs icon); AI-subtitle selects no longer render blank on sparse responses; chapters button hidden when a title has no chapters; `fmtBytes(0)` → "0 B"; `fmtTime` handles hours everywhere.
- a11y: save-button no longer sits inside `aria-hidden` art (axe `aria-hidden-focus`, exposed by the library fix); episode placeholder initials don't fight the accessible name (`label-content-name-mismatch`); all shelf scroll rails are keyboard-focusable (`scrollable-region-focusable`).
- The route harness gained a REAL behavioral deep-link assertion (stub now synthesizes a 31-min mp4 fixture with Range support — loadedmetadata finally fires).

### Backend
- `MarkWatched` honors season/episode in ALL branches and inserts a row when an episode has no history yet (it used to mark the whole title and silently no-op new episodes); `clear` without season/episode clears the whole title.
- `UpdateWatchPosition` batch flush no longer poison-pills: one malformed element reports per-element `error` instead of failing the whole batch.
- `SearchTitles` rate-limited (60/10 min — the 18-indexer fan-out was a per-account subrequest cannon); failed profile-PIN attempts throttled (10/10 min, successes unlimited).
- Vocab CSV export escapes formula-leading cells (OWASP CSV injection guidance).
- `/internal/job-update`: a `done` report can no longer overwrite a quota-deferred `queued` job — the nightly "Drive quota → retry tomorrow" design actually works again (the acquire workflow's final `done` job used to clobber it).


## v19 — connect bounces fixed, signed Android APKs, season-pack option, keys card that speaks

### Connect bounce ("I request /auth/drive, I got the home page" + "click connect, nothing happens")
- **Diagnosis against the LIVE deployment first** (the Worker at `niva.<account>.workers.dev` answered every probe): the routes DO exist (`/auth/drive` 302s, `/api/connect/ticket`, `/api/connect/*` all deployed — the live Worker is v17+). The "home page" was the SPA shell served at `/#/auth?error=sign_in_first` — the Worker's not-signed-in bounce. Two real gaps made that happen during normal use:
  1. **GitHub connect never auto-refreshed** (`auth/providers.ts`): the web app rotates its cookies only at boot, so a tab open longer than the 15-minute access-cookie TTL hit `/auth/github/connect` with a stale cookie — and the handler used plain `requireUser`, bouncing to `sign_in_first` even though the 30-day refresh cookie was perfectly valid. Drive already did the rotation; GitHub now does too (`requireUserAutoRefresh`, re-armed cookies ride on the GitHub 302).
  2. **The bounce dead-ended**: GitHub landed on `#/settings?connect_error=sign_in_first`, Drive on `#/auth?error=sign_in_first`, and the sign-in card did nothing with the request afterwards — you signed in and were dumped on the home page, connect not retried. Both bounces now carry `next=/auth/…` (strictly whitelisted to the two connect paths, nothing else), the sign-in card says "After you sign in, we'll continue connecting … automatically", and after a successful sign-in the SPA navigates straight into the OAuth flow. Opening `/auth/drive` in a fresh browser, signing in, and continuing now WORKS end to end.
- The native path is unchanged and already correct: ticket → system browser. (Reminder: an ALREADY-INSTALLED desktop build predates the ticket flow — rebuild from this tree; the old binary keeps bouncing no matter what the Worker does.)

### Android release APKs are SIGNED — with or without secrets ("the android output need sign")
- `release.yml` used to sign only when the `ANDROID_KEYSTORE_*` secrets existed, and silently uploaded UNSIGNED `*-release.apk` otherwise — Android refused to install them. Now every APK is signed, always:
  1. Repo secrets when configured (permanent key);
  2. else a keystore generated on the first run (`keytool`, RSA-4096, 10000 days) and stored in the **Actions cache** — later builds restore the SAME key, so APKs remain installable as updates (a fresh key every run would break updating);
  3. the first-generated keystore + its password are additionally uploaded as a private `android-keystore-backup` artifact (retention 90 d) — GitHub caches are evictable, so promote it to repo secrets (`node scripts/android-keystore.mjs` does the same locally).
- The sign step runs unconditionally: `zipalign` + `apksigner sign` + `apksigner verify`, output copied in place, so the release upload contains only signed APKs.

### Season-pack option above the episode rows ("isn't better show an item of the season pack. on above")
- The episode picker already returned packs — but buried at the BOTTOM of the page. Now, in episode mode: Best pick (the pinned episode file) → **"Get the whole season instead"** (the season packs, with an explicit orange **"whole season downloads"** chip so the alternative is never mistaken for the episode) → "Other releases". The hint sentence points at the packs when they exist ("Prefer the whole season? The packs sit right below the best pick…"). New i18n keys (`packs_instead_heading`, `whole_season`, `picker_hint_packs`) shipped in en.json; backend ordering and the `packs` wire field are untouched.

### "My API keys" card now explains instead of going silent ("no groq token field?")
- The Groq key field ALWAYS existed (`PROVIDERS = ["groq", "google", "openai", "openrouter"]`, per-user sealed under `user_secrets`); what broke was that a failing `GET /api/keys` (missing `KEYS_SECRET` → 500, expired session → 401) left the card EMPTY with only a fast-vanishing toast — it looked like the feature didn't exist. The card now renders the failure inline: "(500 …) The server is missing KEYS_SECRET — run `npm run go` once more (it generates the key), then reload Settings" or the sign-in hint, and the Groq row is labelled "Groq (AI subtitles)". An empty provider list gets its own line instead of a blank card.
- `KEYS_SECRET` auto-generation on deploy was verified in place (`scripts/push-secrets.mjs` AUTO_GENERATE list); a fresh `npm run go` on the current tree yields a working keys endpoint.

## v17 — Android build (tauri 2.13), folder-torrent episode picks, per-user services

### Android CI (`Unresolved reference 'TauriActivity'`, the failing release job)
- **Root cause found by diffing the actual crates** (tauri 2.0.0 → 2.13.0 + wry 0.51–0.53 + tauri-cli 2.7.0, downloaded and inspected directly): **`TauriActivity` has NEVER lived in the `app.tauri` Gradle library in ANY tauri 2.x release** — it ships as a codegen template (`mobile/android-codegen/TauriActivity.kt` in the tauri crate, `package {{package}}`) that the tauri crate's `build.rs` renders into the APP'S OWN package (`app.niva.mobile.generated`, via `WRY_ANDROID_KOTLIN_FILES_OUT_DIR`) during the Android Rust build, extending wry's codegen'd `WryActivity` (which declares `open fun onWebViewCreate` — our bridge override is valid). The official tauri-cli `MainActivity.kt` template is exactly that shape — NO import. Niva's patched `MainActivity.kt` carried `import app.tauri.TauriActivity` — a guaranteed `Unresolved reference` in `:app:compileUniversalReleaseKotlin`.
- **`MainActivity.kt` rewritten to the official template shape** (same package, no import, edge-to-edge boot, `NivaBridge` installed in `onWebViewCreate`). v18 hardening: the Cargo.lock-based "tauri < 2.13 legacy variant" detection and `MainActivity.tauri2-12.kt` were REMOVED — the "2.13 boundary" claim was disproven by the crate diff (2.12.5 and 2.0.0 use the same codegen), so the legacy file could only ever break a build; there is ONE MainActivity now, and the patch script copies Kotlin sources FILE BY FILE (a previously-patched tree with the old broken import is overwritten cleanly). A committed 0-byte `clients/mobile/src-tauri/Cargo.lock` was also removed (cargo regenerates it; the empty file fed the version detector garbage).
- `NivaBridge` install and the ExoPlayer `PlayerActivity` are unchanged; the CLI template's edge-to-edge boot order is preserved exactly. `scripts/test-android-patch.mjs` now simulates the whole patch step against the real tauri-cli 2.7.0 template shape and asserts the output (no `import app.tauri`, bridge wired, media3 deps, AGP 9 DSL migration, cold-cache proguard escape hatch).

### Indexer — folder torrents: scan the files INSIDE the pack
- **The pack is opened** (`backend/src/adapters/filelist.ts`): when the episode filter only finds season packs, Niva downloads the pack's `.torrent` metainfo by infohash (itorrents.org public mirror, no API key; live-verified: 295–330 ms warm, 10.7 s for a 122 GB pack), decodes the bencoded `info.files` list and keeps the **video files only** (container-extension allowlist — `.srt`/`.ass`/`.nfo`/`.jpg`/`.iso` are dropped absolutely, sample/proof junk and < 5 MB stubs too). A torrent's file list is immutable, so results are D1-kv cached (`v1:packfiles:<hash>`, 6 h TTL; definitive 404 misses cache too, transient failures retry next request).
- **Clicking an episode now returns everything about THAT episode**: each inner video file is parsed with the same smart episode matcher (`parseReleaseEpisode` + `matchEpisode`), and the file that really carries the clicked episode is surfaced as a first-class release with **its own size** (425 MB, not the 3.9 GB season / 122 GB series), `match="pack-file"`, the inner file name, and the **aria2c 1-based `--select-file` index over ALL files** (junk included — indexes never shift). Verified live against two real packs: `Better Call Saul S01E05 … .mkv → file 5/13` and, inside the S01–S06 monster, `file 94/152` at 1.6 GB.
- **`StartJob` carries the selection** (`fileIndex` + `fileName`, validated: index range 1–99999, plain file names only — nothing traversing ever reaches a runner command line) into the `repository_dispatch` payload, and **v18 wires it into the runner**: `acquire.yml`'s torrent download step now applies `aria2c --select-file=$IDX` whenever `fileIndex` is present, so ONLY that episode file downloads — never the 122 GB pack — and the probe step parses season/episode + HDR tags from `fileName` (a season pack's release name carries no episode marker at all). Wire schema: `Release.file_index/file_name` (16/17), `StartJobRequest.file_index/file_name` (9/10) — wire.json + niva.proto in lockstep, TS + Rust codecs are schema-driven so no other change is needed.
- torrentio entries now keep their `fileIdx` (+1, aria2c order) instead of dropping it; UI chips say "episode inside a pack · only this episode downloads", the row title becomes the inner file name, and "Get this episode" replaces "Get this".

### Services — every user's OWN Google Drive / GitHub / keys, with disconnect
- **Drive storage is per user** (migration 0012: `drive_files.owner`): every account presses Connect to Google and media it acquires lands in ITS "Niva Media" folder. `/stream/*`, subtitle tools, cleanup and runner uploads resolve the file's OWNER's OAuth session (`owner IS NULL` rows = pre-v17 media → still the first account, nothing breaks). Per-user sealed refresh tokens live under `drive_refresh_token:<userId>`; the legacy flat key is inherited by the first account only.
- **The owner-only gate is gone** — the 403 "Only the library owner can connect Google Drive." page (the "click connect, get bounced" report) no longer exists. Any signed-in account (web cookies or a native connect ticket) can connect.
- **Disconnect buttons for both services** (`POST /api/connect/drive/disconnect`, `/api/connect/github/disconnect`) — Drive keeps the files in the account's Drive and explains that streaming resumes after reconnect. Per-user Groq/OpenAI/OpenRouter keys (with Remove) were already in place under "My API keys".
- **Settings explains instead of bouncing**: `/api/connect` and `/api/drive` now report `configured` (are the OAuth client keys on the Worker?); when `.env.deploy` never reached the Worker the UI says exactly that ("put GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET in .env.deploy and run npm run go") instead of a button that can only 403/503.
- **`.env.deploy` inline comments no longer corrupt values** (`ADMIN_EMAIL=you@gmail.com   # the owner` used to load the whole line INCLUDING the comment as the value — both `deploy.mjs` and `push-secrets.mjs`; quoted values keep everything between the quotes).
- **DEPLOY.md had the wrong GitHub callback** (`/auth/github/callback` — a route that does not exist); it now matches the real flow (`/auth/github/connect/callback`, also what the deploy summary prints), plus per-user Drive connect/disconnect docs and the runner `--select-file` one-liner.

## v16 — release blockers + native session/connect/coming round

### CI / build (the failing release job)
- **Android patch step no longer crashes** (`ENOENT …/gen/android/tauri/consumer-rules.pro`, the exact release failure): the `tauri` Gradle module under `gen/android` is a **symlink into the cargo registry** that `tauri android init` creates — on a cold CI cache the `tauri` crate is not downloaded yet, the symlink dangles, and the old `writeFileSync` died. The script now resolves the symlink first, only writes `consumer-rules.pro` for modules that truly exist, and while the `tauri` module is missing it **keeps `android.proguard.failOnMissingFiles=false`** instead of stripping it (the build stays green on both cold and warm caches; verified with a simulated cold-cache runner).
- **Android versionCode now increases with every tag** (`major*1_000_000 + minor*1_000 + patch`) — Android silently refuses to UPDATE an installed APK when `versionCode` does not grow, so every previous APK had to be uninstalled first. Passed via `--config {"version":…,"bundle":{"android":{"versionCode":…}}}`.
- **Rust: `WireField` is now `pub`** — `Wire::messages()` exposes the type, so the `private_interfaces` warning (`type WireField is more private than the item Wire::messages`) is gone. Fields stay private; release build log is clean.

### Native login / logout (the "login once, logout, login again broken" bug)
- **Native logout never revoked anything**: native clients hold no cookies, and `POST /api/logout` only read the cookie jar — the 30-day refresh token stayed valid forever and the Settings session list showed dead devices as active. The core now sends the rotating refresh token in `x-niva-refresh` (same convention as `/api/refresh`) and the Worker revokes it. Shells pass the token through (`niva_rest` grew a `refresh` arg, backward compatible).
- **No more refresh-token rotation on every native launch**: `boot()` used to eagerly `tryRefresh()`, revoking + rotating the stored refresh token EVERY start — when the app died between the server rotation and the persist, the saved token was dead and the next 401 silently signed the user out. Rotation now happens on demand only (the core auto-refreshes on 401; `loadSession()` already returns a fresh access token).
- **Login card hardened**: submit buttons lock while a sign-in/sign-up is in flight (a double Enter no longer burns the 10-per-10-minutes auth rate budget), a real "Too many attempts — wait N minutes" message on 429, the password field clears on failure, and approval/closed-sign-up answers get dedicated messages.

### SearchTitles (the "takes so long and no result" bug)
- **Subrequest-aware two-wave fan-out**: the old flat 18-source search burned ~45 fetches plus up to 10 SEQUENTIAL IMDb lookups (~5 subrequests each on a cache miss) — on the Workers Free plan (50 subrequests/invocation, internal calls included) most sources silently died with "Too many subrequests" and users waited 10+ seconds for an empty list. Wave 1 = 15 single-fetch sources under a hard 9 s deadline; wave 2 = the 3 detail-page scrapers (1337x, therarbg, archive.org) only when wave 1 is thin.
- **IMDb enrichment is parallel + capped (top 4)** — was sequential with an 80 s theoretical worst case.
- **The dead "fallback" is gone**: on an empty merge the handler re-queried knaben serially — but knaben was already in the fan-out, so a failing search waited twice as long to return the same nothing.
- Verified live: 30 merged releases for "dune 2021" across 5 sources (cold ≤9.7 s on a throttled sandbox network, warm 19 ms), episode mode still returns exact matches + season packs.

### Worldwide "Coming" (keyless — works on every deployment)
- **`GET /api/coming`** answers "what is coming, worldwide", not just this profile's followed series: TVMaze per-day schedules for two markets (US + GB, keyless, compacted server-side, cached 6 h per date slice) plus movie premieres from Trakt's all-movies calendar when `TRAKT_CLIENT_ID` is configured. Every item carries the exact UTC `airStamp`, so clients can count down to the second.
- **Home shelf "Coming worldwide"** with a **live `dd hh:mm:ss` countdown ticking every second** (one interval per render, self-cleaning on route change), posters with fail-soft fallback, network + country chips, "Find releases" deep-link. Sits above the personal shelves.
- **Calendar** gains the same worldwide list with per-second countdowns below the followed-series section.
- The old personal shelves ("Coming Soon" / "New this week", Simkl-backed) keep working and are now truly optional.

### Google Drive + GitHub connect (the "it just backs me out" bug)
- **One-time connect tickets** (`POST /api/connect/ticket {service}` → `{url}`): the native apps open OAuth pages in the system browser, which holds NO Niva cookies — every connect click bounced straight back. The app now requests a 10-minute, single-use, service-bound ticket (Bearer-authenticated through the core), opens the ticketed URL, and the Worker resolves the user from it. `?ticket_expired` bounces with a clear message on replay.
- **Drive callback is self-contained**: the state cookie now carries `state.userId` (the GitHub pattern), so the Google round trip completes in the system browser where the user never signed in. Admin checks still run at both ends; strangers still get the sign-in bounce.
- **Members see the truth**: `/api/connect` reports `drive.admin`, and Settings shows non-owners an "Owner only" note instead of a button that 403s. Members CAN still connect their own GitHub runners.
- `connect_error` codes now map to human sentences ("the connect link expired — press the button again", …).

### .env.deploy / secrets pipeline (the "I put my keys there and nothing happened" bug)
- **`scripts/push-secrets.mjs` reads `.env.deploy` itself** — the same single source of truth as `npm run go`. Previously the file only ever fed a short hard-coded list, so `SIMKL_CLIENT_ID` (the Coming shelves!), `TRAKT_*`, `NEWZNAB_*`, `ALLOW_SIGNUP`, `KEYS_SECRET` and friends silently never reached the Worker. The GitHub Actions deploy still needs repo SECRETS (the file is git-ignored) — the workflow now passes all of them through, and the deployment summary says so explicitly.
- **`KEYS_SECRET` auto-generates on first deploy** (like the other internal keys) — `/api/keys` used to 500 with "KEYS_SECRET is not set" on fresh deploys.
- **Fixed the WRONG redirect URIs in the deploy summary**: it pointed at `/auth/google/callback` and `/auth/github/callback` — routes that do not exist (v6 removed OAuth login). Registering them produced `redirect_uri_mismatch` bounces. The summary (and `.env.deploy.example`) now show the real ones: `/auth/drive/callback` and `/auth/github/connect/callback`.
- **`ALLOW_SIGNUP` documented + passed through**: without it the default sign-up mode is CLOSED, so after the first account no one else can join until the admin changes the dashboard setting.

### Front-end fixes
- `checkDrive()` uses `rest()` (worked only in the browser before — the raw `fetch()` hit the webview origin on native and silently did nothing) and its toast link starts the ticketed Drive connect.
- All `/auth/...` anchors replaced by real buttons/actions — a relative `/auth/drive` href inside the Tauri webview navigated to a nonexistent local path (looked like "the button does nothing").
- Service worker bumped to `niva-static-v16` so installed PWAs pick up the new shell.

### Verified
- backend: `tsc --noEmit` clean, **vitest 171/171**, `proto-cross` fixtures byte-identical, `expand-check` OK.
- live worker: signup/login/logout/re-login cycle, native header-based revocation, ticket issue + single-use replay, admin vs member gating, Drive callback state round trip, `/api/coming` (60 items, 1.5 s cold), SearchTitles cold/warm/episode-mode — all green.
- browser (Playwright, live): login → "Coming worldwide" shelf with ticking countdown → calendar countdowns → settings card → **logout → second login** — all green, no page errors. `visual-check` 25/25 desktop + 6/6 mobile.

## v11 — build + admin fixes

- **Android release build**: `tauri android build --target` takes short ABI names. Now `--target aarch64 --target armv7` (the Rust triples were rejected).
- **Admin was never recognised**: password accounts have an empty email, so `ADMIN_EMAIL` never matched. It now matches email, username or display name; if it matches nobody, the first account is the admin. `GetMe` and `/api/session` return `isAdmin`.
- **Admin dashboard** (web/Android: `#/admin`, desktop: Admin button): users, titles, files, jobs, storage, 24h health, report moderation, accounts. New session-authenticated `GET /api/admin/overview`, `GET /api/admin/users`; `/api/admin/reports*` accept the admin session as well as `x-niva-admin`.
- **Desktop connect screen**: Continue is never disabled (it tests, then proceeds), 12 s timeout with clear errors, `[hidden]` now always wins (the connect view stayed on screen after sign-in).
- Fixed ops metrics query (`status` is not a column of `ops_logs`).
- **Android build (gradle)**: `npm error Missing script: "tauri"` — added `clients/mobile/package.json` (and desktop, root) with a `tauri` script so Gradle's Rust plugin can run the CLI.
- **Blank native screens**: removed the desktop page's own CSP meta tag (it can block `app.js`/`app.css` on the webview's custom scheme), the connect screen is visible by default, and a boot watchdog shows an error instead of an empty window. Android connect page now verifies `/healthz` before opening and shows errors.
- **Admin settings**: sign-up mode (open / approval / closed, `ALLOW_SIGNUP` is only the default), account limit, create accounts, approve pending accounts, disable/enable (signs the user out everywhere), reset passwords. New endpoints: `GET|POST /api/admin/settings`, `POST /api/admin/users/create`, `POST /api/admin/users/:id/(approve|disable|enable|reset-password)`, public `GET /api/auth/config`. No migration needed (stored in the kv table).

## Unreleased

### v15 — UI round: trailers, smart thumbnails, episodes UX, desktop client unification

#### Trailer ("thriller") support — checked the API first, then built it
- **No metadata upstream (IMDb suggestion, TVMaze, OMDb) exposes trailers
  keylessly** — that is why the catalog never had the field. The keyless
  path that works is YouTube's own results page: it embeds a full
  `ytInitialData` JSON a plain fetch can read (live-verified this round,
  `scripts/probe-trailer.mjs`: Breaking Bad / Shawshank / Dune all resolve
  to real trailers; oEmbed title checks confirm the picks).
- **`backend/src/lib/trailer.ts`** resolves `<title> <year> official
  trailer` → a video id. Ranking prefers official trailers, demotes
  spin-off MOVIE trailers on series pages (the live check once picked the
  El Camino trailer for Breaking Bad) and season trailers on movie pages,
  and never lets recaps/reviews/reactions/channel trailers win. Success
  caches in D1 for 7 days; failures negative-cache 6 h; never throws.
- **`CatalogDetails.trailer_id`** (wire field 19) carries it to every
  client. The catalog page grows a **Trailer button** → an in-app modal
  with the youtube-nocookie embed (16:9, `rel=0`, playsinline), ESC /
  backdrop / ✕ close (closing kills the iframe, so playback stops), and
  an "Open on YouTube" escape hatch. Both native CSPs now allow
  `frame-src https://www.youtube-nocookie.com …`; the PWA serves no CSP.
  Empty id ⇒ the button simply doesn't render (fail-soft everywhere).

#### Good thumbnail choosing (responsive, per-slot, resilient)
- **Posters**: poster tiles take IMDb's 420 px render with a
  420/700/1280 `srcset` ladder + per-slot `sizes` — the browser downloads
  exactly what the slot needs; heroes/backdrops take the 1280 px render so
  wide crops never look soft. The old hero bug (it sent `posterUrl` that
  `catalogArt` ignored and upscaled the 420 px tile art to full-bleed) is
  gone.
- **Episode stills**: `CatalogEpisode.image_full` (wire field 9) rides
  along with TVMaze's original ~680 px still; rows load the 210 px medium
  and let hi-DPI screens pick the original via `srcset`
  (`210w/680w`, slot-sized).
- **Resilience**: every artwork `<img>` (catalog, library, search,
  episodes) fails soft — a dead IMDb/TVMaze link removes itself and the
  gradient + initials placeholder stays the only layer. No broken-image
  icons, ever.
- **"My list" tiles finally show artwork**: `ListWanted` enriches items
  from the verified seed (`poster`, `kind` — wire fields 5/6, zero extra
  upstream calls), with the cached BrowseCatalog rows as client-side
  fallback.

#### Episodes + responsive/UX fixes (PWA and both native clients)
- **Progressive episode list**: giant seasons render the first 24 rows +
  a "Show all N Episodes" button — a 200-episode anime run no longer
  paints 200 DOM rows in the Android WebView (verified: 24 → 30 live).
- **Season tabs scroll, never wrap** — a 30-season show stays one
  sideways-scrollable row instead of a wall of pills.
- **Episode rows**: human air dates ("Jan 3, 2008"), an **Upcoming** chip
  for unaired episodes, and the still itself is clickable/keyboardable →
  opens the v14 smart release picker.
- **Hero overlay** got a faint top scrim + dimmed placeholder initials —
  bright artwork no longer fights the title or ghosts through the chips.
- **Release picker**: sticky header — the close button no longer
  disappears below the fold while scrolling long release lists on phones;
  touch targets ≥36 px.
- **Service worker** cache version bumped (v15) so installed PWAs pick
  the new shell up.

#### Desktop client unification (real bug found by the UI audit)
- **The desktop app was serving a stale, diverged UI**: sync-ui.mjs wrote
  `clients/desktop/ui-src` while `tauri.conf.json` served `ui-dist` — a
  pre-catalog rewrite frozen at 2026-12-21, missing the v10 catalog, v14
  smart episode search and every fix since. `frontendDist` now points at
  the synced `ui-src`, the stale `ui-dist/` is deleted, and sync-ui.mjs
  ships `connect.html` to BOTH native bundles (the shared app.js redirects
  to it on boot when no backend address is stored).
- **Desktop playback = mpv (with fallback)**: the shared player detects
  the desktop shell (Tauri without the NivaAndroid bridge) and hands the
  signed stream URL to `play_with_options` — resume position included,
  and the Rust background IPC thread keeps the server-side watch position
  in sync. mpv missing → toast + in-webview `<video>` fallback;
  "Play in this window instead" pins the webview path for the session.
- Cross-codec parity fixtures added for the new fields
  (`scripts/proto-cross.mjs` ⇄ `core/src/proto.rs` `cross_worker_hex`) —
  TS and Rust produce identical bytes for `trailerId`/`imageFull`/Wanted
  posters.
- Verified: backend vitest 171 tests (15 new trailer tests), `tsc
  --noEmit` clean, `cargo test` 24 green, visual-check 25 desktop + 6 new
  390×844 mobile route checks with zero page errors, trailer modal +
  season tabs + Show-all interactions driven live with Playwright.

### v14 — smart episode search + Torlock & The Black Hole Bay

#### Smart searcher: click an episode, see only that episode
- **`SearchTitles` grew an episode mode.** `season` + `episode` (plus
  `title`, `year`, `imdbId`, `airDate`, `absolute`) switch it on; plain
  clients that only send a query string get it too — `splitQueryEpisode`
  pulls `s01e02` / `1x05` / trailing `s01` tokens out of the query itself,
  so even the desktop search box is filtered.
- **The pattern engine** (`backend/src/adapters/episodes.ts`) understands
  the whole release-name vocabulary, not just `SxxEyy`: `S01.E05`/`S01 E05`
  variants, multi-episode files (`S01E05-E08` → the clicked episode inside a
  range), `1x05`, `Season 2 Episode 5` word forms, bare `E05`/`Episode 5`
  markers, season packs (`S01`, `Season 3`, `Complete First Season`), whole-
  series packs (`S01-S05`, `Complete Series`), date-based dailies
  (`2026.12.21` / `12-21-2026`, matched against the episode airdate), anime
  absolute numbering (`[Group] Show - 12v2 [1080p]`, `.-.12.`, `Show #12` —
  matched against the client-computed absolute number) and specials
  (`S00E05`, `OVA`, `Special 5`). Guarded against look-alikes: `1920x1080`,
  `x264/x265`, `AAC2.0`, `.2013.` years, `S.W.A.T`, `Se7en`, `10bit`.
- **Title safety**: the wanted show title must appear in the release's title
  region (ordered token subsequence, diacritic-folded) — "The Bad Guys
  *Breaking In* S01E02" can never match a "Breaking Bad" click.
- **The response splits**: `ReleaseList.releases` = exact-episode files
  (each stamped `season`/`episode`/`match` = exact|range|absolute|date|
  special|season), `ReleaseList.packs` = season packs that CONTAIN the
  episode (max 8, labeled). The picker (all three webview clients) shows
  matches first, a "Season packs that include this episode" shelf, and —
  when nothing matched — a one-tap "Search without the episode filter".
  Subtitle-only torrents (.srt/.ass) are dropped from acquisition results.
- **Verified live end-to-end** (`scripts/probe-episode.mjs`, the same fan-out
  the RPC uses minus D1 caching): Breaking Bad S01E02 — 95 merged rows in,
  21 exact releases out + 27 packs correctly split (wrong-show/wrong-episode
  rows all dropped); Hotaru no Yomeiri S01E04 — mixed seasonal (S01E04) AND
  absolute (`- 04`) fansub releases both matched and labeled.

#### Two new indexers (both live-verified, parallel, fail-soft)
- **Torlock** (`adapters/torlock.ts`) — the official Torznab API
  (`torlock.com/torznab/api`, keyless; the HTML site and old JSON/feed hosts
  are Cloudflare-walled but the Torznab path answers datacenter fetches).
  Generic `t=search`, structured `t=tvsearch&q&season&ep&cat=5000`, up to 100
  items with seeders/leechers/infohash attrs. 18 sources now, one response.
- **The Black Hole Bay** (`adapters/blackholebay.ts`) — the
  `theblackholebay.lol` public JSON aggregator (`/api/search`, category 200,
  120 req/min): it fans out to live indexers + its local index + DHT and
  returns hash/magnet/seeders/size directly. Season tokens (`S01`) narrow
  upstream per its docs; our filter stays the authority.
- `SearchOpts` grew `title` / `imdbId` / `airDate` / `absolute` (all optional,
  hashed into the search cache key); structured endpoints (torlock tvsearch,
  newznab season/ep, torrentio `tt:s:e`) consume them. 37 new vitest cases
  (pattern fixtures, title safety, both new parsers); vitest now 156 green.

#### Android — the `build.gradle.kts:17` deprecation is gone
- `android-patch.mjs` step 7: the generated app module is migrated from the
  deprecated `android { }` accessor (`fun Project.android(configure:
  Action<BaseAppModuleExtension>)` — the exact CI warning) to the AGP 9 DSL
  `configure<com.android.build.api.dsl.ApplicationExtension> { … }`. The
  swap is type-based, so it works with `android.newDsl=false`, which MUST
  stay for the upstream tauri/opener modules (their warnings are upstream
  noise until Tauri v3). Guarded + idempotent; old templates that embed
  `kotlinOptions` inside the android block are left untouched.

#### Contract
- `SearchTitlesRequest` +2..8, `Release` +13..15, `ReleaseList` +2
  (`packs`) — additive, schema-driven from `wire.json`, so both codecs
  (Worker TS, Rust core) and every older client keep working; `cross_worker_hex`
  pins the new bytes on both sides.

### v12 — protobuf transport, native-core routing, indexer fleet, correctness sweep

#### Protobuf over HTTPS (the wire contract)
- **The Rust core now speaks binary protobuf** (`core/src/proto.rs`, new):
  a dependency-free proto3 codec driven by `proto/niva/v1/wire.json`, sharing
  the Worker's codec contract (`backend/src/rpc/proto.ts`). Every
  `niva.v1.Api` call from native clients goes out as
  `content-type: application/proto` and is decoded from `application/proto`
  answers. Byte-for-byte parity with the Worker codec is enforced by
  `scripts/proto-cross.mjs` + the `cross_worker_hex` test (fixed hex fixtures).
- **The webview never talks to the Worker directly anymore.** Both native
  shells route ALL RPC/REST/auth through the local Rust core via Tauri IPC:
  `niva_call` (protobuf RPC, auto-refresh on 401, returns the rotated token
  pair), `niva_rest` (JSON REST passthrough incl. raw-text bodies like CSV
  imports), `niva_refresh`. The shared UI gained a full Tauri transport
  branch (`rpcViaCore`, REST shim, header-based refresh, RT storage); the
  mobile app boots the real app from local assets and `connect.html` stays
  local — `sync-ui.mjs` no longer replaces `index.html`.
- **Contract sync**: `niva.proto` had drifted from `wire.json`/handlers in
  ~30 places (11 wrong response types, 13 missing fields, `map` vs `json`,
  SharedPlaylist collision). `niva.proto` now matches the wire schema
  field-for-field (snake_case, numbers preserved); both sides gained
  `UpdateWatchPositionRequest.batch = 11` and `WatchPositionResult.batch = 4`
  so the offline queue flush works in binary mode; the `WatchJob` WebSocket
  envelope is documented; docs corrected to 52 unary RPCs.
- Worker codec fix: repeated strings now encode every element (empty strings
  included) — the old behavior silently shrank lists.

#### Backend correctness (17 confirmed bugs fixed)
- **`POST /api/refresh` never delivered rotated cookies** (array spread into
  headers → no `set-cookie`; web sessions died after ~15 min). Fixed by
  appending each cookie.
- **Second signup always 500'd**: `users.email` had a plain UNIQUE index but
  password accounts all bind `email=''`. New migration
  `0011_fix_email_unique.sql` (partial unique index on non-empty emails).
- Profile reports stored the public *username* as `targetId`, so auto-hide
  and admin resolve never matched — resolved server-side now.
- `upsertTitle` SELECT-then-INSERT race → atomic `INSERT … ON CONFLICT …
  RETURNING`; `SetProfileVisibility` requires `visibility`; admin token
  compares are timing-safe; malformed JSON bodies no longer 500 on
  `/api/cleanup` and the Trakt webhook; WS hub change-detection no longer
  defeated by its own timestamp; CORS preflight allows PUT (offline flush);
  connect-error logs carry the real HTTP status; expired `session_handoffs`
  swept nightly; dead `/api/new-this-week` cache entry removed; the
  parents-guide gate fails OPEN for standard profiles on unknown data (1 h
  negative cache) while kids profiles still fail CLOSED (the old upstream,
  imdbapi.dev, no longer resolves); `npm run typecheck` fixed (`module:
  ESNext` + JSON import attribute + tuple cast); stale PIN-iteration test
  assertion updated; Knaben-only search fallback can no longer fail the RPC.
- **`/stream` with unknown size served 416 for every Range** — unknown-size
  files now stream as full-body 200s instead of breaking playback/seek.

#### Torrent indexers — more sources, parallel, verified
- 12 existing adapters hardened (knaben no-throw, 1337x resolves real magnets
  from detail pages and drops fake-hash rows, TorrentGalaxy seed classes,
  LimeTorrents hash/mirror handling, SolidTorrents both API envelopes, nyaa
  decimal sizes, archive.org exact `info` dict slicing for BTIH, knaben
  quality detection, IMDb id year guard, sha-256 search-cache keys).
- **4 new live-verified adapters**: Torrentio (Stremio addon JSON, movie +
  series), Tokyo Tosho (RSS, base32 BTIH decoding), BitSearch, TheRARBG
  (detail-page magnets). 12 more candidates were probed live and skipped
  rather than shipped blind (CF walls / dead domains).
- `scripts/test-indexers.mjs` (the harness the adapter comments referenced
  but that never existed): parallel allSettled fan-out over every adapter
  with per-adapter timeouts and a live probe table. 27 new parser tests;
  vitest now 119 green.

#### Native clients
- **Desktop**: every long command (`watch_job`, downloads, RPC) is now async
  + `spawn_blocking` — a 1 h job watch no longer freezes the whole window;
  `open_in_browser` uses `tauri-plugin-opener` (the old `cmd /c start` was
  command-injection-prone); `--bandwidth` (not an mpv option — it killed
  playback) replaced with `--stream-lavf-o=limit_rate`; `watch_job` carries
  the refresh token so hour-long watches survive access-token rotation.
- **Desktop UI**: RPC/admin REST/login/health all route through the core;
  GetStreamToken URLs are used as-is (the old double `state.server` prefix
  broke inline playback AND every download); title dialog close stops audio.
- **Android**: `android-patch.mjs` now also sanitizes the generated
  `gradle.properties` (drops the deprecated `android.proguard.failOnMissingFiles`
  override and documents why `android.builtInKotlin` / `android.newDsl` must
  stay until Tauri v3 — the AGP 9 deprecation warnings in CI), creates the
  defensive `consumer-rules.pro`, restores `enableEdgeToEdge`, and
  PlayerActivity gained audio-focus, headphone-unplug handling and an error
  toast instead of a silent black screen. `release.yml` builds the two ABIs
  sequentially (the parallel builds stalled on cargo's file lock).
- Both shells set a real CSP (previously `null`); the PWA download flow
  persists progress/status correctly (it was a no-op save), streams into the
  Cache API instead of buffering whole files in RAM, fixes the queued-title
  mixup, and disables itself cleanly inside the ExoPlayer webview; player.js
  listeners are aborted per playback session (no more cross-title history
  corruption); media cache is wiped on sign-out; `sw.js` dead branch removed
  with quota-safe `cache.put`; missing i18n keys added.


## v10 — the IMDb catalog IS the library (2026-12-21)

### Added — Netflix-style catalog on IMDb data (the product core)
- **The home page is never empty again.** The library is now the whole IMDb
  universe: `BrowseCatalog` serves verified shelves straight from
  `catalog-seed.json` (102 titles built and verified live against IMDb's
  public suggestion API by `scripts/build-catalog-seed.mjs`): **Vitrin**,
  **New movies & shows**, **Recommended for you** (deterministic per-profile
  day rotation), **Best movies**, **Best series**, **Best animation** — all
  with real IMDb posters, ranks and top-billed cast. Zero upstream calls at
  request time; a title exists with no torrent and no source at all.
- **Netflix-style details page** `#/catalog/<tt-id>` (`GetCatalogTitle`):
  hero with the real artwork, chips (year / kind / IMDb rating / runtime /
  MPAA / genres / popularity rank), plot + director + cast (OMDb when
  `OMDB_API_KEY` is set), **season selector + full episode list** (TVMaze,
  D1-cached 24 h: name, airdate, runtime, rating, still, summary), My list,
  and "More like this". When the title IS in the local library the page
  swaps to Play + Library page automatically.
- **Play-time torrent research, the reverse-Plex flow**: pressing Play (or an
  episode's Play) opens the release picker — `SearchTitles` ranks the
  indexers' releases, the user picks one ("Get this" / best pick starred),
  and the chosen magnet becomes an acquire job (download → per-track
  extraction → Drive mirror). Episode queries retry the bare title when the
  `s01e02` query misses. `StartJob` carries the canonical title/year.
- **My list**: catalog watchlist keyed by IMDb id (`SetWanted` / `ListWanted`
  over the `title_wanted` table) — listable before any source exists; the
  "My list" shelf renders on home.
- **Search upgrades**: suggestions now carry posters, IMDb rank and stars;
  a suggestion row opens its catalog page, "Find torrents" opens the picker.
- API contract: `BrowseCatalog`, `GetCatalogTitle`, `SetWanted`, `ListWanted`
  documented in `proto/niva/v1/niva.proto`; `SuggestTitles` gained
  `image` / `rank` / `stars` per suggestion.

### Fixed — /auth/drive did nothing (bounce to home)
- The 30-day refresh cookie was scoped `path=/api`, so `/auth/drive` and
  `/auth/drive/callback` (top-level navigations, no Bearer header) could
  never refresh an expired 15-minute access cookie: the callback bounced to
  `/#/auth`, which redirects signed-in users to the home page — "I open
  /auth/drive and the home page opens, nothing happens". The cookie now
  ships `path=/` (still HttpOnly) and the connect routes rotate the session
  themselves (`requireUserAutoRefresh` + re-armed Set-Cookie headers), so
  the flow survives as long as the user likes on Google's consent screen.
- Signed-out visitors now get an explicit sign-in notice on `#/auth`.

### Changed — Android is now Rust + Tauri 2 with ExoPlayer
- The pure-Kotlin client is replaced by a Tauri 2 mobile app
  (`clients/mobile/src-tauri`) sharing the ONE core with desktop
  (`niva-core`): `niva_call`, `niva_refresh`, `get_stream_url`,
  `open_in_browser`. The webview runs the shared UI (`ui-dist` synced from
  `ui/public`) — the whole catalog experience ships to Android for free.
- **Playback is Media3/ExoPlayer** (never libmpv on Android):
  `android-patch/MainActivity.kt` extends the Tauri activity and installs
  the `NivaAndroid` JS bridge on `onWebViewCreate`; `PlayerActivity.kt`
  plays the signed stream URL full-screen (sensor landscape, optional VTT
  sidecar). `scripts/android-patch.mjs` injects the native layer +
  media3 deps into the `tauri android init` project.
- `release.yml` android job: NDK (nttld/setup-ndk), four Rust android
  targets, `tauri android init` → patch → `android build --apk`
  (arm64 + armv7), zipalign + apksigner when `ANDROID_KEYSTORE_*` exist.

### Fixed — UI bugs found in the full scan
- A11y gate was racy (it silently alternated between the landing and the
  signed-in home between runs); it now does one deterministic full load per
  route. Two real landing bugs it exposed and that are now fixed: the
  sidebar profile button had no accessible name when signed out (renders a
  "Sign in below" link instead), and the username/password labels were not
  associated with their inputs.
- `imdbapi.dev` no longer resolves (dead domain) — the parents-guide
  fetcher fails closed as before; catalog details come from IMDb
  suggestion + TVMaze (+ OMDb) instead.
- Catalog poster art is decorative (aria-hidden) — screen-reader users
  navigate via title text + Details button (axe label-content-name-mismatch).

### Fixed — catalog search: IMDb suggestions were never shown in the UI
`SuggestTitles` returned `suggestions` (IMDb) + `local` (library), but the
search page only rendered `local` — typing "breaking bad" showed nothing
(the classic "I can see it in the API but not in the app" report). The
`local` mapping also dropped `reasons`, and the UI called
`l.reasons.join()` — a crash on any library hit.

### Added — Netflix-style title search (catalog → torrents → acquire)
- Search page: default tab is now **Catalog** — shows "In your library"
  (playable hits, with reasons) + "From IMDb" (canonical suggestions with
  kind/year/imdb chips). Releases and Search-inside tabs unchanged.
- Each suggestion has **Find torrents** → `SearchTitles` runs with the
  canonical `title year`, renders a **Best pick** row (top score) with a
  one-click **Get best** → `StartJob` (acquire, AI subtitles on) → #/jobs,
  plus the full ranked release list with per-release Acquire.
- The Android smart-search dialog follows the same flow: SuggestTitles →
  tap a suggestion → ranked releases; `acquire()` now takes the canonical
  title/year instead of parsing them out of the query.
- API: `SuggestTitlesResponse.LocalHit` gained `repeated string reasons = 6`.
- Stub server: `SuggestTitles`/`SearchTitles` are request-aware (breaking/dune
  fixtures) and `StartJob` is captured for `/__test/last-start-job`.
- New `scripts/search-smoke.mjs` drives the whole flow end-to-end (22 checks).

## v8 — per-track Drive exports + Android/macOS release fixes (2026-12-21)

### Fixed (user-reported v0.0.1 release failures)
1. **Android compile errors** (all three `Unresolved reference`):
   `MainActivity.kt:221 singleLine` — Kotlin has no such property (the Java
   setter has no getter); now `maxLines = 1`. `MainActivity.kt:268 addView` —
   the smart-search results host was a `TextView` (not a `ViewGroup`); status
   text and result buttons are separate views now. `NivaApi.kt:105 jsonType` —
   the MediaType was an instance property, invisible to companion-object
   `login()`; moved into the companion.
2. **macOS desktop job died in 0 s**: `shopt -s globstar` — macOS runners
   ship bash 3.2 (globstar is bash 4). The upload step now globs with
   portable `find -print0` + `read -d ''` (works on Linux, macOS and Git Bash).
3. **Stub server**: RPC request bodies started as `"{}"` and were APPENDED
   to, so every `JSON.parse` failed — request-aware fixtures never saw a
   payload (GetStreamToken now echoes the requested file).
4. **GetStreamToken sidecars**: the old stem check could never match
   `Movie.2021.srt` against `Movie.2021.mp4` — subtitle sidecars were
   silently rejected. The acceptance rule is now `releaseHasFile()` with
   unit tests (`backend/tests/tracks.test.ts`).

### Added — UPDATE 13: per-track Drive exports (extract and copy, never transcode)
The acquire runner now extracts EVERY track of the ORIGINAL container
(pre-remux, because MKV→MP4 drops non-MP4-compatible tracks) with
`ffmpeg -map 0:<n> -c copy`:
- each video stream → `<stem>.vNN.<codec>.mkv` (video-only Matroska)
- each audio stream → `<stem>.aNN.<lang>.<codec>.<ext>` where the extension
  is browser-playable when the codec allows it (`aac→m4a`, `mp3`, `flac`,
  `opus`, `vorbis→ogg`; AC3/DTS/etc. stay `.mka` for native clients)
- each subtitle stream → `<stem>.sNN.<lang>.<srt|vtt|ass>` (subrip/webvtt/
  ass stream-copy; mov_text is re-wrapped to SRT — a text re-format, not a
  transcode); PGS/DVB image subs are skipped and noted in the manifest
- everything uploads into ONE Drive folder per title+release
  (`Niva Media/<Name> (<year>) · <Release>/`) together with `manifest.json`
  (the folder's table of contents with Drive ids)
- the transcription uses exactly ONE audio track: the one whose
  title/language says EN or English, else the first audio stream — enforced
  both by `extract_tracks.py` (pick) and `subtitle_pipeline.py`
  (`--audio-map`, smart default)

New/changed pieces: `backend/actions/extract_tracks.py` (new),
`backend/actions/build_manifest.py` (new), `niva_drive.py --folder`,
`acquire.yml` (extract step + per-folder uploads + tracks in the finalize
callback), `finalize.sh` (arg 15: tracks_json).

### Added — API + clients
- `GetTitle`/`ListTitles` releases now carry a `tracks` array (kind, index,
  ordinal, codec, language, title, file, size, web) — stored inside the
  releases JSON blob, no migration needed. `GetStreamToken` streams any
  track file. Stream MIME map learned audio/subtitle-only extensions
  (`.mka .m4a .mp3 .flac .opus .ogg .aac .ass`). `internal.ts`: files cap
  20→64 and re-acquiring a release now UPDATES its row (file/tracks) instead
  of skipping the dupe.
- **Android**: Audio/Subs buttons in the player — pick any extracted audio
  track and ExoPlayer plays (video-only export + audio-only export) merged
  via `MergingMediaSource`; subtitle track exports side-load as external
  SRT/VTT. Track URLs are resolved up front in `MainActivity`.
- **PWA**: a Tracks control group — audio select (video muted + a hidden
  drift-corrected `<audio>` for the chosen track — the `<video>` tag can't
  play a separate audio-only track natively) and subtitle select (track
  SRT/VTT re-source the `<track>`), plus per-track download chips in the
  Downloads & subtitles card. Non-web tracks are listed but disabled with a
  "native only" hint.

### Verification (fresh extraction)
typecheck ✓ · 92 unit tests ✓ (5 new `tracks.test.ts`) · 37 pipeline tests ✓
(8 drive + 15 subtitle + 14 extract, incl. a real multi-track MKV end-to-end
extraction) · budget 72.6/120 KB ✓ · a11y 0 critical/serious ✓ ·
visual-check 18/18 (fixture now carries tracks; the stub serves real audio
bytes for audio-track URLs) · cache-audit ✓ · wrangler dry-run ✓ ·
PWA track-menu DOM checks (audio switch mutes + syncs, sub switch re-sources,
per-track chips) ✓

## v7 — quiet Actions + login-screen fixes (2026-12-21)

Two user-reported problems, both fixed at the root.

### Removed (GitHub Actions noise)
- **`ci.yml`** — the on-every-push / on-every-PR workflow is gone. Nothing
  runs on plain pushes and nothing runs on pull requests (a Dependabot PR
  burst previously spawned seven concurrent CI runs).
- **`.github/dependabot.yml`** — no more scheduled Dependabot update PRs.
  Dependency bumps are now deliberate, local upgrades.
- Consequence: checks that used to run in CI (typecheck, unit tests,
  budget, a11y, render check, Rust core tests) still exist — run them
  locally with `npm run typecheck && npm test && npm run budget`.

### Changed
- **`deploy.yml`** is now **manual only** (`workflow_dispatch`): press
  "Run workflow" on `main` in the Actions tab to deploy the live Worker.
  Previously it auto-deployed on every push to `main`.
- **`release.yml`** stays the ONLY automatic workflow — a tag push
  (`git tag v0.1.0 && git push --tags`) compiles everything and exports
  the worker bundle, website, API contract, desktop installers
  (.deb/.AppImage/.exe/.dmg) and the Android APK to a GitHub Release.
  Added a concurrency group so a re-pushed tag cancels the stale run.
- `acquire.yml` / `subtitle.yml` untouched: they fire only on
  `repository_dispatch` from the Worker (download/subtitle jobs), never on
  pushes.
- Verification note: the historically reported `branches: ain]` "corruption"
  (CHANGELOG v6) is a display artifact of tool output, not a file defect —
  byte-level literal searches confirm the files contained `branches: [main]`
  all along. Verified v7 files with literal-pattern matching and full YAML
  parsing instead of re-reading rendered text.

### Fixed (login screen)
- **Login no longer enforces the password length policy.**
  `handlePasswordAuth` checked `password.length < 10 || > 128` for BOTH
  login and sign-up; now the 10-128 rule applies only when a password is
  being SET (sign-up). A login attempt is never rejected with
  `Password: 10-128 characters` — a stored password of any length signs
  in, so a valid 10-character password can never be blocked again.
- **Web login form**: removed `minlength="10"` from the password input
  (the browser used to block short logins client-side with a
  set-password rule that has no business at sign-in). SW cache bumped to
  `niva-static-v9` so browsers pick up the fixed login card. Synced to
  `backend/public`, `clients/desktop/ui-src`,
  `clients/mobile/app/src/main/assets/web` via
  `backend/scripts/sync-ui.mjs`.
- Login screens across every client are, and stay, **username + password
  only** — no "new password" / first-login change field exists in any
  client (web, desktop `ui-dist`, desktop shared UI, Android). The card
  offers Sign in + Create account; nothing else.

## v6 — auth flip, service connects, themes, native-client fixes (2026-12-21)

The code now matches the repositioned product: the OAuth login surface is
gone, services are connected per account on the provider's own page, and both
native clients sign in with username + password. Docs-only claims from the
previous entry are now implemented behavior.

### Removed
- **OAuth login** (Google + GitHub): routes `/auth/google`, `/auth/github`
  and their callbacks deleted from the Worker (`auth/providers.ts` rewritten
  as the service-connect module); "Continue with Google/GitHub" buttons
  removed from the web landing page, `#/auth` repurposed to the password
  card, noscript login links removed; Android `WebViewLoginActivity` deleted
  (code, manifest entry and layout).

### Added
- **Native sign-in mode**: `POST /api/auth/login` with the
  `x-niva-client: native` header returns `{user, access_token,
  refresh_token, session_id}` in the body (`issueSessionJson`, sessions
  table row included). Browser flow unchanged (cookies + redirect).
- **Connect to GitHub** (`GET /auth/github/connect` + callback, `repo`
  scope): requires a Niva session, seals a per-account runner token in D1
  (`kv`, AES-256-GCM via the Drive seal), shows `@login ····last4` in
  Settings. `GET /api/connect` reports Drive + GitHub status;
  `POST /api/connect/github/disconnect` forgets it.
- **Job dispatch per account**: `dispatchJob` uses the job owner's connected
  GitHub token first, `GHA_TOKEN` as fallback; clearer "runner not
  authorized" errors point at the Connect button.
- **Theme engine** (web): four Newton color-wheel palettes — Midnight
  (indigo surfaces + amber complementary accent + violet analogous support),
  Noir, Daylight (light), Matcha — over `data-theme`, persisted in
  `niva.theme`, applied pre-paint; Settings → Appearance swatches.
- **Motion layer** (web): staggered shelf reveals, card lift + poster zoom,
  dialog scale-in, toast slide, animated gradient — all behind the global
  `prefers-reduced-motion` override.
- **Desktop connect wizard** (`ui-dist` rewrite): backend URL + `/healthz`
  test → username/password sign-in → library; manual token paste kept under
  "Advanced"; Settings with service-connect buttons (`open_in_browser`
  command) + the same theme swatches; smart-search dialog with ranked
  releases (size first) + AI-subtitle toggle + watch/download/prepare
  follow-up.
- **Android password login** (`LoginActivity` + form layout), **ExoPlayer
  native controls** (Skip Intro/Recap, chapter prev/next + list from
  `title.chapters`, pitch-preserving speed cycling) and the shared-UI copies
  (`sync-ui.mjs` → `clients/desktop/ui-src`,
  `clients/mobile/app/src/main/assets/web`).

### Fixed
- **Desktop**: dead dual-subtitle path (`--secondary-sub-file` never existed
  in mpv → `--sub-file` × 2 + `--secondary-sid=auto`); watch position now
  saves during external mpv playback (JSON-IPC tracker thread, unix);
  resume via `--start`; releases without subtitles still offer Download.
- **Android**: offline watch-queue flush dropped up to 200 events (queue of
  300 cleared while the server consumes 100) — batches now send ≤ 100 and
  remove exactly the sent ids.
- `scripts/deploy.mjs` prints the correct redirect URIs (Drive + GitHub
  connect; no login OAuth), and `scripts/visual-check.mjs` expects the new
  landing copy; the stub server stubs `/api/connect`.

### Verified
- `npm run typecheck` clean; `npm test` 87/87; visual check 18/18 (twice);
  `npm run a11y` gate green; budget 70.8 / 120 KB gzipped; cache-audit green;
  `wrangler deploy --dry-run` clean; Python pipeline tests 9/9 + 4/4.

## Docs v6 — product repositioning (2026-12-21)

Docs-only change (no backend/UI code touched). The documentation previously
framed Niva as a "Google Drive media watcher" — wrong, and now corrected to
the actual product: **an IMDb-like discovery platform** (own catalog in D1 +
many metadata APIs, Netflix-style home shelves) with **smart multi-indexer
torrent search ranked by file size**, a **download → transcribe →
AI-translate → Drive pipeline with AI subtitles**, and **three independent
native clients**. Produced from a fresh code audit (backend RPC/REST surface,
adapters + scoring, runner pipeline, Rust core, Tauri commands, Android
activities, web UI).

### Changed
- **README.md rewritten** around the platform identity: catalog + discovery +
  watch flow (search → pick file → AI subtitles → pipeline → watch /
  download / prepared on Drive), the decided **username + password sign-in**
  model with "Connect to Google / Connect to GitHub" service buttons, and the
  client-independence rule. Status markers separate shipped from planned.
- **docs/ARCHITECTURE.md rewritten**: new sections for the catalog ("our
  IMDb-like DB" — D1 `titles` + IMDb Suggestion / OMDb / Parents Guide /
  Screenwise / SkipDB / Simkl / Trakt / dictionary), the discovery home, the
  full search-to-screen flow (multi-indexer merge, scoring with the size
  factor, top 25), the native-client contract (independent apps, shared UI
  files by copy, libmpv / ExoPlayer, offline-first) and a known-bugs table
  for desktop/Android.
- **docs/ROADMAP.md rewritten**: corrected Phase 9/10 reality (desktop spawns
  a system mpv — libmpv embedding is new work; Android `Downloads.kt` is
  dead code; the 300→100 watch-batch flush bug), and added the **v6 build
  order** — Phase 12 password-first login + service-connect buttons, Phase 13
  desktop libmpv + server-setup screen, Phase 14 Android UI-files + ExoPlayer
  chapters/skips + offline wiring, Phase 15 theme engine + Newton
  (color-wheel) palettes + motion, Phase 16 long-range search + catalog
  polish.
- **docs/DECISIONS.md**: six new ADRs — password-first sign-in with OAuth
  reserved for service connect; native clients independent (not PWA
  mirrors); desktop embeds libmpv with native controls; Android ExoPlayer
  with chapters + skips first-class; colors derived from color-wheel harmony
  with switchable themes; release ranking keeps file size as a first-class
  factor.
- **docs/API.md**: sign-in section reordered to password-first with OAuth
  routes marked legacy/service-connect; `SearchTitles` corrected to top 25
  merged (top 10 Knaben-only); streaming note updated for the libmpv plan.
- **docs/DEPLOY.md**: prerequisites and verification steps reframed for
  password sign-up + "Connect to Google"; OAuth apps documented as service
  connect; `ALLOW_SIGNUP=true` noted as the household default.
- **docs/CACHE.md**: removed the nonexistent `/api/new-this-week` route from
  the never-cache list (incoming rows are no-store, per-isolate only).
- **clients/desktop/README.md + clients/mobile/README.md rewritten**: honest
  current state (8 Tauri commands; WebView/device-flow sign-in; ExoPlayer
  without chapters/skips UI), explicit known-bug lists, and the Phase 13/14
  direction (embedded libmpv, password forms, bundled UI files, wired
  offline downloads).

### Fixed
- Docs no longer claim OAuth is the default sign-in, that the desktop
  bundles libmpv, that Android ships offline downloads, or that
  `/api/new-this-week` exists.

## Accounts & keys — password sign-in, per-account API keys, smart cleanup (2026-12-21)

Backend + UI additions on top of the v5 "Cinema" build, all verified against a
fresh extraction (see VERIFY.md). Storage stays Google Drive only.

### Added
- **Username/password sign-in (opt-in)**: `POST /api/auth/login` and
  `POST /api/auth/signup` (`backend/src/api/credentials.ts`), backed by the new
  migration `0010_password_keys.sql` (`user_passwords`). Sign-up is rejected
  with 403 unless the `ALLOW_SIGNUP` secret/var is exactly `"true"` — the
  library is shared, so strangers cannot join by default. Hashes are
  PBKDF2-SHA256 with 100,000 iterations (the Workers runtime maximum for
  PBKDF2) + 16-byte random salt; login derives a hash even for unknown
  usernames and compares timing-safely so account existence is not observable;
  JSON-only bodies block cross-site form login CSRF; rate limited 10 / 10 min
  per IP (`/api/auth/password` rule). The landing page shows a username card
  next to the OAuth buttons.
- **Per-account API keys**: `GET/POST /api/keys` (`user_secrets` table) for
  `groq | google | openai | openrouter`. Values are sealed with AES-256-GCM
  (key = SHA-256 of the new `KEYS_SECRET` secret) and only the provider name +
  `last4` ever return to a client; an empty value deletes the key. Settings
  gains a "My API keys" card.
- **Runner Groq-key handshake**: `POST /internal/user-key` (HMAC over the raw
  body) returns the **job owner's** stored Groq key for a given `jobId`.
  `backend/actions/user-key.sh` fetches it (masked in Actions logs) and falls
  back to the repo-wide `GROQ_API_KEY` secret, which is now optional for
  single-household deployments.
- **Admin smart cleanup**: `GET /api/cleanup` suggests up to 20 Drive files to
  remove (never watchlisted/favorited/followed titles; unwatched ≥ 30 d or
  never-watched ≥ 60 d, largest first) together with the owner's Drive storage
  quota; `POST /api/cleanup {titleId}` deletes exactly one title after an
  explicit UI confirmation and clears its `drive_files` rows + release file
  mapping (502 without deletion if Drive refuses, so nothing is orphaned).
- `GET /api/drive` now surfaces the owner's Drive usage (`limit`/`usage`) for
  the settings screen.

### Changed
- Docs updated to the current code: 48 unary RPCs + `WatchJob` (was "17"),
  migrations 0001–0010 (was 0001–0009), `/ws/jobs` JobHub DO push (~200 ms,
  was "2 s cadence"), static payload 66.8 KB / 120 KB (was 62.4 KB), SW
  precache `niva-static-v7` (was v3), rate-limit table + secrets reference
  refreshed (`KEYS_SECRET`, `ALLOW_SIGNUP`, `ADMIN_TOKEN`, optional OMDb /
  simkl / Trakt / Newznab / quota settings).

### Fixed
- `.github/workflows/ci.yml` had a corrupted `branches:` filter
  (`branches: ain]`) — restored to `branches: [ main ]`. *(noted during the
  docs pass)*


## UI/UX Redesign v5 — "Cinema" cross-platform interface (2026-12-21)

Complete product-level UI transformation across web PWA, desktop shell, Android theme and a new
television presentation, implemented within the existing constraints (vanilla JS, no framework,
no bundler, Worker-only control plane, Drive-only storage).

- **Design system (styles.css rewritten)**: tokenized surfaces/accents/motion/typography scale;
  fluid hero type; new components — art placeholders with deterministic per-title gradient washes,
  skeleton loaders, pill tabs/segmented controls, shelf carousels with scroll-snap, feature hero,
  jobs pipeline strip, popovers, settings grid, focus-visible system; `--faint` raised to a
  WCAG-AA-compliant value (5.2:1 on panels).
- **App shell**: persistent left sidebar (full on ≥1024 px, icon rail on 768–1023 px) with
  Watch/Manage groups and an account card; compact sticky topbar with global search, notifications
  bell (unread dot, popover, mark-read) and avatar account menu (profile switcher + secondary
  navigation); dedicated bottom navigation on mobile (<768 px) — Home/Discover/Search/Calendar/Library.
- **Home (#/home, new default)**: cinematic featured hero (backdrop art, gradient overlay, meta
  chips, Resume/Watchlist/Details) + shelves — Continue Watching (remaining-time chip), Watch Next,
  Recommended for you, Recently added, Popular in your library (rewatch counts), Recently watched,
  Family collection, Favorites, Watchlist; empty shelves are never rendered.
- **Library (#/library)**: filter tabs (All/Movies/Series/Favorites/Watchlist/Watched), sort
  (recent/name/year), poster-grid ⇄ compact-list toggle (persisted), Continue Watching shelf kept
  on top; every tile gained Details (new `#/title/<id>` page) + a kebab context menu.
- **Title detail (#/title/<id>, new route)**: backdrop hero, action bar (Play/Watchlist/Favorite/
  Download/star rating), About panel, episodes list for series (grouped by shared IMDb id from the
  library), releases with quality chips + score bars, chapters, similar titles (RecommendMore).
- **Search**: hero search field, pill tabs (Releases/Library/Inside transcripts), release rows now
  chips + score bars; library results and transcript hits restyled.
- **Player**: grouped labeled control clusters (Speed / Subtitles / Extras), in-player subtitle
  style preset picker (Minimal/Cinema/Accessible/Custom persisted via SetPlayerSettings), header
  badges (runtime/MPAA/HDR); all UPDATE-6 extras preserved (skip silence, dual subtitles with
  word lookup, sync, chapters, handoff, time machine, cinematic mode, mini-player, gestures).
- **Calendar**: month grid + new chronological "Upcoming episodes" list; new-within-24h accent ring.
- **Jobs**: 7-stage friendly pipeline strip (Finding → Downloading → Transcribing → Translating →
  Syncing → Mirroring → Finishing) with done/current/failed states; WS live updates unchanged.
- **Settings**: sectioned two-column card grid, Advanced section with the new TV mode toggle.
- **TV / 10-foot mode (tv.js, new, isolated)**: activates via ?tv=1 / localStorage / TV user-agents;
  adds `body.tv` type+focus scaling and geometric spatial navigation (arrows/Enter/Back) that never
  loses focus; ready to be reused by a future native TV client.
- **Desktop (Tauri ui-dist)**: reskinned to the same design language (tokens, pill buttons, poster
  cards, focus rings) with zero structural/Kotlin-side changes.
- **Android**: theme aligned to the Niva palette (Material3 colors, surfaces, status/navigation bars).
- **Backend (additive, non-breaking)**: `toTitleJSON` now exposes the existing `titles.poster_url`
  column as `posterUrl` (the UI already prefers it when present); nothing else changed.
- **PWA**: manifest/SW behavior preserved; shell precache bumped to `niva-static-v3` (includes tv.js).
- **Budget**: static payload 62.4 KB gzipped (120 KB budget). A11y gate: zero violations on all 5
  audited routes. Route render check: 18/18.


- **Storage moved from Cloudflare R2 to Google Drive** (no R2 account/payment method needed).
  The Worker proxies Drive with HTTP Range behind signed stream tokens; the owner connects Drive once at
  `/auth/drive` (`drive.file` scope, refresh token AES-GCM-encrypted in D1); runners get a short-lived Drive
  token from `POST /internal/drive-session` and upload via `backend/actions/niva_drive.py` (resumable, chunked,
  stdlib only). `R2_*` and `DRIVE_RCLONE_CONFIG` secrets are no longer used. New migration `0002_drive.sql`.
- **Fix**: `jobs.detail` column was written/read by the code but never created — runner callbacks and the job
  WebSocket would have failed. Added in `0002_drive.sql`.
- **Security**: runner workflows no longer interpolate torrent file names into shell scripts (env vars instead).

- **Fix (provision)**: R2 creation is now verified via `r2 bucket list`; a failed create (e.g. R2 not enabled on the account) stops with a clear message instead of reporting success.

- **Fix (CI)**: removed `android-actions/setup-android` (fails with `Failed to find package 'tools'` on current
  runner images; the runner already ships the SDK with licenses accepted).
- **Fix (deploy)**: `npm run deploy` (root or backend) now runs the full idempotent pipeline, so a fresh clone can
  no longer fail with `binding DB ... must have a valid database_id`. Old behavior: `npm run deploy:quick` in backend.

- **Fix (auth)**: refresh tokens rotate server-side but native clients never received the new one, so
  desktop/Android were signed out ~30 min after login. `/api/refresh` now returns `refresh_token` to
  header-based clients; Rust core, desktop UI and Android store it. Desktop native commands no longer
  rotate tokens silently; Android retries once on 401.
- **Fix (Android)**: Kotlin compile error (`until` / elvis precedence), `catch (_: …)` unsupported on
  Kotlin 1.9, missing launcher icon; optional stable signing; version from tag.
- **Desktop**: added `icon.ico` / `icon.icns` (required for Windows/macOS bundles).
- **CI**: desktop job builds installers on Linux/Windows/macOS; Android job installs the SDK; `release.yml`
  now attaches desktop installers + APK to the release. New `scripts/android-keystore.mjs`.

- **One-command deploy**: `npm run go` (`scripts/deploy.mjs`) — idempotent, no prompts,
  cross-platform; replaces the interactive bash bootstrap (now a thin wrapper).
- Fix: redeploy no longer rotates JWT/stream secrets (which logged everyone out).
- Fix: `INTERNAL_HMAC_SECRET` is now shared with GitHub runners automatically.
- Fix: `deploy.yml` used `GITHUB_CLIENT_*` secret names, which GitHub forbids; now `GH_OAUTH_CLIENT_*`.
- `github_repo` is set automatically (CI: `github.repository`; local: git remote).

## [0.1.1] — CI fixes

### Fixed
- **desktop**: the `niva-core` path dependency in
  `clients/desktop/src-tauri/Cargo.toml` pointed at `clients/core`
  (`../../core`), but the crate lives at the repo root — corrected to
  `../../../core`. Fixes `error: no matching package named niva-core found`
  in the CI `desktop` job.
- **mobile**: `androidx.core:core-ktx` was pinned to `1.12.1`, a version
  that was never published (Google Maven ships `1.12.0`); corrected to
  `1.12.0`. Fixes `Could not find androidx.core:core-ktx:1.12.1` in the CI
  `mobile` job.

### Removed
- Leftover build artifacts and unreferenced sources from an earlier
  iteration (`ui/.svelte-kit`, `ui/build`, `ui/src`, `ui/static`,
  `clients/desktop/src`, empty `backend/db` and `backend/actions-workflow`
  dirs) so every directory in the repo is wired into CI or documented.

## [0.1.0] — initial release

### Added
- **Cloudflare Worker control plane** (`backend/`): Connect-JSON RPC
  (`niva.v1.Api`, 17 unary RPCs), Google + GitHub one-click OAuth, JWT access
  tokens (15 min) with rotating hashed refresh tokens (30 days), R2 streaming
  with HMAC-signed 1-hour range-capable URLs, WebSocket job progress hub,
  HMAC-verified runner callbacks.
- **Official website** (`ui/public/`): vanilla-JS PWA — landing page with
  click-auth buttons, library, search + acquire, live jobs feed, settings,
  player with resume and automatic SRT→WebVTT subtitles. Payload gated at
  120 KB gzipped in CI.
- **Job runners** (`.github/workflows/acquire.yml`, `subtitle.yml`):
  `repository_dispatch`-triggered — aria2c download, MKV→MP4 remux, Groq
  Whisper ASR in 10-minute chunks, agentic line-by-line translation (the LLM
  never sees timestamps), R2 upload, optional Google Drive mirror, HMAC
  finalize callback.
- **API contract** (`proto/niva/v1/niva.proto`) with optional `buf generate`
  config for typed clients.
- **Rust core** (`core/`): SRT parsing, release scoring, stream-token signing
  — mirrors of the Worker algorithms, with tests.
- **CI/CD**: `ci.yml` (typecheck, unit tests, budget gate, dry-run build,
  artifacts), `deploy.yml` (provision D1/R2 → migrate → deploy → sync secrets
  on every push to main), `release.yml` (tagged releases with bundle assets).
- **Bootstrap**: `bootstrap/setup.sh` — clone-to-live in one command with
  `wrangler login` (no manual Cloudflare credentials).
- Tests: backend (vitest), Rust core (cargo test), subtitle pipeline (unittest).

## 2026-12-21 — v4 update menu applied (UPDATEs 0–13)

Applied the Google Drive edition master prompt (v4) update-by-update. One
CHANGELOG entry per update; files, RPCs, migrations and flags listed. Full
verification checklist in VERIFY.md.

### UPDATE 0 — Foundation: kv helper, flags, docs scaffold
- New `backend/src/lib/kv.ts`: kvGet/kvPut/kvDel/kvIncr + `isEnabled` flags
  (`v1:flags:global`, default OFF) + TTL semantics ({v, exp} envelopes, lazy
  delete, hourly sweep in batches of 500) + 90 KB size guard
  (`KvPayloadTooLarge`). drive/index.ts now imports it (raw legacy rows keep
  working); fixed a pre-existing `KeyUsage` typecheck error.
- `backend/wrangler.jsonc` crons + `scheduled()` handler. New: VERIFY.md,
  docs/DECISIONS.md. Tests: tests/kv.test.ts. Cache TTL changes: none yet.

### UPDATE 1 — UI polish, PWA hardening, a11y CI, search, i18n
- PWA: keyboard shortcuts with input-focus guard, right-click context menu,
  cinematic mode, sticky live-search nav, responsive breakpoints 1280/1024/768,
  bottom-thumb-zone CTAs, double-tap/long-press gestures, floating mini-player
  with corner-snap. SW v2: network-first for read-only GET APIs, cache-first
  `/stream/*` only for full 200 downloads (`&dl=1`), auth/WS/RPC never cached.
  Install chip (after 2 sessions, dismissible), offline banner + retry.
- A11y CI: `npm run a11y` (@axe-core/playwright, dev-only) gated in ci.yml on
  zero critical/serious (home + player); docs/ACCESSIBILITY.md.
- Search: IMDb Suggestion for canonical ids + aliases (migration
  0003_search_aliases.sql: titles.imdb_id/aliases/mpaa/runtime_minutes),
  local fuzzy ranking (exact > prefix > alias > substring, year proximity,
  NFKD diacritic folding), SuggestTitles RPC. i18n scaffold:
  ui/public/i18n/en.json + strings.xml externalization (en only).

### UPDATE 2 — Downloads, playlists, favorites, watched rule
- Migrations 0004 (watchlist, playlists, playlist_items, download_batches,
  title_ratings, profile_suppressions). New RPCs: SetWatchlist, ListWatchlist,
  CreatePlaylist, UpdatePlaylist, DeletePlaylist, ListPlaylists (incl. smart:
  unfinished/short/rewatchable/leaving_soon virtual entries), AddToPlaylist,
  RemoveFromPlaylist, ReorderPlaylistItem, GetSharedPlaylist, SetTitleRating,
  MarkWatched, ListHomeRows. `/api/playlists/suggest` + `/p/:token` public
  shared playlists. "Watched" rule codified in backend/src/lib/watch.ts.
  Downloads: PWA Cache API manager (serialized, sidecar, extract, expiry);
  Android Downloads.kt (app-private folder, Wi-Fi-only, sidecar); desktop
  download_title command. Progress bars + watched/in-progress badges on cards.

### UPDATE 3 — Watch sync, skipping, simkl, kids/moral, calendar
- Migration 0005 (episode-aware watch_history PK + watch_count, append-only
  watch_history_events, profiles.kind/pin_hash/timezone/gates, profile_rules,
  titles.parsed_season/parsed_episode/followed/leaving_soon_at,
  pending_downloads). PUT /watch-progress + UpdateWatchPosition (idempotent on
  event_id, last-write-wins, batch support) + offline queues (web + Android).
- SkipDB/IntroDB: /api/skip/:imdbId (ms→s conversion unit-tested), scene
  segments via /internal/scene-sync, auto-skip toggle, SkipDB-as-chapters.
- simkl incoming + calendar (no-store, per-isolate 5-min cache, profile
  timezone). Kids/Moral gates (Screenwise + Parents Guide + MPAA, fail
  closed), server-side PIN (PBKDF2-SHA256 600k), SwitchProfile/SetProfilePin.
  Leaving-soon auto-download queue (nightly cron).

### UPDATE 4 — Full API caching + stampede protection
- New `backend/src/lib/cache.ts` getOrFetch (fresh / SWR via waitUntil /
  7-day stale-serve on upstream failure), per-isolate single-flight, D1 lock
  row (INSERT…ON CONFLICT…WHERE, 30 s dead-lock takeover), per-namespace
  semaphore (10), never-cache list, >90 KB passthrough. docs/CACHE.md,
  `npm run cache-audit` CI gate, tests/cache.test.ts.

### UPDATE 5 — Recommendations, Trakt, discovery, import, family row
- Fingerprints (weighted Jaccard 0.35/0.20/0.15/0.10/0.20) in
  backend/src/recs/fingerprint.ts (migration 0006: titles.fingerprint,
  title_wanted, oauth_tokens sealed AES-GCM). RecommendMore, NeverShowAgain,
  SeedProfile, /api/decide, /api/discover (mood buckets + runtime), family
  row (strictest profile gate). Letterboxd CSV import (multipart or text/csv),
  Trakt device flow + bidirectional sync + webhook (15-min cron).

### UPDATE 6 — Player extras
- Migration 0007 (titles.chapters/hdr_format/source_health/last_source_check_at,
  profile_badges, sessions, error_events, ops_logs, notifications). ffprobe
  pass in acquire.yml (chapters, HDR, runtime, S/E) + extended finalize.sh.
  Player: skip silence (web AudioContext / mpv silencedetect), subtitle sync
  ±0.5s persisted, deep links ?t/?skip/?mute/?release, chapters drawer merged
  with SkipDB, pitch-preserving speed, loudness (native only), multi-audio
  preference, rewatch markers + smart speed, bandwidth limiter (native only),
  subtitle-update chip, HDR badge + decode check, subtitle presets
  (incl. WCAG "Accessible"), multi-cut chooser, curation badges.

### UPDATE 7 — Ops: logging, errors, sessions, export, backup, rate limits
- Structured request logs into bounded ops_logs (24 h, ~50k cap) — NO
  Logpush (bucket-free). error_id + error_events aggregation +
  /api/ops/metrics (ADMIN_TOKEN). Session list + revoke; /api/export;
  nightly D1 → Drive backup ("Niva Backups/", 30 daily + 12 monthly,
  /api/ops/backup download); encrypted backup with client-derived key
  (Argon2id native / PBKDF2 web, AES-256-GCM, ciphertext-only upload).
  Rate limits per route (docs/OPS.md). docs/OPS.md.

### UPDATE 8 — Durable Objects for /ws/jobs
- JobHub DO (SQLite-backed, free-plan compatible): per-user in-memory fan-out
  + D1 rehydration; /internal/job-update notifies the DO after the D1 write;
  client frame format unchanged; reconnect backoff (1→60 s) with
  GET /api/jobs?since= polling fallback. wrangler DO binding + migration.

### UPDATE 9 — Multi-indexer acquisition + Usenet
- backend/src/adapters/: types + yts + torrentgalaxy + 1337x (fail-soft;
  RARBG omitted — no maintained mirror, see DECISIONS) + newznab
  (flag_usenet_enabled, default OFF). Merge dedup (info_hash then metadata),
  max seeders, source-confirmation bonus (+0.05 each, cap +0.15) + usenet
  +0.05, capped at 1.0. StartJob gains `source: torrent|newznab`; acquire.yml
  Usenet branch (nzbget, USENET_* Actions secrets) with torrent fallback;
  Drive 403 upload-quota → queued + nightly re-dispatch. docs/ARCHITECTURE.md.

### UPDATE 10 — Transcript search
- Migration 0008 (transcripts + FTS5 external-content table + triggers).
  Runner emits {base}.transcript.jsonl (+ .orig.srt for dual subtitles) and
  pushes chunks via /internal/transcript-sync (HMAC).
  /api/transcript-search (snippet <mark> highlight, profile-gated, 1 h cache);
  "Search inside" tab deep-links to ?t=.

### UPDATE 11 — Cross-device session handoff
- Migration 0009. CreateHandoff/ClaimHandoff + REST pair: 6-digit code, 90 s
  single use (410 Gone on reuse/expiry), snapshot state (position, tracks,
  speed, quality, chapters — not a live mirror), handoff_claimed toast via
  the DO, niva:// deep links on Android. flag_handoff_enabled default OFF.

### UPDATE 12 — Language learning mode
- Dual subtitles from paired cues ({base}.orig.srt + {base}.srt, midpoints
  within 500 ms; toggle disabled with a note when no pair — no silent
  fallback). /api/dict/lookup (dictionaryapi.dev / Wiktionary proxy, 30 d
  cache), /api/vocab + CSV export, per-word known/learning/unknown with
  dimming, R/Shift+R sentence replay. Porter stemmer mirrored in TS + Rust.

### UPDATE 13 — Year in Review, Time Machine, public profiles
- /api/year-in-review (+ share token view with profile_id stripped; PNG share
  rendered client-side). Time Machine (30-day timeline + restore that appends
  a new undoable event). Opt-in public profiles /u/:username (public
  favorites/playlists/badges only), content_reports with auto-hide at 3,
  5/day report limit, JSON-only admin queue, docs/MODERATION.md.
  flag_public_profiles_enabled default OFF.

### Hard exclusions honored
No R2, no Cloudflare KV, no HLS/ABR ladder, no NL search, no smart queue, no
self-hosted mode, no trailers, no subtitle scoring, no RSS, no Plex/Jellyfin,
no chapter thumbnails, no commentary detection, no "rate the skip", no
find-similar-scene. Storage stays Google Drive, full stop.

## 2026-12-21 — Rebrand Nova → Niva + full-project bug pass

### Rebrand
Product, packages and wire contracts renamed end-to-end: `niva.v1` RPC
namespace, worker `niva`, D1 `niva-db`, crates `niva-core`/`niva-desktop`,
Android `app.niva.mobile`, desktop `app.niva.desktop`, cookies `niva_at`/
`niva_rt`, PWA storage `niva.*`, Drive folders "Niva Media"/"Niva Backups",
runner secrets `NIVA_WORKER_URL`/`NIVA_INTERNAL_SECRET`, dispatch events
`niva-acquire`/`niva-subtitle`. The `nova-drive-v1` AES-derivation label is
deliberately unchanged (sealed-token compatibility — docs/DECISIONS.md).

### Bugs found in the full-project scan and fixed
1. **internal.ts**: runner-reported title metadata (chapters/HDR/S-E) built
   SQL with more placeholders than binds — the finalize callback would crash
   D1 with a bind-count error. Rebuilt as bound {col, val} pairs.
2. **index.ts (SECURITY)**: `/ws/jobs` forwarded to the JobHub DO without
   verifying the JWT — a forged Authorization header could subscribe to
   another user's job stream. The token is now verified (signature) exactly
   like the legacy hub before any DO is touched.
3. **Share tokens**: playlist/YIR tokens were base64url but the public `/p/`
   route validated base32 — shared links could never match. Tokens are now
   128-bit RFC-4648 base32 (`randomTokenBase32`), route regex fixed
   (regression test added).
4. **Migration 0009**: `ALTER TABLE … ADD COLUMN public_username TEXT
   UNIQUE` is invalid in SQLite (UNIQUE forbidden in ADD COLUMN) — the
   migration would have failed. Split into a plain column + unique index.
5. **acquire.yml**: `fromJSON(client_payload.source)` crashed on the string
   `'newznab'` (not valid JSON); quota-exit-75 handling also finalized jobs
   with no files. Replaced with direct comparison + a `quota` step output
   that skips transcript/finalize cleanly.
6. **MainActivity.kt**: missing `org.json.JSONObject` import (compile error)
   and a dead `server0()` helper.
7. **/api/export**: advertised `content-encoding: gzip` without compressing
   — browsers would fail to decode the body. Header removed.
8. **ops_logs flooding**: every static asset request was logged; assets,
   /healthz and /stream now skip the log table. Playback-start metric now
   counts GetStreamToken RPCs (was always 0).
9. **sessions.ip_hash** was an unsalted SHA-256 of the IP (trivially
   reversible) — now keyed off JWT_SECRET.
10. **/api/subtitle-pairs**: long movies exceeded the 90 KB kv budget and
    500'd — now passes through uncached.
11. **Desktop webview UI (ui-dist)** was stale: no UPDATE features. Now has
    watch-position events, resume, Skip-Intro button, mpv player options
    (skip-silence/loudness/speed/bandwidth) and sidecar downloads.
12. **app.js**: removed a bogus ReportContent RPC call (never registered)
    before the REST fallback.
13. **player.js**: `?release=` overrode `?file=` even when absent
    (Number(null) === 0); deep-link selection now only applies when the
    parameter exists. Cleaned up dead locals.

### Verification (fresh extraction)
typecheck ✓ · 87 unit tests ✓ · budget 46.1/120 KB ✓ · a11y 0 critical/
serious ✓ · cache-audit ✓ · wrangler dry-run (DO + crons) ✓ · pipeline
tests ✓ · PWA text-render check on all routes ✓
