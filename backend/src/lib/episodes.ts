import type { Env } from "../env";
import { imdbSuggest } from "./meta";

// File/release name -> {series, season, episodes[]}, or null for a movie.
export function parseEpisodes(name: string): { series: string; season: number; episodes: number[] } | null {
  var s = String(name || "").replace(/\.(mkv|mp4|m4v|webm)$/i, "").replace(/[._]+/g, " ");
  var m: RegExpExecArray | null, season = 1, first, last;
  if ((m = /\bS(\d{1,2}) ?E(\d{1,4})((?: ?- ?E?\d{1,4}(?![\dp])| ?E\d{1,4})*)/i.exec(s))) {
    season = +m[1]; first = +m[2]; last = +((m[3].match(/\d+/g) || []).pop() || first);
  } else if ((m = /\b(\d{1,2})x(\d{2,3})\b/.exec(s))) {
    season = +m[1]; first = last = +m[2];
  } else if ((m = /(?:\b(?:S|Season )(\d{1,2})\b.*?)?(?: - (?=\d{2})|\b(?:Episode|EP|E) ?(?=\d))(\d{1,4})(?: ?[-~] ?(\d{1,4}))?(?![\dp])/i.exec(s))) {
    season = +(m[1] || (/\b(?:S|Season )(\d{1,2})\b/i.exec(s) || [])[1] || 1); first = +m[2]; last = +(m[3] || first);
  } else return null;
  var episodes: number[] = [];
  for (var e = first; e <= Math.max(first, Math.min(last, first + 99)); e++) episodes.push(e);
  var series = s.slice(0, m.index).replace(/\[[^\]]*\]|\((?:19|20)\d\d\)/g, " ")
    .replace(/\b(?:S\d{1,2}|Season \d{1,2}|(?:19|20)\d\d)\b.*$/i, "").replace(/[\s([-]+$/, "").replace(/\s+/g, " ").trim();
  return { series: series, season: season, episodes: episodes };
}

const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, "");

/** The canonical series entry, so every episode lands on the same title. */
export async function canonicalSeries(env: Env, series: string) {
  const hits = await imdbSuggest(env, series).catch(() => []);
  const shows = hits.filter((h) => h.kind === "series");
  const hit = shows.find((h) => norm(h.title) === norm(series)) ?? shows[0];
  return { name: hit?.title ?? series, year: hit?.year ?? 0, imdbId: hit?.imdbId ?? "", poster: hit?.image ?? "" };
}
