# Niva Design System (v54)

The source of truth is `ui/public/styles.css` (tokens at the top and in the
`v53` / `v54` layers) plus `ui/public/icons.js`, `ui/public/app.js` helpers
(`h`, `btn`, `chip`, `artBox`, `shelf`, `empty`, `toast`) and
`ui/public/player.js`. Native clients reuse the same CSS/JS bundles through
`node backend/scripts/sync-ui.mjs`.

Research behind it: `docs/UI_RESEARCH.md`, `docs/RESEARCH.md` §8.

## 1. Visual identity

- **Cinematic dark first.** Seven themes, each a Newton color-wheel harmony:
  Midnight (default), Aurora, Sunset, Forest, Noir, Daylight (light), Matcha.
  Surfaces stay low-saturation; one accent hue carries action and focus.
- **Restrained accent.** Accent is used for primary actions, the active nav
  item, focus rings, progress and rankings — not for body text or every card.
- **Depth by light.** Rest and lift shadows (`--shadow-rest`, `--shadow-lift`)
  plus a 1px top sheen (`--sheen`). No heavy blur except floating chrome
  (topbar, bottom nav, hero arrows, save button).
- **Artwork first.** Posters keep 2:3, backdrops 16:9; missing artwork falls
  back to a deterministic gradient wash + initials (never a blank box, never
  the same image repeated by the app).
- **Shape.** 12–22 px radii (`--radius`, `--radius-sm`, `--radius-xs`), pills
  for filters and primary actions, round icon buttons.

## 2. Tokens (shared by every component)

### Color (per theme)
`--bg`, `--bg-soft`, `--panel`, `--panel-2`, `--panel-3`, `--line`,
`--line-soft`, `--text`, `--muted`, `--faint`, `--accent`, `--accent-2`,
`--danger`, `--ok`, `--warn`, `--grad`, `--grad-dim`, `--ring`,
`--focus-ring`, `--hairline`, `--sheen`.

Derived values use `color-mix(in srgb, var(--token) …)` so every new surface
works on all seven themes without new hex codes.

### Type roles (fluid)
| Role | Token | Size |
| --- | --- | --- |
| Hero title | `.fh-title` | `clamp(1.5rem, 1rem + 2.6cqw, 2.7rem)`; phone `clamp(1.42rem, 6.2vw, 1.95rem)` |
| Page heading | `--fs-page` | `clamp(1.6rem, 1.3rem + 1.3vw, 2.3rem)` |
| Section heading | `--fs-shelf` | `clamp(1.08rem, 1rem + .38vw, 1.3rem)` |
| Card title | `--fs-title` | `.95rem`, 2-line clamp |
| Metadata | `.tile-meta` / `.row-sub` | `.8rem`–`.85rem`, muted |
| Supporting | `.muted.small` | `.85rem` |
| Label / eyebrow | `.fact dt`, `.side-label` | `.68rem`–`.72rem`, uppercase, tracked |

Headings use `text-wrap: balance`; hero titles use tight tracking
(`-0.03em`) and line-height ≤ 1.1.

### Space, radius, shadow
- Spacing steps: `--sp-1` .35rem → `--sp-6` 2.4rem; gaps mostly .5–1rem,
  section gaps 1.9–2.4rem.
- Radii: `--radius` 16px, `--radius-sm` 10px, `--radius-xs` 8px (Appearance
  Studio can switch sharp / soft / round).
- Shadows: `--shadow-rest`, `--shadow-lift`, `--shadow-lg`,
  `--glow-accent` (primary action only).

### Motion
- Durations `--dur-1` 120ms (press/hover travel), `--dur-2` 200ms (color,
  border), `--dur-3` 320ms (tile lift), `--dur-4` 480ms (route rise).
- Easing: `--ease-out` (enter), `--ease-in` (exit), `--ease-std` (state).
- `prefers-reduced-motion: reduce` and the Motion setting remove travel,
  shimmer and pulse; state feedback (color, ring) stays.

### Layout
- `--page-max` 1500px (2000px ≥1900px, 2800px ≥2400px); `--sidebar-w` 236px
  (collapsible to 72px rail; 270px ≥1900px; 300px ≥2400px); `--topbar-h` 60px
  (54px phone); `--bottomnav-h` 62px; `--rail-w` 72px.
- Hero heights: `--hero-h` `clamp(340px, 46vh, 480px)`; phone `--hero-h-mobile`
  `clamp(300px, 46svh, 420px)`; TV `clamp(420px, 52vh, 640px)`. The hero never
  fills the viewport; the next shelf is always visible.

