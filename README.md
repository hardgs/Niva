# Niva

**Your personal IMDb + streaming service — discover titles, grab the best release with AI subtitles, watch anywhere.**

> **2026-12-23 — v54 UI/UX transformation.** Researched six streaming
> platforms (`docs/UI_RESEARCH.md`), wrote the design system
> (`docs/UI_DESIGN_SYSTEM.md`), audited every screen (`docs/UI_AUDIT.md`) and
> verified the result in Chromium (`docs/UI_VERIFICATION.md`): 154
> viewport-route checks, 27 axe checks and 7 themes with 0 problems. Highlights:
> height-capped hero (46 % of the screen instead of ~64 %), ranked Top 10 row,
> poster cards and clear filters in Discover, library name filter, a real
> Downloads center with failed/expired/cancelled states and Retry, a proper
> About card and Parents guide (7 categories with severity), live Appearance
> Studio preview, 24px seek bar, focusable poster links for TV/keyboard, and
> 4K scaling. Screenshots: `docs/screenshots/v54-*`.

> **2026-12-23 — v53 verification and fixes.** Verified the backend against a
> real local Worker (50/50 smoke checks) and the Rust core (25/25 tests).
> Fixed a real bug: new accounts had no profile, so profile-scoped writes were
> lost; sign-up, login, watch and RPC calls now ensure a default "Main"
> profile and adopt old empty-profile rows. The last profile can no longer be
> deleted. Added a "Premium Finish" CSS layer in `ui/public/styles.css`
> (research in `docs/RESEARCH.md` §8). The Android APK build did not finish in
> this environment, and the v53 CSS was not checked in a browser yet. See
> CHANGELOG v53, VERIFY v53, `docs/AUDIT.md`.

> **2026-12-22 — v52 general platform pass.** Niva is a general media platform:
> the separate Anime section is removed (`#/anime` redirects to Discover) and
> anime stays as compact shelves inside Home and Discover plus an "Anime"
> media-type pill on Discover. Home puts Continue Watching under the hero;
> Discover and Library remember their filters; `/api/discover` returns `kind`;
> axe-core WCAG A/AA checks pass with 0 violations on 9 routes; TV mode keeps
> focus on the hero action after every render. Research notes in
> `docs/RESEARCH.md`, CHANGELOG v52, VERIFY v52.

> **2026-12-22 — v51 UI round.** Collapsible sidebar with a Profiles route,
> Home hero carousel, rebuilt Discover (type pills, text filter, quick filters,
> upcoming hero and shelves; the separate Anime hub from this round was removed
> in v52), Library watch diary from real
> watch history, debounced search with recent searches, Profiles picker,
> Appearance Studio theme cards with Sunset and Forest themes and accent
> presets, and player fixes (missing icons, Escape order, auto-hide focus).
> Fixed a blocking `titleCache is not defined` error on Home/Library. Verified
> in Chromium at 8 viewports against the stub API; screenshots in
> `docs/screenshots/v51-*.png`. See CHANGELOG v51 and VERIFY v51.

> **2026-12-22 — v50 applied (audit pass).** Content gate rewritten (explicit
> category rules, fail-closed unknown data, warning mode), 12 missing RPC
> schemas added to `wire.json` + `.proto`, anime fairness in `/api/coming`,
> TMDB posters written to `titles.poster_url`, Parents Guide card with 7
> categories, Appearance Studio (accent/density/poster size/radius/text size/
> motion + reset), a deep-navy indigo/violet "Nova" identity layer with a new
> Aurora theme, and shallow/sparse GitHub Actions checkouts. See
> `docs/AUDIT.md`, CHANGELOG v50 and VERIFY v50.

