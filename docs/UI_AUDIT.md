# Niva UI Audit (v54, 2026-12-23)

Scope: `ui/public` (index.html, styles.css, app.js, player.js, tv.js,
icons.js) and the synced copies in `clients/desktop/ui-src` and
`clients/mobile/ui-dist`. Backend contracts, auth, profiles, parental gates
and the native shells were not changed.

"Before" evidence: screenshots captured from the v53 build in Chromium
(stub API) on 1440×900, 390×844 and 768×1024. "After": `docs/screenshots/v54-*`.

## 1. UI inventory (before the redesign)

| Area | Screens / components | Notes |
| --- | --- | --- |
| Shell | sidebar (desktop, collapsible), tablet icon rail, topbar (brand, search pill, notifications, avatar + profile popover), bottom nav (5 tabs, < 768px), toasts, offline banner, install chip, mini player | `shell()`, `buildShell()` |
| Entry | landing (`#/`), auth sign-in / sign-up (`#/auth`), onboarding wizard (`#/onboarding`: welcome, genres, questions, titles, review) | |
| Home | hero carousel (Continue Watching first, then catalog picks), Continue Watching, Top 10 movies, Vitrin, New, Recommended, Best series, Best animation, Watch next, My list, Recently added, Recently watched, Family, Favorites, Watchlist, Coming worldwide, Anime coming, personalization invite, Finish tonight (hidden) | `renderHome()` |
| Discover | page head + "Decide for me", upcoming hero, media-type pills, length filter, name filter, mood pills, results, quick filters, Anime coming shelf, Coming worldwide shelf | `renderDiscover()` |
| Library | Continue Watching shelf, filter tabs, sort, grid/list toggle, poster grid or rows, Watch diary (month calendar + day list) | `renderLibrary()`, `loadDiary()` |
| Downloads | storage line, In progress / Completed / Expired lists | `renderDownloads()` |
| Title pages | catalog detail (`#/catalog/:imdbId`): hero, actions, About card, Parents guide, seasons + episodes, More like this; local title (`#/title/:id`): hero, actions, About card, episodes, Files, Chapters, More like this | `renderCatalogDetail()`, `renderTitleDetail()` |
| Search | hero search form, 3 tabs (Catalog, Releases, Inside transcripts), recent searches, result rows, acquire panel | `renderSearch()` |
| Player | video stage, gesture layer, big play, control bar (seek, play, prev/next, mute, volume, time, CC, mini, info, settings, cast, PiP, fullscreen), settings sheet, chapters, skip-intro button, dual subtitles, word card, help overlay, mini player, cinema mode | `player.js` |
| Media pages | Calendar (month grid + list), Playlists (shared + smart), Jobs (pipeline rows), Year in Review, shared playlist (`#/p/:token`), public profile, Admin | `renderCalendar/Playlists/Jobs/Year/SharedPlaylist/PublicProfile/Admin` |
| Settings | Account, Recommendations, Services (Drive, GitHub, Trakt), Storage/cache, AI/performance, Appearance Studio (7 themes, accent, density, poster size, shape, text size, motion), Advanced, Danger zone | `renderSettings()` |
| Profiles | profile cards, create/edit, PIN dialog, profile switch menu | `renderProfiles()`, `openProfileMenu()` |
| Shared UI | buttons, icon buttons, pills, tabs, chips, tiles, shelves, cards, rows, progress bars, skeleton, empty state, toast, dialogs/overlays (torrent picker, trailer, save sheet, PIN, context menu, popovers) | helpers in `app.js` |

## 2. Defects found and fixed

Severity: H = blocks or misleads users, M = clear quality loss, L = polish.

