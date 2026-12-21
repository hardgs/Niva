# v16 — files changed (bugfix round)

| File | Change |
| --- | --- |
| `scripts/android-patch.mjs` | CI fix: resolve the `gen/android/tauri` cargo-registry symlink before writing `consumer-rules.pro`; keep `android.proguard.failOnMissingFiles=false` while the module is absent (cold CI cache). This was the exact `ENOENT` that failed the release. |
| `core/src/proto.rs` | `WireField` is now `pub` — kills the `private_interfaces` warning in the release log. |
| `core/src/connect.rs` | `NivaClient::rest` sends `x-niva-refresh` on `POST /api/logout` so native logouts actually revoke the session. |
| `clients/desktop/src-tauri/src/lib.rs` | `niva_rest` accepts + installs the `refresh` token (logout revocation). |
| `clients/mobile/src-tauri/src/lib.rs` | same as desktop. |
| `backend/src/auth/session.ts` | `handleLogout` revokes the `x-niva-refresh` header token (native clients). |
| `backend/src/auth/connect-tickets.ts` | NEW — one-time 10-minute OAuth connect tickets. |
| `backend/src/auth/providers.ts` | GitHub connect accepts `?ticket=`; `POST /api/connect/ticket`; `/api/connect` reports `drive.admin`; human-readable error mapping support. |
| `backend/src/drive/index.ts` | Drive connect accepts tickets; callback identifies the user from the `state.userId` cookie (works in the system browser); members get a clear 403 page. |
| `backend/src/index.ts` | Routes: `/api/connect/ticket`, `/api/coming`. |
| `backend/src/adapters/index.ts` | SearchTitles: two-wave source fan-out (15 single-fetch sources first, heavy scrapers only when thin), 9 s hard deadline, PARALLEL capped IMDb enrichment. |
| `backend/src/rpc/api.ts` | Removed the dead sequential knaben fallback after an empty merge. |
| `backend/src/api/coming.ts` | NEW — worldwide "Coming": keyless TVMaze schedule (US+GB) + Trakt premieres when configured; exact air timestamps. |
| `ui/public/app.js` | Native boot no longer rotates the refresh token; logout passes the refresh token; login card in-flight lock + 429/401 messaging; Coming worldwide shelf + per-second countdowns + calendar section; connect buttons use tickets + system browser on native; Drive button hidden for non-owners; `checkDrive` works on native; human `connect_error` messages. |
| `ui/public/i18n/en.json` | New keys (coming worldwide, countdown, premiere, signing in…). |
| `ui/public/sw.js` | Cache version bumped to `niva-static-v16`. |
| `backend/public/*`, `clients/desktop/ui-src/*`, `clients/mobile/ui-dist/*` | Re-synced from `ui/public` (includes the `connect.html` hand-off). |
| `scripts/push-secrets.mjs` | Reads `.env.deploy` itself; forwards `ALLOW_SIGNUP`, `SIMKL_CLIENT_ID`, `TRAKT_*`, `NEWZNAB_*`, `ADMIN_TOKEN`, quota; auto-generates `KEYS_SECRET`. |
| `.github/workflows/deploy.yml` | Passes every optional secret; corrected the OAuth redirect URIs in the summary (were pointing at routes that don't exist). |
| `.github/workflows/release.yml` | Android `versionCode` computed from the tag so APK updates install over old builds. |
| `bootstrap/.env.deploy.example` | Full documentation: what `.env.deploy` does, when repo secrets are needed, real redirect URIs. |
| `CHANGELOG.md` | v16 entry with root causes + verification. |

## What you must do on the live deployment (one-time)

1. **Register the correct OAuth redirect URIs** (the deploy summary used to print wrong ones):
   - Google console: `https://niva.javed1e37143.workers.dev/auth/drive/callback`
   - GitHub OAuth app: `https://niva.javed1e37143.workers.dev/auth/github/connect/callback`
2. **Re-run the deploy** so the Worker + website pick up v16 (Actions → Deploy, or `npm run go`).
3. **Put the keys in the right place**: `.env.deploy` works for `npm run go`; GitHub Actions only sees REPOSITORY SECRETS (`GOOGLE_CLIENT_ID`, `GH_OAUTH_CLIENT_ID`, `SIMKL_CLIENT_ID`, `ALLOW_SIGNUP=true`, …). The deploy summary now lists them.
4. **For signed Android APKs** add the `ANDROID_KEYSTORE_BASE64` / `ANDROID_KEYSTORE_PASSWORD` / `ANDROID_KEY_ALIAS` repository secrets — without them the APKs build but install as untrusted.

## Predicted issues to watch (found while auditing — kept fail-soft, not blockers)

- Cloudflare **Free plan 50-subrequest ceiling** still bounds a COLD search (wave architecture keeps it under budget, but a paid plan makes every source reach the merge).
- Indexers rate-limit datacenter IPs from time to time; every adapter is fail-soft, so search degrades instead of failing.
- `better call saul s01e02`-style episode searches need the title words before the marker (title-safe matching, by design).
- Simkl "Coming Soon" stays empty without `SIMKL_CLIENT_ID` — the new worldwide shelf is keyless and always renders.
