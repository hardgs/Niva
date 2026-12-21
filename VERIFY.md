# VERIFY — v10 (IMDb catalog is the library)

Every check below was executed in this working tree.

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