### Breakpoints
| Width | Layout |
| --- | --- |
| < 480px | one-column cards, two-column posters, compact hero, 5-tab bottom nav |
| 480–767px | phone: bottom nav, stacked library tools, 2–3 poster columns |
| 768–1023px | tablet: 72px icon rail, 3–5 poster columns, larger grids |
| ≥ 1024px | full sidebar + topbar search pill |
| ≥ 1900px | larger type scale and page width, taller hero |
| ≥ 2400px | 125% base size, wider page, 300px sidebar (2560×1440 displays) |
| ≥ 3200px | 162.5% base size, 3400px page, 340px sidebar, taller hero (4K at 100% scaling) |
| `body.tv` | 20px base, bigger cards, 3px focus ring with glow, no hover-only UI |

## 3. Components and their states

| Component | Class | States |
| --- | --- | --- |
| Button | `.btn`, `.btn-primary`, `.btn-ghost`, `.btn-danger`, `.btn-small`, `.btn-large` | rest, hover lift, active press, `:focus-visible` ring, disabled (55% + not-allowed) |
| Icon button | `.icon-btn` | 42px (48px on TV), hover bg, `.on` / `aria-current` accent, notification `.dot` |
| Poster tile | `.tile`, `.tile-slim`, `.art-poster`, `.poster-open` | rest, hover lift + zoom (hover-capable pointers only), focus-within ring, progress bar, time-left `.resume-chip`, save button |
| Poster link | `.poster-open` | invisible overlay anchor; focus ring outlines the whole poster; the keyboard/TV focus stop per card |
| Shelf | `.shelf`, `.shelf-head`, `.row-scroll`, `.top10` | horizontal scroll, snaps, styled scrollbar, fade stagger; `.top10` adds rank numbers |
| Hero carousel | `.hero-carousel`, `.hero-slide`, `.hero-dots`, `.hero-arrow` | crossfade, pause on hover/focus, keyboard arrows, swipe, reduced motion → no auto-advance |
| Pills / tabs | `.pill`, `.pill-row`, `.tab`, `.tabs`, `.seg` | `aria-pressed` / `aria-selected`, hover border, active accent |
| Inputs | `input`, `select`, `textarea`, `.nav-search`, `.lib-search` | hover border, focus ring, ≥ 16px on phones (no iOS zoom), 24px+ targets |
| Cards | `.card` | panel gradient, hairline border, rest shadow |
| Rows | `.row-item` | rest, hover border + translate, leading art, actions right |
| Empty state | `.empty`, `.empty-icon`, `.empty-actions` | icon tile + heading + one-line hint + real next action |
| Skeleton | `.skel`, `.skel-hero`, `.skel-tile`, `.skel-line` | shimmer (disabled under reduced motion) |
| Toast | `.toast`, `.toast-error`, `.toast-ok` | slide-in, 3px left status bar |
| Dialog / sheet | `dialog`, `.overlay`, `.torrent-modal`, `.trailer-modal`, `.yt-sheet`, `.save-sheet`, `.pin-dialog` | focus moves into dialog, Escape closes, scale-in |
| Popover / menu | `.popover`, `.ctx-menu` | anchored, Esc/outside click closes |
| Progress | `.progress` (block), `.progress-indeterminate`, `.dl-storage-bar`, `.sw-bar` | determinate width transition; indeterminate slide |
| Downloads row | `.dl-row`, `.dl-status-icon`, `.dl-status`, `.dl-error` | downloading, queued, failed, completed, expired, cancelled |
| Severity meter | `.adv-row`, `.adv-meter`, `.adv-seg`, `.adv-sev` | none / mild / moderate / severe / no data |
| Appearance preview | `.studio-preview` | live tokens: theme, accent, radius, density, text size |
| Ranking | `.shelf.top10` | CSS counter rank (1…10) from real row order |

## 4. Rules for new work

1. Use tokens. No new raw hex values; use `color-mix` over theme tokens.
2. Respect the breakpoints above; do not add one-off media queries.
3. Never hide a control behind hover on touch or TV.
4. Interactive targets: ≥ 24×24 px (WCAG 2.2 AA); primary controls ≥ 44 px on
   touch.
5. Every view needs a rendered state for: loading (skeleton), empty (icon +
   hint + action), error (message + retry), and success.
6. Do not add a button that has no working action. Expired or unavailable
   actions are disabled with a reason in `title`.
7. Sync bundles (`node backend/scripts/sync-ui.mjs`) and check the gzip
   budget (`node scripts/budget.mjs`) after CSS/JS changes.
