// Absolute-episode resolver (v48) — the Sonarr "anime mapping" lite.
//
// Anime releases are numbered FLAT across seasons ("[SubsPlease] Frieren - 34"
// is season 2, episode 5 in seasonal guides). To match a user's S02E05 click
// against those releases we need the ABSOLUTE number: the sum of every prior
// season's episode count + the episode.
//
// Source: TVMaze (keyless, no auth) — /lookup/shows?imdb=tt… → show id, then
// /shows/:id/seasons → episodeOrder per season. Both are cached in D1 for 30
// days (season lengths are immutable once a season has aired). Anime-only
// shows that TVMaze does not track resolve to null — the matcher then falls
// back to the season-1 absolute heuristic (see adapters/episodes.ts) and to
// season-pack file scans, which still cover the flow.
//
// Fail-soft everywhere: any error → null, and the caller proceeds without an
// absolute number. Cost on a cache miss: 2 subrequests; 0 when cached.

import type { Env } from "../env";
import { getOrFetch } from "./cache";

interface TvmazeSeason {
  number?: number;
  episodeOrder?: number | null;
}

const TTL = 30 * 24 * 3600;

async function tvmazeShowId(env: Env, imdbId: string): Promise<number | null> {
  if (!/^tt\d{5,}$/.test(imdbId)) return null;
  return getOrFetch(
    env,
    `v1:tvmaze:lookup:${imdbId}`,
    TTL,
    async () => {
      try {
        const res = await fetch(`https://api.tvmaze.com/lookup/shows?imdb=${imdbId}`, {
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) return 0; // 404 → "known absent", cacheable
        const show = (await res.json()) as { id?: number };
        return Number(show.id ?? 0);
      } catch {
        return 0;
      }
    },
    { namespace: "v1:tvmaze" },
  ).then((v) => (Number(v) > 0 ? Number(v) : null));
}

/** Season lengths for a TVMaze show — number → episodeOrder map (0 = unknown). */
async function seasonLengths(env: Env, showId: number): Promise<Record<number, number>> {
  return getOrFetch(
    env,
    `v1:tvmaze:seasons:${showId}`,
    TTL,
    async () => {
      const out: Record<number, number> = {};
      try {
        const res = await fetch(`https://api.tvmaze.com/shows/${showId}/seasons`, {
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) return out;
        const seasons = (await res.json()) as TvmazeSeason[];
        for (const s of seasons) {
          const n = Number(s.number ?? 0);
          if (n >= 1) out[n] = Number(s.episodeOrder ?? 0) || 0;
        }
      } catch {
        /* fail-soft */
      }
      return out;
    },
    { namespace: "v1:tvmaze" },
  );
}

/**
 * Absolute episode number for (season, episode) of an IMDb title, or null.
 * absolute = sum(len(s) for s < want.season) + episode. Seasons with unknown
 * lengths (0) make the sum unreliable → null rather than a wrong number.
 */
export async function resolveAbsoluteEpisode(env: Env, imdbId: string, season: number, episode: number): Promise<number | null> {
  if (season < 1 || episode < 1) return null;
  try {
    const showId = await tvmazeShowId(env, imdbId);
    if (!showId) return null;
    const lengths = await seasonLengths(env, showId);
    let absolute = 0;
    for (let s = 1; s < season; s++) {
      const len = lengths[s] ?? 0;
      if (!len) return null; // unknown prior season → cannot trust the sum
      absolute += len;
    }
    return absolute + episode;
  } catch {
    return null;
  }
}
