-- UPDATE 11 + 12 + 13 — handoffs, vocabulary, year-in-review, public profiles.

-- Cross-device session handoff: snapshot only, never a live mirror.
CREATE TABLE IF NOT EXISTS session_handoffs (
  code                   TEXT PRIMARY KEY,        -- 6-digit code (or 128-bit token)
  source_device_id       TEXT NOT NULL DEFAULT '',
  user_id                TEXT NOT NULL,
  profile_id             TEXT NOT NULL DEFAULT '',
  title_id               TEXT NOT NULL,
  state_json             TEXT NOT NULL DEFAULT '{}',
  expires_at             INTEGER NOT NULL,
  claimed_by_device_id   TEXT
);
CREATE INDEX IF NOT EXISTS idx_handoffs_expiry ON session_handoffs(expires_at);

-- Language learning (UPDATE 12): per-word known/learning/unknown state.
CREATE TABLE IF NOT EXISTS profile_vocab (
  profile_id   TEXT NOT NULL,
  language     TEXT NOT NULL DEFAULT 'en',
  lemma        TEXT NOT NULL,
  state        TEXT NOT NULL CHECK (state IN ('known','learning','unknown')),
  seen_count   INTEGER NOT NULL DEFAULT 1,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  PRIMARY KEY (profile_id, language, lemma)
);
CREATE INDEX IF NOT EXISTS idx_profile_vocab ON profile_vocab(profile_id, language);

-- Year in Review public shares (profile_id stripped from the public view).
CREATE TABLE IF NOT EXISTS year_in_review_shares (
  token      TEXT PRIMARY KEY,     -- 128-bit base32
  profile_id TEXT NOT NULL,
  year       INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

-- Public profile UGC moderation.
CREATE TABLE IF NOT EXISTS content_reports (
  id                  TEXT PRIMARY KEY,
  reporter_profile_id TEXT NOT NULL,
  target_type         TEXT NOT NULL CHECK (target_type IN ('profile','playlist','reaction','review')),
  target_id           TEXT NOT NULL,
  reason              TEXT NOT NULL DEFAULT '',
  created_at          INTEGER NOT NULL,
  status              TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved_hide','resolved_allow'))
);
CREATE INDEX IF NOT EXISTS idx_content_reports_target ON content_reports(target_type, target_id, status);

-- Opt-in public profiles.
-- (SQLite forbids UNIQUE inside ADD COLUMN — the constraint becomes an index.)
ALTER TABLE profiles ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','public'));
ALTER TABLE profiles ADD COLUMN public_username TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_public_username ON profiles(public_username);
ALTER TABLE favorites ADD COLUMN is_public INTEGER NOT NULL DEFAULT 0;
