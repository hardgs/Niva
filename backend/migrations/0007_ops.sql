-- UPDATE 6 + 7 — player metadata, badges, ops (sessions, logs, errors).

ALTER TABLE titles ADD COLUMN chapters TEXT;             -- JSON [{start_ms, end_ms, title}] from ffprobe
ALTER TABLE titles ADD COLUMN hdr_format TEXT CHECK (hdr_format IN ('hdr10','hdr10+','dolby_vision') OR hdr_format IS NULL);
ALTER TABLE titles ADD COLUMN source_health TEXT CHECK (source_health IN ('green','amber','red') OR source_health IS NULL);
ALTER TABLE titles ADD COLUMN last_source_check_at INTEGER;

-- Curation badges (quiet, profile-page only — no streaks, no notifications).
CREATE TABLE IF NOT EXISTS profile_badges (
  profile_id TEXT NOT NULL,
  badge_id   TEXT NOT NULL,            -- first_playlist | curator | first_rating | critic | importer | backup_complete
  earned_at  INTEGER NOT NULL,
  PRIMARY KEY (profile_id, badge_id)
);

-- Multi-device session list (refreshed on every refresh-token rotation).
CREATE TABLE IF NOT EXISTS sessions (
  id           TEXT PRIMARY KEY,       -- = refresh_tokens.id
  user_id      TEXT NOT NULL,
  profile_id   TEXT NOT NULL DEFAULT '',
  ua           TEXT NOT NULL DEFAULT '',
  ip_hash      TEXT NOT NULL DEFAULT '',
  created_at   INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  revoked_at   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

-- Error aggregation for /api/ops/metrics (bounded; nightly prune).
CREATE TABLE IF NOT EXISTS error_events (
  error_id     TEXT PRIMARY KEY,
  route        TEXT NOT NULL,
  message_hash TEXT NOT NULL,
  count        INTEGER NOT NULL DEFAULT 1,
  first_seen   INTEGER NOT NULL,
  last_seen    INTEGER NOT NULL
);

-- One structured JSON log row per request (bounded: 24 h retention, ~50k cap).
CREATE TABLE IF NOT EXISTS ops_logs (
  id          TEXT PRIMARY KEY,
  ts          INTEGER NOT NULL,
  route       TEXT NOT NULL,
  level       TEXT NOT NULL DEFAULT 'info',
  fields_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_ops_logs_ts ON ops_logs(ts);

-- Small notification rows (e.g. "better subtitles available" UPDATE 6n).
CREATE TABLE IF NOT EXISTS notifications (
  id          TEXT PRIMARY KEY,
  profile_id  TEXT NOT NULL,
  kind        TEXT NOT NULL,           -- subtitle_update_available | auto_downloaded | leaving_soon
  title_id    TEXT NOT NULL DEFAULT '',
  payload     TEXT NOT NULL DEFAULT '{}',
  created_at  INTEGER NOT NULL,
  read_at     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_notifications_profile ON notifications(profile_id, created_at);
