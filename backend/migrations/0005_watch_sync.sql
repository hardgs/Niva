-- UPDATE 3 — cross-device watch sync, kids/moral profiles, followed titles.
--
-- watch_history is rewritten with an episode-aware primary key
-- (profile_id, title_id, season_key, episode_key) where *_key = COALESCE(x, 0).
-- SQLite cannot put expressions in a table-level PRIMARY KEY, so the folded
-- columns are materialized (documented in docs/DECISIONS.md). Forward-only:
-- the old (user_id, profile_id, title_id, file) rows migrate into key 0/0
-- with file preserved until the season/episode resolver backfills them.

CREATE TABLE watch_history_new (
  user_id             TEXT NOT NULL,
  profile_id          TEXT NOT NULL DEFAULT '',
  title_id            TEXT NOT NULL,
  season_key          INTEGER NOT NULL DEFAULT 0,
  episode_key         INTEGER NOT NULL DEFAULT 0,
  season              INTEGER,
  episode             INTEGER,
  file                TEXT NOT NULL DEFAULT '',
  position_seconds    REAL NOT NULL DEFAULT 0,
  duration_seconds    REAL NOT NULL DEFAULT 0,
  progress_fraction   REAL NOT NULL DEFAULT 0,
  updated_at          INTEGER NOT NULL,
  completed_at        INTEGER,
  last_watched_at     INTEGER,
  watch_count         INTEGER NOT NULL DEFAULT 0,
  manual_mark_watched INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (profile_id, title_id, season_key, episode_key)
);

INSERT INTO watch_history_new (
  user_id, profile_id, title_id, season_key, episode_key, season, episode, file,
  position_seconds, duration_seconds, progress_fraction, updated_at, last_watched_at
)
SELECT
  user_id, profile_id, title_id, 0, 0, NULL, NULL, file,
  position_seconds, duration_seconds,
  CASE WHEN duration_seconds > 0 THEN MIN(position_seconds / duration_seconds, 1) ELSE 0 END,
  updated_at, updated_at
FROM watch_history
WHERE true  -- SQLite needs WHERE here, or ON CONFLICT is a syntax error
ON CONFLICT (profile_id, title_id, season_key, episode_key) DO UPDATE SET
  position_seconds = MAX(watch_history_new.position_seconds, excluded.position_seconds),
  updated_at = MAX(watch_history_new.updated_at, excluded.updated_at);

DROP TABLE watch_history;
ALTER TABLE watch_history_new RENAME TO watch_history;
CREATE INDEX IF NOT EXISTS idx_watch_history_user ON watch_history(user_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_watch_history_profile ON watch_history(profile_id, updated_at);

-- Append-only event log (offline queue flush, Time Machine, Trakt sync).
CREATE TABLE IF NOT EXISTS watch_history_events (
  id               TEXT PRIMARY KEY,
  profile_id       TEXT NOT NULL,
  title_id         TEXT NOT NULL,
  season           INTEGER,
  episode          INTEGER,
  position_seconds REAL NOT NULL,
  progress_fraction REAL NOT NULL DEFAULT 0,
  event_at         INTEGER NOT NULL,
  device_id        TEXT NOT NULL DEFAULT '',
  event_id         TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_watch_events_profile ON watch_history_events(profile_id, title_id, event_at);

-- Kids / Moral profiles: profiles.is_kid (0001) maps to kind='kids'.
ALTER TABLE profiles ADD COLUMN kind TEXT NOT NULL DEFAULT 'adult' CHECK (kind IN ('adult','kids','moral'));
ALTER TABLE profiles ADD COLUMN max_mpaa TEXT;
ALTER TABLE profiles ADD COLUMN min_screenwise_safe INTEGER;
ALTER TABLE profiles ADD COLUMN min_screenwise_wholesome INTEGER;
ALTER TABLE profiles ADD COLUMN max_recommended_age INTEGER;
ALTER TABLE profiles ADD COLUMN rules_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE profiles ADD COLUMN pin_hash TEXT;
ALTER TABLE profiles ADD COLUMN timezone TEXT NOT NULL DEFAULT 'UTC';
UPDATE profiles SET kind = 'kids' WHERE is_kid = 1;  -- keep is_kid in sync for old clients

-- Freeform per-profile rules ("no_nudity", "no_graphic_gore", …) read by the
-- recommender and the gating layer.
CREATE TABLE IF NOT EXISTS profile_rules (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_id TEXT NOT NULL,
  rule       TEXT NOT NULL,
  value      TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_profile_rules ON profile_rules(profile_id);

-- Season/episode metadata (UPDATE 3b, Option A: parse from release names).
ALTER TABLE titles ADD COLUMN parsed_season INTEGER;
ALTER TABLE titles ADD COLUMN parsed_episode INTEGER;
ALTER TABLE titles ADD COLUMN season_episode_source TEXT CHECK (season_episode_source IN ('release_name','tmdb'));
ALTER TABLE titles ADD COLUMN episode_numbering TEXT NOT NULL DEFAULT 'seasonal' CHECK (episode_numbering IN ('seasonal','absolute'));
ALTER TABLE titles ADD COLUMN followed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE titles ADD COLUMN leaving_soon_at INTEGER;

-- Leaving-soon auto-download queue (native clients poll these rows).
CREATE TABLE IF NOT EXISTS pending_downloads (
  id         TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  title_id   TEXT NOT NULL,
  reason     TEXT NOT NULL DEFAULT 'leaving_soon',
  status     TEXT NOT NULL DEFAULT 'pending',  -- pending | claimed | dismissed
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pending_downloads ON pending_downloads(profile_id, status);
