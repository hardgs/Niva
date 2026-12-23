# Niva UI Research — six streaming platforms (v54, 2026-12-23)

This document records what the v54 redesign is based on. It covers the current
(2024–2026) interfaces of six platforms and the patterns Niva adopts or avoids.
Product interfaces change by region, device and plan; "not verified" below means
no current source was found, not that the feature does not exist.

Related: `docs/RESEARCH.md` §8 (motion, elevation and dark-surface sources),
`docs/UI_DESIGN_SYSTEM.md` (the system built from this research).

## Method

- Sources: official product announcements, help centers and app guides from
  the six platforms, plus recent independent reviews of their TV UIs.
- Each platform was checked against seven areas: navigation, home, discovery,
  title details, playback, responsive/TV, and motion/feedback.
- Every adopted pattern was then implemented against real Niva data and
  checked in Chromium (see `docs/UI_VERIFICATION.md`). Nothing is copied
  pixel-for-pixel; no trademarks or artwork are used.

## Platform summaries

### Netflix
- 2025 TV redesign: persistent Search, Shows, Movies, Games and My Netflix
  shortcuts; My Netflix collects Continue Watching, My List and Remind Me.
- Title cards show more decision information before selection (synopsis,
  runtime, awards, Top 10 history, cast). Browse includes Top 10 rows.
- Player: audio/subtitle choice, mobile playback speed, keyboard Skip Intro.
- Known weakness: larger auto-expanding preview cards show fewer titles per
  screen, need more scrolling and can make browsing feel slower.
- Sources: https://www.netflix.com/tudum/articles/netflix-new-tv-layout ·
  https://about.netflix.com/en/news/unveiling-our-innovative-new-tv-experience ·
  https://help.netflix.com/en/node/47765 · https://help.netflix.com/en/node/116584 ·
  https://help.netflix.com/en/node/372 · https://help.netflix.com/en/node/24855 ·
  https://www.techradar.com/streaming/the-new-ui-is-borderline-unusable-netflix-subscribers-are-still-complaining-about-the-app-re-design-and-im-100-percent-with-them ·
  https://www.hollywoodreporter.com/tv/tv-news/netflix-new-layout-homepage-why-changed-1236263688

### Apple TV app
- iPhone/Android use bottom tabs; TV, iPad and computers use a sidebar. On TV
  the remote opens the sidebar and a profile switcher sits at the top.
- Home: featured items, Continue Watching, then more rows. The 2023 redesign
  added collections (New Shows & Movies, Top Charts, Trending, For You).
- Search covers title, cast, genre and natural-language descriptions.
- Player: play/pause, 10-second skips, audio/subtitle selection and playback
  speed on iPhone/iPad; on TV remotes, held Left/Right scrubs at 2×–4× and
  skipping back turns subtitles on for 10 seconds.
- 2025 tvOS redesign uses Liquid Glass and cinematic poster art.
- Sources: https://support.apple.com/guide/tvapp/navigate-the-apple-tv-app-atvb5e608b5e/web ·
  https://support.apple.com/guide/tv/start-watching-on-the-home-screen-atvbe160da08/26/tvos/26 ·
  https://www.apple.com/newsroom/2023/12/redesigned-apple-tv-app-elevates-the-viewing-experience/ ·
  https://support.apple.com/guide/tvapp/search-atvb6e36d991/web ·
  https://support.apple.com/guide/tvapp/control-playback-atvb5e386e66/web ·
  https://www.apple.com/newsroom/2025/06/apple-tv-brings-a-beautiful-redesign-and-enhanced-home-entertainment-experience/

### Disney+
- 2025–26 redesign: top bar with For You and subscription tabs, a Live hub,
  more prominent profiles on Home.
- Home: personalized For You, dynamic hero video, brand rows, "New Series",
  "New Movies", "Season Finale" badges.
- Player (TV review): 10-second remote skips, up to 4× scrubbing, Skip Intro,
  Next Episode during credits; official help covers audio and captions.
- Known weakness from an older TV review: oversized rows; deep placement of
  live/sports content (the new Live hub targets that).
- Sources: https://www.disneyplus.com/en-us/explore/articles/disney-plus-app-redesign-new-features ·
  https://thestreamable.com/disney-plus-user-interface-review ·
  https://help.disneyplus.com/en-GB/article/disneyplus-en-gr-player-controls

### Max (HBO Max)
- 2025 connected-TV update moved Home, Series, Movies, HBO, Sports, CNN Max
  into a left menu with Search, My Stuff, Settings and Profiles.
- Home combines popular titles, Continue Watching, My List, featured
  collections and Recommended For You; personalization can reorder shelves.
- Adds What's New and Categories; search covers title, brand, genre, keyword,
  cast, creator and episode title.
- Player help: play/pause, seekable progress bar, 10-second skips,
  subtitle/audio settings, automatic next episode with a 15-second countdown.
  Audio-description indicators appear on supported title pages.
- Sources: https://press.wbd.com/us/media-release/new-max-navigation-menu-launches-today?language_content_entity=en ·
  https://help.max.com/bs-en/Answer/Detail/000002559 ·
  https://www.theverge.com/2024/8/5/24210825/max-personalized-homepage-viewers-watch-more ·
  https://help.max.com/us/Answer/Detail/000002539 ·
  https://help.max.com/aw-en/answer/detail/000002553 ·
  https://help.max.com/us/Answer/Detail/000002510 ·
  https://help.max.com/us/Answer/Detail/000002541 ·
  https://press.wbd.com/us/media-release/hbo-max/max-updates-homepage-user-interface-enhanced-video-elements

