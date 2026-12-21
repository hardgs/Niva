// Local library search (UPDATE 1d) — fuzzy + typo tolerant, alias aware.
//
//  - Primary canonical source: IMDb Suggestion (see lib/meta.ts) — used by the
//    PWA search box via the SuggestTitles RPC and by ingest to fill
//    titles.imdb_id + titles.aliases.
//  - This module is the local fallback: LIKE match over titles + aliases with
//    substring + prefix bonus + year proximity scoring, diacritic folding
//    (NFKD) for index comparison, year disambiguation (same name, different
//    years = separate cards).
//  - Ranking: title exact > title prefix > alias exact > alias prefix >
//    substring; tiebreak by popularity (watch counts + favorites).

import type { Env } from "../env";
import { foldDiacritics } from "../lib/meta";

export interface LocalTitleHit {
  id: string;
  name: string;
  year: number;
  kind: string;
  imdbId: string | null;
  score: number;
  reasons: string[];
}

interface TitleRow {
  id: string;
  name: string;
  year: number;
  kind: string;
  imdb_id: string | null;
  aliases: string | null;
  popularity: number;
}

function scoreMatch(query: string, candidate: string): { tier: number; label: string } {
  if (candidate === query) return { tier: 0, label: "exact" };
  if (candidate.startsWith(query)) return { tier: 1, label: "prefix" };
  if (candidate.includes(` ${query}`) || candidate.includes(query)) return { tier: 2, label: "substring" };
  return { tier: -1, label: "" };
}

export function rankTitleRows(query: string, rows: TitleRow[], wantedYear = 0): LocalTitleHit[] {
  const q = foldDiacritics(query.trim());
  if (!q) return [];
  const hits: LocalTitleHit[] = [];

  for (const row of rows) {
    const title = foldDiacritics(row.name);
    const aliases: string[] = (() => {
      try {
        const parsed = JSON.parse(row.aliases ?? "[]");
        return Array.isArray(parsed) ? parsed.map(String) : [];
      } catch {
        return [];
      }
    })();

    let best = scoreMatch(q, title);
    let matched = "title";
    for (const alias of aliases) {
      const a = scoreMatch(q, foldDiacritics(alias));
      // alias exact/prefix tiers sit one tier below the title equivalents
      if (a.tier >= 0 && (best.tier < 0 || a.tier + 1 < best.tier)) {
        best = { tier: a.tier + 1, label: `alias ${a.label}` };
        matched = "alias";
      }
    }
    if (best.tier < 0) continue;

    let score = 1 - best.tier * 0.2;
    const reasons = [`${matched} ${best.label}`];
    if (wantedYear && row.year) {
      const proximity = Math.abs(row.year - wantedYear);
      if (proximity === 0) {
        score += 0.15;
        reasons.push("exact year");
      } else if (proximity <= 2) {
        score += 0.05;
        reasons.push(`year ±${proximity}`);
      }
    }
    score += Math.min(row.popularity / 50, 0.1); // popularity tiebreak
    hits.push({
      id: row.id,
      name: row.name,
      year: Number(row.year ?? 0),
      kind: String(row.kind ?? "movie"),
      imdbId: row.imdb_id ?? null,
      score: Math.round(score * 1000) / 1000,
      reasons,
    });
  }

  hits.sort((a, b) => b.score - a.score || b.year - a.year);
  return hits.slice(0, 50);
}

/** SQL scan is bounded (LIKE prefilter); ranking happens in JS. */
export async function searchLocalTitles(env: Env, query: string, wantedYear = 0): Promise<LocalTitleHit[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  const like = `%${q.replace(/[%_]/g, "")}%`;
  const rows = await env.DB.prepare(
    `SELECT t.id, t.name, t.year, t.kind, t.imdb_id, t.aliases,
            (SELECT COUNT(*) FROM watch_history w WHERE w.title_id = t.id)
          + (SELECT COUNT(*) * 2 FROM favorites f WHERE f.title_id = t.id) AS popularity
       FROM titles t
      WHERE lower(t.name) LIKE ? OR lower(COALESCE(t.aliases, '')) LIKE ?
      LIMIT 400`,
  )
    .bind(like.toLowerCase(), like.toLowerCase())
    .all<TitleRow>();
  return rankTitleRows(q, rows.results ?? [], wantedYear);
}

/** Release-name parser (UPDATE 3b, Option A) — Show.S01E05.1080p → (1, 5).
 *  Pure function, unit-tested in tests/updates.test.ts. */
export function parseSeasonEpisode(releaseName: string): { season: number | null; episode: number | null; absolute: number | null } {
  const s01e05 = /[\.\s_-]s(\d{1,2})e(\d{1,3})[\.\s_-]/i.exec(releaseName);
  if (s01e05) return { season: Number(s01e05[1]), episode: Number(s01e05[2]), absolute: null };
  // Absolute numbering: "Episode 127", "EP 127", "E127" (never a bare year).
  const e123 = /[\.\s_-](?:episode|ep|e)[\.\s_-]?(\d{1,3})(?=[\.\s_-]|$)/i.exec(releaseName);
  if (e123) return { season: 1, episode: null, absolute: Number(e123[1]) };
  return { season: null, episode: null, absolute: null };
}
