# Deploying Niva

From zero to a live Worker with password sign-in in about 10 minutes.

## 0. Prerequisites

- Node.js 20+
- A Cloudflare account (free plan works: Workers + D1 free tiers suffice; no R2 and no payment method needed)
- A Google account — needed **only for the "Connect to Google" storage button** (the Drive that stores your media). Platform sign-in is username + password; you do not need a Google account to log in.
- A GitHub account — job runners run there (a "Connect to GitHub" button is planned to replace the PAT setup; today: OAuth app + `GHA_TOKEN`)

## 1. One-command deploy

```bash
npm run go        # same as: node scripts/deploy.mjs  /  bash bootstrap/setup.sh
```

No prompts. Idempotent. It: installs deps, logs in via `wrangler login` (or uses
`CLOUDFLARE_API_TOKEN`), creates D1 `niva-db` **and the Workers KV namespace**
(v49 — see §5), applies all migrations, deploys, creates `JWT_SECRET` /
`STREAM_HMAC_SECRET` / `INTERNAL_HMAC_SECRET` **once** (re-runs keep them, so
nobody is logged out), sets the `github_repo` var from your git remote, and —
if the GitHub CLI is logged in (`gh auth login`) — writes `NIVA_WORKER_URL` and
`INTERNAL_HMAC_SECRET` into your repo's Actions secrets so job runners work
with zero copy-paste.

Optional inputs go in a git-ignored `.env.deploy` (see
`bootstrap/.env.deploy.example`): OAuth ids/secrets, `GHA_TOKEN`, API token.
Flag: `npm run go -- --rotate-internal` regenerates the runner secret on both sides.

First time on a brand-new Cloudflare account you must pick a workers.dev
subdomain once (dashboard → Workers & Pages); the script tells you if so.

## 2. TMDB metadata (recommended, v49)

TMDB is Niva's primary metadata provider (details, genres, real keywords,
credits, certification, discovery, images). Get a FREE token:

1. Create a TMDB account → Settings → API → **Request an API Key** → choose
   "Developer" (personal/self-hosted use). You will get an **API Read Access
   Token** (a long JWT).
2. Add it to `.env.deploy` (never commit it):

   ```
   TMDB_API_READ_ACCESS_TOKEN=eyJhbGciOi...
   ```

   or set it directly: `npx wrangler secret put TMDB_API_READ_ACCESS_TOKEN`.
3. Re-run `npm run go`. The token is synced as a Worker secret by
   `scripts/push-secrets.mjs`; it is never exposed to frontend code.

**Attribution requirement:** deployments that use TMDB data must display the
notice *"This product uses the TMDB API but is not endorsed or certified by
TMDB."* Niva ships this notice in Settings → Credits & attribution — keep it
in place. Note that TMDB's terms distinguish personal/non-commercial from
commercial use; open-source status alone does not make every deployment
non-commercial. Review TMDB's API terms for your situation.

**Without a token Niva still works**: catalog seed data + IMDb suggestion +
TVMaze keep discovery running, and onboarding uses a static genre table.
OMDb (`OMDB_API_KEY`) remains an optional fallback for MPAA/legacy
fingerprints.

## 3. Create the OAuth apps (service connect)

Platform sign-in is username + password (see step 3). OAuth apps are needed
for **service connect** only: Google for the Drive storage button, GitHub for
the job-runner plumbing (legacy Google/GitHub login routes still exist for
old sessions and are removed from the sign-in surface in Phase 12 —
docs/DECISIONS.md).

### Google

1. <https://console.cloud.google.com/apis/credentials> → **Create credentials →
   OAuth client ID → Web application**.
2. Authorized redirect URI (exactly):

   ```
   https://<your-worker>.workers.dev/auth/drive/callback
   ```

   (There is no login OAuth to register — the platform sign-in is username +
   password. The Google app serves only the "Connect to Google" storage
   button.)

   Also enable the **Google Drive API** (APIs & Services → Library) and, under
   *OAuth consent screen*, click **Publish app** (status "In production").
   In "Testing" status Google expires the Drive login every 7 days. `drive.file`
   is a non-sensitive scope, so no Google verification is required.

3. Copy the client ID + secret:

   ```bash
   cd backend
   npx wrangler secret put GOOGLE_CLIENT_ID
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   ```

### GitHub

1. <https://github.com/settings/developers> → **New OAuth App**.
2. Authorization callback URL (exactly — note the `/connect` segment, this is
   the per-account **runner** connect, not a login):

   ```
   https://<your-worker>.workers.dev/auth/github/connect/callback
   ```

