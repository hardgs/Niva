-- Nova D1 schema (SQLite). Apply with:
--   npx wrangler d1 execute nova-db --remote --file migrations/0001_init.sql
--   npx wrangler d1 execute nova-db --local  --file migrations/0001_init.sql
-- Times are stored as INTEGER epoch milliseconds.

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  provider      TEXT NOT NULL,             -- 'google' | 'github'
  provider_uid  TEXT NOT NULL,
  email         TEXT NOT NULL,
  name          TEXT NOT NULL DEFAULT '',
  avatar_url    TEXT NOT NULL DEFAULT '',
  created_at    INTEGER NOT NULL,
  last_login_at INTEGER NOT NULL,
  UNIQUE (provider, provider_uid)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(email);

CREATE TABLE IF NOT EXISTS profiles (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  name       TEXT NOT NULL,
  avatar     TEXT NOT NULL DEFAULT '',
  is_kid     INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_profiles_user ON profiles(user_id);

CREATE TABLE IF NOT EXISTS favorites (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  profile_id TEXT NOT NULL DEFAULT '',      -- '' = main profile
  title_id   TEXT NOT NULL,
  added_at   INTEGER NOT NULL,
  UNIQUE (user_id, profile_id, title_id)
);
CREATE INDEX IF NOT EXISTS idx_favorites_user ON favorites(user_id, profile_id);

CREATE TABLE IF NOT EXISTS watch_history (
  user_id          TEXT NOT NULL,
  profile_id       TEXT NOT NULL DEFAULT '',
  title_id         TEXT NOT NULL,
  file             TEXT NOT NULL,
  position_seconds REAL NOT NULL DEFAULT 0,
  duration_seconds REAL NOT NULL DEFAULT 0,
  updated_at       INTEGER NOT NULL,
  PRIMARY KEY (user_id, profile_id, title_id, file)
);

CREATE TABLE IF NOT EXISTS jobs (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  kind         TEXT NOT NULL,               -- 'acquire' | 'subtitle'
  status       TEXT NOT NULL DEFAULT 'queued',
  stage        TEXT NOT NULL DEFAULT 'search',
  progress     REAL NOT NULL DEFAULT 0,
  payload      TEXT NOT NULL DEFAULT '{}',  -- job input JSON
  result       TEXT NOT NULL DEFAULT '{}',  -- job output JSON
  error        TEXT NOT NULL DEFAULT '',
  title_id     TEXT NOT NULL DEFAULT '',
  release_name TEXT NOT NULL DEFAULT '',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_jobs_user ON jobs(user_id, updated_at);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,          -- SHA-256 hex of the raw token
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_refresh_user ON refresh_tokens(user_id);

CREATE TABLE IF NOT EXISTS titles (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  year       INTEGER NOT NULL DEFAULT 0,
  kind       TEXT NOT NULL DEFAULT 'movie',
  releases   TEXT NOT NULL DEFAULT '[]',    -- JSON array of Release objects
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_titles_name_year ON titles(name, year);
