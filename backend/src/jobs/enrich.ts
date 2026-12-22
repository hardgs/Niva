// v49 background enrichment — moves ALL expensive recommendation work off the
// request path (the v48 engine fetched metadata lazily inside rec loops).
//
//   enrichTitlesBatch  — TMDB fingerprint/metadata backfill for titles that
//                        are missing it, ordered by how recently profiles
//                        actually touched them. Bounded, idempotent.
//   refreshRecSnapshots— recompute the personalized home shelf for active
//                        profiles so BrowseCatalog serves fresh snapshots
//                        with ZERO synchronous compute.
//   pruneRecSnapshots  — drop snapshots nobody used for 14 days.
//
// Cron placement: a small batch every hour (so new titles get fingerprints
// within the hour), the full sweep nightly. Every step catches its own
// errors — a TMDB outage degrades to "no new enrichment", never a failed cron.

import type { Env } from "../env";
import { getFingerprints } from "../recs/fingerprint";
import { pruneSnapshots, recommend } from "../recs/engine";

const CRON_LOG = (fields: Record<string, unknown>): void => {
  console.log(JSON.stringify({ level: "info", route: "cron-enrich", ...fields }));
};

/** Titles still missing fingerprints, most recently touched first. The
 *  recency join keeps the batch working on what users actually see. */
async function titlesNeedingEnrichment(env: Env, max: number): Promise<{ id: string; name: string; year: number; kind: string; imdb_id: string | null; tmdb_id: number | null; tmdb_type: string | null; fingerprint: string | null }[]> {
  const rows = await env.DB.prepare(
    `SELECT t.id, t.name, t.year, t.kind, t.imdb_id, t.tmdb_id, t.tmdb_type, t.fingerprint
       FROM titles t
      WHERE t.fingerprint IS NULL OR t.fingerprint = ''
      ORDER BY COALESCE(
        (SELECT MAX(h.updated_at) FROM watch_history h WHERE h.title_id = t.id),
        (SELECT MAX(r.rated_at) FROM title_ratings r WHERE r.title_id = t.id),
        t.created_at
      ) DESC
      LIMIT ?`,
  )
    .bind(max)
    .all<{ id: string; name: string; year: number; kind: string; imdb_id: string | null; tmdb_id: number | null; tmdb_type: string | null; fingerprint: string | null }>()
    .catch(() => ({ results: [] as never[] }));
  return (rows.results ?? []) as never[];
}

/** Builds + persists fingerprints/tmdb ids for up to `max` titles.
 *  Bounded concurrency (8); every failure is non-fatal. */
export async function enrichTitlesBatch(env: Env, max = 20, execCtx?: ExecutionContext): Promise<{ attempted: number; enriched: number; missing: number; tmdbDisabled: boolean }> {
  const { tmdbEnabled, resolveTmdbId, tmdbDetails } = await import("../lib/tmdb");
  const { fingerprintFromNormalized, serializeFingerprint } = await import("../recs/fingerprint");
  const titles = await titlesNeedingEnrichment(env, max);
  if (!titles.length) return { attempted: 0, enriched: 0, missing: 0, tmdbDisabled: !tmdbEnabled(env) };
  if (!tmdbEnabled(env)) {
    // No TMDB token: fall back to OMDb fingerprints for the batch so a
    // token-less deployment still gets (poorer but working) recs.
    const { fps, missing } = await getFingerprints(env, titles, { concurrency: 8, execCtx, allowRemote: true });
    let enriched = 0;
    for (let i = 0; i < titles.length; i++) {
      const fp = fps[i];
      if (!fp) continue;
      await env.DB.prepare("UPDATE titles SET fingerprint = ?, metadata_updated_at = ? WHERE id = ?")
        .bind(serializeFingerprint(fp), Date.now(), titles[i].id)
        .run()
        .catch(() => {});
      enriched++;
    }
    return { attempted: titles.length, enriched, missing: missing.length, tmdbDisabled: true };
  }

  let enriched = 0;
  let missing = 0;
  const CONCURRENCY = 8;
  let cursor = 0;
  async function worker(): Promise<void> {
    while (cursor < titles.length) {
      const title = titles[cursor++];
      try {
        const resolved = await resolveTmdbId(env, {
          tmdb_id: title.tmdb_id,
          tmdb_type: title.tmdb_type,
          imdb_id: title.imdb_id,
          name: title.name,
          year: title.year,
          kind: title.kind,
        }, execCtx);
        if (!resolved) {
          missing++;
          continue;
        }
        const meta = await tmdbDetails(env, resolved.id, resolved.kind, execCtx);
        if (!meta) {
          missing++;
          continue;
        }
        const fp = fingerprintFromNormalized(meta);
        const poster = meta.posterPath ? `https://image.tmdb.org/t/p/w342${meta.posterPath}` : "";
        // Also fill titles.poster_url: the API/library surfaces read that
        // column, so metadata-only posters left those screens without art.
        await env.DB.prepare(
          `UPDATE titles SET fingerprint = ?, tmdb_id = ?, tmdb_type = ?, keywords = ?, metadata = ?, metadata_updated_at = ?,
             poster_url = CASE WHEN (poster_url IS NULL OR poster_url = '') AND ? <> '' THEN ? ELSE poster_url END
           WHERE id = ?`,
        )
          .bind(
            serializeFingerprint(fp),
            meta.tmdbId,
            meta.tmdbType,
            JSON.stringify(meta.keywords),
            JSON.stringify({ poster, backdrop: meta.backdropPath ? `https://image.tmdb.org/t/p/w780${meta.backdropPath}` : "", rating: meta.rating, votes: meta.votes, lang: meta.lang, countries: meta.countries, genres: meta.genres }),
            Date.now(),
            poster,
            poster,
            title.id,
          )
          .run()
          .catch(() => {});
        enriched++;
      } catch {
        missing++;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, titles.length) }, worker));
  return { attempted: titles.length, enriched, missing, tmdbDisabled: false };
}

