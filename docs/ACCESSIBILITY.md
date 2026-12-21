# Niva accessibility (WCAG AA minimum)

## CI gate (UPDATE 1c)

`npm run a11y` runs @axe-core/playwright (dev-only dependency) against the
top-5 routes — home, library, search, title detail and player — with the API
surface answered by the deterministic stub server (`scripts/stub-server.mjs`),
so it runs without a deployed backend. **Gate: zero critical and zero serious
violations on the strict routes — home, library and player** (search and title
detail are audited and reported, but not gated). Wired into
`.github/workflows/ci.yml`, next to the 18-route render check
(`scripts/visual-check.mjs`).

## Manual keyboard-only checklist (per release)

- [ ] Skip link ("Skip to content") is the first focusable element and works.
- [ ] Every control is reachable by Tab and operable by Enter/Space.
- [ ] Focus is always visible (`:focus-visible` outline, 2px accent).
- [ ] Player: Space/K play-pause, J/L ±10 s, arrows ±5 s, `[`/`]` subtitle
      sync, R replay sentence, `?` help overlay — all disabled while typing
      in an input.
- [ ] Context menus and dialogs close with Escape and return focus.
- [ ] No keyboard trap anywhere (including the mini-player).

## Screen readers

- Icon-only buttons carry `aria-label`.
- Live regions: toasts are `aria-live="polite"`; the skip button is
  `aria-live="polite"`.
- The calendar grid uses `role="grid"`/`gridcell`; lists use
  `role="list"`/`listitem` where order matters.

## Motion and contrast

- `prefers-reduced-motion: reduce` collapses all animations/transitions.
- Subtitle style presets (player settings): **"Accessible"** is the
  high-contrast option (yellow-on-black, large bold font) and is the preset
  that passes WCAG AA subtitle contrast. "Minimal", "Cinema" and "Custom"
  are style choices, not the conformance option.

## Android

TalkBack labels ship with every layout; content descriptions match the web
aria-labels. Media3 player controls use the standard PlayerView accessibility
handling.
