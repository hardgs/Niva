# Niva

**Ultra-optimized media platform — one Cloudflare Worker, one command deploy, one-click sign-in.**

> **2026-12-21 — v4 update menu applied.** UPDATEs 0-13 from the Google Drive
> edition master prompt are integrated: D1 kv helper + feature flags, PWA polish
> + a11y CI + fuzzy search + i18n scaffold, downloads/playlists/watchlist/smart
> rows/watched rule, cross-device watch sync + SkipDB/simkl/kids-moral profiles
> + PIN + calendar, full API caching with stampede protection, recommendations +
> Letterboxd/Trakt imports + discovery, player extras (chapters, HDR, deep links,
> subtitle presets, dual subtitles), ops (logs/errors/sessions/export/backup/rate
> limits), JobHub Durable Object, multi-indexer + Usenet acquisition, transcript
> search, session handoff, language-learning mode, Year in Review + Time Machine
> + public profiles. See CHANGELOG.md and VERIFY.md. Storage stays Google Drive
> only - no R2, ever.


Niva is a monorepo with the backend (Cloudflare Worker: auth, API, streaming, job
orchestration) and **three clients**: the official website (a static PWA served by
the same Worker), a Tauri 2 desktop app and an Android app. Sign in with Google or
GitHub by clicking one button — no passwords, no third-party credentials in any
client, nothing to configure at runtime.

```
┌────────────────────────── one deploy (wrangler deploy) ──────────────────────────┐
│  Cloudflare Worker                                                               │
│   ├─ official website        static PWA (ui/public, <120 KB gzipped)             │
│   ├─ /auth/google|github     click-auth OAuth → JWT 15 min + refresh 30 days     │
│   ├─ /niva.v1.Api/*          Connect-JSON RPC (50+ unary RPCs, niva.proto)        │
│   ├─ /ws/jobs                live job progress (JobHub Durable Object)          │
│   ├─ /stream/*               Google Drive playback, HMAC-signed short tokens     │
│   ├─ /auth/drive             owner connects Google Drive once (drive.file scope) │
│   └─ /internal/*             HMAC-verified runner callbacks + Drive token        │
│   bindings: D1 (users/jobs/library/drive map) · ASSETS (site)                    │
└──────────────────────────────────────────────────────────────────────────────────┘
            ▲                                    │ repository_dispatch
            │ signed stream URLs                 ▼
     browsers / PWA                    GitHub Actions runners (acquire.yml,
                                       subtitle.yml): download → ASR → agentic
                                       translate → upload to Google Drive → callback
```

## Quickstart (1 line)

```bash
git clone <your-fork> niva && cd niva && npm run go
```

`npm run go` is fully automatic and idempotent (re-run it for every update):
installs deps → Cloudflare login (browser, once) → creates D1 → applies
migrations → deploys → generates secrets once (never rotated on redeploy) →
wires GitHub runner secrets if `gh` is logged in → health check → prints your URL.

Manual steps left (Google/GitHub dashboards have no API):
1. Register the redirect URIs it prints (Google needs `/auth/google/callback` **and**
   `/auth/drive/callback`), put the client id/secret in `.env.deploy`
   (see `bootstrap/.env.deploy.example`) and run `npm run go` again.
2. Open your site, sign in (first account = library owner), then open `/auth/drive`
   once and allow access. Media is stored in a "Niva Media" folder in your Drive.
   Set the Google OAuth consent screen to **In production** or Google expires the
   Drive login every 7 days.

Detailed walkthrough: [docs/DEPLOY.md](docs/DEPLOY.md).

## Repository layout

| Path | What it is |
| --- | --- |
| `proto/niva/v1/niva.proto` | API contract: 17 unary RPCs + `WatchJob` streaming (delivered over `/ws/jobs`) |
| `backend/src/` | Worker: auth, Connect-JSON RPC, D1, Drive streaming, WebSocket hub |
| `backend/migrations/` | D1 schema — 0001–0009 (users, profiles, favorites, watch_history, jobs, refresh_tokens, titles, kv, drive_files + UPDATE 1–13 tables) |
| `backend/actions/` | Runner helpers: HMAC callbacks + subtitle pipeline (Groq ASR → agentic translation) |
| `ui/public/` | Official website + web client — vanilla JS PWA, zero dependencies, no build step |
| `core/` | Rust `niva-core`: Connect client, multi-connection downloader, SQLite cache index, LWW sync, subtitle parser, release scoring, stream tokens |
| `clients/desktop/` | **Tauri 2 desktop app** (implemented): webview UI + native commands — mpv playback, resumable downloads, job watcher |
| `clients/mobile/` | **Android app** (implemented): Kotlin + Media3/ExoPlayer, WebView one-click OAuth sign-in, watch-position sync |
| `scripts/deploy.mjs` (`npm run go`) | Clone-to-live in one command |
| `.github/workflows/` | `ci.yml` (compile + tests + artifacts), `deploy.yml` (push-to-main auto deploy), `release.yml` (tagged release assets), `acquire.yml` + `subtitle.yml` (job runners) |
| `docs/` | DEPLOY, ARCHITECTURE, API, ROADMAP |

