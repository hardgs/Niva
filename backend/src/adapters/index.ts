// Multi-indexer merge (UPDATE 9a).
//
// Sources: knaben (primary, existing), yts, torrentgalaxy, 1337x + newznab
// (flag-gated). Dedup: by info_hash first, then by
// (imdb_id, season, episode, quality, codec). Seeders/leechers take the max
// across sources; all sources are kept on the merged entry for health.
//
// Scoring extends the existing Niva formula (0.40 HEVC + 0.25 1080p +
// 0.20 seeders + 0.15 size) with +0.05 per additional confirming source
// (cap +0.15) and +0.05 for Usenet reliability, capped at 1.0.

import type { Env } from "../env";
import { scoreRelease, searchReleases } from "../search/knaben";
import { imdbSuggest } from "../lib/meta";
import { parseSeasonEpisode } from "../search/local";
import { getOrFetch } from "../lib/cache";
import { ytsAdapter } from "./yts";
import { torrentGalaxyAdapter } from "./torrentgalaxy";
import { leetAdapter } from "./1337x";
import { makeNewznabAdapter } from "./newznab";
import { b64u, enc } from "../util";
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

/** Knaben wrapped as an adapter so the merge treats it like any source. */
function knabenAsAdapter(): SourceAdapter {
  return {
    name: "knaben",
    async search(query, opts: SearchOpts = {}): Promise<NormalizedResult[]> {
      const candidates = await searchReleases(query);
      return candidates.map((c) => {
        const se = parseSeasonEpisode(c.releaseName);
        return {
          releaseName: c.releaseName,
          imdbId: "",
          season: opts.season ?? se.season,
          episode: opts.episode ?? se.episode,
          year: 0,
          quality: /\b1080p\b/i.test(c.releaseName) ? "1080p" : "",
          codec: /hevc|x\s?265/i.test(c.releaseName) ? "h265" : "",
          hdr: /hdr|dolby\.?vision/i.test(c.releaseName),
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

/** Resolve missing imdb ids via IMDb Suggestion (cached). */
async function resolveImdbIds(env: Env, results: MergedResult[], execCtx?: ExecutionContext): Promise<void> {
  const need = results.filter((r) => !r.imdbId).slice(0, 10);
  for (const r of need) {
    const cleaned = r.releaseName.replace(/[.\-_]+/g, " ").replace(/\b(19|20)\d{2}\b.*$/, "").trim();
    if (!cleaned) continue;
    try {
      const suggestions = await imdbSuggest(env, cleaned, execCtx);
      if (suggestions.length > 0 && Math.abs(suggestions[0].year - r.year) <= 1) {
        r.imdbId = suggestions[0].imdbId;
      } else if (suggestions.length > 0) {
        r.imdbId = suggestions[0].imdbId;
      }
    } catch {
      /* imdb resolution is best-effort */
    }
  }
}

export async function searchAllSources(
  env: Env,
  query: string,
  opts: SearchOpts = {},
  execCtx?: ExecutionContext,
): Promise<MergedResult[]> {
  return getOrFetch(
    env,
    `v1:search:${b64u(enc.encode(query)).slice(0, 40)}:${opts.season ?? 0}:${opts.episode ?? 0}`,
    3600,
    async () => {
      const adapters: SourceAdapter[] = [knabenAsAdapter(), ytsAdapter, torrentGalaxyAdapter, leetAdapter, makeNewznabAdapter(env)];
      const settled = await Promise.allSettled(adapters.map((a) => a.search(query, opts)));
      const all: NormalizedResult[] = [];
      for (const r of settled) {
        if (r.status === "fulfilled") all.push(...r.value);
      }
      const merged = mergeResults(all).map(scoreMerged);
      await resolveImdbIds(env, merged, execCtx);
      merged.sort((a, b) => b.score - a.score || b.seeders - a.seeders);
      return merged.slice(0, 25);
    },
    { swr: true, waitUntil: execCtx ? (p) => execCtx.waitUntil(p) : undefined, namespace: "v1:search" },
  );
}