3. Copy the client ID + secret:

   ```bash
   cd backend
   npx wrangler secret put GITHUB_CLIENT_ID
   npx wrangler secret put GITHUB_CLIENT_SECRET
   ```

### Connect Google Drive (storage — PER USER since v17)

Every account stores and streams from **its own** Google Drive — no shared
storage, exactly like the per-account GitHub runner token.

1. Open your site and sign in (any account — not just the owner).
2. Settings → **Connect to Google** (or open
   `https://<your-worker>.workers.dev/auth/drive` directly) and allow access.
   On the desktop/Android apps the button opens the system browser with a
   one-time 10-minute connect ticket — no cookies needed there.
3. Done. Niva creates a "Niva Media" folder in THAT account's Drive and can
   only see files it created itself (`drive.file` scope). The login is stored
   AES-GCM-encrypted in D1 under the account's own key.

Streaming (`/stream/*`) and runner uploads automatically use the Drive of
the account that owns each file. Media downloaded **before** v17 lives in the
first account's Drive and keeps working (the legacy login is inherited by
that account only). **Disconnect** any time in Settings — files stay in the
Drive; reconnect to stream them again. Revoke the grant itself at
<https://myaccount.google.com/permissions>. If `JWT_SECRET` is ever rotated,
reconnect once (the stored login is encrypted with it).

### Runner one-liners (acquire.yml / subtitle.yml)

The Worker dispatches jobs with `client_payload` that includes, when the
pick was a single episode file inside a season pack (v17):

- `fileIndex` — the aria2c **1-based** `--select-file` index in that torrent,
- `fileName` — the episode's file name (display + sanity check).

