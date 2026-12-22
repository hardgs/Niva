// Worker bindings & secrets. Secrets are set with `npx wrangler secret put <NAME>`
// (see scripts/deploy.mjs) and never live in the repo.

export interface Env {
  // Bindings
  DB: D1Database;
  ASSETS: Fetcher;
  JOB_HUB: DurableObjectNamespace; // JobHub (UPDATE 8) — SQLite-backed DO

  // Secrets (required)
  KEYS_SECRET?: string;        // encrypts per-account API keys
  ALLOW_SIGNUP?: string;       // "true" opens username/password sign-up
  JWT_SECRET: string;          // HS256 signing key for access tokens
  STREAM_HMAC_SECRET: string;  // HMAC key for short-lived stream tokens
  INTERNAL_HMAC_SECRET: string; // HMAC key for /internal callbacks from runners

  // Secrets (OAuth providers)
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;

  // Optional: email of the library owner who may connect Google Drive
  // (default: the first user who ever signed in).
  ADMIN_EMAIL?: string;

  // Optional — deploy-wide fallback GitHub PAT with repo scope for
  // repository_dispatch. Preferred path: every account presses
  // "Connect to GitHub" in Settings and dispatch uses that per-account token.
  GHA_TOKEN?: string;

  // Optional (UPDATE 1/3/5) — metadata: MPAA + fingerprints via OMDb
  OMDB_API_KEY?: string;
  // Optional (UPDATE 3e) — simkl.org incoming calendar
  SIMKL_CLIENT_ID?: string;
  // Optional (UPDATE 5f) — Trakt bidirectional sync (device flow)
  TRAKT_CLIENT_ID?: string;
  TRAKT_CLIENT_SECRET?: string;
  // Optional (UPDATE 9b) — Usenet indexer (Workers only know the INDEXER;
  // download credentials live in GitHub Actions secrets, never here)
  NEWZNAB_URL?: string;
  NEWZNAB_API_KEY?: string;
  // Optional (UPDATE 7/13) — admin ops routes (/api/ops/*, /api/admin/*)
  ADMIN_TOKEN?: string;
  // Optional (UPDATE 2a) — default per-profile download quota
  DEFAULT_DOWNLOAD_QUOTA_BYTES?: string;

  // Vars
  gas_template_id?: string; // optional: Apps Script project users can copy
  github_repo: string; // owner/name — where acquire/subtitle workflows run
}

export interface UserRow {
  id: string;
  provider: string;
  provider_uid: string;
  email: string;
  name: string;
  avatar_url: string;
  created_at: number;
  last_login_at: number;
}
