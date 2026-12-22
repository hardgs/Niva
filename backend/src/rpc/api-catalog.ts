// The v10 catalog RPCs: the IMDb-driven library surface.
//
//   BrowseCatalog  — home rows (vitrin / new / recommended / best movies /
//                    best series / best animation) straight from the verified
//                    seed. Zero upstream calls at request time.
//   GetCatalogTitle — full details for one IMDb title: plot, genres, rating,
//                    poster, and (series) every season + episode via TVMaze.
//                    Also reports whether the title is already in the local
//                    library (a downloaded release may exist!).
//   SetWanted / ListWanted — the catalog watchlist ("my list"), keyed by
//                    IMDb id via the title_wanted table. A title is listable
//                    before it has any torrent/source — that is the point.
//
// Extend, don't replace: these are registered on the same Connect-JSON
// dispatcher as the original RPC sets.

import { ConnectError } from "../http";
import { bool as getBool, num as getNum, str as getStr, unary, type RpcContext } from "./connect";
import { buildCatalogRows, getCatalogDetails, seedByImdb, type CatalogDetails, type CatalogItem } from "../lib/catalog";
import { resolveTrailerId } from "../lib/trailer";
import { recommend } from "../recs/engine";
import { gateTitle, type GateProfile } from "../lib/gate";

// ------------------------------------------------------------------ home rows

unary("BrowseCatalog", async (c) => {
  const profileId = getStr(c.body, "profileId", "profile_id");
  const rows = buildCatalogRows(c.env, profileId);

  // v49 — REAL personalization: the "recommended" slot is replaced by the
  // engine's snapshot-backed shelf when this profile has taste data. The
  // snapshot lookup is one D1 read; when it misses, the row keeps its honest
  // "Popular picks" label (never fake personalization). Recompute only fires
  // here when the profile can benefit (onboarding done or taste exists) and
  // stays on the request path ONLY through the snapshot — heavy compute sits
  // in the nightly job / onboarding flow.
  if (profileId) {
    try {
      const profileRow = await c.env.DB.prepare("SELECT kind FROM profiles WHERE id = ? AND user_id = ?")
        .bind(profileId, c.user.id)
        .first<{ kind: string }>();
      const gateProfile: GateProfile = { id: profileId, kind: (profileRow?.kind ?? "adult") as GateProfile["kind"] };
      const rec = await recommend(c.env, { profileId, profile: gateProfile, shelf: "home", limit: 18, allowTmdb: false, snapshotOnly: true }, c.execCtx);
      if (rec.personalized && rec.items.length > 0) {
        const slot = rows.find((r) => r.id === "recommended");
        if (slot) {
          slot.title = "Recommended for you";
          slot.items = rec.items.map((it) => ({
            imdbId: it.imdbId ?? "",
            title: it.name,
            year: it.year,
            kind: (it.kind === "series" ? "series" : "movie") as CatalogItem["kind"],
            poster: it.poster || seedByImdb(it.imdbId ?? "")?.poster || "",
            posterFull: it.poster || seedByImdb(it.imdbId ?? "")?.posterFull || "",
            stars: it.reason,
            rank: Math.round(it.score * 1000),
            rows: [],
          }));
        }
      }
    } catch {
      /* personalization is additive — the static rows always survive */
    }
  }

  return {
    rows: rows.map((r) => ({
      id: r.id,
      title: r.title,
      items: r.items.map((t) => ({
        imdbId: t.imdbId,
        title: t.title,
        year: t.year,
        kind: t.kind,
        poster: t.poster,
        posterFull: t.posterFull,
        stars: t.stars,
        rank: t.rank,
      })),
    })),
  };
});

// ------------------------------------------------------------------ details