> **2026-12-23 — v49 applied (recommendation intelligence).** **TMDB is now
> the primary metadata provider** (Worker secret
> `TMDB_API_READ_ACCESS_TOKEN`; OMDb demoted to an optional fallback),
> **recommendations got a real engine**: per-profile taste vectors with
> time-decay, weighted multi-dimension scoring, MMR diversity re-ranking and
> data-derived explanations — plus a **first-time personalization wizard**
> (`#/onboarding`, optional, per-profile, resumable) and **honest home
> shelves** ("Recommended for you" only when it is actually personalized).
> The storage architecture is now **real-Cloudflare**: an actual Workers KV
> namespace (two-tier with D1, auto-provisioned, optional), Cache API for
> public GETs, background TMDB enrichment jobs, and an admin diagnostics
> report (`/api/ops/diagnostics`). See CHANGELOG v49 and VERIFY v49.
>
> **2026-12-22 — v48 applied (product-spec pass).** Range-aware **cache
> while streaming** (bounded byte-range cache behind a real on/off setting),
> a **first-class Storage manager** (per-category sizes, scoped clear
> buttons), **native proxy + insecure-TLS settings** (default OFF, one
> shared network rules engine for RPC *and* downloads), **performance
> profiles** (Battery Saver / Balanced / Quality), and the three primary
> sections — **Discover · Library · Downloads** — now lead the navigation.
> See CHANGELOG v48 for what exactly changed and VERIFY v48 for the checks
> that ran.
> Niva is *not* a "Google Drive watcher". Google Drive is only the storage. The product is an **IMDb-like catalog backed by
> many metadata APIs**, a **Netflix-style home full of discovery shelves**, a
> **smart torrent search that ranks the best file (file size matters)**, a
> **download → transcribe → AI-translate → Drive pipeline with AI subtitles**, and
> **three independent clients** (web PWA, desktop with embedded libmpv, Android
> with Media3/ExoPlayer) that are offline-first and are **not mirrors of the PWA**.
> Sign-in is **username + password** — the Google / GitHub OAuth *login*
> routes and buttons are **removed from the code**; Google / GitHub appear
> only as one-click **"Connect to…" service buttons** (storage, runners) in
> Settings. This file matches the shipped code (see docs/ROADMAP.md for what
> is next).

## What Niva is

Niva is a monorepo with one backend (a Cloudflare Worker: catalog, auth, RPC,
streaming, job orchestration) and **three independent clients**:

1. **The catalog (our IMDb-like DB)** — every title lives in D1 (`titles`, with
   aliases, ratings, fingerprints, TMDB ids, real keywords, chapters, releases)
   and is enriched by many APIs: **TMDB (PRIMARY — details, genres, real
   keywords, credits, certification, discovery, images via its CDN; v49)**,
   IMDb Suggestion (canonical tt ids + posters), TVMaze (episodes), OMDb
   (optional fallback: MPAA + legacy fingerprints), Screenwise (age safety),
   SkipDB/IntroDB (intro/recap/outro segments), Simkl + Trakt (air dates,
   history sync), dictionaryapi.dev/Wiktionary (language learning).
2. **Discovery + real recommendations (v49)** — the home screen is built like
   Netflix: a featured hero plus shelves (Continue Watching, Watch Next,
   Recommended for you, Recently added, Popular, Recently watched, Family
   collection, Favorites, Watchlist, Coming soon, New this week, Finish
   tonight). "Recommended for you" is genuinely personalized: a per-profile
   taste vector (ratings, completions, watchlist, favorites, abandoned starts,
   onboarding answers — time-decayed) scores every title's TMDB-stable
   fingerprint, an MMR re-ranker keeps the shelf diverse, and every tile
   carries a data-derived explanation ("Because you enjoy horror titles").
   The optional **first-run wizard** (`#/onboarding`) seeds the taste profile
   in about a minute; Settings can re-run or reset it per profile at any
   time. `/api/discover` mood buckets and Decide-for-Me flow through the same
   engine. **Coming worldwide** and **Anime coming** are keyless and always
   on: TVMaze schedules across US/GB/JP/KR markets plus the AniList airing
   schedule — every simulcast episode with a second-accurate live countdown.
3. **Smart acquisition** — search scans 18 indexers at once (Knaben, YTS,
   TorrentGalaxy, 1337x, nyaa, Internet Archive, EZTV, The Pirate Bay,
   Torlock, The Black Hole Bay, Torrentio, … optional Usenet), merges and
   dedupes everything, and **ranks candidates by a score that weights file
   size, codec and seeders**: `0.40·HEVC + 0.25·1080p + 0.20·seeders +
   0.15·size ≤ 8 GiB` (+ source-confirmation bonus, top 25). Every adapter is
   live-verified by `NIVA_LIVE=1 npx vitest run
   tests/indexers.live.test.ts`. **Click an episode and you get only that
   episode** — the smart filter parses every release name (SxxEyy, 1x05,
   season packs, anime absolute numbering incl. the SubsPlease `- 05
   (1080p)` / `[Show][05]` / `第05話` forms, hybrid `S2 - 10`, range batches
   `- 29-38`, daily-show dates) the way Sonarr does, separates season packs
   that contain it into their own shelf, and — for a popular airing anime —
   opens the pack's REAL metainfo and pins the exact inner file (file index
   for aria2c `--select-file`). S02+ anime clicks resolve their flat absolute
   episode number server-side (TVMaze season lengths, cached 30 days).
   You pick the release you want.
