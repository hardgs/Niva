// The UPDATE 1–13 RPCs, registered on the same Connect-JSON dispatcher as the
// original 17 (rpc/api.ts). Extend, don't replace: existing methods are
// untouched; new messages live in proto/niva/v1/niva.proto alongside them.

import { ConnectError } from "../http";
import { uuid, randomTokenBase32 } from "../util";
import { bool as getBool, num as getNum, str as getStr, unary, type RpcContext } from "./connect";
import { hashPin, verifyPin } from "../lib/gate";
import { isContinueWatching, isWatchedItem, nextUnwatchedEpisode } from "../lib/watch";
import { kvGet, kvPut } from "../lib/kv";
import { enforceRateLimit } from "../lib/ratelimit";
import { applyWatchProgress, ownProfile, toWatchEventJSON, toWatchRowJSON } from "../api/watch";
import { parseCsv, traktSyncProfile } from "../api/import";
import { imdbSuggest } from "../lib/meta";
import { searchLocalTitles } from "../search/local";
import { similarTitles } from "../recs/fingerprint";
import { decideForProfile } from "../api/recs";
import { bumpTasteVersion } from "../recs/taste"; // v49 — taste cache invalidation

// ------------------------------------------------------------------ helpers

function requireStr(body: Record<string, unknown>, ...keys: string[]): string {
  for (const k of keys) {
    const v = body[k];
    if (typeof v === "string" && v.length > 0) return v;
  }
  throw new ConnectError("invalid_argument", `missing required field (${keys.join(" | ")})`);
}

async function playlistOwned(c: RpcContext, playlistId: string): Promise<Record<string, unknown>> {
  const row = await c.env.DB.prepare("SELECT * FROM playlists WHERE id = ? AND user_id = ?").bind(playlistId, c.user.id).first<Record<string, unknown>>();
  if (!row) throw new ConnectError("not_found", "playlist not found");
  return row;
}

async function playlistItems(env: import("../env").Env, playlistId: string): Promise<Record<string, unknown>[]> {
  const rows = await env.DB.prepare(
    `SELECT pi.position, pi.title_id, pi.season, pi.episode, t.name, t.year, t.kind
       FROM playlist_items pi LEFT JOIN titles t ON t.id = pi.title_id
      WHERE pi.playlist_id = ? ORDER BY pi.position ASC LIMIT 200`,
  )
    .bind(playlistId)
    .all();
  return (rows.results ?? []) as Record<string, unknown>[];
}

async function earnBadge(env: import("../env").Env, profileId: string, badgeId: string): Promise<void> {
  if (!profileId) return;
  await env.DB.prepare(
    "INSERT INTO profile_badges (profile_id, badge_id, earned_at) VALUES (?, ?, ?) ON CONFLICT(profile_id, badge_id) DO NOTHING",
  )
    .bind(profileId, badgeId, Date.now())
    .run();
}

// ------------------------------------------------------------------ watch sync (UPDATE 3a)

unary("UpdateWatchPosition", async (c) => {
  // Native clients may flush a batch of queued offline events at once.
  // v47 fix: a single malformed element used to throw and fail the WHOLE
  // batch — the client only acks on success, so one bad event (e.g. a stale
  // negative position) blocked the offline queue forever. Each element now
  // applies independently; failures land in that element's `error` field and
  // the valid ones still persist.
  const batch = Array.isArray(c.body.batch)
    ? (c.body.batch as Record<string, unknown>[]).slice(0, 100)
    : [c.body];
  const results: unknown[] = [];
  for (const evt of batch) {
    try {
      const result = await applyWatchProgress(c.env, c.user, {
        profileId: getStr(evt, "profileId", "profile_id") ?? "",
        titleId: getStr(evt, "titleId", "title_id"),
        season: getNum(evt, "season", 0) || null,
        episode: getNum(evt, "episode", 0) || null,
        positionSeconds: getNum(evt, "positionSeconds", 0),
        durationSeconds: getNum(evt, "durationSeconds", 0),
        eventAt: getNum(evt, "eventAt", 0) || getNum(evt, "event_at", 0),
        eventId: getStr(evt, "eventId", "event_id"),
        deviceId: getStr(evt, "deviceId", "device_id"),
        sinceEventAt: getNum(evt, "sinceEventAt", 0),
      });
      // v12 fix: return the canonical proto shape (camelCase WatchRow /
      // WatchEvent) instead of raw snake_case D1 rows.
      results.push({
        row: toWatchRowJSON(result.row as Record<string, unknown> | null),
        missedEvents: (result.missedEvents as Record<string, unknown>[]).map(toWatchEventJSON),
        deduplicated: result.deduplicated,
      });
      // v49: watch behavior feeds the taste vector — bump the version so
      // cached vectors/snapshots rotate (cheap, fire-and-forget).
      const touchedProfile = getStr(evt, "profileId", "profile_id") ?? "";
      if (touchedProfile) c.execCtx.waitUntil(bumpTasteVersion(c.env, touchedProfile));
    } catch (err) {
      const code = err instanceof ConnectError ? err.code : "internal";
      const message = err instanceof Error ? err.message : String(err);
      results.push({ row: null, missedEvents: [], deduplicated: false, error: code, errorMessage: message });
    }
  }
  return batch.length === 1 ? results[0] : { batch: results };
});

