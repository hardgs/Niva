// GET /api/coming — WORLDWIDE "what's coming" (v16).
//
// The old "Coming Soon" shelves (GET /api/incoming) only ever listed episodes
// of series THIS profile follows, and only when SIMKL_CLIENT_ID was set — for
// everyone else they were permanently empty. This endpoint answers the
// question users actually ask: "what is coming, worldwide?" — with a precise
// air timestamp so clients can render live countdowns to the second.
//
// Sources (all fail-soft, cache-friendly to the Workers Free plan):
//   - TVMaze per-day schedule (KEYLESS): GET /api.tvmaze.com/schedule?date=…
//     queried for a couple of markets (US + GB) in parallel. ~100 KB/day,
//     compacted server-side to the top shows by weight, cached 6 h per date.
//     TV episodes air at a specific TIME — perfect for dd:hh:mm:ss countdowns.
//   - Trakt all-movies calendar (OPTIONAL, needs TRAKT_CLIENT_ID):
//     /calendars/all/movies/<start>/<days> — theatrical/digital premieres.
//     Missing key ⇒ movies are simply not in the response; TV still works.
//
// Response shape:
//   { sources: ["tvmaze", "trakt"?], items: ComingItem[] }
//   ComingItem = {
//     id: "tv:<tvmazeEpisodeId>" | "movie:<imdb>",
//     title, kind: "series" | "movie", season, episode, episodeName,
//     network, country, imdbId, posterUrl, weight,
//     airStamp: <epoch ms UTC — the exact instant, 0 for date-only movies>,
//     airDate: <YYYY-MM-DD>,
//   }
//   Sorted by airStamp ASC. Never throws on upstream failure: a dead source
//   contributes zero items.

import type { Env } from "../env";
import { json } from "../http";
import { requireUser } from "../auth/session";
import { getOrFetch } from "../lib/cache";

const TVMAZE = "https://api.tvmaze.com";
const TRAKT = "https://api.trakt.tv";
/** Markets queried per day. Country schedules include network + web shows. */
const DEFAULT_COUNTRIES = ["US", "GB"];
const PER_DAY_TTL = 6 * 3600; // seconds — D1 kv cache per date slice
const PER_DAY_ITEMS = 20; // compacted server-side before caching
const MAX_DAYS = 7;

export interface ComingItem {
  id: string;
  title: string;
  kind: "series" | "movie";
  season: number;
  episode: number;
  episodeName: string;
  network: string;
  country: string;
  imdbId: string;
  posterUrl: string;
  weight: number;
  airStamp: number; // epoch ms, UTC
  airDate: string; // YYYY-MM-DD
}