/** Profiles active in the last 30 days (bounded) → fresh home snapshots. */
export async function refreshRecSnapshots(env: Env, maxProfiles = 25, execCtx?: ExecutionContext): Promise<{ refreshed: number; failed: number }> {
  const rows = await env.DB.prepare(
    `SELECT p.id AS profile_id, p.kind FROM profiles p
      WHERE p.id IN (
        SELECT profile_id FROM watch_history WHERE updated_at > ?
        UNION SELECT profile_id FROM title_ratings WHERE rated_at > ?
        UNION SELECT profile_id FROM onboarding_state WHERE completed = 1
      )
      LIMIT ?`,
  )
    .bind(Date.now() - 30 * 86400_000, Date.now() - 30 * 86400_000, maxProfiles)
    .all<{ profile_id: string; kind: string }>()
    .catch(() => ({ results: [] as never[] }));
  let refreshed = 0;
  let failed = 0;
  for (const row of rows.results ?? []) {
    try {
      const profile = { id: row.profile_id, kind: (row.kind ?? "adult") as "adult" | "kids" | "moral" };
      const rec = await recommend(env, { profileId: row.profile_id, profile, shelf: "home", limit: 18, allowTmdb: false }, execCtx);
      if (rec.personalized) refreshed++;
      else failed++;
    } catch {
      failed++;
    }
  }
  return { refreshed, failed };
}

/** Nightly prune + enrichment entry (wired into the 02:30 cron). */
export async function nightlyEnrichment(env: Env, execCtx?: ExecutionContext): Promise<void> {
  const batch = await enrichTitlesBatch(env, 25, execCtx).catch((err) => {
    CRON_LOG({ step: "enrich", error: String(err).slice(0, 200) });
    return { attempted: 0, enriched: 0, missing: 0, tmdbDisabled: false };
  });
  const pruned = await pruneSnapshots(env).catch(() => 0);
  const snaps = await refreshRecSnapshots(env, 25, execCtx).catch(() => ({ refreshed: 0, failed: 0 }));
  CRON_LOG({ step: "nightly", ...batch, pruned, refreshed: snaps.refreshed, snapFailed: snaps.failed });
}

/** Hourly top-up — small batch so fresh titles get fingerprints fast. */
export async function hourlyEnrichment(env: Env, execCtx?: ExecutionContext): Promise<void> {
  const batch = await enrichTitlesBatch(env, 6, execCtx).catch((err) => {
    CRON_LOG({ step: "enrich", error: String(err).slice(0, 200) });
    return { attempted: 0, enriched: 0, missing: 0, tmdbDisabled: false };
  });
  if (batch.attempted) CRON_LOG({ step: "hourly", ...batch });
}