unary("GetCatalogTitle", async (c) => {
  // v47 fix: `id` was documented as "local title id — bypasses IMDb entirely
  // when set" but the old code fed it straight into the IMDb/TVMaze path, so
  // a local uuid was looked up on IMDb and the details 404'd. A local id now
  // resolves the row's imdb_id (or builds details from the row itself when
  // the row has none).
  const localId = getStr(c.body, "id");
  const imdbId = getStr(c.body, "imdbId", "imdb_id");
  if (!imdbId && !localId) throw new ConnectError("invalid_argument", "missing required field (imdbId)");
  let details: CatalogDetails;
  let lookupImdb = imdbId;
  if (localId && !imdbId) {
    const row = await c.env.DB.prepare("SELECT id, name, year, kind, imdb_id FROM titles WHERE id = ? LIMIT 1")
      .bind(localId)
      .first<Record<string, unknown>>();
    if (!row) throw new ConnectError("not_found", "title not found");
    lookupImdb = String(row.imdb_id ?? "");
    details = /^tt\d+$/.test(lookupImdb)
      ? await getCatalogDetails(c.env, lookupImdb, c.execCtx)
      : {
          imdbId: "", title: String(row.name), year: Number(row.year ?? 0),
          kind: String(row.kind ?? "movie"), poster: "", posterFull: "", stars: "",
          rank: 0, plot: "", genres: [], runtimeMinutes: 0, mpaa: "", imdbRating: 0,
          director: "", cast: [], totalSeasons: 0, seasons: [], trailerId: "",
        } as unknown as CatalogDetails;
  } else {
    details = await getCatalogDetails(c.env, lookupImdb, c.execCtx);
  }
  // v15: the trailer needs the resolved title/year/kind, so it resolves after
  // the (24 h D1-cached) details — and carries its own 7-day KV cache, so a
  // dead YouTube upstream never slows or fails the details and re-resolves
  // at most once a week per title. Never throws; "" hides the button.
  const trailerId = lookupImdb
    ? await resolveTrailerId(
        c.env,
        { imdbId: lookupImdb, title: details.title, year: details.year, kind: details.kind },
        c.execCtx,
      ).catch(() => "")
    : "";

  // Local library state: a downloaded release may already exist for this
  // title (matched by imdb_id, falling back to name+year for pre-catalog
  // rows). The client uses this to swap "Get" for "Play". A local-id request
  // anchors the lookup to that exact row so co-named titles cannot leak in.
  const localByImdb = localId && !imdbId
    ? await c.env.DB.prepare(
        "SELECT id, name, year, kind, releases FROM titles WHERE id = ? LIMIT 1",
      )
        .bind(localId)
        .all<Record<string, unknown>>()
    : await c.env.DB.prepare(
        "SELECT id, name, year, kind, releases FROM titles WHERE imdb_id = ? LIMIT 5",
      )
        .bind(lookupImdb)
        .all<Record<string, unknown>>();
  let local: Record<string, unknown> | null = null;
  for (const row of localByImdb.results ?? []) {
    let releases: unknown[] = [];
    try {
      const parsed = JSON.parse(String(row.releases ?? "[]"));
      if (Array.isArray(parsed)) releases = parsed;
    } catch {
      /* keep empty */
    }
    const ready = releases.filter((r) => (r as Record<string, unknown>).file);
    if (ready.length || !local) {
      local = {
        titleId: String(row.id),
        name: String(row.name),
        year: Number(row.year ?? 0),
        kind: String(row.kind ?? "movie"),
        readyFile: ready.length ? String((ready[0] as Record<string, unknown>).file) : "",
        releaseCount: releases.length,
      };
    }
    if (ready.length) break;
  }

  return { ...details, local, trailerId: trailerId || "" };
});

// ------------------------------------------------------------------ my list (catalog watchlist)

unary("SetWanted", async (c) => {
  const imdbId = getStr(c.body, "imdbId", "imdb_id") || getStr(c.body, "id");
  if (!imdbId) throw new ConnectError("invalid_argument", "missing required field (imdbId)");
  if (!/^tt\d+$/.test(imdbId)) throw new ConnectError("invalid_argument", "imdbId must look like tt0903747");
  const on = getBool(c.body, "on");
  const title = getStr(c.body, "title").slice(0, 200);
  const year = Math.trunc(getNum(c.body, "year", 0));
  if (on) {
    if (!title) throw new ConnectError("invalid_argument", "title is required when adding to the list");
    await c.env.DB.prepare(
      `INSERT INTO title_wanted (user_id, imdb_id, title, year, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id, title) DO UPDATE SET imdb_id = excluded.imdb_id, year = excluded.year`,
    )
      .bind(c.user.id, imdbId, title, year, Date.now())
      .run();
  } else {
    await c.env.DB.prepare("DELETE FROM title_wanted WHERE user_id = ? AND (imdb_id = ? OR title = ?)")
      .bind(c.user.id, imdbId, title)
      .run();
  }
  return { on };
});

unary("ListWanted", async (c) => {
  const rows = await c.env.DB.prepare(
    "SELECT imdb_id, title, year, created_at FROM title_wanted WHERE user_id = ? ORDER BY created_at DESC LIMIT 200",
  )
    .bind(c.user.id)
    .all<Record<string, unknown>>();
  return {
    items: (rows.results ?? []).map((r) => {
      // v15: enrich from the verified seed so "My list" tiles carry artwork.
      const seed = seedByImdb(String(r.imdb_id ?? ""));
      return {
        imdbId: String(r.imdb_id ?? ""),
        title: String(r.title),
        year: Number(r.year ?? 0),
        addedAt: Number(r.created_at),
        poster: seed?.poster ?? "",
        kind: seed?.kind ?? "movie",
      };
    }),
  };
});