4. **The pipeline** — with one click (and an optional **AI subtitle** toggle):
   download the file → transcribe the audio (Groq Whisper, 10-minute chunks) →
   agentic AI translation (the LLM **never sees timestamps**) → upload to
   Google Drive → done. Watch it streamed, download it for offline, or just
   prepare it on Drive for later.
5. **Watch anywhere** — web player (progressive HTTP + Range seeking), desktop
   (**libmpv embedded, with its own native controls**), Android
   (**Media3/ExoPlayer, chapters + skip segments**). All three sync positions,
   favorites, watchlists and playlists; all three can download and play offline.

```
                 ┌──────────────────────────── the backend (one Worker) ───────────┐
 metadata APIs ─▶│ catalog (D1)   auth (user+pass)   RPC /niva.v1.Api/* (48+stream)│
 IMDb · OMDb ·   │ discovery rows   smart search + ranking   job orchestration     │
 Screenwise ·    │ /stream/*  signed URLs   /ws/jobs live progress   /internal/*   │
 Simkl · Trakt   └────────────┬─────────────────────────────────┬─────────────────┘
                              │ protobuf RPC + REST + WS        │ repository_dispatch
              ┌───────────────┼───────────────┐                 ▼
        web PWA        desktop (Tauri 2)   Android       GitHub Actions runners
        (PWA, SW       (libmpv embedded,   (ExoPlayer,   download → transcribe →
        offline)        native controls)    skips)        AI translate → Drive
                              │                 │
                              └── offline downloads (sidecar download.json, LWW sync)
                                        ▼
                                 Google Drive "Niva Media" (owner's storage, drive.file scope)
```

## Signing in (shipped)

- **Platform login = username + password. Period.** No Google button, no GitHub
  button — the OAuth login routes (`/auth/google`, `/auth/github`) and their
  UI were removed from the code.
- **Service connect = one click, official pages.** A **"Connect to Google"**
  button opens Google's official consent page and links the Drive storage that
  holds your media (`drive.file` scope — Niva only sees files it created).
  A **"Connect to GitHub"** button (`/auth/github/connect`, `repo` scope)
  seals a per-account runner token in D1 — job dispatch uses **your** token,
  with the deploy-level `GHA_TOKEN` as fallback. No hand-made tokens, no
  copy-paste secrets in the happy path. Status lives at `GET /api/connect`.
- **Native clients** sign in with `POST /api/auth/login` + the
  `x-niva-client: native` header and receive both tokens in the body
  (PBKDF2-SHA256 100k, rate-limited; open sign-up to households with
  `ALLOW_SIGNUP="true"`).
- **Themes** — four Newton color-wheel palettes (Midnight / Noir / Daylight /
  Matcha: one dominant hue, a complementary accent, analogous support, WCAG
  AA everywhere) switchable in Settings → Appearance, with a richer motion
  layer that degrades under `prefers-reduced-motion`.

## Repository layout

