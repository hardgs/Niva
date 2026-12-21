# Niva Roadmap — build order and status

Status legend: [x] shipped in this repository · [~] partially shipped /
scaffolded · [ ] planned (v6 build order below)

## Phase 1 — Contract & skeleton [x]

- [x] `proto/niva/v1/niva.proto`: Connect contract — 17 core unary RPCs +
      `WatchJob` (server-streaming), extended to **48 unary** by UPDATEs 1–13
- [x] Worker skeleton: routing, Connect-JSON unary dispatch, D1 schema
      (migrations 0001–0010)
- [x] Wrangler config with ASSETS + D1 bindings

## Phase 2 — Auth [~]

- [x] JWT HS256 access tokens (15 min) + rotating refresh tokens (30 days,
      hashed)
- [x] Device flow for native clients (`/device.html`)
- [x] Kid/moral profiles (`profiles` table, RPCs, server-side PIN)
- [x] Username/password sign-in (`POST /api/auth/login|signup`, PBKDF2-SHA256
      100k, rate-limited; signup closed unless `ALLOW_SIGNUP="true"`)
- [ ] **Password-first flip (Phase 12 below)**: username/password becomes the
      only sign-in; Google/GitHub OAuth removed from the login surface;
      "Connect to Google" / "Connect to GitHub" service buttons become the
      only OAuth entry points. *(Code exists for the password provider; the
      UI still defaults to OAuth buttons.)*

## Phase 3 — Web client [x]

- [x] Official website: landing, library/search/jobs/settings/player views
- [x] Netflix-style home: featured hero + shelves (Continue Watching, Watch
      Next, Recommended, Recently added, Popular, Recently watched, Family,
      Favorites, Watchlist, Finish tonight, Coming soon, New this week)
- [x] PWA (manifest + service worker), offline watch-event queue, a11y pass
- [x] 120 KB gzipped payload budget with CI gate (`scripts/budget.mjs`,
      currently 66.8 KB)

## Phase 4 — Job orchestration [x]

- [x] Jobs table + `StartJob/GetJob/ListJobs/CancelJob`
- [x] `repository_dispatch` to GitHub Actions runners
- [x] HMAC-verified `/internal/job-update` callbacks
- [x] `/ws/jobs` JobHub Durable Object (~200 ms push; 2 s polling fallback)
- [x] WS client backoff (1→60 s) + `GET /api/jobs?since=` polling fallback

## Phase 5 — Smart search & acquire pipeline [x]

- [x] Multi-indexer merge: Knaben (primary) + YTS + TorrentGalaxy + 1337x
      (+ Newznab/Usenet behind `flag_usenet_enabled`), fail-soft adapters,
      infohash dedupe, seeders = max across sources
- [x] Niva scoring with **file size as a first-class factor**:
      0.40·HEVC + 0.25·1080p + 0.20·seeders + 0.15·size ≤ 8 GiB,
      + source-confirmation bonus, ≤ 8 GiB hard cap, top 25 merged
- [x] Release list UI: size, seeders, reason chips, score bar
- [x] `acquire.yml` runner: aria2c → remux → Drive upload → finalize
- [ ] **Long-range search**: multi-page fan-out + season/episode-aware query
      terms on the wire (`SearchTitles` currently sends no pagination)
- [ ] 1337x magnet resolution (results currently carry a detail URL, not a
      magnet — an acquire from a 1337x-only hit is not directly runnable)

## Phase 6 — AI subtitle pipeline [x]

- [x] Groq Whisper ASR in 10-minute chunks with timestamp shifting
      (`whisper-large-v3`)
- [x] Agentic translation (`llama-3.3-70b-versatile`, batches of 40) with
      **no timestamps to the LLM**; dual subtitles + transcript JSONL
- [x] `subtitle.yml` runner for re-running subtitles on existing titles
- [x] Per-account Groq keys (AES-GCM sealed) fetched by runners via HMAC
      `POST /internal/user-key`

## Phase 7 — Streaming [x]

- [x] Google Drive streaming (Worker proxy) with HMAC-SHA256 signed 1-hour
      tokens, HTTP Range seeking (206/416, suffix ranges)
- [x] Web player: resume, SRT→WebVTT conversion, dual subtitles, skip
      segments, chapters drawer, speed 0.5–3×, skip silence, night audio,
      handoff, cinema mode, offline playback from SW cache

## Phase 8 — Sync engine [x]

