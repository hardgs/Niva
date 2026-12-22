// Multi-indexer merge (UPDATE 9a, extended in v12/v13/v14).
//
// Sources — ALL searched in parallel (Promise.allSettled), every one fail-soft
// (a dead/blocked indexer returns [] and never breaks the search):
//   knaben (primary, JSON)      yts (JSON)          torrentgalaxy (HTML)
//   1337x (HTML)               newznab (Usenet, flag-gated)
//   nyaa (RSS, anime/media — live-verified 2026-12-22)
//   archiveorg (Internet Archive torrents — advancedsearch + metadata,
//              .torrent → SHA-1 BTIH fallback)
//   thepiratebay (apibay.org JSON)   eztv (official JSON API)
//   btdig (DHT search, HTML)         solidtorrents (JSON API)
//   limetorrents (HTML)
//   torrentio (Stremio addon JSON, IMDb-only — live-verified 2026-12-23)
//   tokyotosho (RSS search, anime — live-verified 2026-12-23)
//   bitsearch (HTML — live-verified 2026-12-23)
//   therarbg (HTML + detail-page magnets — live-verified 2026-12-23)
//   torlock (official Torznab API, tvsearch season/ep params — live-verified 2026-12-22)
//   blackholebay (theblackholebay.lol public JSON aggregator — live-verified 2026-12-22)
// Dedup: by info_hash first, then by (imdb_id, season, episode, quality,
// codec). Seeders/leechers take the max across sources; all sources are kept
// on the merged entry for health. 18 sources, one response, ~10s ceiling,
// 60 merged rows pre-filter (v48) so episode mode sees past season batches.
//
// Scoring extends the existing Niva formula (0.40 HEVC + 0.25 1080p +
// 0.20 seeders + 0.15 size) with +0.05 per additional confirming source
// (cap +0.15) and +0.05 for Usenet reliability, capped at 1.0.

import type { Env } from "../env";
import { scoreRelease, searchReleases } from "../search/knaben";
import { imdbSuggest } from "../lib/meta";
import { parseSeasonEpisode } from "../search/local";
import { getOrFetch } from "../lib/cache";
import { sha256Hex, sleep } from "../util";
import { ytsAdapter } from "./yts";
import { torrentGalaxyAdapter } from "./torrentgalaxy";
import { leetAdapter } from "./1337x";
import { makeNewznabAdapter } from "./newznab";
import { nyaaAdapter } from "./nyaa";
import { archiveOrgAdapter } from "./archiveorg";
import { pirateBayAdapter } from "./piratebay";
import { eztvAdapter } from "./eztv";
import { btdigAdapter } from "./btdig";
import { solidTorrentsAdapter } from "./solidtorrents";
import { limeTorrentsAdapter } from "./limetorrents";
import { torrentioAdapter } from "./torrentio";
import { tokyoToshoAdapter } from "./tokyotosho";
import { bitSearchAdapter } from "./bitsearch";
import { rarbgAdapter } from "./therarbg";
import { torlockAdapter } from "./torlock";
import { blackHoleBayAdapter } from "./blackholebay";
import { detectCodec, detectHdr, detectQuality } from "./types";
import type { NormalizedResult, SearchOpts, SourceAdapter } from "./types";

export interface MergedResult extends NormalizedResult {
  sources: string[];
  score: number;
  reasons: string[];
}

function mergeKey(r: NormalizedResult): string {
  if (/^[a-f0-9]{40}$/.test(r.infoHash)) return `hash:${r.infoHash}`;
  return `meta:${r.imdbId || r.releaseName.toLowerCase()}:${r.season ?? 0}:${r.episode ?? 0}:${r.quality}:${r.codec}`;
}

export function mergeResults(all: NormalizedResult[]): MergedResult[] {
  const byKey = new Map<string, MergedResult>();
  for (const r of all) {
    if (r.sizeBytes <= 0) continue;
    const key = mergeKey(r);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { ...r, sources: [r.source], score: 0, reasons: [] });
      continue;
    }
    // Merge: max seeders/leechers, keep every confirming source.
    existing.seeders = Math.max(existing.seeders, r.seeders);
    existing.leechers = Math.max(existing.leechers, r.leechers);
    existing.imdbId = existing.imdbId || r.imdbId;
    if (!existing.sources.includes(r.source)) existing.sources.push(r.source);
  }
  return [...byKey.values()];
}