// ------------------------------------------------------------------ watchlist (UPDATE 2c)

unary("SetWatchlist", async (c) => {
  const titleId = requireStr(c.body, "titleId", "title_id");
  const on = getBool(c.body, "on");
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  if (on) {
    await c.env.DB.prepare(
      "INSERT INTO watchlist (user_id, profile_id, title_id, added_at) VALUES (?, ?, ?, ?) ON CONFLICT(profile_id, title_id) DO NOTHING",
    )
      .bind(c.user.id, profileId, titleId, Date.now())
      .run();
  } else {
    await c.env.DB.prepare("DELETE FROM watchlist WHERE user_id = ? AND profile_id = ? AND title_id = ?")
      .bind(c.user.id, profileId, titleId)
      .run();
  }
  // v49: watchlist is a taste signal — invalidate.
  c.execCtx.waitUntil(bumpTasteVersion(c.env, profileId, true));
  return { on };
});

unary("ListWatchlist", async (c) => {
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  const rows = await c.env.DB.prepare(
    `SELECT w.title_id, w.added_at, t.name, t.year, t.kind, t.leaving_soon_at
       FROM watchlist w LEFT JOIN titles t ON t.id = w.title_id
      WHERE w.user_id = ? AND w.profile_id = ? ORDER BY w.added_at DESC LIMIT 200`,
  )
    .bind(c.user.id, profileId)
    .all();
  return {
    items: (rows.results ?? []).map((r) => ({
      titleId: String(r.title_id),
      addedAt: Number(r.added_at),
      name: String(r.name ?? ""),
      year: Number(r.year ?? 0),
      kind: String(r.kind ?? "movie"),
      leavingSoonAt: r.leaving_soon_at ? Number(r.leaving_soon_at) : null,
    })),
  };
});

// ------------------------------------------------------------------ profiles (UPDATE 3f)

unary("SwitchProfile", async (c) => {
  const id = requireStr(c.body, "id");
  const pin = getStr(c.body, "pin");
  const row = await c.env.DB.prepare("SELECT * FROM profiles WHERE id = ? AND user_id = ?").bind(id, c.user.id).first<Record<string, unknown>>();
  if (!row) throw new ConnectError("not_found", "profile not found");
  // PIN is checked SERVER-SIDE — never trust a client flag. v47: failed PIN
  // attempts are throttled (4-digit PINs are brute-forceable); successful
  // switches stay unlimited so a household can hop profiles freely.
  if (row.pin_hash) {
    if (!pin) throw new ConnectError("unauthenticated", "PIN required for this profile");
    if (!(await verifyPin(pin, String(row.pin_hash)))) {
      await enforceRateLimit(c.env, "SwitchProfile", `${c.user.id}:${id}`);
      throw new ConnectError("unauthenticated", "wrong PIN");
    }
  }
  return {
    id: String(row.id),
    name: String(row.name),
    kind: String(row.kind ?? "adult"),
    timezone: String(row.timezone ?? "UTC"),
    switchedAt: Date.now(),
  };
});

unary("SetProfilePin", async (c) => {
  const id = requireStr(c.body, "id");
  const pin = getStr(c.body, "pin");
  const row = await c.env.DB.prepare("SELECT id, pin_hash FROM profiles WHERE id = ? AND user_id = ?").bind(id, c.user.id).first<{ pin_hash: string | null }>();
  if (!row) throw new ConnectError("not_found", "profile not found");
  // Changing or clearing a PIN requires the current one (when set).
  if (row.pin_hash) {
    const current = getStr(c.body, "currentPin", "current_pin");
    if (!current || !(await verifyPin(current, row.pin_hash))) {
      throw new ConnectError("unauthenticated", "current PIN required");
    }
  }
  if (pin) {
    if (!/^\d{4,8}$/.test(pin)) throw new ConnectError("invalid_argument", "PIN must be 4-8 digits");
    await c.env.DB.prepare("UPDATE profiles SET pin_hash = ? WHERE id = ?").bind(await hashPin(pin), id).run();
  } else {
    await c.env.DB.prepare("UPDATE profiles SET pin_hash = NULL WHERE id = ?").bind(id).run();
  }
  return { ok: true };
});

