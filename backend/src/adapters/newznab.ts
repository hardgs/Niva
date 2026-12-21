// Newznab / Usenet adapter (UPDATE 9b).
//
//  - Worker secrets: NEWZNAB_URL, NEWZNAB_API_KEY. The Worker only knows the
//    INDEXER — download credentials (USENET_HOST/USER/PASS) live in GitHub
//    Actions secrets only and are used by the acquire runner.
//  - Feature flag: flag_usenet_enabled (D1 kv v1:flags:global, default off).
//    Off → this adapter returns [] and the acquire runner ignores Usenet.
//  - Retention filter: >= 365 days by default (configurable via
//    v1:flags:global.usenet_min_retention_days).
//  - Usenet releases get a +0.05 "reliable source" scoring bonus (merged in
//    adapters/index.ts, capped at 1.0 — documented in docs/ARCHITECTURE.md).

import type { Env } from "../env";
import { isEnabled, kvGet } from "../lib/kv";
import { detectCodec, detectHdr, detectQuality, detectYear, safeFetchText, type NormalizedResult, type SearchOpts, type SourceAdapter } from "./types";

interface NewznabDeps {
  env: Env;
}

export function parseNewznabXml(xml: string, sourceName = "newznab"): NormalizedResult[] {
  const out: NormalizedResult[] = [];
  const items = xml.split(/<item>/i).slice(1);
  for (const item of items.slice(0, 50)) {
    const title = /<title>(?:<!\[CDATA\[)?([^<\]]+)/i.exec(item);
    const size = /<newznab:attr name="size" value="(\d+)"/i.exec(item);
    const seeders = /<newznab:attr name="grabs" value="(\d+)"/i.exec(item);
    const retention = /<newznab:attr name="retention" value="(\d+)"/i.exec(item);
    const link = /<link>(?:<!\[CDATA\[)?(https?:\/\/[^<\]]+)/i.exec(item);
    const guid = /<guid[^>]*>(?:<!\[CDATA\[)?([^<\]]+)/i.exec(item);
    const pubDate = /<pubDate>([^<]+)</i.exec(item);
    if (!title || !(link || guid)) continue;
    const releaseName = title[1].trim();
    const retentionDays = retention
      ? Number(retention[1])
      : pubDate
        ? Math.floor((Date.now() - Date.parse(pubDate[1].trim())) / 86400_000)
        : 9999;
    out.push({
      releaseName,
      imdbId: "",
      season: null,
      episode: null,
      year: detectYear(releaseName),
      quality: detectQuality(releaseName),
      codec: detectCodec(releaseName),
      hdr: detectHdr(releaseName),
      sizeBytes: size ? Number(size[1]) : 0,
      seeders: seeders ? Number(seeders[1]) : 0,
      leechers: 0,
      infoHash: `nzb-${(guid ?? link)![1].trim()}`,
      source: sourceName,
      magnetOrUrl: (link ?? guid)![1].trim(),
      retentionDays,
    });
  }
  return out;
}

export async function minRetentionDays(env: Env): Promise<number> {
  const flags = await kvGet<{ usenet_min_retention_days?: number }>(env, "v1:flags:global");
  const v = Number(flags?.usenet_min_retention_days);
  return Number.isFinite(v) && v > 0 ? v : 365;
}

export function makeNewznabAdapter(env: Env): SourceAdapter {
  return {
    name: "newznab",
    async search(query, opts: SearchOpts = {}): Promise<NormalizedResult[]> {
      if (!(await isEnabled(env, "flag_usenet_enabled"))) return [];
      if (!env.NEWZNAB_URL || !env.NEWZNAB_API_KEY) return [];
      const url = new URL(`${env.NEWZNAB_URL.replace(/\/$/, "")}/api`);
      url.searchParams.set("apikey", env.NEWZNAB_API_KEY);
      url.searchParams.set("t", "search");
      url.searchParams.set("q", query);
      url.searchParams.set("o", "xml");
      url.searchParams.set("extended", "1");
      if (opts.season) url.searchParams.set("season", String(opts.season));
      if (opts.episode) url.searchParams.set("ep", String(opts.episode));
      const xml = await safeFetchText(url.toString());
      if (!xml) return [];
      const minRetention = await minRetentionDays(env);
      return parseNewznabXml(xml).filter((r) => (r.retentionDays ?? 9999) >= minRetention);
    },
  };
}