export function scoreMerged(r: MergedResult): MergedResult {
  const base = scoreRelease(r.releaseName, r.sizeBytes, r.seeders);
  let score = base.score;
  const reasons = [...base.reasons];
  const confirmations = r.sources.length - 1;
  if (confirmations > 0) {
    const bonus = Math.min(confirmations, 3) * 0.05;
    score += bonus;
    reasons.push(`+${r.sources.length} sources`);
  }
  if (r.source === "newznab") {
    score += 0.05; // reliable source — no seeders problem
    reasons.push("usenet");
  }
  r.score = Math.round(Math.min(score, 1) * 1000) / 1000;
  r.reasons = reasons;
  return r;
}

/** Knaben wrapped as an adapter so the merge treats it like any source.
 *  v48: exported so the live adapter harness (tests/indexers.live.test.ts)
 *  probes the exact same code path production uses. Prefers the CLEAN title
 *  (opts.title) over the raw query — raw queries often carry "S01E02"/
 *  "2024" tokens that Knaben's all-words title search treats as poison
 *  (live-verified: "Dune Part Two 2024" → 0 hits, "Dune Part Two" → 107). */
export function knabenAsAdapter(): SourceAdapter {
  return {
    name: "knaben",
    async search(query, opts: SearchOpts = {}): Promise<NormalizedResult[]> {
      const effective = opts.title?.trim() || query;
      const candidates = await searchReleases(effective);
      return candidates.map((c) => {
        const se = parseSeasonEpisode(c.releaseName);
        return {
          releaseName: c.releaseName,
          imdbId: "",
          season: opts.season ?? se.season,
          episode: opts.episode ?? se.episode,
          year: 0,
          quality: detectQuality(c.releaseName),
          codec: detectCodec(c.releaseName),
          hdr: detectHdr(c.releaseName),
          sizeBytes: c.sizeBytes,
          seeders: c.seeders,
          leechers: 0,
          infoHash: c.infohash || c.releaseName.toLowerCase(),
          source: "knaben",
          magnetOrUrl: c.magnet,
        } satisfies NormalizedResult;
      });
    },
  };
}

/** Resolve missing imdb ids via IMDb Suggestion (cached). A suggestion is
 *  trusted only when its year matches the row's year within ±1 — or when the
 *  row has no year at all (0). Assigning on a wild year mismatch mislabels
 *  releases ("Movie 2018" → a 2004 re-release) and pollutes dedup keys.
 *  v16: PARALLEL (Promise.allSettled), capped to the top few rows — this
 *  used to be a sequential loop whose worst case (10 × 8 s timeouts, ~5
 *  D1/fetch subrequests each on a cache miss) dominated the SearchTitles
 *  latency and blew past the Free-plan subrequest ceiling. */
const IMDB_ENRICH_LIMIT = 4;
async function resolveImdbIds(env: Env, results: MergedResult[], execCtx?: ExecutionContext): Promise<void> {
  const need = results.filter((r) => !r.imdbId).slice(0, IMDB_ENRICH_LIMIT);
  await Promise.allSettled(
    need.map(async (r) => {
      const cleaned = r.releaseName.replace(/[.\-_]+/g, " ").replace(/\b(19|20)\d{2}\b.*$/, "").trim();
      if (!cleaned) return;
      try {
        const suggestions = await imdbSuggest(env, cleaned, execCtx);
        if (suggestions.length > 0 && (r.year === 0 || Math.abs(suggestions[0].year - r.year) <= 1)) {
          r.imdbId = suggestions[0].imdbId;
        }
      } catch {
        /* imdb resolution is best-effort */
      }
    }),
  );
}

// Subrequest-aware fan-out (v16). Workers on the Free plan allow only 50
// subrequests per invocation (fetches AND internal service calls both count),
// and the old flat 18-source fan-out burned ~45 fetches + up to 10 sequential
// IMDb lookups (~5 subrequests each on a cache miss) — most sources silently
// died with "Too many subrequests", the user waited 10+ seconds and got an
// empty or near-empty result. The fix:
//   - Wave 1: the 15 single-fetch sources, all in parallel, capped at 9 s.
//   - Wave 2: the 3 multi-fetch scrapers (1337x, therarbg, archive.org —
//     1 + up to 8 detail fetches each) run ONLY when wave 1 merged fewer
//     than MIN_WAVE1 results, and with trimmed detail-page caps.
//   - IMDb enrichment: parallel (was sequential!), capped to the top few
//     results, best-effort — a failure never blocks the response.
const SEARCH_DEADLINE_MS = 9_000;
const MIN_WAVE1_RESULTS = 8;

function withDeadline<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([p, sleep(ms).then(() => fallback)]);
}

