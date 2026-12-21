// Keyless trailer resolution (v15). The catalog API never had a trailer
// field because none of the metadata upstreams (IMDb suggestion, TVMaze,
// OMDb) expose one without an API key. YouTube search does — its results
// page embeds a full ytInitialData JSON document that a plain fetch can
// read; the first ranked video for "<title> <year> official trailer" is
// the trailer (live-verified: Breaking Bad / Shawshank / Game of Thrones
// all resolve to real trailers, see scripts/probe-trailer.mjs).
//
//   resolveTrailerId(env, {imdbId, title, year, kind}) → "HhesaQXLuRY" | ""
//
//   - Success → D1 kv `v1:trailer:<imdbId>`, 7-day TTL (SWR revalidate).
//   - Failure → negative key `v1:trailer-miss:<imdbId>`, 6 h, then "" —
//     a dead/blocked upstream must not pin a title trailerless for a day
//     (the same lesson the v12 parents-guide fix taught).
//   - Never throws: the UI hides the Trailer button when "" comes back.

import type { Env } from "../env";
import { getOrFetch } from "./cache";
import { kvGet, kvPut } from "./kv";

const YT_RESULTS = "https://www.youtube.com/results";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
// SOCS=CAI skips the EU consent interstitial; sp=EgIQAQ%3D%3D filters to type=Video.
const COOKIE = "CONSENT=YES+cb.20210328-17-p0.en+FX+419; SOCS=CAI";
const SP_VIDEO = "EgIQAQ%253D%253D";

export interface TrailerTarget {
  imdbId: string;
  title: string;
  year: number;
  kind: string;
}

interface TrailerCandidate {
  videoId: string;
  title: string;
  channel: string;
}

/** Pull the embedded ytInitialData JSON out of a YouTube results page. */
export function extractInitialData(html: string): unknown | null {
  // Both spellings appear in the wild: `var ytInitialData = ` and
  // `window["ytInitialData"] = ` (A/B variants of the results template).
  let at = html.indexOf("var ytInitialData = ");
  let markerLen = 20;
  if (at === -1) {
    at = html.indexOf('window["ytInitialData"] = ');
    markerLen = 26;
  }
  if (at === -1) return null;
  const start = at + markerLen;
  const end = html.indexOf("</script>", start);
  if (end === -1) return null;
  let raw = html.slice(start, end).trim();
  if (raw.endsWith(";")) raw = raw.slice(0, -1);
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** Walk the ytInitialData tree and collect videoRenderer candidates. */
export function collectCandidates(data: unknown): TrailerCandidate[] {
  const out: TrailerCandidate[] = [];
  const seen = new Set<string>();
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    const obj = node as Record<string, unknown>;
    const vr = obj.videoRenderer as Record<string, unknown> | undefined;
    if (vr && typeof vr.videoId === "string" && !seen.has(vr.videoId)) {
      seen.add(vr.videoId);
      const textOf = (block: unknown): string => {
        const o = block as Record<string, unknown> | undefined;
        if (!o) return "";
        if (Array.isArray(o.runs)) return String((o.runs as { text?: string }[])[0]?.text ?? "");
        return String(o.simpleText ?? "");
      };
      out.push({
        videoId: vr.videoId,
        title: textOf(vr.title),
        channel: textOf(vr.ownerText),
      });
    }
    for (const v of Object.values(obj)) {
      if (v && typeof v === "object") walk(v);
      else if (Array.isArray(v)) walk(v);
    }
  };
  walk(data);
  return out;
}

// Junk that must NEVER be picked (live check picked up "Official YouTube
// Channel Trailer" once — a trailer, but of the channel, not the title).
const BAD_WORDS = /reaction|recap|review|explained|top \d+|every trailer|all trailers|theory|spoiler|channel trailer/i;
const GOOD_WORDS = /official trailer|official teaser|trailer$|trailer\s*\||\|\s*trailer|first look/i;

/** Rank candidates: official-ness beats order; junk never wins. `kind`
 *  (movie|series) demotes cross-format trailers — a series page must not
 *  offer the spin-off MOVIE trailer (live check: "Breaking Bad" once picked
 *  the El Camino movie trailer over the season-1 trailer). */
export function pickBestTrailer(candidates: TrailerCandidate[], kind?: string): string | null {
  let best: { id: string; score: number } | null = null;
  for (const c of candidates.slice(0, 20)) {
    if (BAD_WORDS.test(c.title)) continue; // never a real trailer
    let score = 0;
    if (GOOD_WORDS.test(c.title)) score += 3;
    else if (/trailer|teaser/i.test(c.title)) score += 2;
    else continue; // not a trailer at all — skip outright
    if (/official/i.test(c.title) || /official/i.test(c.channel)) score += 1;
    if (kind === "series" && /\bmovie\b|\bfilm\b/i.test(c.title)) score -= 3;
    if (kind === "movie" && /\bseason\b|\bepisode\b|\bs\d{1,2}[\s]?e\d{1,2}\b/i.test(c.title)) score -= 3;
    if (!best || score > best.score) best = { id: c.videoId, score };
  }
  // Nothing scored? Fall back to the plain first videoId in the page.
  if (!best) return candidates[0]?.videoId ?? null;
  return best.id;
}

/** Parse a results page → trailer video id (pure; unit-tested with fixtures). */
export function extractTrailerId(html: string, kind?: string): string | null {
  const data = extractInitialData(html);
  if (data) {
    const id = pickBestTrailer(collectCandidates(data), kind);
    if (id) return id;
  }
  // Legacy fallback: any embedded videoId (works even when the JSON shape
  // shifts, at the cost of "first result" ranking).
  const m = /"videoId":"([\w-]{11})"/.exec(html);
  return m ? m[1] : null;
}

async function fetchTrailerUpstream(target: TrailerTarget): Promise<string | null> {
  const q = `${target.title} ${target.year || ""} official trailer`.replace(/\s+/g, " ").trim();
  const res = await fetch(`${YT_RESULTS}?search_query=${encodeURIComponent(q)}&hl=en&gl=US&sp=${SP_VIDEO}`, {
    headers: { "user-agent": UA, "accept-language": "en-US,en;q=0.9", cookie: COOKIE },
    signal: AbortSignal.timeout(9000),
  });
  if (!res.ok) return null;
  const id = extractTrailerId(await res.text(), target.kind);
  if (!id || !/^[\w-]{11}$/.test(id)) return null;
  return id;
}

/** Trailer for one IMDb title, D1-cached; "" when unknown/unresolvable. */
export async function resolveTrailerId(env: Env, target: TrailerTarget, execCtx?: ExecutionContext): Promise<string> {
  if (!target.imdbId || !/^tt\d+$/.test(target.imdbId)) return "";
  const miss = await kvGet<boolean>(env, `v1:trailer-miss:${target.imdbId}`);
  if (miss === true) return "";
  try {
    // The fetcher only resolves with a non-empty id (failures throw above), so
    // the cached value type is string, never null.
    return await getOrFetch<string>(
      env,
      `v1:trailer:${target.imdbId}`,
      7 * 86400,
      async () => {
        const id = await fetchTrailerUpstream(target);
        if (!id) {
          // Negative-cache for 6 h (pattern borrowed from fetchParentsGuide:
          // caching the null under the 7-day key would pin the miss too long).
          await kvPut(env, `v1:trailer-miss:${target.imdbId}`, true, { ttlSeconds: 21600 }).catch(() => {});
          throw new Error("trailer upstream failed");
        }
        return id;
      },
      { swr: true, waitUntil: execCtx ? (p) => execCtx.waitUntil(p) : undefined },
    );
  } catch {
    return "";
  }
}
