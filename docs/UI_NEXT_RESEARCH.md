# Niva UI — Next Generation Research (Preact + Tailwind v4)

## Goal
Replace the zero-dependency vanilla JS client (`ui/public/app.js`, 6.8k lines)
with a maintainable, lightweight component stack while preserving the backend
contract, auth, profiles, parental gates and native clients.

## Decisions
- **Framework: Preact 11** — ~3–4 KB core, React-compatible JSX, hooks,
  signals. Incremental adoption possible (islands). Vite + `@preact/preset-vite`.
- **Styling: Tailwind CSS v4** — CSS-first config (`@theme`), semantic
  CSS-variable tokens, container queries for cards, `motion-reduce` variants.
- **Routing: preact-iso** (recommended over preact-router).
- **State: @preact/signals** for shared reactive state; built-in hooks for local.
- **Playback: hls.js (lazy) + native `<video>`** for HLS; Shaka Player is the
  fallback when DASH/DRM is needed. Skip-intro and speed are app-level logic.
- **PWA: vite-plugin-pwa** (deferred; manifest + service worker kept as static
  assets for now).

## Why not a full rewrite in-place
The release pipeline (`scripts/sync-ui.mjs`, `.github/workflows/release.yml`)
copies `ui/public` verbatim into backend/public and native bundles, and the
PWA relies on `sw.js`, `manifest.webmanifest`, icons. Replacing `ui/public`
wholesale would break offline + native builds. So the new UI lives in
`ui-next/` and is promoted later.

## Lessons borrowed from existing projects
- Jellyfin Web: explicit loading skeletons, empty/error states, image fallbacks.
- Stremio Web: navigation destinations, gamepad/focus support, catalog loading
  placeholders.
- Vidstack / Media Chrome: accessible, composable player controls.
- Netflix/Apple TV/Disney+/Max/Prime/Hulu: resume-first Home, ranked Top 10
  rows, decision info before play, remote-first 10-foot focus, reduced motion.

## Patterns adopted
- Semantic tokens (`--color-canvas/surface/text/muted/accent`) over raw hex.
- Container queries for reusable cards; viewport breakpoints for page layout.
- Restrained motion with `prefers-reduced-motion` honored.
- Visible keyboard focus (`:focus-visible` ring).
- Explicit loading / empty / error states on every route.

## Evidence gaps
- No primary source confirms a Netflix/YouTube-scale service built on Preact;
  the choice rests on bundle size + incremental migration, not social proof.
- Bundle sizes must be measured on the real app, not framework marketing numbers.

## Status
- `ui-next/` builds (`npm run build`) and serves (`npm run dev`).
- Shell + 10 routes ported (Home, TitleDetail, Search, Discover, Library,
  MyCinema, Downloads, Settings, Auth, Player).
- Backend wiring reuses `/niva.v1.Api/*` and `/api/*`; no backend changes.
- Pending: PWA assets, service worker, full feature parity, promotion to
  `ui/public`.