# Niva UI Verification (v54, 2026-12-23)

Environment: Node 24.22.1, Playwright Chromium 1260 (headless shell, system
libraries extracted in user space), stub API via `scripts/stub-server.mjs`,
positions starting from the v53 tree. Every check below ran on the final code
unless marked otherwise.

Commands:

```bash
node scripts/ui-verify.mjs                      # 11 viewports × 14 routes
node scripts/ui-verify.mjs --axe --vp=360x800,1440x900,1920x1080-tv \
  --routes=home,discover,library,downloads,search,catalog,player,settings,profiles
node scripts/visual-check.mjs                   # existing route assertions
node scripts/a11y.mjs                           # existing axe gate
node scripts/budget.mjs
cd backend && npx tsc --noEmit && npx vitest run
```

## Results

| Check | Result |
| --- | --- |
| Viewport matrix (`ui-verify.mjs`, 11 viewports × 14 routes) | **154 checks, 0 problems**: no horizontal overflow, no visible broken image, no element past the right edge outside a scroller, no page/console error |
| axe-core WCAG 2.0/2.1/2.2 A+AA (`ui-verify.mjs --axe`, 3 viewports × 9 routes) | **27 checks, 0 violations** (360×800, 1440×900, 1920×1080 TV; Home, Discover, Library, Downloads, Search, Catalog, Player, Settings, Profiles) |
| Existing route checks (`visual-check.mjs`) | **25/25** desktop + **6/6** mobile (390×844) |
| Existing axe gate (`a11y.mjs`) | **5/5 routes OK**, gate passed |
| Theme contrast check (7 themes × Home, axe A+AA) | **0 violations** in Midnight, Aurora, Sunset, Forest, Noir, Daylight, Matcha (run after the v54 CSS layer; before the final poster-link tweak, which adds no colors) |
| Player axe on 390×844 and 1440×900 after the seek fix | 0 violations both |
| UI bundle size (`budget.mjs`) | 152.9 KB gzipped (was 144.6 KB; script reports "no limit") — +8.3 KB for the v54 layer |
| Bundles synced (`sync-ui.mjs`) | `ui/public` → `backend/public`, `clients/desktop/ui-src`, `clients/mobile/ui-dist` |
| JS syntax (`node --check` on `app.js`, `player.js`, `tv.js`) | pass |
| Backend typecheck + tests (unchanged by this round) | `tsc --noEmit` pass; **293 passed, 5 skipped** |

### Viewports covered by the matrix

360×800 · 390×844 · 430×932 · 600×900 · 768×1024 · 1024×768 · 1280×800 ·
1440×900 · 1920×1080 (TV mode) · 2560×1440 · 3840×2160.

Routes: Home, Discover, Library, Downloads, Search, Catalog detail, Title
detail, Player, Settings, Profiles, Calendar, Playlists, Jobs, Year in Review.

### Hero measurements (after)

| Viewport | Hero height | Share of viewport | Root font size |
| --- | --- | --- | --- |
| 360×800 (Home) | 368px | 46 % | 16px |
| 390×844 (Home) | 388px | 46 % | 16px |
| 768×1024 (Home) | 471px | 46 % | 16px |
| 1440×900 (Home) | 414px | 46 % | 16px |
| 1920×1080 (TV, Home) | 540px | 50 % | 18px (+ TV 20px base) |
| 2560×1440 (Home) | 600px | 42 % | 20px |
| 3840×2160 (Home) | 900px | 42 % | 26px |

Before (measured from the before screenshots in the first capture, not from
an instrumented run): 390×844 ≈ 490px (≈ 58 %), 1440×900 ≈ 580px (≈ 64 %).
The 1440×900 catalog and title pages were about the same height.

Note: the `--hero-h` token only takes effect through the compound selector
`.feature-hero.hero-carousel` (the carousel is the same element, not a
child). The v53 rule used a descendant selector and never matched; this was
found by measurement during round 3 and fixed.

### Interaction checks (Chromium, stub API)

- **TV remote flow** (1920×1080, `?tv=1`): focus lands on hero primary
  "Resume" after render → ArrowDown → "Open Dune: Part Two" (poster link) →
  ArrowRight → "Open Baby Reindeer" → Enter → `#/catalog/tt13649112`.
- **Keyboard player** (1280×800): 11 control buttons, seek target 24px tall;
  `k` toggles pause (`video.paused` true, wrapper `yt-paused yt-show`).
- **Downloads with states** (seeded `niva.downloads` fixture in localStorage):
  shows counts (2 in progress, 1 failed, 1 completed, 1 expired), "Downloading
  62%", queued row, failed row with the backend error text and Retry/Remove,
  completed row with Play/Extract/Remove, and an Expired row with no Play
  button and an "Expired — <date>" line. Screenshot:
  `docs/screenshots/v54-downloads-states-1440x900.png` (fixture data, not a
  live download).
- **Mobile catalog** (390×844): first 5 chips, 2-line plot, About facts grid,
  Parents guide single-column layout with severity meters, More like this.

### Screenshots (`docs/screenshots/`)

`v54-home-*`, `v54-discover-*`, `v54-library-*`, `v54-downloads-*`,
`v54-search-*`, `v54-catalog-*`, `v54-player-*`, `v54-settings-*`,
`v54-profiles-*` for 1440×900, 390×844, 768×1024 and 1920×1080-tv (24 files),
plus `v54-downloads-states-1440x900.png` and `v54-theme-*.png` for the seven
themes. Before images: `v52-*` and `v51-*` in the same folder.

The screenshots were inspected visually during the work. Round 2 fixes came
from that review: catalog phone hero chips/scrim, library toolbar fit, download
progress bars (block layout), storage bar height, expired/cancelled labels.

## Not verified

- Real stream playback (the stub video is a synthetic fixture) and the full
  player settings/chapters/dual-subtitle flow on a real file.
- Android APK, Android WebView, desktop Tauri window: not built or run in this
  round. The UI bundles were synced only.
- Screen-reader walkthrough (NVDA/VoiceOver/TalkBack), iOS Safari, Firefox.
- Low-end device / throttled network performance; no timing or FPS numbers
  were measured.
- Bulk selection in Library and per-stage download pipeline are not
  implemented (no backend contract; see `docs/UI_AUDIT.md` §3).
- The 7-theme axe pass ran before the last poster-link tweak (no color
  changes since).
