# Niva research notebook

Short notes from external research. Each entry records the source, the useful
pattern, and the decision taken in Niva. Facts from sources are separated from
our own design choices.

## 1. TV focus and launch behaviour

- Sources:
  - Mercury Blog, "Designing great streaming TV apps, Pt 2: Top or left navigation"
    (2022) — recommends focusing the featured Home item on launch and loading
    sections on focus.
    https://blog.mercury.io/designing-great-streaming-tv-apps-pt-2-top-or-left-navigation
  - Android Developers, "TV navigation" — a D-pad user must reach every visible
    control, scrolling lists must keep scrolling, and focus must always be
    obvious and never missing after start or idle.
    https://developer.android.com/training/tv/get-started/navigation
  - BBC GEL, "How to design for interactive TV experiences" — focus must be
    clear from 10 feet; hide player UI shortly after playback starts.
    https://www.bbc.co.uk/gel/features/how-to-design-for-interactive-tv-experiences
  - Smashing Magazine, "Designing For TV: Principles, Patterns And Practical
    Guidance (Part 2)" (2025) — focus is the core of TV interaction; Back
    should return to the menu.
    https://www.smashingmagazine.com/2025/09/designing-tv-principles-patterns-practical-guidance
- Decision (Niva): `tv.js` now puts focus on the hero primary action after each
  render, replaces a provisional menu-link focus once the hero loads, and keeps
  D-pad focus when the app re-renders `#app`. Verified with `?tv=1` in Chromium:
  focus ends on the hero "Resume" / "Find releases" button. Native TV hardware
  and a real remote were not available.

## 2. Continue Watching and discovery hierarchy

- Sources:
  - Prototypr, "UX research findings: How users consume video content" (2017) —
    "Continue watching", search and "My list" matter as much as recommendations;
    viewing is often about continuity.
    https://blog.prototypr.io/ux-research-findings-how-users-consume-video-content-86553c11c346
  - Plex support, "Navigating the Big Screen Apps" — Continue Watching and
    Recently Added are the core Home rows.
    https://support.plex.tv/articles/navigating-the-big-screen-apps
  - YouTube TV Library redesign (2023) — decluttering navigation with filters and
    adding a catch-up shelf for favourites.
    https://blog.youtube/news-and-events/youtube-tv-live-guide-and-library
- Decision (Niva): Home shows Continue Watching directly below the hero, before
  the IMDb catalog shelves. Verified in Chromium (shelf order: Continue Watching
  first).

## 3. Watch diary and personal library

- Sources:
  - Letterboxd FAQ — logging a film records the watched date and builds the
    Diary; marking "watched" back-fills the tally.
    https://letterboxd.com/faq
  - Plex support, "Using the Library View" — filter + sort + view mode controls
    (grid/list) beside the library.
    https://support.plex.tv/articles/200392126-using-the-library-view
  - Plex support, "Mark as Watched or Unwatched" — partially watched items keep
    a progress bar and "Resume" label.
    https://support.plex.tv/articles/201018487-mark-as-watched-or-unwatched
- Decision (Niva): Library has a watch diary card built from real
  `ListHistory` rows (month grid, active days, per-day list, watched time) and
  keeps the chosen filter and sort in `localStorage`. Verified in Chromium.

## 4. Discovering across media types

- Sources:
  - Plex support, "Using the Library View" — top-level filter (All / Unplayed),
    type filter, sort, and grid/list views.
  - Cinaura docs, "Filter your library" — pills for type/length/age/watched and
    an explicit "TV vs phone" filter layout.
    https://docs.cinaura.tv/library/filters
  - YouTube TV Library redesign — filters plus a compact catch-up row.
- Decision (Niva): Niva is a general media platform. There is no separate anime
  section. Discover has media-type pills (All / Movie / Series / Anime) over the
  real `/api/discover` rows and keeps the chosen type, mood and text filter in
  `sessionStorage` while the user opens a title. Anime appears as two compact
  shelves ("Anime coming" in Home and Discover). `/api/discover` now also returns
  `kind` so the type pills filter real data.

## 5. Accessibility and target size

- Sources:
  - W3C, WCAG 2.2 — SC 2.5.8 Target Size (Minimum): 24×24 CSS px for pointer
    targets; SC 2.4.11 Focus Not Obscured.
    https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html
    https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum.html
  - OTTCompliance, "WCAG video player checklist" — 4.5:1 text contrast, 3:1 large
    text, 24 px targets, D-pad key events are a keyboard interface.
    https://ottcompliance.com/accessibility/wcag-for-streaming-apps
- Decision (Niva): hero indicator dots have 24 px tall hit areas around 10 px
  visual dots; coming-tile list roles were fixed; the diary uses `role="group"`;
  settings selects and inputs have real label/for pairs. Checked with axe-core
  4.x (WCAG 2.0/2.1/2.2 A+AA tags) in Chromium on 9 routes: 0 violations after
  the fixes. Automated axe is not a substitute for a screen-reader test, which
  was not run.