### Prime Video
- 2024 redesign: top navigation bar (Home, Movies, TV Shows, Sports, Live TV,
  Prime, add-on subscriptions), a Subscriptions destination, hero rotator with
  direct play/purchase/subscribe actions, rows such as Made for You, Top 10
  and Trending, and clear included/add-on/paid labels.
- AI-assisted personalized topics ("mind-bending sci-fi") were announced as a
  limited beta.
- Help documents subtitle/caption and audio/language selection from playback
  controls and remotes.
- Known weakness: very long genre rows make finding a title laborious; paid,
  add-on and included titles were still reported as visually confusing.
- Sources: https://www.aboutamazon.com/news/entertainment/prime-video-updated-steaming-experience ·
  https://www.aboutamazon.com/news/entertainment/what-to-watch-amazon-prime-video-ai-topics ·
  https://www.primevideo.com/help?nodeId=GUZE7UNGCAN9UUM4 ·
  https://www.primevideo.com/help?nodeId=GYWG45TK599P4KUL ·
  https://www.trustedreviews.com/opinion/sound-and-vision-the-prime-video-facelift-still-hasnt-fixed-some-key-issues-4545490 ·
  https://www.pocket-lint.com/amazon-prime-video-ruined

### Hulu
- December 2024 TV update: TV, Movies and Sports in master navigation;
  vertically navigated collections and horizontally browsed tiles. Tile size
  carries emphasis (promoted titles larger, Keep Watching smaller).
- 2024 announcements: personalized ordering, like/dislike feedback, better
  search for misspellings and abbreviations.
- A 2025 review: Search is in the TV sidebar with genre and trending
  carousels; Continue Watching was buried under several rows; selecting a
  title from Home could go straight to playback, so episodes were harder to
  reach.
- Sources: https://press.hulu.com/storage/uploads/24/38/2438C1A2-4195-CE72-05B6-D5CB2AB9B0D4/press-release-34-1403946.pdf ·
  https://press.hulu.com/storage/uploads/A9/23/A923CF95-02AC-B65B-7E11-08330E7A73DA/press-release-34-1403996.pdf ·
  https://thestreamable.com/hulu-user-interface-review ·
  https://www.reviews.org/tv-service/hulu-review

## Comparative patterns

| Area | Pattern that works | Who does it | Pitfall to avoid |
| --- | --- | --- | --- |
| Navigation | Persistent, legible destinations; profile switch one click away | Netflix TV, Max TV, Apple TV | Burying search or profile switching |
| Home | Continue Watching directly under the hero; hero leaves room for the next shelf | Netflix, Apple TV | Hero + oversized cards that hide the rest of Home |
| Rows | Ranked rows (Top 10) and a small, ordered set of shelves | Netflix, Prime Video | Very long undifferentiated rows |
| Discovery | Filter by type/mood, quick categories, clear empty states | Max Categories, Hulu | Filters lost after Back; blank empty results |
| Details | Decision info visible before and on the page: synopsis, runtime, rating, cast, episodes, similar | Netflix, Hulu (episodes) | Home tile jumps straight to playback with no info |
| Playback | Timeline, skips, captions/audio, speed, next episode, focus-visible controls | Apple TV, Disney+, Max | Controls that need hover or a mouse |
| TV / 10-foot | Remote-first focus, large targets, focus restored after every view | Apple TV, Max | Focus dropped to page body; tiny controls |
| Motion | Short, state-explaining transitions; respect reduced motion | Prime Video, Apple TV | Decorative animation and autoplaying previews |

## What Niva adopts (and what it rejects)

Adopted:
1. **Resume-first Home**: Continue Watching is the first slide and shelf; the
   hero is capped to 46 % of the viewport, so the next shelf is always visible.
2. **Ranked row**: "Top 10 movies" shows large rank numbers drawn from the row
   order (a real ranking, not decoration).
3. **Decision info at browse time**: tiles carry year, type, resume time and
   progress; catalog cards carry rating, runtime, genres and cast on the page.
4. **One search entry everywhere**: topbar pill on desktop/tablet, bottom-nav
   tab on mobile, and an idle state that explains the three search modes.
5. **Discovery without a query**: mood pills, type pills, length filter, quick
   filters, an upcoming hero and real result cards with Play/Details.
6. **A real Downloads center**: counts, storage meter, per-state rows
   (downloading, queued, failed, completed, expired/cancelled), error text and
   Retry.
7. **Safety information that is visible, not buried**: Parents guide lists all
   seven advisory categories with a severity scale, unknown data as "No data",
   official rating, Screenwise meters and the active profile's rule.
8. **Personalization you can see**: Appearance Studio live preview updates on
   every theme, accent, shape, size and density change.
9. **10-foot mode**: stronger focus ring, larger type and cards, focus
   restored to the hero action after every render, no hover-only controls.
10. **Empty states that guide**: icon, one-line explanation and a real next
    step (Search / Discover / clear filters).

Rejected:
- Giant auto-expanding preview cards and autoplay video on focus/hover.
- Rows with no grouping or ranking ("wall of shelves").
- Home tiles that skip the details page.
- Controls that depend on hover, or touch targets under 24×24 px.
- Decorative widgets without a working action.

## Limits of this research

- Device-by-device details for title pages, empty states, skeletons and exact
  motion timings could not be verified for all six platforms from public
  sources. Niva's choices there rest on the platform docs above plus the
  HIG / Material guidance recorded in `docs/RESEARCH.md` §8.
- The six platforms are not open source; this is a pattern study, not a
  reverse engineering of their code.
