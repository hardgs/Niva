// YTS adapter (UPDATE 9a) — public JSON API, no key.
// https://yts.mx/api/v2/list_movies.json?query_term=<q>

import { detectCodec, detectHdr, detectQuality, magnetFromHash, safeFetchJson, type NormalizedResult, type SearchOpts, type SourceAdapter } from "./types";

interface YtsTorrent {
  hash?: string;
  quality?: string;
  type?: string;
  size_bytes?: string | number;
  seeds?: number;
  peers?: number;
}

interface YtsMovie {
  title?: string;
  year?: number;
  imdb_code?: string;
  torrents?: YtsTorrent[];
}

interface YtsResponse {
  status?: string;
  data?: { movie_count?: number; movies?: YtsMovie[] };
}

export const ytsAdapter: SourceAdapter = {
  name: "yts",
  async search(query, opts: SearchOpts = {}): Promise<NormalizedResult[]> {
    const url = new URL("https://yts.mx/api/v2/list_movies.json");
    url.searchParams.set("query_term", query);
    url.searchParams.set("limit", "20");
    const data = await safeFetchJson<YtsResponse>(url.toString());
    if (!data || data.status !== "ok" || !data.data?.movies) return [];

    const out: NormalizedResult[] = [];
    for (const movie of data.data.movies.slice(0, 8)) {
      for (const t of movie.torrents ?? []) {
        if (!t.hash) continue;
        const releaseName = `${movie.title ?? query} (${movie.year ?? ""}) [${t.quality ?? ""} ${t.type ?? ""}]`.replace(/\s+/g, " ").trim();
        out.push({
          releaseName,
          imdbId: movie.imdb_code ?? "",
          season: opts.season ?? null,
          episode: opts.episode ?? null,
          year: movie.year ?? 0,
          quality: (t.quality ?? "").toLowerCase() || detectQuality(releaseName),
          codec: detectCodec(`${releaseName} ${t.type ?? ""}`),
          hdr: detectHdr(releaseName),
          sizeBytes: Number(t.size_bytes ?? 0),
          seeders: Number(t.seeds ?? 0),
          leechers: Number(t.peers ?? 0),
          infoHash: t.hash.toLowerCase(),
          source: "yts",
          magnetOrUrl: magnetFromHash(t.hash.toLowerCase(), releaseName),
        });
      }
    }
    return out;
  },
};
