-- UPDATE 2 — playlists, watchlist, ratings, download batches.

CREATE TABLE IF NOT EXISTS watchlist (
  user_id    TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  title_id   TEXT NOT NULL,
  added_at   INTEGER NOT NULL,
  PRIMARY KEY (profile_id, title_id)
);
CREATE INDEX IF NOT EXISTS idx_watchlist_user ON watchlist(user_id, profile_id);

CREATE TABLE IF NOT EXISTS playlists (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  profile_id  TEXT NOT NULL,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  visibility  TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','shared','public')),
  share_token TEXT UNIQUE,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_playlists_user ON playlists(user_id, profile_id);
CREATE INDEX IF NOT EXISTS idx_playlists_token ON playlists(share_token);

CREATE TABLE IF NOT EXISTS playlist_items (
  playlist_id TEXT NOT NULL,
  position    REAL NOT NULL,             -- float position for cheap reorder
  title_id    TEXT NOT NULL,
  season      INTEGER,
  episode     INTEGER,
  added_at    INTEGER NOT NULL,
  PRIMARY KEY (playlist_id, position)
);
CREATE INDEX IF NOT EXISTS idx_playlist_items_list ON playlist_items(playlist_id);

CREATE TABLE IF NOT EXISTS download_batches (
  id            TEXT PRIMARY KEY,
  profile_id    TEXT NOT NULL,
  title_id      TEXT NOT NULL,
  season        INTEGER,
  episode_start INTEGER,
  episode_end   INTEGER,
  status        TEXT NOT NULL DEFAULT 'active',   -- active | done | cancelled
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_download_batches_profile ON download_batches(profile_id);

CREATE TABLE IF NOT EXISTS title_ratings (
  user_id    TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  title_id   TEXT NOT NULL,
  rating     INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  rated_at   INTEGER NOT NULL,
  source     TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','onboarding','import')),
  PRIMARY KEY (profile_id, title_id)
);
CREATE INDEX IF NOT EXISTS idx_title_ratings_user ON title_ratings(user_id);

-- "Never show me this again" per profile (feeds the recommender's exclude set).
CREATE TABLE IF NOT EXISTS profile_suppressions (
  profile_id TEXT NOT NULL,
  title_id   TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (profile_id, title_id)
);
