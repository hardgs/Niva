# Deploying Niva

From zero to a live Worker with working click-auth in about 10 minutes.

## 0. Prerequisites

- Node.js 20+
- A Cloudflare account (free plan works: Workers + D1 free tiers suffice; no R2 and no payment method needed)
- A Google account (OAuth sign-in **and** the Drive that stores your media) and a GitHub account (OAuth + job runners)

## 1. One-command deploy

```bash
npm run go        # same as: node scripts/deploy.mjs  /  bash bootstrap/setup.sh
```

No prompts. Idempotent. It: installs deps, logs in via `wrangler login` (or uses
`CLOUDFLARE_API_TOKEN`), creates D1 `niva-db`, applies all
migrations, deploys, creates `JWT_SECRET` / `STREAM_HMAC_SECRET` /
`INTERNAL_HMAC_SECRET` **once** (re-runs keep them, so nobody is logged out),
sets the `github_repo` var from your git remote, and — if the GitHub CLI is
logged in (`gh auth login`) — writes `NIVA_WORKER_URL` and `INTERNAL_HMAC_SECRET`
into your repo's Actions secrets so job runners work with zero copy-paste.

Optional inputs go in a git-ignored `.env.deploy` (see
`bootstrap/.env.deploy.example`): OAuth ids/secrets, `GHA_TOKEN`, API token.
Flag: `npm run go -- --rotate-internal` regenerates the runner secret on both sides.

First time on a brand-new Cloudflare account you must pick a workers.dev
subdomain once (dashboard → Workers & Pages); the script tells you if so.

## 2. Create the OAuth apps (click-auth)

### Google

1. <https://console.cloud.google.com/apis/credentials> → **Create credentials →
   OAuth client ID → Web application**.
2. Authorized redirect URIs (exactly, add **both**):

   ```
   https://<your-worker>.workers.dev/auth/google/callback
   https://<your-worker>.workers.dev/auth/drive/callback
   ```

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
2. Authorization callback URL (exactly):

   ```
   https://<your-worker>.workers.dev/auth/github/callback
   ```

3. Copy the client ID + secret:

   ```bash
   cd backend
   npx wrangler secret put GITHUB_CLIENT_ID
   npx wrangler secret put GITHUB_CLIENT_SECRET
   ```

### Connect Google Drive (storage)

Media is stored in, and streamed from, **your** Google Drive.

1. Open your site and sign in. The first account that ever signs in is the library
   owner (or set `ADMIN_EMAIL` in `.env.deploy` and re-run `npm run go`).
2. Open `https://<your-worker>.workers.dev/auth/drive` (the site also shows a
   "Connect Google Drive storage" notice to the owner) and allow access.
3. Done. Niva creates a "Niva Media" folder and can only see files it created itself
   (`drive.file` scope). The login is stored AES-GCM-encrypted in D1.

Revoke any time at <https://myaccount.google.com/permissions>. If `JWT_SECRET`
is ever rotated, reconnect once (the stored login is encrypted with it).

Each `wrangler secret put` redeploys the Worker version automatically — no extra
step needed.

## 3. Verify

```bash
curl https://<your-worker>.workers.dev/healthz     # {"status":"ok",...}
```

Open the URL and click **Continue with Google / GitHub**. You land in the
library view, signed in.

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
   | `GROQ_API_KEY` | <https://console.groq.com> (ASR + translation) |

3. Test: in the web app, **Search → Acquire** on a release. Watch the Jobs page —
   the runner reports each stage (`acquire → transcribe → upload to Drive → finalize`) live
   over WebSocket.

## 5. Secrets reference

| Secret | Set by | Purpose |
| --- | --- | --- |
| `JWT_SECRET` | bootstrap | HS256 access tokens (15 min) |
| `STREAM_HMAC_SECRET` | bootstrap | stream tokens (1 h, per file) |
| `INTERNAL_HMAC_SECRET` | bootstrap | runner → worker callbacks |
| `GOOGLE_CLIENT_ID/SECRET` | you | OAuth |
| `GITHUB_CLIENT_ID/SECRET` | you | OAuth |
| `ADMIN_EMAIL` | you (optional) | library owner who may connect Drive (default: first user) |
| `GHA_TOKEN` | you | `repository_dispatch` to runners |

None of these are ever exposed to clients.

## 6. Updating

```bash
git pull
npm run deploy      # syncs ui/public into backend/public, then wrangler deploy
```

### Option B — auto-deploy from GitHub (push-to-main)

Add one repository secret and every push to `main` deploys for you
(`.github/workflows/deploy.yml`):

1. Create an API token: <https://dash.cloudflare.com/profile/api-tokens> →
   **Create Token → Edit Cloudflare Workers** template (includes D1 edit
   permissions). Scope it to your account.
2. Repository → Settings → Secrets and variables → Actions →
   `New repository secret`: `CLOUDFLARE_API_TOKEN`.
3. Push to `main`. The workflow creates D1 when missing, applies
   migrations, deploys, syncs secrets and posts the workers.dev URL + the
   OAuth redirect URIs to the run summary.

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