unary("SetProfileVisibility", async (c) => {
  const id = getStr(c.body, "id");
  const visibility = getStr(c.body, "visibility");
  // v12 fix: a missing/empty visibility used to fall through into the
  // "go private" branch and silently un-publish profiles. Require it.
  if (!visibility) throw new ConnectError("invalid_argument", "visibility required");
  const username = getStr(c.body, "publicUsername", "public_username");
  if (!["private", "public"].includes(visibility)) {
    throw new ConnectError("invalid_argument", "visibility must be private|public");
  }
  if (visibility === "public") {
    const handle = (username || c.user.name || `niva-${c.user.id.slice(0, 6)}`)
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24);
    if (handle.length < 3) throw new ConnectError("invalid_argument", "pick a longer public username");
    await c.env.DB.prepare("UPDATE profiles SET visibility = 'public', public_username = ? WHERE id = ? AND user_id = ?")
      .bind(handle, id, c.user.id)
      .run();
    return { visibility: "public", publicUsername: handle };
  }
  await c.env.DB.prepare("UPDATE profiles SET visibility = 'private', public_username = NULL WHERE id = ? AND user_id = ?")
    .bind(id, c.user.id)
    .run();
  return { visibility: "private", publicUsername: "" };
});

// ------------------------------------------------------------------ playlists (UPDATE 2b)

unary("CreatePlaylist", async (c) => {
  const name = requireStr(c.body, "name").slice(0, 80);
  const description = getStr(c.body, "description").slice(0, 500);
  const visibility = getStr(c.body, "visibility") || "private";
  if (!["private", "shared", "public"].includes(visibility)) throw new ConnectError("invalid_argument", "bad visibility");
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  const id = uuid();
  // 128-bit base32 share token — matches the /p/{token} route charset.
  const shareToken = visibility === "private" ? null : randomTokenBase32(16);
  await c.env.DB.prepare(
    "INSERT INTO playlists (id, user_id, profile_id, name, description, visibility, share_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(id, c.user.id, profileId, name, description, visibility, shareToken, Date.now(), Date.now())
    .run();
  await earnBadge(c.env, profileId, "first_playlist");
  return { id, name, visibility, shareToken };
});

unary("UpdatePlaylist", async (c) => {
  const id = requireStr(c.body, "id");
  const row = await playlistOwned(c, id);
  const name = getStr(c.body, "name") || String(row.name);
  const description = getStr(c.body, "description") || String(row.description ?? "");
  const visibility = getStr(c.body, "visibility") || String(row.visibility);
  if (!["private", "shared", "public"].includes(visibility)) throw new ConnectError("invalid_argument", "bad visibility");
  let shareToken = (row.share_token as string | null) ?? null;
  if (visibility !== "private" && !shareToken) shareToken = randomTokenBase32(16);
  if (visibility === "private") shareToken = null;
  await c.env.DB.prepare("UPDATE playlists SET name = ?, description = ?, visibility = ?, share_token = ?, updated_at = ? WHERE id = ?")
    .bind(name.slice(0, 80), description.slice(0, 500), visibility, shareToken, Date.now(), id)
    .run();
  if (visibility !== "private") {
    const shared = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM playlists WHERE user_id = ? AND visibility != 'private'").bind(c.user.id).first<{ n: number }>();
    if ((shared?.n ?? 0) >= 10) await earnBadge(c.env, String(row.profile_id), "curator");
  }
  return { id, name, visibility, shareToken };
});

unary("DeletePlaylist", async (c) => {
  const id = requireStr(c.body, "id");
  await playlistOwned(c, id);
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM playlists WHERE id = ?").bind(id),
    c.env.DB.prepare("DELETE FROM playlist_items WHERE playlist_id = ?").bind(id),
  ]);
  return {};
});

unary("ListPlaylists", async (c) => {
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  const rows = await c.env.DB.prepare(
    "SELECT * FROM playlists WHERE user_id = ? AND profile_id = ? ORDER BY updated_at DESC LIMIT 50",
  )
    .bind(c.user.id, profileId)
    .all();

  const playlists = await Promise.all(
    (rows.results ?? []).map(async (p) => ({
      id: String(p.id),
      name: String(p.name),
      description: String(p.description ?? ""),
      visibility: String(p.visibility),
      shareToken: p.share_token ? String(p.share_token) : "",
      updatedAt: Number(p.updated_at),
      smart: false,
      items: await playlistItems(c.env, String(p.id)),
    })),
  );

  // Smart playlists (UPDATE 2f) — virtual, read-only, "auto" badge.
  const smart = await smartPlaylists(c, profileId);
  return { playlists: [...playlists, ...smart] };
});

