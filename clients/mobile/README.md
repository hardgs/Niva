# Niva Mobile — Android

The Android client of the Niva platform. Independent app — Connect-JSON RPC
over OkHttp, signed stream URLs, native playback with Media3/ExoPlayer. Not
a mirror of the PWA; it ships its own interface (the shared UI files are
bundled at `app/src/main/assets/web` by `sync-ui.mjs`) and offline-first
downloads.

## What is implemented

| Piece | Where | Notes |
| --- | --- | --- |
| Connect-JSON API | `app/src/main/java/app/niva/mobile/NivaApi.kt` | OkHttp; bearer access token; `/api/refresh` rotation via `x-niva-refresh` |
| Sign-in | `LoginActivity.kt` | **Username + password form** (`POST /api/auth/login` + `x-niva-client: native`, both tokens stored). The OAuth WebView login was removed. `NivaApi.login()` carries the native header flow |
| Library | `MainActivity.kt` | `ListTitles` + release readiness; editable server URL (SharedPreferences); deep links `niva://watch/{titleId}` and `niva://handoff/{code}` |
| Player | `PlayerActivity.kt` | Media3 `ExoPlayer` (progressive + HLS), resume, one-shot `?skip=` deep-link seek, **native overlay controls**: Skip Intro/Recap, chapter prev/next + chapter list (`title.chapters`), pitch-preserving speed cycle (1×/1.25×/1.5×/2×); watch-position queue flushed as ≤ 100-event `UpdateWatchPosition` batches, removing exactly the sent ids (flush bug fixed) |

## Known gaps (updated 2026-12-21)

- **Audio/subtitle track selection + subtitle side-loading** — skip/chapter/
  speed controls shipped; track pickers are next.
- **`Downloads.kt` is dead code** — the offline manager (queue, Wi-Fi-only
  toggle, sidecar writer, extract to `Movies/Niva`) is implemented but wired
  to nothing. Offline-first ("download now, watch next time") lands with the
  offline library screen.
- ~~Batch flush bug~~ **fixed (2026-12-21)**: flush batches send ≤ 100
  events and remove exactly the sent ids, so nothing drops.
- No background flush (WorkManager) — sync happens while the player lives.
- `usesCleartextTraffic="false"`: plain-http self-hosted origins are blocked
  by design.

## Build

```bash
# from clients/mobile (Android Studio opens this folder directly)
gradle assembleDebug        # or ./gradlew after running `gradle wrapper`
```

CI builds a debug APK on every push and uploads it as the `niva-mobile-apk`
artifact (see `.github/workflows/ci.yml`).

Requirements: JDK 17, Android SDK 34 (Android Studio bundles both).

## iOS (planned)

Swift + AVPlayer consuming the same signed stream URLs; libmpv is not used
on iOS (licensing + platform constraints). The runner already remuxes to
MP4 for exactly this reason.

## Non-negotiables honored

- Client holds only Niva session tokens — never OAuth client secrets or any
  Google credentials.
- Playback uses short-lived HMAC stream tokens against the Worker, which
  streams from Google Drive; the app never talks to Google.
- Mobile playback is native (Media3/ExoPlayer), satisfying the
  platform-player rule.
