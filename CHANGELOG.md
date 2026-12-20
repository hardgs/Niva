# Changelog

All notable changes to Nova are documented here. Format follows
[Keep a Changelog](https://keepachangelog.com); versioning is SemVer.

## Unreleased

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
- **desktop**: the `nova-core` path dependency in
  `clients/desktop/src-tauri/Cargo.toml` pointed at `clients/core`
  (`../../core`), but the crate lives at the repo root — corrected to
  `../../../core`. Fixes `error: no matching package named nova-core found`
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
  (`nova.v1.Api`, 17 unary RPCs), Google + GitHub one-click OAuth, JWT access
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
- **API contract** (`proto/nova/v1/nova.proto`) with optional `buf generate`
  config for typed clients.
- **Rust core** (`core/`): SRT parsing, release scoring, stream-token signing
  — mirrors of the Worker algorithms, with tests.
- **CI/CD**: `ci.yml` (typecheck, unit tests, budget gate, dry-run build,
  artifacts), `deploy.yml` (provision D1/R2 → migrate → deploy → sync secrets
  on every push to main), `release.yml` (tagged releases with bundle assets).
- **Bootstrap**: `bootstrap/setup.sh` — clone-to-live in one command with
  `wrangler login` (no manual Cloudflare credentials).
- Tests: backend (vitest), Rust core (cargo test), subtitle pipeline (unittest).