## Non-negotiable rules (enforced by design)

1. The Worker is the only control plane. Clients never talk to storage directly.
2. The mobile player is native (Media3/ExoPlayer on Android, AVPlayer on iOS); the
   desktop player falls back to a dynamically-linked system mpv for HEVC 10-bit / MKV.
3. Storage is the owner's Google Drive (`drive.file` scope: Niva only sees files it
   created). Clients never talk to Google: the Worker streams Drive with HMAC-SHA256
   signed, 1-hour, single-file tokens and HTTP Range.
4. The translation LLM **never sees subtitle timestamps** — the pipeline strips
   cues to numbered text lines and re-attaches timing afterwards
   (`backend/actions/subtitle_pipeline.py`).
5. No third-party credentials in any client. Browser, desktop and mobile only
   ever hold Niva tokens.
6. Icons are an inline Font Awesome-style SVG subset — no webfont download.
7. Performance budget is a CI gate: the whole static payload must stay under
   **120 KB gzipped** (`npm run budget`).
8. Job runners verify themselves to the Worker with HMAC signatures
   (`x-niva-signature`), never with user tokens.
9. The web player is progressive HTTP with HTTP Range seeking; MKV/HEVC-10bit is
   handled by the desktop client (mpv, dynamically linked).
10. Accessibility: keyboard-navigable, landmarks, reduced-motion support, WCAG
   AA contrast.

## Development

```bash
cd backend && cp .dev.vars.example .dev.vars   # fill in for local dev
npm run dev                                    # wrangler dev (local D1 simulation)

npm run typecheck                              # tsc --noEmit (backend + tests)
npm test                                       # backend unit tests (vitest)
cargo test --manifest-path core/Cargo.toml     # niva-core Rust tests
cargo build --manifest-path clients/desktop/src-tauri/Cargo.toml   # desktop shell
gradle assembleDebug -p clients/mobile         # Android debug APK (needs SDK 34)
python3 backend/actions/test_subtitle_pipeline.py   # pipeline tests
npm run budget                                 # static payload gate
npm run deploy                                 # full idempotent deploy (same as npm run go)
```

## CI / CD

- **Every push/PR** (`ci.yml`):
  - `backend`: typecheck + unit tests + 120 KB budget gate + `wrangler deploy --dry-run` → `niva-build-output`
  - `core`: Rust tests + release build → `niva-core-libs`
  - `desktop`: Tauri 2 **installers on Linux / Windows / macOS** → `niva-desktop-linux|windows|macos` (.deb, .AppImage, .exe, universal .dmg)
  - `mobile`: Android APK → `niva-mobile-apk` (debug always; signed release when a key is configured)
  - `pipeline`: subtitle pipeline tests
- **Every push to `main`** (`deploy.yml`): provisions D1, migrates, deploys the Worker, syncs secrets.
  Only repository secret required: `CLOUDFLARE_API_TOKEN`.
- **Tagged versions** (`release.yml`): `git tag v0.1.0 && git push --tags` publishes one GitHub Release with the
  worker bundle, website, API contract, desktop installers for all three OSes and the Android APK
  (version number is taken from the tag).
- **Stable Android signing (optional, once):** `node scripts/android-keystore.mjs` creates a key and stores it as
  Actions secrets, so new APKs install over old ones. Without it you still get a working debug-signed APK.

## Docs

- [docs/DEPLOY.md](docs/DEPLOY.md) — every step of going live (OAuth apps, secrets, runners)
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — components, data flow, threat model notes
- [docs/API.md](docs/API.md) — RPC examples, auth flow, WS frames, stream tokens
- [docs/ROADMAP.md](docs/ROADMAP.md) — the 11-phase build order and current status
