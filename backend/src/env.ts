// Worker bindings & secrets. Secrets are set with `npx wrangler secret put <NAME>`
// (see scripts/deploy.mjs) and never live in the repo.

export interface Env {
  // Bindings
  DB: D1Database;
  ASSETS: Fetcher;
  JOB_HUB: DurableObjectNamespace; // JobHub (UPDATE 8) — SQLite-backed DO
  // v49 — real Cloudflare Workers KV (globally distributed read cache).
  // OPTIONAL: deployments without the binding keep working — kvGet/kvPut
  // fall back to the D1 kv table (lib/kv.ts two-tier storage).
  KV?: KVNamespace;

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

  // Optional (UPDATE 1/3/5) — legacy metadata fallback: MPAA + fingerprints
  // via OMDb. v49: TMDB is the PRIMARY provider; OMDb is only a fallback for
  // deployments that never set the TMDB token. Never mandatory.
  OMDB_API_KEY?: string;
  // v49 (recommended) — TMDB API v3 Read Access Token (Bearer).
  // Primary metadata provider for movies/TV: details, genres, real keywords,
  // credits, discover, trending, images. Set with
  //   npx wrangler secret put TMDB_API_READ_ACCESS_TOKEN
  // NEVER exposed to frontend code, never committed.
  TMDB_API_READ_ACCESS_TOKEN?: string;
  // Alternative to the Bearer token: the v3 API key (32 hex chars) passed as
  // the `api_key` query parameter. Either one enables TMDB.
  TMDB_API_KEY?: string;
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