async function smartPlaylists(c: RpcContext, profileId: string): Promise<{ id: string; name: string; smart: true; items: Record<string, unknown>[] }[]> {
  const history = await c.env.DB.prepare(
    `SELECT h.*, t.name, t.year, t.kind, t.runtime_minutes, t.leaving_soon_at
       FROM watch_history h LEFT JOIN titles t ON t.id = h.title_id
      WHERE h.profile_id = ? ORDER BY h.updated_at DESC LIMIT 500`,
  )
    .bind(profileId)
    .all();
  const rows = (history.results ?? []) as unknown as Record<string, unknown>[];
  const item = (r: Record<string, unknown>) => ({
    titleId: String(r.title_id),
    name: String(r.name ?? ""),
    year: Number(r.year ?? 0),
    kind: String(r.kind ?? "movie"),
  });

  const ninetyDaysAgo = Date.now() - 90 * 86400_000;
  const unfinished = rows.filter((r) => isContinueWatching(Number(r.progress_fraction ?? 0)) && Number(r.updated_at) > ninetyDaysAgo).map(item);
  const shortWatches = rows.filter((r) => Number(r.runtime_minutes ?? 0) > 0 && Number(r.runtime_minutes) <= 45).map(item);
  const rewatchable = rows
    .filter((r) => Number(r.watch_count ?? 0) >= 2)
    .sort((a, b) => Number(b.watch_count) - Number(a.watch_count))
    .map(item);
  const leavingSoon = rows
    .filter((r) => r.leaving_soon_at && Number(r.leaving_soon_at) > Date.now() && Number(r.leaving_soon_at) < Date.now() + 30 * 86400_000)
    .map(item);

  return [
    { id: "smart:unfinished", name: "Unfinished", smart: true as const, items: unfinished },
    { id: "smart:short", name: "Short watches", smart: true as const, items: shortWatches },
    { id: "smart:rewatchable", name: "Rewatchable", smart: true as const, items: rewatchable },
    { id: "smart:leaving_soon", name: "Leaving soon", smart: true as const, items: leavingSoon },
  ];
}

unary("AddToPlaylist", async (c) => {
  const playlistId = requireStr(c.body, "playlistId", "playlist_id");
  const titleId = requireStr(c.body, "titleId", "title_id");
  await playlistOwned(c, playlistId);
  const smart = playlistId.startsWith("smart:");
  if (smart) throw new ConnectError("failed_precondition", "smart playlists are read-only");
  // Float position for cheap reorder: max + 1.
  const max = await c.env.DB.prepare("SELECT MAX(position) AS p FROM playlist_items WHERE playlist_id = ?").bind(playlistId).first<{ p: number | null }>();
  const position = Math.round(((max?.p ?? 0) + 1) * 1000) / 1000;
  await c.env.DB.prepare(
    "INSERT INTO playlist_items (playlist_id, position, title_id, season, episode, added_at) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(playlistId, position, titleId, getNum(c.body, "season", 0) || null, getNum(c.body, "episode", 0) || null, Date.now())
    .run();
  await c.env.DB.prepare("UPDATE playlists SET updated_at = ? WHERE id = ?").bind(Date.now(), playlistId).run();
  return { position };
});

unary("RemoveFromPlaylist", async (c) => {
  const playlistId = requireStr(c.body, "playlistId", "playlist_id");
  const titleId = requireStr(c.body, "titleId", "title_id");
  await playlistOwned(c, playlistId);
  await c.env.DB.prepare("DELETE FROM playlist_items WHERE playlist_id = ? AND title_id = ?").bind(playlistId, titleId).run();
  await c.env.DB.prepare("UPDATE playlists SET updated_at = ? WHERE id = ?").bind(Date.now(), playlistId).run();
  return {};
});

unary("ReorderPlaylistItem", async (c) => {
  const playlistId = requireStr(c.body, "playlistId", "playlist_id");
  const titleId = requireStr(c.body, "titleId", "title_id");
  const direction = getStr(c.body, "direction") === "down" ? "down" : "up";
  await playlistOwned(c, playlistId);
  const items = await c.env.DB.prepare("SELECT position, title_id FROM playlist_items WHERE playlist_id = ? ORDER BY position ASC").bind(playlistId).all();
  const ordered = (items.results ?? []) as { position: number; title_id: string }[];
  const idx = ordered.findIndex((i) => i.title_id === titleId);
  if (idx === -1) throw new ConnectError("not_found", "item not in playlist");
  const swapWith = direction === "up" ? idx - 1 : idx + 1;
  if (swapWith < 0 || swapWith >= ordered.length) return {};
  const a = ordered[idx];
  const b = ordered[swapWith];
  // v12 fix: (playlist_id, position) is the PRIMARY KEY — two plain UPDATEs
  // collide on the first statement. Park item A on an unused negative
  // position first, then move B, then settle A.
  const parkPos = Math.min(...ordered.map((o) => o.position)) - 1;
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE playlist_items SET position = ? WHERE playlist_id = ? AND title_id = ?").bind(parkPos, playlistId, a.title_id),
    c.env.DB.prepare("UPDATE playlist_items SET position = ? WHERE playlist_id = ? AND title_id = ?").bind(b.position, playlistId, b.title_id),
    c.env.DB.prepare("UPDATE playlist_items SET position = ? WHERE playlist_id = ? AND title_id = ?").bind(a.position, playlistId, a.title_id),
  ]);
  return {};
});

unary("GetSharedPlaylist", async (c) => {
  const shareToken = requireStr(c.body, "shareToken", "share_token");
  const row = await c.env.DB.prepare("SELECT * FROM playlists WHERE share_token = ?").bind(shareToken).first<Record<string, unknown>>();
  if (!row || String(row.visibility) === "private") throw new ConnectError("not_found", "playlist not found");
  return {
    name: String(row.name),
    description: String(row.description ?? ""),
    items: await playlistItems(c.env, String(row.id)),
  };
});

