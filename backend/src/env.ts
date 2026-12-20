// Worker bindings & secrets. Secrets are set with `npx wrangler secret put <NAME>`
// (see bootstrap/setup.sh) and never live in the repo.

export interface Env {
  // Bindings
  DB: D1Database;
  MEDIA: R2Bucket;
  ASSETS: Fetcher;

  // Secrets (required)
  JWT_SECRET: string;          // HS256 signing key for access tokens
  STREAM_HMAC_SECRET: string;  // HMAC key for short-lived stream tokens
  INTERNAL_HMAC_SECRET: string; // HMAC key for /internal callbacks from runners

  // Secrets (OAuth providers)
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;

  // Secret (optional) — GitHub PAT with repo scope, for repository_dispatch
  GHA_TOKEN?: string;

  // Vars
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
