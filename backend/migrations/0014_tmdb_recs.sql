-- v49 — TMDB identifiers, real keyword metadata, taste profiles, onboarding
-- state and recommendation snapshots.
--
-- Backward compatible: every ALTER adds a nullable/defaulted column, no old
-- column is dropped or renamed. Existing rows keep working — `fingerprint`
-- (v1 OMDb shape) stays readable; the new fingerprint-v2 JSON lands in the
-- same column with "v":2 so readers can tell them apart.

-- ---- titles: TMDB identity + normalized metadata ------------------------

ALTER TABLE titles ADD COLUMN tmdb_id INTEGER;              -- TMDB movie/tv id (mediaType disambiguates)
ALTER TABLE titles ADD COLUMN tmdb_type TEXT CHECK (tmdb_type IN ('movie','tv') OR tmdb_type IS NULL);
ALTER TABLE titles ADD COLUMN keywords TEXT NOT NULL DEFAULT '[]';   -- [{id,name}] REAL TMDB keywords
ALTER TABLE titles ADD COLUMN metadata TEXT;                -- normalized provider JSON (countries, lang, rating, poster…)
ALTER TABLE titles ADD COLUMN metadata_updated_at INTEGER;  -- freshness for background enrichment

-- Identifier lookups: title resolution by IMDb id is on the hot path of the
-- importer, the catalog and TMDB mapping.
CREATE INDEX IF NOT EXISTS idx_titles_imdb ON titles(imdb_id);
CREATE INDEX IF NOT EXISTS idx_titles_tmdb ON titles(tmdb_id);
CREATE INDEX IF NOT EXISTS idx_titles_created ON titles(created_at);

-- ---- per-profile taste vectors ------------------------------------------
-- vector = JSON TasteVector (weighted genre/keyword/person/lang/decade maps).
-- version increments on every rebuild → cheap cache-key material.
CREATE TABLE IF NOT EXISTS profile_taste (
  profile_id TEXT PRIMARY KEY,
  version     INTEGER NOT NULL DEFAULT 1,
  vector      TEXT NOT NULL DEFAULT '{}',
  confidence  REAL NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL
);

-- ---- onboarding (first-time personalization) -----------------------------
-- answers = JSON {genres:[], dislikedGenres:[], watchType, experience,
--                 priorities, eras, languages:[], runtime, picks:{liked:[],…}}
CREATE TABLE IF NOT EXISTS onboarding_state (
  profile_id TEXT PRIMARY KEY,
  step       TEXT NOT NULL DEFAULT 'welcome',
  answers    TEXT NOT NULL DEFAULT '{}',
  completed  INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

-- ---- precomputed recommendation shelves ----------------------------------
-- items = JSON [{titleId,name,year,kind,poster,imdbId,score,reason}]
-- key    = version stamp (taste version + catalog day bucket) so a stale
--          snapshot is never served after preferences change.
CREATE TABLE IF NOT EXISTS rec_snapshots (
  profile_id TEXT NOT NULL,
  shelf      TEXT NOT NULL,                 -- 'home' | 'discover' | 'onboarding'
  key        TEXT NOT NULL DEFAULT '',
  items      TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (profile_id, shelf, key)
);
CREATE INDEX IF NOT EXISTS idx_rec_snapshots_created ON rec_snapshots(created_at);

-- ---- hot-path indexes the audit found missing ----------------------------
CREATE INDEX IF NOT EXISTS idx_watch_history_profile ON watch_history(profile_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_title_ratings_profile ON title_ratings(profile_id);
CREATE INDEX IF NOT EXISTS idx_watchlist_profile ON watchlist(profile_id);
CREATE INDEX IF NOT EXISTS idx_favorites_profile ON favorites(profile_id, added_at);
CREATE INDEX IF NOT EXISTS idx_suppressions_profile ON profile_suppressions(profile_id);