| Path | What it is |
| --- | --- |
| `proto/niva/v1/niva.proto` | API contract: 56 unary RPCs + `WatchJob` (delivered over `/ws/jobs`) |
| `backend/src/` | Worker: auth (password-first), protobuf + Connect-JSON RPC, D1 catalog, discovery, smart search (18 indexers + the episode pattern engine), streaming, JobHub WebSocket hub, per-account API keys |
| `backend/migrations/` | D1 schema — 0001–0014 (users, profiles, favorites, watch_history, jobs, refresh_tokens, titles, kv, drive_files + UPDATE tables + user_passwords/user_secrets + taste profiles, onboarding, rec snapshots, TMDB columns) |
| `backend/actions/` | Runner helpers: HMAC callbacks + subtitle pipeline (Groq ASR → agentic translation) + Drive uploads + per-job user-key fetch |
| `ui/public/` | Official website + web client — vanilla JS PWA, zero dependencies, no build step |
| `core/` | Rust `niva-core`: Connect client, multi-connection downloader, SQLite cache index, LWW sync, subtitle parser, release scoring, stream tokens, vocab trainer |
| `clients/desktop/` | **Tauri 2 desktop app** — own UI (`ui-dist`: connect wizard + shelves + smart search + themes) and native commands; playback via mpv with its own controls and background position sync |
| `clients/mobile/` | **Android app** — Kotlin + Media3/ExoPlayer (chapters, skip, speed), password sign-in, offline downloads and watch sync |
| `backend/scripts/sync-ui.mjs` | Copies `ui/public` into `backend/public` and each client's owned UI copy (`clients/desktop/ui-src`, `clients/mobile/app/src/main/assets/web`) — shared by copy, overridden where native wins |
| `scripts/deploy.mjs` (`npm run go`) | Clone-to-live in one command |
| `.github/workflows/` | `release.yml` (tag-only: compile + export installers), `deploy.yml` (manual one-click Worker deploy), `acquire.yml` + `subtitle.yml` (job runners, `repository_dispatch` only) |
| `docs/` | DEPLOY, ARCHITECTURE, API, ROADMAP, CACHE, OPS, ACCESSIBILITY, MODERATION, DECISIONS |

## Non-negotiable rules

1. **The Worker is the only control plane.** Clients never talk to storage or
   metadata APIs directly — only to the Worker (RPC/REST/WS/stream).
2. **Native clients are independent apps, not PWA mirrors.** They share UI
   files (copied from `ui/public`) but own their navigation, their native
   players (libmpv on desktop, ExoPlayer on Android) and their offline storage.
3. **Storage is the owner's Google Drive** (`drive.file` scope), streamed by
   the Worker with HMAC-SHA256 signed 1-hour, single-file tokens. Clients
   never talk to Google.
4. **File size matters when ranking releases.** The scorer caps at 8 GiB,
   rewards HEVC/x265 and 1080p, weighs seeders, and merges every indexer that
   confirms a release.
5. **The translation LLM never sees subtitle timestamps** — cues are stripped
   to numbered text lines and timing is re-attached afterwards
   (`backend/actions/subtitle_pipeline.py`).
6. **No third-party credentials in any client.** Clients hold only Niva
   tokens. Per-account API keys (e.g. a personal Groq key) are AES-GCM-sealed
   in D1; clients see at most the last 4 chars.
7. **Colors follow the color wheel.** Palettes are built with Newton-style
   harmony (complementary accent, analogous support) and must pass WCAG AA on
   every theme — no arbitrary hex picks. Themes are switchable.
8. **Job runners verify with HMAC signatures** (`x-niva-signature`), never
   with user tokens.
9. **Accessibility is a CI gate**: axe-core zero critical/serious,
   `prefers-reduced-motion` honored (more
   animation is welcome — it must degrade gracefully).

## Quickstart (1 line)

```bash
git clone <your-fork> niva && cd niva && npm run go
```

`npm run go` is fully automatic and idempotent: installs deps → Cloudflare
login (browser, once) → creates D1 → applies migrations → deploys → generates
secrets once → wires GitHub runner secrets if `gh` is logged in → health check
→ prints your URL.

Manual steps left (Google/GitHub dashboards have no API):
1. Register the redirect URIs it prints (Google needs `/auth/drive/callback`,
   GitHub needs `/auth/github/connect/callback`) and put the client id/secret
   in `.env.deploy` (see `bootstrap/.env.deploy.example`), then re-run
   `npm run go`. There is no login OAuth to register — the Google app exists
   only for the **Connect to Google** storage button, the GitHub app only for
   **Connect to GitHub**.
2. Open your site, create your account (first account = library owner), then
   press **Connect to Google** once and allow access. Media is stored in a
   "Niva Media" folder in your Drive. Set the Google OAuth consent screen to
   **In production** or Google expires the Drive login every 7 days.

Detailed walkthrough: [docs/DEPLOY.md](docs/DEPLOY.md).

## Development

