// Knaben search + Niva pick scoring.
//
// API (verified 2026-12): POST https://api.knaben.org/v1
//   request : { search_type, search_field, query, categories, order_by,
//               order_direction, from, size, hide_unsafe, hide_xxx }
//   response: { hits: [{ title, hash, magnetUrl, details, tracker, date,
//                        bytes, seeders }] }
//
// Niva scoring (non-negotiable formula, weights sum to 1.0):
//   HEVC/x265        0.40
//   1080p            0.25
//   seeders          0.20  (seeders/100, capped at 1)
//   size <= 8 GiB    0.15  (everything larger is filtered out entirely)
//   Top 10 by score.

export interface CandidateRelease {
  releaseName: string;
  source: string;
  sizeBytes: number;
  seeders: number;
  magnet: string;
  infohash: string;
  score: number;
  reasons: string[];
}

const KNABEN_URL = "https://api.knaben.org/v1";
const MAX_SIZE_BYTES = 8 * 1024 * 1024 * 1024; // 8 GiB
const TOP_N = 10;
const HEVC_RE = /(x\s?265|h\.?265|hevc)/i;
const F1080_RE = /\b1080p\b/i;

export function scoreRelease(
  releaseName: string,
  sizeBytes: number,
  seeders: number,
): { score: number; reasons: string[] } {
  const reasons: string[] = [];
  let score = 0;

  if (HEVC_RE.test(releaseName)) {
    score += 0.4;
    reasons.push("HEVC/x265");
  }
  if (F1080_RE.test(releaseName)) {
    score += 0.25;
    reasons.push("1080p");
  }
  const seedScore = Math.min(Math.max(seeders, 0) / 100, 1);
  score += 0.2 * seedScore;
  if (seeders > 0) reasons.push(`${seeders} seeders`);
  if (sizeBytes > 0 && sizeBytes <= MAX_SIZE_BYTES) {
    score += 0.15;
    reasons.push("size <= 8 GiB");
  }
  return { score: Math.round(score * 1000) / 1000, reasons };
}

interface KnabenHit {
  title?: string;
  hash?: string;
  magnetUrl?: string;
  bytes?: number;
  seeders?: number;
  tracker?: string;
}

/** Removes year-like tokens ("2024", "2024.", "(2024)") that poison Knaben's
 *  all-words title match. Keeps at least one token — never returns an empty
 *  query. */
export function stripYearTokens(query: string): string {
  const stripped = query
    .replace(/(?:^|[\s._(-])(?:19|20)\d{2}(?=[\s._)-]|$)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return stripped || query.trim();
}

// Fail-soft: a Knaben outage must degrade to "no candidates", never throw —
// both callers (the knaben adapter and the SearchTitles fallback) treat [] as
// "this source is dead" and the rest of the pipeline keeps working.
//
// v48: Knaben's "100%" (every-word) title search has a real-world quirk,
// live-verified 2026-12-23: a trailing YEAR token zeroes the result
// ("Dune Part Two" → 107 hits, "Dune Part Two 2024" → 0). Query tokens are
// ANDed against the tokenized release title, and years often live in a
// separate field or as "(2024)" — so a year in the query is a poison token.
// The fix: strip year-like tokens BEFORE the request instead of retrying.
export async function searchReleases(rawQuery: string): Promise<CandidateRelease[]> {
  const query = stripYearTokens(rawQuery);
  let payload: { hits?: KnabenHit[] };
  try {
    const res = await fetch(KNABEN_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "niva-worker" },
      body: JSON.stringify({
        search_type: "100%", // every word must match the title
        search_field: "title",
        query,
        categories: [],
        order_by: "seeders",
        order_direction: "desc",
        from: 0,
        size: 100,
        hide_unsafe: true,
        hide_xxx: true,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`knaben HTTP ${res.status}`);
    payload = (await res.json()) as { hits?: KnabenHit[] };
  } catch (err) {
    console.log(
      JSON.stringify({ level: "warn", source: "knaben", msg: "release search failed", error: err instanceof Error ? err.message : "unknown" }),
    );
    return [];
  }

  const seen = new Set<string>();
  const candidates: CandidateRelease[] = [];
  for (const hit of payload.hits ?? []) {
    const releaseName = hit.title ?? "";
    const magnet = hit.magnetUrl ?? (hit.hash ? `magnet:?xt=urn:btih:${hit.hash}` : "");
    const sizeBytes = Number(hit.bytes ?? 0);
    const seeders = Number(hit.seeders ?? 0);
    const infohash = hit.hash ?? "";

    if (!releaseName || !magnet || sizeBytes <= 0 || sizeBytes > MAX_SIZE_BYTES) continue;
    const dedupeKey = infohash || magnet;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const { score, reasons } = scoreRelease(releaseName, sizeBytes, seeders);
    candidates.push({
      releaseName,
      source: "knaben",
      sizeBytes,
      seeders,
      magnet,
      infohash,
      score,
      reasons,
    });
  }

  candidates.sort((a, b) => b.score - a.score || b.seeders - a.seeders);
  return candidates.slice(0, TOP_N);
}
