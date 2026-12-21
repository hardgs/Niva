-- UPDATE 1 — search quality: canonical IMDb ids, aliases, MPAA, runtime.

ALTER TABLE titles ADD COLUMN imdb_id TEXT;
ALTER TABLE titles ADD COLUMN aliases TEXT NOT NULL DEFAULT '[]';   -- JSON array of alternate/localized titles
ALTER TABLE titles ADD COLUMN mpaa TEXT NOT NULL DEFAULT '';        -- G | PG | PG-13 | R | NC-17 | Unrated
ALTER TABLE titles ADD COLUMN runtime_minutes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE titles ADD COLUMN poster_url TEXT NOT NULL DEFAULT '';  -- IMDb Suggestion image (lazy-loaded by clients)

CREATE INDEX IF NOT EXISTS idx_titles_imdb ON titles(imdb_id);