| # | Sev | Area | Defect (before) | Fix (after) | Evidence |
| --- | --- | --- | --- | --- | --- |
| 1 | H | Tiles / menus | Save button and save-menu rows used the full-width "＋" glyph. The UI font has no CJK glyph → a tofu box on every poster. | SVG `plus` icon; plain "+" in menu rows. | v54 screenshots; code `withSave()` |
| 2 | H | Home / catalog | Hero took ~58–64 % of the viewport on desktop and phone; the first shelf or the About card was below the fold. | `--hero-h` token: 46vh capped 480px (phone 46svh capped 420px, TV 52vh), stronger scrims. | hero measured 378px (42 %) at 1440×900, 371px (44 %) at 390×844 |
| 3 | H | Title pages | The About card rendered as an empty bar: a v38 rule hid `.about-h` and every paragraph after it → synopsis, director and cast were gone. | Rule removed; About card rebuilt as synopsis + `.fact-grid` (type, year, runtime, rating, IMDb, genres, director, cast, id). | `v54-catalog-*` |
| 4 | H | Downloads | Failed downloads were never shown (no section, no error, no retry). Cancelled rows read "Completed". Expired rows showed a Play button because `d.expired` was never set. | New center: counts + storage meter; sections In progress / Failed / Completed / Expired-or-cancelled; status chips; error text; Retry (real `GetTitle` + `startPwaDownload`); expired computed from `expiresAt`. | seeded-state capture; code `renderDownloads()` |
| 5 | H | Player (a11y) | Seek slider was 4px tall → axe `target-size` serious at 390×844. | 24px-tall input with a centered 4px painted track and 16px accent thumb (`player.js` sets `backgroundImage/Size/Position`). | axe 0 on player, mobile + desktop |
| 6 | H | TV / keyboard | No keyboard-focusable control opened a poster: tile actions are hidden on TV, only the Save button was reachable. | Every poster has an overlay link (`.poster-open`, "Open <title>") as the first focus stop; focus ring outlines the whole card. | TV remote test: Resume → ↓ "Open Dune…" → → "Open Baby Reindeer" → Enter opens catalog |
| 7 | M | Discover | Results were plain rows, not cards; search placeholder was clipped; empty state had no way back. | Poster cards with Play/Details, shorter placeholder, empty state with "Clear filters" (resets mood/type/query) or Search CTA, result count respects the chosen mood. | `v54-discover-*` |
| 8 | M | Library | No name filter; tabs said "Movie" and "Add to Watchlist"; poster showed both an "In progress" chip and a time-left chip on the art. | Search field (persisted in `niva.libq`), count, "Movies" / "Watchlist" labels, one poster badge (time left) with status chips in the meta row. | `v54-library-*` |
| 9 | M | Parents guide | Chips + one long sentence; unknown categories were omitted; no scale. | Seven categories always listed with a 4-step severity meter, "No data" for unknown, advisory flag row, official rating, Screenwise meters, active-profile rule card. Same backend data; safety info always visible. | `v54-catalog-*`, guide screenshots |
| 10 | M | Episodes | Episode summaries were hidden everywhere by a v38 rule. | Restored with a 2-line clamp on ≥ 640px. | catalog episode rows |
| 11 | M | Appearance Studio | Theme cards were a small gradient strip; accent picker was a native rectangle. | Live preview (`studio-preview`) that reacts to theme/accent/radius/density/text-size; round accent swatch; 34px presets. | `v54-theme-*`, appearance capture |
| 12 | M | Downloads empty | Three "—" dashes. | Summary card with zero counts + icon empty state with Discover/Library actions. | `v54-downloads-*` |
| 13 | M | Search | Idle page was blank under the tabs. | Idle card with icon, explanation of the three tabs and links to Discover/Library. | `v54-search-*` |
| 14 | M | Home | Catalog shelves had no hierarchy signature. | "Top 10 movies" gets CSS-counter rank numbers (1–10, real row order) with a TV size variant. | `v54-home-*` |
| 15 | L | Library toolbar | Tabs pushed the controls onto a separate line; search 220px wide. | 180px search, shorter labels, aligned 38px select, 2-line stack on phones only. | `v54-library-1440x900.png` |
| 16 | L | Phones (hero) | Catalog hero showed up to 10 chips and cast line over busy art. | First 5 chips + plot clamped to 2 lines + cast hidden under 480px (all facts stay in About); stronger bottom scrim. | `v54-catalog-390x844.png` |
| 17 | L | 4K / large screens | 2000px max width; the 112.5 % type rule at ≥ 1900px never applied (an `html` rule lost to `:root { font-size: 16px }`). | ≥ 1900px: 112.5 %; ≥ 2400px: 2800px max, 300px sidebar, 125 %; ≥ 3200px: 3400px max, 340px sidebar, 162.5 %. | measured root size 20px at 2560, 26px at 3840; overflow 0 |
| 18 | M | Home (all widths) | The v53 hero height rule used `.hero-carousel .feature-hero` (descendant) but the element has both classes, so the hero height stayed at the raw artwork ratio (≈ 64 % at 1440×900). | Compound selector `.feature-hero.hero-carousel`; measured 46 % at 360–1440, 50 % at TV, 42 % at 2560/3840. | measurement table in `docs/UI_VERIFICATION.md` |

## 3. Known issues and deliberate limits

| Item | Status | Reason |
| --- | --- | --- |
| Library bulk selection / bulk remove | Not implemented | No bulk API exists; removing media is a destructive action that needs a real backend contract. |
| Per-stage download pipeline (subtitle extraction, transcription, translation, upload) | Not shown as stages | `niva.downloads` only stores queued / downloading / done / failed / cancelled and optional progress + error. The screen shows only real states; no invented stages. |
| Little real artwork in the stub dataset | Test-data limit | The stub uses a small set of real IMDb posters; shelves repeat them because the fixture library is small, and some stub rows reuse a poster of another title (for example the Frieren upcoming hero carries the Attack on Titan still). Discover result cards fall back to initials because the stub `/api/discover` item has no poster URL. The app itself never repeats one fallback. |
| Load time / frame rate on low-end devices | Not measured | No throttled CPU/network profile was run. CSS uses transform/opacity only for motion. |
| Screen-reader walkthrough, iOS Safari, Android WebView, native desktop/Tauri window | Not verified in this round | Chromium + axe + keyboard only. |
| Real stream playback | Not verified | Stub fixture video generation is not a real stream. |

## 4. Before / after

Before screenshots were taken from the v53 tree (`/tmp/ui-before` during the
work; the same layouts are preserved as `v52-*` and `v51-*` in
`docs/screenshots/`). After screenshots are `docs/screenshots/v54-*`.