- [x] Offline-first watch-event queue with LWW semantics: web (localStorage,
      flushed on online/visibility/60 s/pause) and Android (SharedPreferences
      batch flush); `niva-core/src/offline.rs` mirrors the sidecar + queue
- [x] `niva-core` download manager: multi-connection Range + `.part` resume,
      wired into the desktop client
- [x] SQLite cache index with LRU eviction (`core/src/cache.rs`)
- [ ] Fix Android batch flush: the queue holds 300 events but the server
      consumes 100 per call — the flusher must page it (up to 200 events can
      drop today)
- [ ] WASM build of niva-core for the PWA (the crate is `cdylib`-ready; the
      web client currently uses its own JS implementations to stay tiny)

## Phase 9 — Desktop client [~]

- [x] Tauri 2 shell, webview UI (`ui-dist` launcher), 8 native commands
      (`niva_call`, `niva_refresh`, `get_stream_url`, `watch_job`,
      `play_with_mpv`, `play_with_options`, `download_release`,
      `download_title`)
- [x] Device-flow sign-in, job watcher, resumable multi-connection downloads
      with `download.json` sidecar
- [x] CI builds installers on Linux / Windows / macOS (.deb/.AppImage, .exe,
      universal .dmg)
- [ ] **Embedded libmpv with native controls** (today: HTML5 webview player +
      spawned *system* mpv binary) — see Phase 13
- [ ] Fix "add my backend": proper server-setup screen instead of manual URL
      + token paste from `/device.html`
- [ ] Bug fixes: invalid `--secondary-sub-file` mpv option; refresh token not
      wired into long-running commands; watch position not saved during mpv
      playback; download button requires `hasSubtitle`

## Phase 10 — Mobile clients [~]

- [x] Android: Kotlin + Media3/ExoPlayer, Connect-JSON client, deep links
      `niva://watch/{titleId}` + `niva://handoff/{code}`, watch-position
      queue + flush
- [x] iOS direction settled: Swift + AVPlayer consuming the same signed
      stream URLs (no libmpv on iOS; the runner already remuxes to MP4)
- [ ] **Bundle the web UI files** (`ui/public` → app assets) as the interface
      layer — see Phase 14
- [ ] Password sign-in form (today: WebView OAuth via `device.html`)
- [ ] ExoPlayer controls: chapters, skip-intro button, audio/subtitle track
      selection, speed UI, subtitle side-loading
- [ ] Wire up `Downloads.kt` (offline download manager is dead code today)
- [ ] Fix the watch-queue batch bug (Phase 8) and add background flush
      (WorkManager)

## Phase 11 — Hardening [~]

- [x] Rate limiting: application-level counters per route (docs/OPS.md table)
      + 429/Retry-After
- [x] Metadata enrichment via OMDb; IMDb Suggestion posters lazy-loaded by
      clients
- [ ] Write `titles.poster_url` server-side (nothing writes it today)
- [ ] Writers for `titles.followed` / `titles.leaving_soon_at` (leaving-soon
      auto-download is dormant without them)
- [ ] e2e tests for the login flow and the runner callback signature
- [ ] Optional protobuf-binary Connect mode via `buf generate`

---

# v6 build order (decided 2026-12-21)

## Phase 12 — Password-first sign-in + service connect [x] (done 2026-12-21)

- [x] Landing/auth UI: remove "Continue with Google/GitHub" login buttons;
      username + password card becomes the only sign-in (`ALLOW_SIGNUP`
      unchanged — still opt-in via the secret, 403 otherwise)
- [x] Settings: **"Connect to Google"** button (opens the official Google
      consent page for `/auth/drive`) with live connection status + usage —
      no manual token steps
- [x] Settings: **"Connect to GitHub"** button (official GitHub OAuth
      authorize page, `/auth/github/connect`, `repo` scope) that provisions
      runner dispatch per account — `GHA_TOKEN` demoted to deploy fallback
- [x] OAuth login routes (`/auth/google`, `/auth/github` + callbacks)
      **removed from the Worker**; Drive connect (`/auth/drive`) untouched;
      status endpoint `GET /api/connect` + `POST /api/connect/github/disconnect`
- [x] Native clients switch to password sign-in (desktop connect wizard,
      Android `LoginActivity`) — both via `POST /api/auth/login` +
      `x-niva-client: native` (new `issueSessionJson` body flow)