// ------------------------------------------------------------------ ratings + recs (UPDATE 2d / 5b)

unary("SetTitleRating", async (c) => {
  const titleId = requireStr(c.body, "titleId", "title_id");
  const rating = Math.trunc(getNum(c.body, "rating", 0));
  if (rating < 1 || rating > 5) throw new ConnectError("invalid_argument", "rating must be 1-5");
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  const source = getStr(c.body, "source") || "manual";
  if (!["manual", "onboarding", "import"].includes(source)) throw new ConnectError("invalid_argument", "bad source");
  await c.env.DB.prepare(
    `INSERT INTO title_ratings (user_id, profile_id, title_id, rating, rated_at, source) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(profile_id, title_id) DO UPDATE SET rating = excluded.rating, rated_at = excluded.rated_at`,
  )
    .bind(c.user.id, profileId, titleId, rating, Date.now(), source)
    .run();
  await earnBadge(c.env, profileId, "first_rating");
  // v49: ratings are the strongest taste signal — invalidate immediately.
  c.execCtx.waitUntil(bumpTasteVersion(c.env, profileId, true));
  const count = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM title_ratings WHERE profile_id = ?").bind(profileId).first<{ n: number }>();
  if ((count?.n ?? 0) >= 50) await earnBadge(c.env, profileId, "critic");
  return { rating };
});

unary("RecommendMore", async (c) => {
  const titleId = requireStr(c.body, "titleId", "title_id");
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  const seed = await c.env.DB.prepare("SELECT id, name, year, imdb_id, fingerprint FROM titles WHERE id = ?").bind(titleId).first();
  if (!seed) throw new ConnectError("not_found", "title not found");
  const suppressed = await c.env.DB.prepare("SELECT title_id FROM profile_suppressions WHERE profile_id = ?").bind(profileId).all();
  const exclude = new Set<string>([titleId, ...((suppressed.results ?? []) as { title_id: string }[]).map((r) => String(r.title_id))]);
  const candidates = await c.env.DB.prepare("SELECT id, name, year, imdb_id, fingerprint FROM titles WHERE id != ? LIMIT 300").bind(titleId).all();
  const similar = await similarTitles(
    c.env,
    seed as unknown as { id: string; name: string; year: number; imdb_id: string | null; fingerprint: string | null },
    (candidates.results ?? []) as unknown as { id: string; name: string; year: number; imdb_id: string | null; fingerprint: string | null }[],
    10,
    exclude,
    c.execCtx,
  );
  return { similar };
});

unary("NeverShowAgain", async (c) => {
  const titleId = requireStr(c.body, "titleId", "title_id");
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  await c.env.DB.prepare("INSERT INTO profile_suppressions (profile_id, title_id, created_at) VALUES (?, ?, ?) ON CONFLICT(profile_id, title_id) DO NOTHING")
    .bind(profileId, titleId, Date.now())
    .run();
  // v49: exclusions feed the taste vector — invalidate.
  c.execCtx.waitUntil(bumpTasteVersion(c.env, profileId, true));
  return {};
});

// ------------------------------------------------------------------ onboarding (UPDATE 5c) + suggestions (UPDATE 1d)

unary("SeedProfile", async (c) => {
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  const picks = Array.isArray(c.body.picks) ? (c.body.picks as unknown[]).map(String).slice(0, 20) : [];
  for (const titleId of picks) {
    await c.env.DB.prepare(
      `INSERT INTO title_ratings (user_id, profile_id, title_id, rating, rated_at, source) VALUES (?, ?, ?, 5, ?, 'onboarding')
       ON CONFLICT(profile_id, title_id) DO UPDATE SET rating = 5, source = 'onboarding'`,
    )
      .bind(c.user.id, profileId, titleId, Date.now())
      .run();
  }
  return { seeded: picks.length };
});

unary("SuggestTitles", async (c) => {
  const query = requireStr(c.body, "query");
  const suggestions = await imdbSuggest(c.env, query, c.execCtx);
  const local = await searchLocalTitles(c.env, query);
  return {
    suggestions: suggestions.map((s) => ({
      imdbId: s.imdbId,
      title: s.title,
      year: s.year,
      kind: s.kind,
      aliases: s.aliases,
      image: s.image ?? "",
      rank: s.rank,
      stars: s.stars,
    })),
    local: local.map((l) => ({ titleId: l.id, name: l.name, year: l.year, kind: l.kind, score: l.score, reasons: l.reasons })),
  };
});

// ------------------------------------------------------------------ home rows (UPDATE 2d)