/** Wave 1 sources — verified single-request adapters (JSON APIs + light
 * HTML). Fail-soft: each one resolves to [] on error inside its own code or
 * via the allSettled below. */
function wave1Adapters(env: Env): SourceAdapter[] {
  return [
    knabenAsAdapter(),
    ytsAdapter,
    torrentGalaxyAdapter,
    nyaaAdapter,
    pirateBayAdapter,
    eztvAdapter,
    btdigAdapter,
    solidTorrentsAdapter,
    limeTorrentsAdapter,
    torrentioAdapter,
    tokyoToshoAdapter,
    bitSearchAdapter,
    torlockAdapter,
    blackHoleBayAdapter,
    makeNewznabAdapter(env),
  ];
}

/** Wave 2 sources — HTML scrapers that fan out to detail pages for magnets.
 * Only consulted when wave 1 is thin, to respect the Free-plan subrequest
 * budget. */
function wave2Adapters(): SourceAdapter[] {
  return [
    leetAdapter,
    rarbgAdapter,
    archiveOrgAdapter,
  ];
}

/** Hash the query (b64u().slice(0,40) collided for long titles). The season/
 *  episode/year/imdb/airDate/absolute opts change the per-source fan-out, so
 *  every present option joins the key; absent ones stay "0" for stability.
 *  v48: exported so tests can reproduce the exact production cache key. */
export async function searchCacheKey(query: string, opts: SearchOpts): Promise<string> {
  const queryKey = (await sha256Hex(query)).slice(0, 32);
  const optsKey = [
    opts.season ?? 0,
    opts.episode ?? 0,
    opts.year ?? 0,
    opts.title ? (await sha256Hex(opts.title)).slice(0, 8) : 0,
    opts.imdbId || 0,
    opts.airDate || 0,
    opts.absolute ?? 0,
  ].join(":");
  return `v1:search:${queryKey}:${optsKey}`;
}

/** The uncached search pipeline — waves, merge, score, enrichment. v48:
 *  extracted from searchAllSources so the live harness exercises the REAL
 *  pipeline (not a reimplementation) without needing D1/KV. */
export async function runSearchPipeline(
  env: Env,
  query: string,
  opts: SearchOpts = {},
  execCtx?: ExecutionContext,
): Promise<MergedResult[]> {
  const collect = async (adapters: SourceAdapter[]): Promise<NormalizedResult[]> => {
    const settled = await Promise.allSettled(
      adapters.map((a) => withDeadline(a.search(query, opts), SEARCH_DEADLINE_MS, [] as NormalizedResult[])),
    );
    const all: NormalizedResult[] = [];
    for (const r of settled) {
      if (r.status === "fulfilled") all.push(...r.value);
    }
    return all;
  };
  // v16: wave 1 first; the heavy scrapers only fill thin results.
  let all = await collect(wave1Adapters(env));
  let merged = mergeResults(all).map(scoreMerged);
  merged.sort((a, b) => b.score - a.score || b.seeders - a.seeders);
  if (merged.length < MIN_WAVE1_RESULTS) {
    all = all.concat(await collect(wave2Adapters()));
    merged = mergeResults(all).map(scoreMerged);
    merged.sort((a, b) => b.score - a.score || b.seeders - a.seeders);
  }
  // Best-effort enrichment, in PARALLEL and capped — used to be up to 10
  // SEQUENTIAL lookups (8 s each) which alone could exceed the Workers
  // free-plan subrequest ceiling and stretch the response by a minute.
  await resolveImdbIds(env, merged, execCtx).catch(() => { /* optional */ });
  // v48: 30 rows was too shallow for episode mode — single-episode anime
  // releases (nyaa absolutes) often rank BELOW big season batches and got
  // sliced away before filterEpisodeResults ever saw them (live-repro:
  // Frieren S01E05 kept 12 nyaa rows but surfaced 0 exact matches). 60 rows
  // pre-filter; the RPC still caps the RESPONSE at 25/8.
  return merged.slice(0, 60);
}

/** Cached wrapper around runSearchPipeline (1 h D1 cache + stale-while-revalidate). */
export async function searchAllSources(
  env: Env,
  query: string,
  opts: SearchOpts = {},
  execCtx?: ExecutionContext,
): Promise<MergedResult[]> {
  return getOrFetch(
    env,
    await searchCacheKey(query, opts),
    3600,
    () => runSearchPipeline(env, query, opts, execCtx),
    { swr: true, waitUntil: execCtx ? (p) => execCtx.waitUntil(p) : undefined, namespace: "v1:search" },
  );
}
