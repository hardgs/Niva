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
import { buildCatalogRows, getCatalogDetails, type CatalogDetails } from "../lib/catalog";

// ------------------------------------------------------------------ home rows

unary("BrowseCatalog", async (c) => {
  const profileId = getStr(c.body, "profileId", "profile_id");
  const rows = buildCatalogRows(c.env, profileId);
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
  const imdbId = getStr(c.body, "imdbId", "imdb_id") || getStr(c.body, "id");
  if (!imdbId) throw new ConnectError("invalid_argument", "missing required field (imdbId)");
  const details = await getCatalogDetails(c.env, imdbId, c.execCtx);

  // Local library state: a downloaded release may already exist for this
  // title (matched by imdb_id, falling back to name+year for pre-catalog
  // rows). The client uses this to swap "Get" for "Play".
  const localByImdb = await c.env.DB.prepare(
    "SELECT id, name, year, kind, releases FROM titles WHERE imdb_id = ? LIMIT 5",
  )
    .bind(imdbId)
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

  return { ...details, local };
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
    items: (rows.results ?? []).map((r) => ({
      imdbId: String(r.imdb_id ?? ""),
      title: String(r.title),
      year: Number(r.year ?? 0),
      addedAt: Number(r.created_at),
    })),
  };
});