## 6. Player overlay behaviour

- Sources:
  - Apple Developer HIG, "Playing video" — transport controls should be quick
    and succinct; supplementary info in tabs.
    https://developer.apple.com/design/human-interface-guidelines/playing-video
  - BBC GEL — hide player UI shortly after playback starts, keep onward options
    ready.
  - OTTCompliance — captions, keyboard access, contrast for labels over video.
- Decision (Niva): keep the existing real `<video>` / libmpv controls; pause
  auto-hide while a menu is open or a control has focus; Escape closes the
  topmost overlay first; all controls have icons. Real stream playback was not
  verified in this environment.

## 7. Native clients

- Sources: project source only (`clients/desktop`, `clients/mobile`).
- Findings: Tauri desktop (Rust + mpv) and Android (Kotlin + ExoPlayer) share
  the web UI bundle and the protobuf RPC contract. No `cargo`, `gradle` or
  `java` toolchain exists in this environment, so no native build or device
  test ran. Shared UI changes are synced to both clients; contract changes must
  stay additive.
- Update (v53): Rust 1.100.1 and JDK 17 + Android SDK 34 + NDK r27c were
  installed in user space. `niva-core` unit tests run (25/25) and an Android
  debug build was attempted (result in VERIFY v53). No device or emulator run.

## 8. Premium finish: motion, depth and artwork (v53)

- Sources:
  - Apple HIG, "Motion" — fluid motion gives feedback and status; respect the
    Reduce Motion setting.
    https://developer.apple.com/design/human-interface-guidelines/motion
  - Apple HIG, "Designing for tvOS" and "Focus and selection" — the focus
    system gently highlights and expands the focused item; edge-to-edge
    artwork and subtle motion make a cinematic experience readable from the
    room.
    https://developer.apple.com/design/human-interface-guidelines/tvos
    https://developer.apple.com/design/human-interface-guidelines/focus-and-selection
  - Apple HIG, "Dark Mode" — a dark palette with more perceptual contrast so
    content stands out from the background.
    https://developer.apple.com/design/human-interface-guidelines/dark-mode
  - Apple Newsroom, "Apple TV brings a beautiful redesign and enhanced home
    entertainment experience" (tvOS 26, June 2025) — the design keeps focus on
    what is playing; the TV app shows cinematic poster art.
    https://www.apple.com/newsroom/2025/06/apple-tv-brings-a-beautiful-redesign-and-enhanced-home-entertainment-experience
  - Material Design 3, "Easing and duration" and "Elevation" — short utility
    transitions use quick standard easing; elevation is a small fixed set of
    levels, with the top levels kept for hover/drag (interacted) states.
    https://m3.material.io/styles/motion/easing-and-duration/tokens-specs
    https://m3.material.io/styles/elevation/applying-elevation
  - Smashing Magazine, "Designing For TV: Principles, Patterns And Practical
    Guidance (Part 2)" (2025) — scaling the focused item creates depth; focus
    is the core of TV interaction.
    https://www.smashingmagazine.com/2025/09/designing-tv-principles-patterns-practical-guidance
  - Plex blog, "Choose your own adventure: Introducing Modern Layout" (2021)
    and Luis Herrero's Plex TV layout case study — artwork first, UI supports
    the poster; metadata at a glance; background colour taken from the art.
    https://www.plex.tv/blog/choose-your-own-adventure-introducing-modern-layout
    https://luisherrero.es/plex
  - Plex blog, "Finding Your True Colors with Plex" (2021) — accent and focus
    colours as design tokens so themes swap cleanly.
    https://www.plex.tv/blog/finding-your-true-colors-with-plex
  - Hulu design-token breakdown (community study, 2026) — near-black canvas,
    two or three raised surfaces, accent glow under the primary CTA, tile
    shadow on focus, 200–300 ms transitions, 4 px focus ring.
    https://www.aiwebstyle.com/styles/hulu.html
- Decision (Niva): a v53 "Premium Finish" CSS layer that only uses the
  existing tokens and theme-aware `color-mix` colours, so all 7 themes and the
  daylight theme keep their contrast:
  - motion tokens `--dur-1..4` (120/200/320/480 ms) and `--ease-out/in/std`;
  - one rest shadow and one lifted shadow for tiles, cards, rows and profile
    cards; the accent glow sits only on the primary button and active pills;
  - hero: taller frame, heavier title, 46 px CTAs, copy rise-in on slide
    change, no dark scrim over hero artwork;
  - artwork: poster zoom (1.055) and gradient base on hover (hover-capable
    pointers only), 2-line title clamp, 8 px row scrollbar, larger TV cards;
  - press feedback on buttons, pills and icon buttons; focus-within lift and
    ring on tiles; `prefers-reduced-motion` removes all travel and animations.
- Limits: measured only in headless Chromium at desktop and phone widths.
  Motion feel, 10-foot TV viewing and Fluent/other platform conventions were
  not tested on real hardware.
