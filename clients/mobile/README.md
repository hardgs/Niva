# Niva Mobile — Android

Native Android client (Kotlin + Media3/ExoPlayer). One-click OAuth sign-in
in an embedded WebView, library browsing, native playback with signed
stream URLs and background watch-position sync.

## What is implemented

| Piece | Where | Notes |
| --- | --- | --- |
| Connect-JSON API | `app/src/main/java/app/niva/mobile/NivaApi.kt` | OkHttp; bearer access token; `/api/refresh` rotation via `x-niva-refresh` |
| One-click sign-in | `WebViewLoginActivity.kt` | Loads `/auth/{google\|github}?flow=device`; intercepts the `device.html?at=…&rt=…` redirect and stores the token pair |
| Library | `MainActivity.kt` | `ListTitles` + release readiness in one list; hands the first stream-ready release to the player |
| Player | `PlayerActivity.kt` | Media3 `ExoPlayer`, progressive + HLS (`MimeTypes.APPLICATION_M3U8`); persists `UpsertHistory` every 10 s |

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

## Sign-in experience

1. Tap **Sign in with Google** (or GitHub).
2. The WebView opens the provider's OAuth page on your Worker origin —
   one click, no manual credential handling anywhere.
3. The Worker's device flow bounces back to `device.html` with one-time
   tokens; the app captures them automatically and closes.
4. Tokens refresh transparently (`/api/refresh`) whenever they expire.

## Non-negotiables honored

- Client holds only Niva session tokens — never OAuth client secrets,
  or any Google credentials.
- Playback uses short-lived HMAC stream tokens against the Worker, which streams from Google Drive; the app never talks to Google.
- Mobile playback is native (Media3), satisfying the platform-player rule.
