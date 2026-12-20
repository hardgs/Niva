# Nova

**Ultra-optimized media platform — one Cloudflare Worker, one command deploy, one-click sign-in.**

Nova is a monorepo with the backend (Cloudflare Worker: auth, API, streaming, job
orchestration) and **three clients**: the official website (a static PWA served by
the same Worker), a Tauri 2 desktop app and an Android app. Sign in with Google or
GitHub by clicking one button — no passwords, no third-party credentials in any
client, nothing to configure at runtime.

```
┌────────────────────────── one deploy (wrangler deploy) ──────────────────────────┐
│  Cloudflare Worker                                                               │
│   ├─ official website        static PWA (ui/public, <120 KB gzipped)             │
│   ├─ /auth/google|github     click-auth OAuth → JWT 15 min + refresh 30 days     │
│   ├─ /nova.v1.Api/*          Connect-JSON RPC (17 unary RPCs, nova.proto)        │
│   ├─ /ws/jobs                live job progress (WebSocket, JSON frames)          │
│   ├─ /stream/*               R2 playback with HMAC-signed short-lived tokens     │
│   └─ /internal/job-update    HMAC-verified runner callbacks                      │
│   bindings: D1 (users/jobs/library) · R2 MEDIA (streaming) · ASSETS (site)       │
└──────────────────────────────────────────────────────────────────────────────────┘
            ▲                                    │ repository_dispatch
            │ signed stream URLs                 ▼
     browsers / PWA                    GitHub Actions runners (acquire.yml,
                                       subtitle.yml): download → ASR → agentic
                                       translate → R2 + Drive mirror → callback
```

## Quickstart (1 line)

```bash
git clone <your-fork> nova && cd nova && npm run go
```

`npm run go` is fully automatic and idempotent (re-run it for every update):
installs deps → Cloudflare login (browser, once) → creates D1 + R2 → applies
migrations → deploys → generates secrets once (never rotated on redeploy) →
wires GitHub runner secrets if `gh` is logged in → health check → prints your URL.

Only manual step left (provider dashboards have no API): register the two
redirect URIs it prints in Google / GitHub, put the client id/secret in
`.env.deploy` (see `bootstrap/.env.deploy.example`) and run `npm run go` again.

Detailed walkthrough: [docs/DEPLOY.md](docs/DEPLOY.md).

## Repository layout

| Path | What it is |
| --- | --- |
| `proto/nova/v1/nova.proto` | API contract: 17 unary RPCs + `WatchJob` streaming (delivered over `/ws/jobs`) |
| `backend/src/` | Worker: auth, Connect-JSON RPC, D1, R2 streaming, WebSocket hub |
| `backend/migrations/` | D1 schema (7 tables) |
| `backend/actions/` | Runner helpers: HMAC callbacks + subtitle pipeline (Groq ASR → agentic translation) |
| `ui/public/` | Official website + web client — vanilla JS PWA, zero dependencies, no build step |
| `core/` | Rust `nova-core`: Connect client, multi-connection downloader, SQLite cache index, LWW sync, subtitle parser, release scoring, stream tokens |
| `clients/desktop/` | **Tauri 2 desktop app** (implemented): webview UI + native commands — mpv playback, resumable downloads, job watcher |
| `clients/mobile/` | **Android app** (implemented): Kotlin + Media3/ExoPlayer, WebView one-click OAuth sign-in, watch-position sync |
| `scripts/deploy.mjs` (`npm run go`) | Clone-to-live in one command |
| `.github/workflows/` | `ci.yml` (compile + tests + artifacts), `deploy.yml` (push-to-main auto deploy), `release.yml` (tagged release assets), `acquire.yml` + `subtitle.yml` (job runners) |
| `docs/` | DEPLOY, ARCHITECTURE, API, ROADMAP |

## Non-negotiable rules (enforced by design)

1. The Worker is the only control plane. Clients never talk to storage directly.
2. The mobile player is native (Media3/ExoPlayer on Android, AVPlayer on iOS); the
   desktop player falls back to a dynamically-linked system mpv for HEVC 10-bit / MKV.
3. Google Drive is the cold archive; it is **never** used for playback. Streaming
   always reads R2 with HMAC-SHA256 signed, 1-hour, single-file tokens.
4. The translation LLM **never sees subtitle timestamps** — the pipeline strips
   cues to numbered text lines and re-attaches timing afterwards
   (`backend/actions/subtitle_pipeline.py`).
5. No third-party credentials in any client. Browser, desktop and mobile only
   ever hold Nova tokens.
6. Icons are an inline Font Awesome-style SVG subset — no webfont download.
7. Performance budget is a CI gate: the whole static payload must stay under
   **120 KB gzipped** (`npm run budget`).
8. Job runners verify themselves to the Worker with HMAC signatures
   (`x-nova-signature`), never with user tokens.
9. The web player is progressive HTTP with HTTP Range seeking; MKV/HEVC-10bit is
   handled by the desktop client (mpv, dynamically linked).
10. Accessibility: keyboard-navigable, landmarks, reduced-motion support, WCAG
   AA contrast.

## Development

```bash
cd backend && cp .dev.vars.example .dev.vars   # fill in for local dev
npm run dev                                    # wrangler dev (local D1/R2 simulation)

npm run typecheck                              # tsc --noEmit (backend + tests)
npm test                                       # backend unit tests (vitest)
cargo test --manifest-path core/Cargo.toml     # nova-core Rust tests
cargo build --manifest-path clients/desktop/src-tauri/Cargo.toml   # desktop shell
gradle assembleDebug -p clients/mobile         # Android debug APK (needs SDK 34)
python3 backend/actions/test_subtitle_pipeline.py   # pipeline tests
npm run budget                                 # static payload gate
npm run deploy                                 # full idempotent deploy (same as npm run go)
```

## CI / CD

- **Every push/PR** (`ci.yml`):
  - `backend`: typecheck + unit tests + 120 KB budget gate + `wrangler deploy --dry-run` → `nova-build-output`
  - `core`: Rust tests + release build → `nova-core-libs`
  - `desktop`: Tauri 2 **installers on Linux / Windows / macOS** → `nova-desktop-linux|windows|macos` (.deb, .AppImage, .exe, universal .dmg)
  - `mobile`: Android APK → `nova-mobile-apk` (debug always; signed release when a key is configured)
  - `pipeline`: subtitle pipeline tests
- **Every push to `main`** (`deploy.yml`): provisions D1 + R2, migrates, deploys the Worker, syncs secrets.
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