**Already wired into `acquire.yml`** — the torrent download step applies
`--select-file` when `fileIndex` is present, so ONLY that episode downloads,
and the probe step parses season/episode (and HDR tags) from `fileName`
(a season pack's release name carries no episode marker). If you maintain a
custom runner, the equivalent one-liner:

```yaml
- name: Download (torrent)
  run: |
    SELECT=""
    if [ "${{ github.event.client_payload.fileIndex }}" != "" ]; then
      SELECT="--select-file=${{ github.event.client_payload.fileIndex }}"
    fi
    aria2c "$MAGNET" --seed-time=0 $SELECT
```

And ask for the job owner's Drive session (per-user storage) instead of the
title-only form:

```bash
curl -X POST "$WORKER/internal/drive-session" \
  -H "x-niva-signature: $SIG" \
  -d '{"ts": <now>, "jobId": "'"$JOB_ID"'"}'
```

`jobId` resolves to the acquiring user's Drive (`titleId` still works for
subtitle re-runs — it resolves to the account that already holds the
title's files).

Each `wrangler secret put` redeploys the Worker version automatically — no extra
step needed.

## 3. Verify

```bash
curl https://<your-worker>.workers.dev/healthz     # {"status":"ok",...}
```

Open the URL and **create your account** (username + password). The first
account that signs in is the library owner; open sign-up for other household
members with `ALLOW_SIGNUP="true"` (`.env.deploy` → re-run `npm run go`).
Then each account presses **Connect to Google** in Settings and allows access
— that account's media now flows into ITS Drive.

## 4. Job runners (acquire + subtitles)

The Worker dispatches jobs to your GitHub repository via
`repository_dispatch`, and runners call back with HMAC signatures.

1. Create a GitHub PAT with `repo` scope
   (<https://github.com/settings/tokens>), then:

   ```bash
   cd backend
   npx wrangler secret put GHA_TOKEN
   ```

   (`github_repo` is set automatically by `npm run go`).

2. Add repository secrets (**Settings → Secrets and variables → Actions**):

   | Secret | Value |
   | --- | --- |
   | `NIVA_WORKER_URL` | set automatically by `npm run go` when `gh` is logged in |
   | `INTERNAL_HMAC_SECRET` | set automatically by `npm run go` when `gh` is logged in |
   | `GROQ_API_KEY` | optional fallback — <https://console.groq.com> (ASR + translation) |

   Subtitle jobs prefer the **job owner's personal Groq key** stored under
   Settings → *My API keys* in the web app (sealed in D1, fetched by the
   runner through `backend/actions/user-key.sh` → `POST /internal/user-key`).
   Only when the user has stored no key does the runner use the repo-wide
   `GROQ_API_KEY` secret — so a single-household deployment can skip it
   entirely.

3. Test: in the web app, **Search → Acquire** on a release. Watch the Jobs page —
   the runner reports each stage (`acquire → transcribe → upload to Drive → finalize`) live
   over WebSocket.

## 5. Secrets reference

Required — created automatically by `npm run go`:

| Secret | Set by | Purpose |
| --- | --- | --- |
| `JWT_SECRET` | bootstrap | HS256 access tokens (15 min); also seals the Drive refresh token |
| `STREAM_HMAC_SECRET` | bootstrap | stream tokens (1 h, per file) |
| `INTERNAL_HMAC_SECRET` | bootstrap | runner → worker callbacks |
| `GOOGLE_CLIENT_ID/SECRET` | you | **Connect to Google** storage button (+ legacy login until Phase 12) |
| `GITHUB_CLIENT_ID/SECRET` | you | legacy login until Phase 12; becomes the "Connect to GitHub" runner flow |
| `ADMIN_EMAIL` | you (optional) | library owner who may connect Drive (default: first user) |
| `GHA_TOKEN` | you | `repository_dispatch` to runners |

Optional — accounts & integrations:

| Secret / var | Purpose |
| --- | --- |
| `KEYS_SECRET` | encrypts per-account API keys (`/api/keys`) with AES-256-GCM. If unset (or changed) stored user keys become unreadable — set it once before users save keys |
| `ALLOW_SIGNUP` | set to `"true"` to open username/password sign-up (`POST /api/auth/signup`) — recommended for household deployments; default closed |
| `ADMIN_TOKEN` | admin routes: `GET /api/ops/metrics`, `GET /api/ops/diagnostics` (v49: cache hit ratio, TMDB budget, rec compute, DB audit), `GET /api/ops/backup`, `GET /api/admin/reports` (header `x-niva-admin`) |
| `TMDB_API_READ_ACCESS_TOKEN` | v49 PRIMARY metadata provider (details, genres, keywords, credits, certification, discovery, images). Free token from themoviedb.org; Bearer token, synced by push-secrets | 
| `OMDB_API_KEY` | optional fallback enrichment: MPAA, genres, director/cast, runtime (UPDATE 1/5) — not needed when TMDB is set |
| `SIMKL_CLIENT_ID` | simkl incoming calendar (UPDATE 3e) |
| `TRAKT_CLIENT_ID/SECRET` | Trakt device-flow sync (UPDATE 5f) |
| `NEWZNAB_URL/KEY` | Usenet indexer (Workers side only; download credentials stay in Actions secrets) (UPDATE 9) |
| `DEFAULT_DOWNLOAD_QUOTA_BYTES` | default per-profile download quota (UPDATE 2a) |

None of these are ever exposed to clients.

## 6. Updating

```bash
git pull
npm run deploy      # syncs ui/public into backend/public, then wrangler deploy
```

### Option B — deploy from GitHub (manual button)

Add one repository secret and press **Run workflow** in the Actions tab
whenever you want the live Worker updated
(`.github/workflows/deploy.yml`, `workflow_dispatch` only — v7: it never
runs automatically on push):

1. Create an API token: <https://dash.cloudflare.com/profile/api-tokens> →
   **Create Token → Edit Cloudflare Workers** template (includes D1 edit
   permissions). Scope it to your account.
2. Repository → Settings → Secrets and variables → Actions →
   `New repository secret`: `CLOUDFLARE_API_TOKEN`.
3. Actions tab → **Deploy** → **Run workflow** on `main`. The workflow
   creates D1 when missing, applies migrations, deploys, syncs secrets and
   posts the workers.dev URL + the OAuth redirect URIs to the run summary.

Optional extra repository secrets (all take precedence over auto-generation):
`CLOUDFLARE_ACCOUNT_ID` (needed when the token spans multiple accounts),
`JWT_SECRET`, `STREAM_HMAC_SECRET`, `INTERNAL_HMAC_SECRET` (otherwise generated
once on first deploy), `GOOGLE_CLIENT_ID/SECRET`, `GH_OAUTH_CLIENT_ID/SECRET` (GitHub forbids
repository secrets starting with `GITHUB_`), `GHA_TOKEN`.

### Releases

Tag a version to publish build outputs as release assets
(`.github/workflows/release.yml`):

```bash
git tag v0.1.0 && git push origin v0.1.0
# → release assets: niva-worker-bundle.zip, niva-website.zip, niva-api-contract.zip
```

## 7. Custom domain (optional)

Cloudflare dashboard → Workers → niva → Settings → Domains & Routes → add your
domain. The Worker serves the website and API from any attached domain with no
config changes (all origins are derived from the request URL).

## 8. Teardown

```bash
cd backend
npx wrangler delete                 # remove the Worker
npx wrangler d1 delete niva-db
```
