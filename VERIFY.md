# VERIFY — v10 (IMDb catalog is the library)

Every check below was executed in this working tree.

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
