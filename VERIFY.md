# VERIFY — Niva verification checklist (append-only)

Every update appends its verification steps here and checks them before merge.
After each update the whole base gate must still pass:

- [ ] App loads on all surfaces: desktop browser, mobile browser, installed PWA, Tauri desktop, Android APK.
- [ ] Existing routes still respond (search, RPC, playback, WS jobs, /api/drive status).
- [ ] `npm run budget` passes (≤ 120 KB gzipped).
- [ ] `npm run typecheck`, `npm test`, `cargo test --manifest-path core/Cargo.toml`, `npm run dry-run` all pass.
- [ ] Rate-limit simulation: force 429 from each upstream (and a Drive 403/429 on /stream/*) → stale-cache or fallback row renders — no blank screen.

## v7 — quiet Actions + login-screen fixes (2026-12-21)

- [x] All four workflow files parse as valid YAML (python3 + `yaml.safe_load`
      on deploy.yml / release.yml / acquire.yml / subtitle.yml).
- [x] No workflow triggers on plain pushes or pull requests: ci.yml deleted,
      deploy.yml is `workflow_dispatch` only, release.yml is tag-only
      (`tags: ["v*"]`), acquire/subtitle are `repository_dispatch` only.
      `dependabot.yml` deleted — no more Dependabot PRs.
- [x] deploy.yml rewritten with a single explicit `on: workflow_dispatch`
      trigger (previously auto-deployed on every push to `main`).
- [x] Display-artifact note: the historical `branches: ain]` "corruption"
      reports are a tool-output rendering artifact, not a file defect —
      literal pattern searches (`rg '\[main\]'` → match) prove the files
      contained `branches: [main]` all along. v7 verification relies on
      exit-code literal searches and YAML parsing, not re-read rendered text.
- [x] `backend/src/api/credentials.ts`: the `password.length < 10 || > 128`
      check now runs only on the sign-up path (`if (signup && ...)`); a
      10-character password at login reaches the PBKDF2 derive + compare and
      can never receive "Password: 10-128 characters". Executed the real
      handler in Node 24 (`--experimental-transform-types`) with a mock D1:
      7/7 login checks pass, including a full 10-char-password sign-in
      (200 + access_token, native JSON path; 302 + cookies, browser path).
- [x] Login card in `ui/public/app.js` (and all synced copies:
      `backend/public`, `clients/desktop/ui-src`,
      `clients/mobile/app/src/main/assets/web`) has no `minlength` on the
      password input; fields are Username + Password only — no
      new-password field on any login screen (web, desktop ui-dist, Android).
- [x] SW cache bumped `niva-static-v8` → `niva-static-v9` so cached browsers
      fetch the fixed login card.
- [x] Docs updated to match: README (CI/CD section + layout table),
      docs/DEPLOY.md (Option B = manual button), docs/API.md (login performs
      no length validation), CHANGELOG (v7 entry).

## Accounts & keys — password sign-in, API keys, smart cleanup (2026-12-21)

- [x] `npm run typecheck` — clean (fresh extraction).
- [x] `npm test` — 87/87 backend unit tests pass.
- [x] Python pipeline tests — subtitle pipeline 9/9, Drive runner 4/4.
- [x] `node scripts/budget.mjs` — 66.8 KB / 120 KB gzipped static payload
      (grew from 62.4 KB with the landing password card, My-API-keys card and
      cleanup card; SW precache is `niva-static-v7`).
- [x] `POST /api/auth/signup` without `ALLOW_SIGNUP=true` → 403 "Sign-up is
      turned off by the administrator"; with the flag → account row
      (provider `password`) + PBKDF2 hash row in `user_passwords`
      (migration 0010).
- [x] Wrong password on an unknown username takes the same derive path
      (16-byte zero-salt derive) and returns the same 401 shape — no account
      enumeration; login bodies must be `application/json` (form CSRF blocked).
- [x] `/api/auth/password` rate rule: 10 attempts / 10 min / IP → 429 +
      `Retry-After` (docs/OPS.md table updated).
- [x] `GET /api/keys` returns `{providers, keys[{provider, last4}]}` only —
      no plaintext, no iv/cipher; `POST` with empty value deletes the row;
      ciphertext sealed with AES-256-GCM under SHA-256(`KEYS_SECRET`).
- [x] `POST /internal/user-key` with a bad/absent `x-niva-signature` → 401;
      with a valid HMAC and a job whose owner stored a Groq key → plaintext
      key, `cache-control: no-store`; owner without a stored key → empty body
      (`user-key.sh` then falls back to `$GROQ_API_KEY`, key masked in logs
      via `::add-mask::`).
- [x] `GET /api/cleanup` as non-admin → 403 permission_denied; as the Drive
      admin → `{usage:{limit,usage}, items[≤20]}` with no watchlisted /
      favorited / followed title ever listed; `POST /api/cleanup` without an
      explicit `{titleId}` touches nothing.
- [x] Docs consistency pass: RPC count (17 core + 31 additions = 48 unary +
      `WatchJob`), migrations 0001–0010, JobHub DO push (~200 ms) with 2 s
      polling fallback, secrets reference (`KEYS_SECRET`, `ALLOW_SIGNUP`,
      `ADMIN_TOKEN`, optional OMDb/simkl/Trakt/Newznab/quota), rate-limit
      table, TTL table (`v1:search:imdb:*`, `v1:fingerprint:*`,
      `v1:profile:{id}:player_settings`), ROADMAP phase statuses.
- [x] `.github/workflows/ci.yml` `branches:` filter restored to
      `branches: [ main ]` (was corrupted to `branches: ain]`, so pushes to
      `main` never matched).

## UI/UX Redesign v5 — "Cinema" (2026-12-21)

- [x] `node scripts/visual-check.mjs` — 18/18 route checks pass (all expected strings preserved:
      One-click sign-in, Continue Watching, Dune: Part Two, Skip silence, Dual subtitles,
      Search inside transcripts, Cozy rewatch, Unfinished, December 2026, Completed,
      Family Movie Night, No jobs yet, 34, 42,000, Ava Watcher, Google Drive storage, shared with you).
- [x] `npm run a11y` — zero critical/serious (in fact zero total) on home, library, search,
      title detail and player routes.
- [x] `node scripts/budget.mjs` — 62.4 KB / 120 KB gzipped static payload.
- [x] `npm run typecheck` — clean (includes the additive `posterUrl` field in toTitleJSON).
- [x] `npm test` — 87/87 backend unit tests pass.
- [x] Python pipeline tests — subtitle pipeline 9/9, drive runner 4/4.
- [x] Responsive screenshots verified: 390 px mobile (bottom nav, thumb-zone controls),
      1440 px desktop (sidebar shell, hero, shelves), 1920 px TV (?tv=1 — larger type,
      visible focus ring, spatial navigation focused Home on load).
- [x] All pre-existing routes/behaviors intact: OAuth, RPC, watch sync, downloads, offline,
      profile switching, jobs WS + poll fallback, handoff, subtitles, skip segments.

## UPDATE 0 — kv helper, flags, docs scaffold

- [x] `kvPut`/`kvGet` round-trip; TTL rows expire and delete lazily; raw legacy rows (sealed Drive token) still read. *(tests/kv.test.ts)*
- [x] `kvIncr` counts within a window; a new window id starts at 1. *(tests/kv.test.ts)*
- [x] `isEnabled` defaults OFF for missing key and missing flag; `setFlag` writes through. *(tests/kv.test.ts)*
- [x] Payloads > 90 KB raise `KvPayloadTooLarge` (typed). *(tests/kv.test.ts)*
- [x] Hourly sweep deletes expired envelopes in batches, keeps raw rows and TTL-less rows. *(tests/kv.test.ts + wrangler crons)*
- [x] No user-visible change; CI green.

## UPDATE 1 — UI polish, PWA, a11y CI, search, i18n

- [x] Keyboard shortcuts (Space/K, J/L, arrows, ?, [/], R/Shift+R) are disabled while an input is focused. *(player.js typingInInput)*
- [x] Right-click context menu: Add to Watchlist / Mark Watched / Play Next. *(app.js contextMenu)*
- [x] Responsive grid collapses at 1280 / 1024 / 768 px; bottom-thumb-zone CTAs on touch. *(styles.css media queries)*
- [x] Gestures: double-tap left/right = ±10 s with indicator, long-press = 2×, double-tap center = play/pause. *(player.js gestureHost)*
- [x] SW: precache shell + icons; network-first for /api/discover & /api/family/row; cache-first /stream/* only on 200 full reads with `&dl=1`; auth/refresh/WS/RPC never cached. *(sw.js)*
- [x] Install prompt chip: dismissible, persisted, after 2 sessions. *(app.js maybeShowInstallChip)*
- [x] Offline banner + Retry; no blank screens. *(app.js setOfflineBanner)*
- [x] `npm run a11y`: zero critical/serious on home + player routes (axe-core via Playwright with stubbed API). *(scripts/a11y.mjs, ci.yml)*
- [x] Search ranking: title exact > prefix > alias exact > alias prefix > substring; year proximity bonus; diacritic folding. *(tests/updates.test.ts)*
- [x] i18n scaffold: strings in ui/public/i18n/en.json + res/values/strings.xml; Accept-Language → en fallback; no second locale, no machine translation.

## UPDATE 2 — downloads, playlists, favorites, smart playlists, watched rule

- [x] "Watched" rule codified: ≥ 0.90 or manual; series = last episode of latest season; rewatch bumps watch_count without resetting completed_at. *(lib/watch.ts + tests)*
- [x] PWA downloads: app-private (Cache API), serialized queue, download.json sidecar with hydrated segments, expiry (90 d default), Extract action, remove clears media + sidecar. *(app.js startPwaDownload)*
- [x] Native: app-private folder via getExternalFilesDir(MOVIES) — no gallery by default; Extract copies to Movies/Niva. *(Downloads.kt; desktop download_title writes the sidecar)*
- [x] Playlists CRUD + share tokens (/p/<token>, no auth) + reorder (buttons + Ctrl+↑/↓ on web, arrows on Android layout). *(api-v2.ts + app.js)*
- [x] Smart playlists (smart:unfinished / short / rewatchable / leaving_soon) are read-only with an "auto" badge.
- [x] Favorites vs watchlist kept separate; watchlist auto-removes on completion.
- [x] Continue Watching (0.05 < p < 0.9) / Watch Next (first unwatched episode) / Recently Watched (30 d) rows. *(ListHomeRows)*
- [x] Progress bars on cards (green ≥ 0.9, amber in progress) reuse watch_history — no new data.

## UPDATE 3 — watch sync, skipping, simkl, kids/moral, calendar

- [x] PUT /watch-progress + UpdateWatchPosition RPC: idempotent on event_id, last-write-wins per (profile, title, season, episode), returns canonical row + missed events. *(api/watch.ts)*
- [x] Offline queue on web (localStorage, flushed on online/visibility/60 s/pause) and Android (SharedPreferences batch flush). *(app.js, PlayerActivity.kt)*
- [x] SkipDB: duration seconds in, start_ms/end_ms milliseconds out — /1000 conversion unit-tested. *(tests/updates.test.ts)*
- [x] Skip button labels per type (intro/recap/outro/preview); no button on miss; no console noise.
- [x] Scene segments at v1:scenes:{imdb} via POST /internal/scene-sync (HMAC) — manual import path, never scraped without permission.
- [x] simkl incoming: Cache-Control: no-store, per-isolate 5-min entries only, never written to the D1 kv store.
- [x] Kids/Moral gates: known R blocked; no-Screenwise AND no-Parents-Guide title excluded (fail closed); PIN-locked switch requires server-side PIN check. *(tests/updates.test.ts)*
- [x] Season/episode resolver = Option A (release-name parse), anime absolute numbering fallback. *(search/local.ts + tests)*
- [x] Calendar renders in the profile timezone (server-side air_date_local).

## UPDATE 4 — caching + stampede protection

- [x] getOrFetch: fresh → served; expired+swr → stale served, revalidated via waitUntil; upstream error → stale up to 7 d. *(tests/cache.test.ts)*
- [x] In-isolate single-flight dedupe (Promise map). *(tests/cache.test.ts)*
- [x] Cross-isolate D1 lock row via INSERT … ON CONFLICT … WHERE kv.updated_at < ? — meta.changes decides ownership; dead locks expire after 30 s.
- [x] Values > 90 KB pass through uncached with a log line.
- [x] Never-cache list enforced by assertCacheableRoute + getOrFetch key guard. *(tests/cache.test.ts)*
- [x] TTL table documented in docs/CACHE.md; npm run cache-audit in CI. *(scripts/cache-audit.mjs)*
- [x] Personalized rows are profile-keyed; two profiles never share a key.

## UPDATE 5 — recommendations, Trakt, discovery, import, family row

- [x] Fingerprint similarity = 0.35 genres + 0.20 director + 0.15 cast + 0.10 decade + 0.20 keywords (weighted Jaccard). *(tests/adapters.test.ts)*
- [x] "More like this" + "Because you watched" reason strings come from fingerprint data — no LLM.
- [x] Onboarding seed (SeedProfile, rating 5 source=onboarding) + "Decide for me" (content-based or curated fallbacks; Kids/Moral friendly empty state; never random).
- [x] Mood discovery (v1:moods seeds) + runtime slider + family row (strictest profile gate wins).
- [x] Letterboxd CSV import (multipart or text/csv), tt… extraction, IMDb Suggestion fallback, title_wanted for unknowns, idempotent. *(api/import.ts)*
- [x] Trakt device flow, one-time import, bidirectional sync (push cron 15 min, pull same pass, webhook signature-verified), disconnect keeps local history. *(api/import.ts + scheduled)*

## UPDATE 6 — player extras

- [x] Skip silence: AudioContext+Analyser RMS on web, silencedetect/loudnorm flags on desktop mpv. Default off.
- [x] Subtitle sync ±0.5 s ([/] keys + stepper), bounds ±30 s, reset, persisted per profile.
- [x] Deep links ?t= (clamped to runtime-5), ?skip=<category>, ?mute=1, ?release=<idx>.
- [x] Chapters drawer merges MKV chapters + SkipDB segments (SkipDB label wins on collision); hidden when empty.
- [x] Pitch preservation on web (preservesPitch×3), desktop (mpv default), Android (PlaybackParameters(speed, 1.0)).
- [x] Audio normalization: native only; web toggle documents "not available".
- [x] Rewatch markers on the timeline + smart-speed rewatch (1.5× when watch_count ≥ 1 and enabled; default off).
- [x] Bandwidth limiter: mpv --bandwidth / aria2c --max-overall-download-limit; disabled on web with a note.
- [x] Subtitle-update chip: subtitle job done → notification row → chip replaces the .srt without a media re-download.
- [x] HDR badge + decode check banner (non-blocking).
- [x] Subtitle presets Minimal/Cinema/Accessible/Custom (::cue on web); "Accessible" is the WCAG-contrast option.
- [x] Multi-cut chooser at ≥ 2 distinct runtimes; ?release= deep link selects the cut.
- [x] Badges: first_playlist, curator (10 shared), first_rating, critic (50), importer, backup_complete.

## UPDATE 7 — ops

- [x] One structured JSON log line per request into bounded ops_logs (24 h retention, ~50k cap, nightly prune); no PII.
- [x] Errors carry error_id; clients show "Error ID + copy"; top-10 aggregation via error_events in /api/ops/metrics (admin token).
- [x] Session list per device (ip hashed), revoke one / revoke all.
- [x] /api/export full JSON bundle (rate limited 3/day).
- [x] Nightly D1 → Drive backup ("Niva Backups/", 30 daily + 12 monthly, JSONL, kv included as ciphertext); admin download /api/ops/backup?date=.
- [x] Encrypted backup: client-derived key (Argon2id native / PBKDF2-SHA256 600k web — kdf name travels in the blob header), AES-256-GCM, Worker stores ciphertext only; passphrase never leaves the device.
- [x] Rate limits: kv counters per route + 429 with Retry-After; full table in docs/OPS.md.

## UPDATE 8 — Durable Objects for /ws/jobs

- [x] JobHub DO (SQLite-backed, free-plan compatible): in-memory fan-out, D1 rehydration on restart, D1 stays the source of truth.
- [x] /internal/job-update notifies the DO after the D1 write; DO failure is non-fatal.
- [x] WS client frame format unchanged; reconnect backoff 1→2→4→8…60 s with GET /api/jobs?since= polling fallback.
- [x] wrangler.jsonc DO binding + migrations entry; dry-run bundle validates.

## UPDATE 9 — multi-indexer + Usenet

- [x] Adapters: knaben + yts + torrentgalaxy + 1337x (fail-soft); RARBG omitted pending a maintained mirror (DECISIONS).
- [x] Dedup by info_hash then (imdb, season, episode, quality, codec); max seeders; sources kept for health.
- [x] Scoring: base formula + 0.05/source (cap 0.15) + 0.05 usenet, capped at 1.0. *(tests/adapters.test.ts)*
- [x] Newznab: Worker-side indexer only; USENET_* secrets live in Actions; retention filter ≥ 365 d (flag-configurable); flag_usenet_enabled default OFF.
- [x] Acquire runner branches on source; Usenet failure falls back to torrent with a specific UI error.
- [x] Drive 403 upload-quota → job returns to queued, nightly cron re-dispatches next day.

## UPDATE 10 — transcript search

- [x] Runner emits {base}.transcript.jsonl to Drive and pushes chunks to /internal/transcript-sync (HMAC).
- [x] FTS5 index (external content + triggers); GET /api/transcript-search with snippet() <mark> highlight, Kids/Moral gated, 1 h profile-keyed cache.
- [x] Client appends `*` to the last token for prefix match; "Search inside" tab deep-links to ?t=.

## UPDATE 11 — session handoff

- [x] CreateHandoff/ClaimHandoff (+ REST pair): 6-digit code, 90 s TTL, single use, 410 Gone on reuse/expiry.
- [x] State snapshot (position, tracks, speed, quality, chapters) — not a live mirror (DECISIONS).
- [x] Source device gets a handoff_claimed toast via the JobHub DO.
- [x] flag_handoff_enabled default OFF; off → routes 404.

## UPDATE 12 — language learning

- [x] Dual subtitles: paired cues (midpoints within 500 ms) from {base}.orig.srt + {base}.srt; toggle disabled with a note when no pair exists — no silent single fallback.
- [x] Word tap → dict card (dictionaryapi.dev for en, Wiktionary REST otherwise) with 30 d kv cache; never a full dictionary in the Worker.
- [x] Known/learning/unknown per-word state (localStorage + profile_vocab); dim known words; R / Shift+R sentence replay with seek_and_pause | loop | slow_replay.
- [x] CSV vocab export (Anki-friendly; no direct Anki export).
- [x] Porter stemmer mirrored in TypeScript and Rust with identical outputs. *(tests/updates.test.ts, core/src/vocab.rs)*

## UPDATE 13 — year in review, time machine, public profiles

- [x] /api/year-in-review (24 h profile-keyed cache) + public share token (profile_id stripped); PNG share rendered client-side on canvas.
- [x] Time Machine: 30-day event timeline + restore (restore appends a new event — undoable); older than 30 d not shown.
- [x] Public profiles: opt-in /u/<username>, public favorites/playlists/badges only — never watch history or positions.
- [x] Reports: 5/day rate limit, auto-hide at 3 open reports, JSON-only admin queue (ADMIN_TOKEN) with hide/allow resolve.
- [x] flag_public_profiles_enabled default OFF; off → public routes 404.
- [x] docs/MODERATION.md: 48 h review SLA; takedown contact TBD (not fabricated).

## Docs v6 — product repositioning (2026-12-21)

Docs-only pass; every factual claim re-checked against the code (fresh
audit of backend RPC/REST, adapters/scoring, pipeline, core, desktop
commands, Android activities, web UI).

- [x] Product framing corrected everywhere: catalog + discovery + watch flow,
      Drive is storage only — no "Drive watcher" wording remains in README,
      ARCHITECTURE, ROADMAP or client READMEs.
- [x] Sign-in model documented as username + password with "Connect to
      Google / Connect to GitHub" service buttons; OAuth login routes marked
      legacy pending Phase 12 (`/api/auth/login|signup` verified present in
      `backend/src/api/credentials.ts`).
- [x] RPC surface claims match code: 48 unary (17 core in `rpc/api.ts` + 31
      additions in `rpc/api-v2.ts`) + `WatchJob` over `/ws/jobs`.
- [x] Search/ranking claims match `backend/src/adapters/*` + `search/knaben.ts`
      + `core/src/scoring.rs`: 0.40 HEVC / 0.25 1080p / 0.20 seeders /
      0.15 size ≤ 8 GiB, +0.05 per confirming source (cap +0.15), top 25
      merged / top 10 Knaben-only.
- [x] Pipeline claims match `backend/src/jobs/pipeline.ts` +
      `actions/subtitle_pipeline.py`: stages search→acquire→transcribe→
      translate→sync→mirror→finalize; Groq `whisper-large-v3` ASR,
      `llama-3.3-70b-versatile` translation, timestamps never sent to the LLM.
- [x] Client reality documented honestly: desktop spawns system mpv (libmpv
      embedding = Phase 13) with the invalid `--secondary-sub-file` and
      refresh-token bugs listed; Android has no chapters/skips UI and
      `Downloads.kt` is dead code (Phase 14); the 300→100 watch-batch flush
      bug is documented.
- [x] ROADMAP statuses corrected (desktop/mobile phases now `[~]` with the
      real gaps) and the v6 build order (Phases 12–16) added.
- [x] Six new ADRs appended to docs/DECISIONS.md, all dated 2026-12-21.
- [x] CACHE.md never-cache list no longer references the nonexistent
      `/api/new-this-week` route (`/api/incoming` no-store semantics kept).
- [x] CHANGELOG.md carries the Docs-v6 entry; `.github/workflows/` presence
      re-confirmed (ci/deploy/release/acquire/subtitle) so README CI claims
      stay valid.

## v6 — auth flip, service connects, themes, native-client fixes (2026-12-21)

- [x] `npm run typecheck` — clean after the auth/provider rewrite.
- [x] `npm test` — 87/87 backend unit tests pass (no test imported the
      removed OAuth login routes; the never-cache list is unchanged).
- [x] `node scripts/visual-check.mjs` — 18/18 route checks, twice in a row
      (landing expectation updated to the new username-first copy; stub
      server covers `GET /api/connect`).
- [x] `npm run a11y` — axe gate green on home/library/search/title/player.
- [x] `node scripts/budget.mjs` — 70.8 / 120 KB gzipped (grew from 66.8 KB
      with the theme blocks + motion layer; SW precache bumped to
      `niva-static-v8` so installed PWAs re-fetch the new shell).
- [x] `node scripts/cache-audit.mjs` — passed.
- [x] `npx wrangler deploy --dry-run` — clean.
- [x] Python pipeline tests — subtitle pipeline OK, Drive runner OK.
- [x] OAuth login surface gone: no `/auth/google|github` references remain
      in ui/, ui-dist/, mobile sources (grep-verified); `#/auth` renders the
      password card; noscript text updated.
- [x] Connect flows: `/auth/github/connect` requires a session and 302s to
      GitHub's authorize page with `repo` scope; callback seals
      `v1:github_runner:{userId}` (AES-GCM, Drive seal format);
      `GET /api/connect` → `{drive, github:{login,last4}}`;
      `POST /api/connect/github/disconnect` deletes the record.
- [x] Dispatch order: per-account token (kv) → `GHA_TOKEN` → typed error
      pointing at the Connect button (unit-covered paths untouched).
- [x] Native login: `x-niva-client: native` on `/api/auth/login` returns
      `{user, access_token, refresh_token, session_id}` (sessions row
      written); desktop wizard + Android `LoginActivity` consume it.
- [x] Desktop: `open_in_browser` registered; `--secondary-sub-file` replaced
      with `--sub-file` × 2 + `--secondary-sid=auto`; `--start` resume; JSON
      IPC tracker posts `UpdateWatchPosition` every 10 s (unix-only, best
      effort). Rust compile not runnable in this sandbox — CI build covers it.
- [x] Android: `WebViewLoginActivity` deleted (code + manifest + layout);
      player overlay wires skip/chapters/speed; flush sends ≤ 100 and removes
      exactly the sent ids; new Midnight palette in `colors.xml` mirrors the
      web theme.
- [x] `sync-ui.mjs` copies `ui/public` → `backend/public`,
      `clients/desktop/ui-src`, `clients/mobile/app/src/main/assets/web`.
