# Niva Roadmap — 11-phase build order

Status legend: [x] shipped in this repository · [~] scaffolded · [ ] planned

## Phase 1 — Contract & skeleton [x]

- [x] `proto/niva/v1/niva.proto`: 17 unary RPCs + `WatchJob` (server-streaming)
- [x] Worker skeleton: routing, Connect-JSON unary dispatch, D1 schema (9 tables after 0002; 20+ after UPDATEs 0-13 — see backend/migrations)
- [x] Wrangler config with ASSETS + D1 bindings

## Phase 2 — Auth [x]

- [x] Google + GitHub OAuth click-auth (state-cookie CSRF protection)
- [x] JWT HS256 access tokens (15 min) + rotating refresh tokens (30 days, hashed)
- [x] Device flow for future desktop/mobile clients (`/device.html`)
- [x] Kid profiles (`profiles` table, RPCs)

## Phase 3 — Web client [x]

- [x] Official website: landing, features, one-click sign-in buttons
- [x] Library / Search / Jobs / Settings / Player views
- [x] PWA (manifest + service worker) and accessibility pass
- [x] 120 KB gzipped payload budget with CI gate (`scripts/budget.mjs`)

## Phase 4 — Job orchestration [~]

- [x] Jobs table + `StartJob/GetJob/ListJobs/CancelJob`
- [x] `repository_dispatch` to GitHub Actions runners
- [x] HMAC-verified `/internal/job-update` callbacks
- [x] `/ws/jobs` WebSocket progress hub (D1 snapshot push)
- [ ] Upgrade hub to a Durable Object fed by callbacks (no polling)

## Phase 5 — Acquire pipeline [x]

- [x] Knaben search + Niva scoring (HEVC 0.40 / 1080p 0.25 / seeders 0.20 /
      size 0.15, ≤ 8 GiB, top 10)
- [x] `acquire.yml` runner: aria2c → remux → Google Drive upload → finalize

## Phase 6 — Subtitle pipeline [x]

- [x] Groq Whisper ASR in 10-minute chunks with timestamp shifting
- [x] Agentic translation with **no timestamps to the LLM**, batched 40 lines
- [x] `subtitle.yml` runner for re-running subtitles on existing titles

## Phase 7 — Streaming [x]

- [x] Google Drive streaming (Worker proxy) with HMAC-SHA256 signed 1-hour tokens
- [x] HTTP Range seeking (206/416, suffix ranges)
- [x] Web player with resume (watch history upsert every 5 s)
- [x] SRT → WebVTT conversion in the browser; signed tokens cover subtitle
      files derived from a ready release

## CI/CD pipeline [x]

- [x] `ci.yml`: typecheck, unit tests (backend · Rust core · subtitle
      pipeline), 120 KB payload budget, wrangler dry-run, artifact upload
- [x] `deploy.yml`: provision D1 → migrations → deploy → secret sync on
      every push to main (only `CLOUDFLARE_API_TOKEN` required)
- [x] `release.yml`: tagged releases publish worker bundle + website + proto
      contract as assets
- [x] Tests: backend (vitest, 23), Rust core (cargo test), subtitle pipeline
      (unittest, 6)

## Phase 8 — Sync engine [ ]

- [ ] Offline-first client cache with LWW (last-write-wins) merge
- [ ] `niva-core` (Rust) download manager: multi-connection Range + `.part` resume
- [ ] WASM build of niva-core for the PWA

## Phase 9 — Desktop client [~]

- [ ] Tauri 2 shell + dynamically-linked libmpv (LGPLv2.1+ compliance)
- [ ] Device-flow sign-in, local library cache, subtitle overlay via libmpv

## Phase 10 — Mobile clients [~]

- [ ] Android: Media3/ExoPlayer, Keystore-stored refresh token
- [ ] iOS: AVPlayer + remuxed MP4 fallback (no libmpv on iOS)

## Phase 11 — Hardening [ ]

- [ ] Rate limiting on search/dispatch (`resource_exhausted` paths exist)
- [ ] Library metadata enrichment (posters, descriptions) via allowlisted image proxy
- [ ] e2e tests for the OAuth flow and the runner callback signature
- [ ] Optional protobuf-binary Connect mode via `buf generate`

---

## UPDATE-driven additions (2026-12-21)

- [x] Durable Object JobHub for /ws/jobs (UPDATE 8)
- [x] Multi-indexer + Usenet acquisition (UPDATE 9)
- [x] Transcript search over FTS5 (UPDATE 10) — if transcripts grows large,
      archive older rows to Drive ("Niva Backups/transcripts/") and drop them
      from D1; a slower Drive-fetched fallback search is a FUTURE update —
      do not build it now.
- [ ] Workers AI frame-sampling scene detection (explicitly out of scope for
      this pass; scene-skip is manual-import only — see docs/DECISIONS.md)
- [ ] RARBG adapter once a maintained public mirror exists
- [ ] simkl per-user calendar (needs a simkl OAuth token dance)
- [ ] QR rendering on the web player for handoff codes (currently code + link;
      native desktop renders QR via the qrcode crate)