## Phase 13 — Desktop client v2: independent + mpv [~] (connect wizard, fixes and IPC shipped 2026-12-21)

- [ ] Embed **libmpv** (dynamic link, LGPL-compliant) inside the Tauri window
      — today mpv runs as a spawned process with its own window + controls
- [x] Server-setup screen: enter Worker URL → `/healthz` test → sign in with
      username/password in-app → done (kills the `/device.html` token-paste
      dance; manual token paste survives under "Advanced")
- [x] Ship the web UI files (copied from `ui/public` → `clients/desktop/ui-src`
      by `backend/scripts/sync-ui.mjs`) as the app's interface layer, with
      native overrides for player/downloads/offline
- [x] Fix: invalid `--secondary-sub-file` removed (dual subs via
      `--sub-file` × 2 + `--secondary-sid=auto`); resume via `--start`; watch
      position saved during mpv playback (JSON-IPC tracker thread, unix);
      download shown for every ready release; long job watches covered by the
      UI's `ensureAccess()` pre-refresh
- [ ] Offline screen + `WatchEventQueue` wired (niva-core `cache.rs`/`sync.rs`
      are compiled but unused today)

## Phase 14 — Android client v2: independent + ExoPlayer [~] (login, player controls, flush fix shipped 2026-12-21)

- [x] Bundle the web UI files (copy `ui/public` into
      `app/src/main/assets/web` via `sync-ui.mjs`) as the base interface,
      navigation owned by the app, API-driven
- [x] Password sign-in form (`LoginActivity`); the WebView OAuth login path
      was deleted (`WebViewLoginActivity` removed from manifest + code)
- [x] ExoPlayer first-class **chapters + skip segments**: Skip Intro/Recap
      button, chapter prev/next + chapter list, pitch-preserving speed
      cycling (1×/1.25×/1.5×/2×) — track selection still pending
- [ ] Wire `Downloads.kt`: download queue, Wi-Fi-only toggle, sidecar writer,
      offline library screen
- [x] Fix the 300→100 batch flush bug (send ≤ 100, remove exactly the sent
      ids); WorkManager background flush still pending

## Phase 15 — Design system v6: themes + Newton colors + motion [x] (shipped 2026-12-21)

- [x] **Theme engine**: `data-theme` attribute over the existing CSS custom
      properties; four curated palettes (Midnight / Noir / Daylight /
      Matcha) + a light theme; persisted choice (`niva.theme`, applied
      pre-paint in `index.html`; desktop + Android mirror the palettes)
- [x] **Newton color rule**: palettes derived from the color wheel — one base
      hue, a **complementary** accent, **analogous** support tones, tuned
      saturation/lightness for dark surfaces; the old teal/indigo pairing was
      replaced (every text pair tuned for AA; CI axe gate stays green)
- [x] **More animation and effects**: staggered shelf reveals, view entry
      fades, card lift + poster zoom on hover, dialog scale-in, toast slide,
      animated gradient — all killed by the global `prefers-reduced-motion`
      override
- [x] Android Material 3 theme mirrors the Midnight palette (`colors.xml`);
      desktop shell follows the same palette math (`ui-dist/app.css`)

## Phase 16 — Acquisition & catalog polish [ ]

- [ ] Long-range search: multi-page fan-out per indexer, season/episode-aware
      queries, size-range filters in the UI
- [ ] 1337x magnet resolution (or drop the adapter)
- [ ] Poster enrichment server-side; seed `v1:decide_fallbacks` starter
      shelf; leaving-soon writer for auto-download
- [ ] i18n: load non-English locales (detection already stores a code; only
      `en.json` ships today)

---

## UPDATE-driven additions (2026-12-21) [x]

- [x] Durable Object JobHub for /ws/jobs (UPDATE 8)
- [x] Multi-indexer + Usenet acquisition (UPDATE 9)
- [x] v5 "Cinema" cross-platform UI pass: sidebar/topbar/bottom-nav shell,
      home shelves, `#/title/<id>` pages, TV/10-foot mode (`tv.js`)
- [x] Transcript search over FTS5 (UPDATE 10)
- [x] Accounts & keys: password sign-in, per-account API keys, admin cleanup
- [ ] RARBG adapter once a maintained public mirror exists
- [ ] simkl per-user calendar (needs a simkl OAuth token dance)
- [ ] QR rendering for handoff codes (6-digit codes shown everywhere instead)
