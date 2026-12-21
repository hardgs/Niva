-- UPDATE 5 — recommendations + imports.

-- Fingerprints: {genres, director, cast, decade, mpaa, keywords} (JSON).
ALTER TABLE titles ADD COLUMN fingerprint TEXT;   -- JSON Fingerprint, null until built

-- Titles a user wants but Niva could not resolve during import.
CREATE TABLE IF NOT EXISTS title_wanted (
  user_id  TEXT NOT NULL,
  imdb_id  TEXT NOT NULL DEFAULT '',
  title    TEXT NOT NULL,
  year     INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, title)
);

-- Third-party OAuth tokens (Trakt device flow) — AES-256-GCM sealed with
-- sealSecret()/openSecret() from backend/src/drive/index.ts (key derived from
-- JWT_SECRET), same as the Drive refresh token.
CREATE TABLE IF NOT EXISTS oauth_tokens (
  user_id          TEXT NOT NULL,
  provider         TEXT NOT NULL,              -- 'trakt'
  encrypted_access TEXT NOT NULL,
  encrypted_refresh TEXT,
  expires_at       INTEGER,
  updated_at       INTEGER NOT NULL,
  PRIMARY KEY (user_id, provider)
);