```bash
cd backend && cp .dev.vars.example .dev.vars   # fill in for local dev
npm run dev                                    # wrangler dev (local D1 simulation)

npm run typecheck                              # tsc --noEmit (backend + tests)
npm test                                       # backend unit tests (vitest, 247)
cargo test --manifest-path core/Cargo.toml     # niva-core Rust tests
cargo build --manifest-path clients/desktop/src-tauri/Cargo.toml   # desktop shell
gradle assembleDebug -p clients/mobile         # Android debug APK (needs SDK 34)
python3 backend/actions/test_subtitle_pipeline.py   # pipeline tests (9)
python3 backend/actions/test_niva_drive.py          # Drive runner tests (4)
npm run budget                                 # static payload size report (no limit)
npm run a11y                                   # axe-core gate (dev server, zero critical/serious)
npm run cache-audit                            # getOrFetch coverage gate
node scripts/visual-check.mjs                  # 18-route render check (needs the stub server)
npm run deploy                                 # full idempotent deploy (same as npm run go)
```

## CI / CD

v7: **nothing runs on plain pushes and nothing runs on pull requests.** The
only automatic workflow is the tagged release; the deploy is a manual button.

- **Tagged versions only** (`release.yml`): `git tag v0.1.0 && git push
  --tags` compiles everything and publishes one GitHub Release with the
  worker bundle, website, API contract, desktop installers for all three
  OSes and the Android APKs — v47 ships **per-ABI APKs only**
  (`niva-<tag>-arm64.apk` + `niva-<tag>-arm.apk`, each signed; no universal
  APK). The three export jobs run in parallel with Gradle caching, so
  releases are dramatically faster.
- **Manual deploy** (`deploy.yml`, `workflow_dispatch` only): press **Run
  workflow** on `main` in the Actions tab to provision D1, migrate, deploy
  the Worker and sync secrets. Only repository secret required:
  `CLOUDFLARE_API_TOKEN`.
- **Job runners** (`acquire.yml`, `subtitle.yml`): triggered exclusively by
  `repository_dispatch` from the Worker when you start a download or
  subtitle job — never by pushes.
- Checks (typecheck, tests, budget, a11y, render check) still run locally:
  `npm run typecheck && npm test && npm run budget && npm run a11y`.
- **Android signing — every release APK is signed (v19):** the `android` job
  in `release.yml` signs all APKs no matter what. It picks its key in this
  order: 1) the `ANDROID_KEYSTORE_BASE64` / `ANDROID_KEYSTORE_PASSWORD` /
  `ANDROID_KEY_ALIAS` / `ANDROID_KEY_PASSWORD` repo secrets, 2) a keystore
  restored from the Actions cache, 3) a freshly generated one that is cached
  and uploaded as the private `android-keystore-backup` artifact. For ONE
  permanent key across all releases run once: `node scripts/android-keystore.mjs`
  (auto mode pushes the 4 secrets via the GitHub CLI — Windows:
  `winget install GitHub.cli`, then `gh auth login`; from the extracted zip
  pass the repo: `node scripts/android-keystore.mjs yourname/niva`). No gh?
  `node scripts/android-keystore.mjs --local` creates the keystore and prints
  the 4 secrets to paste at repo → Settings → Secrets and variables → Actions.
  If you skip it, download the backup artifact
  from the first release run and set the 4 secrets yourself, otherwise a cache
  eviction could produce a different key (installed apps would need a
  reinstall). Losing the key = users must uninstall before updating.

## Docs

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — the platform: catalog, discovery, watch flow, clients, threat model
- [docs/API.md](docs/API.md) — RPC + REST reference, auth flow, WS frames, stream tokens
- [docs/ROADMAP.md](docs/ROADMAP.md) — shipped status + the v6 build order (auth flip, libmpv/ExoPlayer, themes)
- [docs/DECISIONS.md](docs/DECISIONS.md) — dated architecture decision log
- [docs/DEPLOY.md](docs/DEPLOY.md) — every step of going live
- [docs/CACHE.md](docs/CACHE.md) — TTL table, never-cache list, stampede protection
- [docs/OPS.md](docs/OPS.md) — runbook: logs, errors, sessions, backups, rate limits, cleanup
- [docs/ACCESSIBILITY.md](docs/ACCESSIBILITY.md) — a11y CI gate + manual checklist
- [docs/MODERATION.md](docs/MODERATION.md) — public-surface report flow + admin queue
- [VERIFY.md](VERIFY.md) — append-only verification checklist (per update)