unary("ListHomeRows", async (c) => {
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  const history = await c.env.DB.prepare(
    `SELECT h.*, t.name, t.year, t.kind FROM watch_history h LEFT JOIN titles t ON t.id = h.title_id
      WHERE h.profile_id = ? ORDER BY h.updated_at DESC LIMIT 200`,
  )
    .bind(profileId)
    .all();
  const rows = (history.results ?? []) as unknown as Record<string, unknown>[];
  const card = (r: Record<string, unknown>) => ({
    titleId: String(r.title_id),
    name: String(r.name ?? ""),
    year: Number(r.year ?? 0),
    kind: String(r.kind ?? "movie"),
    season: r.season ?? null,
    episode: r.episode ?? null,
    progressFraction: Number(r.progress_fraction ?? 0),
    positionSeconds: Number(r.position_seconds ?? 0),
    durationSeconds: Number(r.duration_seconds ?? 0),
    updatedAt: Number(r.updated_at ?? 0),
    watchCount: Number(r.watch_count ?? 0),
  });

  const continueWatching = rows
    .filter((r) => isContinueWatching(Number(r.progress_fraction ?? 0), Number(r.manual_mark_watched ?? 0) === 1))
    .slice(0, 20)
    .map(card);

  // Watch Next (series): first unwatched episode after the last watched one.
  const byTitle = new Map<string, Record<string, unknown>[]>();
  for (const r of rows) {
    const key = String(r.title_id);
    byTitle.set(key, [...(byTitle.get(key) ?? []), r]);
  }
  const watchNext: ReturnType<typeof card>[] = [];
  for (const [titleId, episodes] of byTitle) {
    if (episodes.length < 2 && !episodes[0]?.episode) continue; // movies never surface here
    const typed = episodes.map((e) => ({ episode: Number(e.episode ?? 0), progress_fraction: Number(e.progress_fraction ?? 0), manual_mark_watched: Number(e.manual_mark_watched ?? 0) }));
    const next = nextUnwatchedEpisode(typed);
    if (next && next.episode > 0) {
      const base = episodes[0];
      watchNext.push({ ...card(base), episode: next.episode, progressFraction: 0 });
    }
  }

  const thirtyDaysAgo = Date.now() - 30 * 86400_000;
  const recentlyWatched = rows
    .filter((r) => isWatchedItem({ progress_fraction: Number(r.progress_fraction ?? 0), manual_mark_watched: Number(r.manual_mark_watched ?? 0) }) && Number(r.completed_at ?? 0) > thirtyDaysAgo)
    .slice(0, 10)
    .map(card);

  return { continueWatching, watchNext, recentlyWatched };
});

unary("MarkWatched", async (c) => {
  const titleId = requireStr(c.body, "titleId", "title_id");
  const watched = getBool(c.body, "watched");
  const clear = getBool(c.body, "clear");
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  // v47 fix: season/episode were documented ("with season/episode: mark a
  // single episode") but only read in the clear branch — marking watched
  // flipped EVERY row of the title, and marking an episode with no history
  // row yet was a silent no-op. Presence (not value) decides the scope.
  const hasSeason = c.body.season !== undefined && c.body.season !== null;
  const hasEpisode = c.body.episode !== undefined && c.body.episode !== null;
  const season = Math.trunc(getNum(c.body, "season", 0));
  const episode = Math.trunc(getNum(c.body, "episode", 0));
  if (clear) {
    if (hasSeason && hasEpisode) {
      await c.env.DB.prepare("DELETE FROM watch_history WHERE profile_id = ? AND title_id = ? AND season_key = ? AND episode_key = ?")
        .bind(profileId, titleId, season, episode)
        .run();
    } else {
      await c.env.DB.prepare("DELETE FROM watch_history WHERE profile_id = ? AND title_id = ?")
        .bind(profileId, titleId)
        .run();
    }
    return {};
  }
  if (watched) {
    if (hasSeason && hasEpisode) {
      // Insert the row when the episode was never played, then mark it.
      await c.env.DB.prepare(
        `INSERT INTO watch_history (id, user_id, profile_id, title_id, season_key, episode_key, season, episode, manual_mark_watched, progress_fraction, last_watched_at, completed_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?, ?)
         ON CONFLICT(profile_id, title_id, season_key, episode_key) DO UPDATE SET
           manual_mark_watched = 1, progress_fraction = 1,
           completed_at = COALESCE(completed_at, excluded.completed_at), last_watched_at = excluded.last_watched_at, updated_at = excluded.updated_at`,
      )
        .bind(uuid(), c.user.id, profileId, titleId, season, episode, season, episode, Date.now(), Date.now(), Date.now())
        .run();
    } else {
      await c.env.DB.prepare(
        "UPDATE watch_history SET manual_mark_watched = 1, progress_fraction = 1, completed_at = COALESCE(completed_at, ?), last_watched_at = ? WHERE profile_id = ? AND title_id = ?",
      )
        .bind(Date.now(), Date.now(), profileId, titleId)
        .run();
    }
  } else {
    await c.env.DB.prepare("UPDATE watch_history SET manual_mark_watched = 0, completed_at = NULL WHERE profile_id = ? AND title_id = ?")
      .bind(profileId, titleId)
      .run();
  }
  return {};
});

// ------------------------------------------------------------------ imports + export (UPDATE 5f / 7d)

