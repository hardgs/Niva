# Changelog

All notable changes to Niva are documented here. Format follows
[Keep a Changelog](https://keepachangelog.com); versioning is SemVer.

## Unreleased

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