interface TvmazeEpisode {
  id?: number;
  name?: string | null;
  season?: number;
  number?: number | null;
  type?: string;
  airdate?: string;
  airtime?: string;
  airstamp?: string | null;
  show?: {
    id?: number;
    name?: string;
    weight?: number;
    network?: { name?: string; country?: { code?: string } } | null;
    webChannel?: { name?: string; country?: { code?: string } | null } | null;
    image?: { medium?: string; original?: string } | null;
    externals?: { imdb?: string | null };
  };
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Exact UTC epoch ms for an episode. airstamp is authoritative; airdate +
 * airtime is a UTC approximation for the rare rows without a stamp. */
function episodeAirMs(ep: TvmazeEpisode): number {
  if (ep.airstamp) {
    const t = Date.parse(ep.airstamp);
    if (Number.isFinite(t)) return t;
  }
  if (ep.airdate) {
    const hhmm = /^(\d{1,2}):(\d{2})$/.exec(ep.airtime ?? "");
    const h = hhmm ? Number(hhmm[1]) : 0;
    const m = hhmm ? Number(hhmm[2]) : 0;
    const t = Date.parse(`${ep.airdate}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00Z`);
    if (Number.isFinite(t)) return t;
  }
  return 0;
}

function tvmazeToItem(ep: TvmazeEpisode): ComingItem | null {
  const show = ep.show;
  if (!show?.name || !ep.id) return null;
  const network = show.network ?? show.webChannel ?? null;
  return {
    id: `tv:${ep.id}`,
    title: show.name,
    kind: "series",
    season: Number(ep.season ?? 1),
    episode: Number(ep.number ?? 0),
    episodeName: String(ep.name ?? ""),
    network: network?.name ?? "",
    country: network?.country?.code ?? "",
    imdbId: show.externals?.imdb ?? "",
    posterUrl: show.image?.original ?? show.image?.medium ?? "",
    weight: Number(show.weight ?? 0),
    airStamp: episodeAirMs(ep),
    airDate: ep.airdate ?? "",
  };
}

/** One date slice across markets, compacted and cached in D1. */
async function comingDay(env: Env, date: string): Promise<ComingItem[]> {
  const key = `v1:coming:tv:${date}`;
  return getOrFetch(env, key, PER_DAY_TTL, async () => {
    const markets = await Promise.allSettled(
      DEFAULT_COUNTRIES.map(async (country) => {
        const res = await fetch(`${TVMAZE}/schedule?date=${date}&country=${country}`, {
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) return [] as TvmazeEpisode[];
        return (await res.json().catch(() => [])) as TvmazeEpisode[];
      }),
    );
    const eps: TvmazeEpisode[] = [];
    for (const r of markets) if (r.status === "fulfilled") eps.push(...r.value);

    const now = Date.now();
    const byId = new Map<string, ComingItem>();
    const perShowBest = new Map<number, number>(); // show → best weight seen
    for (const ep of eps) {
      const item = tvmazeToItem(ep);
      if (!item) continue;
      if (item.airStamp <= now) continue; // only what is still coming
      const showId = Number(String(item.id).split(":")[1]);
      const seenW = perShowBest.get(showId) ?? -1;
      if (item.weight < seenW && perShowBest.has(showId)) continue; // dedupe show/day, keep popular rows
      if (item.weight > seenW) perShowBest.set(showId, item.weight);
      byId.set(item.id, item);
    }
    // One row per show per day (the highest-weight episode), top N by weight.
    const perShow = new Map<string, ComingItem>();
    for (const it of byId.values()) {
      const prev = perShow.get(it.title);
      if (!prev || it.weight > prev.weight) perShow.set(it.title, it);
    }
    return [...perShow.values()]
      .sort((a, b) => b.weight - a.weight)
      .slice(0, PER_DAY_ITEMS);
  });
}

interface TraktMovie {
  released?: string;
  movie?: { title?: string; year?: number; ids?: { imdb?: string; tmdb?: number }; overview?: string };
}

/** Worldwide movie premieres — only when the deploy set TRAKT_CLIENT_ID. */
async function comingMovies(env: Env, start: Date, days: number): Promise<ComingItem[]> {
  if (!env.TRAKT_CLIENT_ID) return [];
  try {
    const res = await fetch(`${TRAKT}/calendars/all/movies/${isoDate(start)}/${days}`, {
      headers: {
        "content-type": "application/json",
        "trakt-api-key": env.TRAKT_CLIENT_ID,
        "trakt-api-version": "2",
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return [];
    const rows = (await res.json().catch(() => [])) as TraktMovie[];
    const now = Date.now();
    return rows
      .map((r): ComingItem | null => {
        const m = r.movie;
        if (!m?.title || !r.released) return null;
        const stamp = Date.parse(`${r.released}T00:00:00Z`);
        if (!Number.isFinite(stamp) || stamp <= now) return null;
        return {
          id: `movie:${m.ids?.imdb ?? m.ids?.tmdb ?? m.title}`,
          title: m.title,
          kind: "movie",
          season: 0,
          episode: 0,
          episodeName: "",
          network: "Premiere",
          country: "",
          imdbId: m.ids?.imdb ?? "",
          posterUrl: "", // Trakt does not ship posters keylessly; IMDb art renders client-side
          weight: 0,
          airStamp: stamp,
          airDate: r.released,
        };
      })
      .filter((x): x is ComingItem => x !== null);
  } catch {
    return [];
  }
}

// GET /api/coming?days=6
export async function handleComing(req: Request, env: Env, url: URL): Promise<Response> {
  await requireUser(env, req);
  const days = Math.min(Math.max(Math.trunc(Number(url.searchParams.get("days") ?? 6) || 6), 1), MAX_DAYS);
  const start = new Date();
  start.setUTCDate(start.getUTCDate() + 1); // start TOMORROW: pure "coming", no today reruns

  const slices = await Promise.allSettled(
    Array.from({ length: days }, (_, i) => {
      const d = new Date(start);
      d.setUTCDate(d.getUTCDate() + i);
      return comingDay(env, isoDate(d));
    }),
  );
  const items: ComingItem[] = [];
  for (const r of slices) if (r.status === "fulfilled") items.push(...r.value);
  items.push(...(await comingMovies(env, start, days)));

  // Dedupe (US + GB can both list a show) and sort by air time.
  const byId = new Map<string, ComingItem>();
  for (const it of items) if (!byId.has(it.id)) byId.set(it.id, it);
  const merged = [...byId.values()].sort((a, b) => a.airStamp - b.airStamp).slice(0, 160);

  const sources = ["tvmaze", ...(env.TRAKT_CLIENT_ID ? ["trakt"] : [])];
  return json({ sources, items: merged }, 200, { "cache-control": "public, max-age=300" });
}