unary("ImportLetterboxd", async (c) => {
  const csv = getStr(c.body, "csv");
  if (!csv) throw new ConnectError("invalid_argument", "csv content required (or POST the file to /api/import/letterboxd)");
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  await enforceRateLimit(c.env, "/api/import/letterboxd", c.user.id);
  const rows = parseCsv(csv);
  if (rows.length < 2) throw new ConnectError("invalid_argument", "CSV needs a header row and at least one entry");
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const iName = header.indexOf("name");
  const iYear = header.indexOf("year");
  const iUri = header.indexOf("letterboxd uri");
  const iRating = header.indexOf("rating");
  if (iName === -1) throw new ConnectError("invalid_argument", "CSV is missing the Name column");

  let imported = 0;
  let wanted = 0;
  for (const row of rows.slice(1, 2000)) {
    const name = (row[iName] ?? "").trim();
    if (!name) continue;
    const year = Number(row[iYear] ?? 0) || 0;
    const uri = iUri >= 0 ? row[iUri] ?? "" : "";
    let imdbId = /tt\d+/.exec(uri)?.[0] ?? "";
    if (!imdbId) imdbId = (await imdbSuggest(c.env, `${name} ${year || ""}`.trim()))[0]?.imdbId ?? "";
    const existing = imdbId
      ? await c.env.DB.prepare("SELECT id FROM titles WHERE imdb_id = ?").bind(imdbId).first<{ id: string }>()
      : await c.env.DB.prepare("SELECT id FROM titles WHERE name = ? AND year = ?").bind(name, year).first<{ id: string }>();
    if (!existing) {
      wanted++;
      await c.env.DB.prepare(
        "INSERT INTO title_wanted (user_id, imdb_id, title, year, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, title) DO UPDATE SET year = excluded.year",
      )
        .bind(c.user.id, imdbId, name, year, Date.now())
        .run();
      continue;
    }
    await applyWatchProgress(c.env, c.user, {
      profileId,
      titleId: existing.id,
      positionSeconds: 1,
      durationSeconds: 1,
      eventAt: Date.now(),
      eventId: `letterboxd-${c.user.id}-${existing.id}`,
    });
    await c.env.DB.prepare("UPDATE watch_history SET completed_at = COALESCE(completed_at, ?), progress_fraction = 1 WHERE profile_id = ? AND title_id = ?")
      .bind(Date.now(), profileId, existing.id)
      .run();
    imported++;
    const ratingRaw = iRating >= 0 ? parseFloat(row[iRating]) : NaN;
    if (Number.isFinite(ratingRaw) && ratingRaw > 0) {
      await c.env.DB.prepare(
        `INSERT INTO title_ratings (user_id, profile_id, title_id, rating, rated_at, source) VALUES (?, ?, ?, ?, ?, 'import')
         ON CONFLICT(profile_id, title_id) DO UPDATE SET rating = excluded.rating`,
      )
        .bind(c.user.id, profileId, existing.id, Math.min(5, Math.max(1, Math.round(ratingRaw))), Date.now())
        .run();
    }
  }
  await earnBadge(c.env, profileId, "importer");
  return { imported, wanted };
});

unary("ImportTrakt", async (c) => {
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  await enforceRateLimit(c.env, "/api/import/trakt", c.user.id);
  const result = await traktSyncProfile(c.env, c.user, profileId);
  await earnBadge(c.env, profileId, "importer");
  return result;
});

unary("ExportProfile", async (c) => {
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  const [history, ratings, watchlist, favorites, playlists, badges] = await Promise.all([
    c.env.DB.prepare("SELECT * FROM watch_history WHERE profile_id = ?").bind(profileId).all(),
    c.env.DB.prepare("SELECT * FROM title_ratings WHERE profile_id = ?").bind(profileId).all(),
    c.env.DB.prepare("SELECT * FROM watchlist WHERE profile_id = ?").bind(profileId).all(),
    c.env.DB.prepare("SELECT * FROM favorites WHERE profile_id = ?").bind(profileId).all(),
    c.env.DB.prepare("SELECT * FROM playlists WHERE profile_id = ?").bind(profileId).all(),
    c.env.DB.prepare("SELECT * FROM profile_badges WHERE profile_id = ?").bind(profileId).all(),
  ]);
  return {
    schema: "niva-export-v1",
    exportedAt: Date.now(),
    profileId,
    watchHistory: history.results ?? [],
    titleRatings: ratings.results ?? [],
    watchlist: watchlist.results ?? [],
    favorites: favorites.results ?? [],
    playlists: playlists.results ?? [],
    badges: badges.results ?? [],
  };
});

// ------------------------------------------------------------------ handoff (UPDATE 11)

