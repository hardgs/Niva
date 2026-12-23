# Niva UI — next generation (Preact + Vite + Tailwind v4)

This folder is the next-generation web client for Niva. It is a parallel
implementation that keeps the existing `ui/public` (vanilla JS) intact for
the release pipeline while the new stack matures.

## Stack
- Preact 11 + preact-iso routing + @preact/signals
- Vite 7 + @preact/preset-vite
- Tailwind CSS v4 (CSS-first, `src/styles.css`)
- hls.js for HLS playback

## Commands
```bash
cd ui-next
npm install
npm run dev          # http://localhost:3000 (use --port to change)
npm run typecheck    # tsc --noEmit
npm run build        # outputs to ui-next/dist
npm run preview
```

## Design system
Tokens are ported from `docs/UI_DESIGN_SYSTEM.md` into `src/styles.css`
(CSS variables + Tailwind `@theme inline`). Seven themes are supported via
`data-theme` on `<html>`.

## Backend contract
The new UI calls the same endpoints as the vanilla client:
- `POST /niva.v1.Api/<Method>` (Connect-JSON) via `src/lib/api.ts`
- REST under `/api/*`

No backend changes are required. Auth, profiles, parental gates and native
clients are unaffected because this UI is a separate build.

## Promotion to `ui/public`
Promoted: `vite.config.ts` now builds into `../ui/public` (`emptyOutDir: true`),
and static PWA assets live in `ui-next/public/`. Run `npm run build` to
regenerate `ui/public` (this overwrites the vanilla client — backed up at
`ui/legacy/`). Native clients still ship the legacy vanilla client until
ui-next gains the native boot/connect flow.