unary("CreateHandoff", async (c) => {
  const { isEnabled } = await import("../lib/kv");
  if (!(await isEnabled(c.env, "flag_handoff_enabled"))) throw new ConnectError("not_found", "not found");
  const titleId = requireStr(c.body, "titleId", "title_id");
  const state = (c.body.state && typeof c.body.state === "object" ? c.body.state : {}) as Record<string, unknown>;
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  const code = String(Math.floor(100000 + Math.random() * 900000));
  await c.env.DB.prepare(
    "INSERT INTO session_handoffs (code, source_device_id, user_id, profile_id, title_id, state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(code, getStr(c.body, "deviceId", "device_id").slice(0, 64), c.user.id, profileId, titleId, JSON.stringify(state), Date.now() + 90_000)
    .run();
  return { code, qrPayload: `niva://handoff/${code}`, expiresAt: Date.now() + 90_000 };
});

unary("ClaimHandoff", async (c) => {
  const { isEnabled } = await import("../lib/kv");
  if (!(await isEnabled(c.env, "flag_handoff_enabled"))) throw new ConnectError("not_found", "not found");
  const code = requireStr(c.body, "code");
  if (!/^\d{6}$/.test(code)) throw new ConnectError("invalid_argument", "code must be 6 digits");
  const row = await c.env.DB.prepare("SELECT * FROM session_handoffs WHERE code = ? AND user_id = ?").bind(code, c.user.id).first<{
    title_id: string;
    state_json: string;
    expires_at: number;
    claimed_by_device_id: string | null;
  }>();
  if (!row) throw new ConnectError("aborted", "handoff code is invalid or expired");
  if (row.claimed_by_device_id !== null) throw new ConnectError("aborted", "handoff code already used");
  if (row.expires_at < Date.now()) throw new ConnectError("aborted", "handoff code expired");
  const claimed = await c.env.DB.prepare(
    "UPDATE session_handoffs SET claimed_by_device_id = ? WHERE code = ? AND claimed_by_device_id IS NULL",
  )
    .bind(getStr(c.body, "deviceId", "device_id").slice(0, 64), code)
    .run();
  if ((claimed.meta?.changes ?? 0) === 0) throw new ConnectError("aborted", "handoff code already used");
  await c.env.DB.prepare("DELETE FROM session_handoffs WHERE code = ?").bind(code).run();
  return { titleId: row.title_id, state: JSON.parse(row.state_json || "{}") };
});

// ------------------------------------------------------------------ player settings (UPDATE 6)

unary("GetPlayerSettings", async (c) => {
  const { getPlayerSettings } = await import("../lib/settings");
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  // v12 fix: PlayerSettingsResult { settings } is the declared proto shape
  // and what the clients read — the bare object broke both.
  return { settings: (await getPlayerSettings(c.env, profileId)) as Record<string, unknown> };
});

unary("SetPlayerSettings", async (c) => {
  const { patchPlayerSettings } = await import("../lib/settings");
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  const patch = (c.body.settings && typeof c.body.settings === "object" ? c.body.settings : c.body) as Record<string, unknown>;
  const clean: Record<string, unknown> = {};
  // v12 fix: subtitle_offset is persisted (player.js sends it on every sync
  // nudge; the pre-v12 allowlist silently dropped it).
  const allowed = ["default_speed", "auto_skip_intro", "skip_silence", "loudness_normalize", "audio_preference", "smart_speed_rewatch", "skip_watched_scenes", "max_bandwidth_kbps", "auto_subtitle_update", "dim_known_words", "replay_behavior", "subtitle_style", "subtitle_style_custom", "subtitle_offset"];
  for (const k of allowed) if (k in patch) clean[k] = patch[k];
  const updated = await patchPlayerSettings(c.env, profileId, clean as never);
  return { settings: updated as Record<string, unknown> };
});

// ------------------------------------------------------------------ pending downloads + notifications (UPDATE 3h / 6n)

unary("ListPendingDownloads", async (c) => {
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  const rows = await c.env.DB.prepare(
    "SELECT p.*, t.name FROM pending_downloads p LEFT JOIN titles t ON t.id = p.title_id WHERE p.profile_id = ? AND p.status = 'pending' ORDER BY p.created_at DESC LIMIT 50",
  )
    .bind(profileId)
    .all();
  return {
    items: (rows.results ?? []).map((r) => ({
      id: String(r.id),
      titleId: String(r.title_id),
      name: String(r.name ?? ""),
      reason: String(r.reason),
      createdAt: Number(r.created_at),
    })),
  };
});

unary("ListNotifications", async (c) => {
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  const rows = await c.env.DB.prepare(
    "SELECT id, kind, title_id, payload, created_at, read_at FROM notifications WHERE profile_id = ? ORDER BY created_at DESC LIMIT 50",
  )
    .bind(profileId)
    .all();
  return {
    notifications: (rows.results ?? []).map((n) => ({
      id: String(n.id),
      kind: String(n.kind),
      titleId: String(n.title_id ?? ""),
      payload: JSON.parse(String(n.payload ?? "{}")),
      createdAt: Number(n.created_at),
      read: n.read_at !== null && n.read_at !== undefined,
    })),
  };
});

// ------------------------------------------------------------------ decide (UPDATE 5d, RPC flavor)

unary("DecideForMe", async (c) => {
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  // v12 fix: call the shared core directly. The old path synthesized a fake
  // Request with only the authorization header — cookie sessions were lost
  // (401) and the /api/decide rate limit counted twice.
  return decideForProfile(c.env, c.user, profileId, c.req.headers.get("authorization") ?? "");
});
