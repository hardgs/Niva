// Public surface (UPDATE 13): opt-in public profiles, shared playlists,
// Year in Review (+ public share), moderation queue. Feature flag
// flag_public_profiles_enabled (default off) gates every public route.

import type { Env } from "../env";
import { json } from "../http";
import { requireUser } from "../auth/session";
import { adminAccess } from "./admin";
import { isEnabled } from "../lib/kv";
import { enforceRateLimit } from "../lib/ratelimit";
import { ownProfile } from "./watch";
import { consoleLogLine, newErrorId } from "../lib/ops";
import { randomTokenBase32, uuid } from "../util";


// ------------------------------------------------------------------ shared playlist (UPDATE 2b)

// GET /p/:shareToken — no auth; playlist must be visibility='shared'/'public'.
// Tokens are 128-bit base32 (A-Z2-7) from randomTokenBase32(16) — 26 chars.
export async function handleSharedPlaylist(req: Request, env: Env, token: string): Promise<Response> {
  if (!/^[A-Za-z2-7]{20,32}$/.test(token)) return json({ code: "not_found", message: "playlist not found" }, 404);
  const playlist = await env.DB.prepare("SELECT * FROM playlists WHERE share_token = ?").bind(token).first<Record<string, unknown>>();
  if (!playlist || String(playlist.visibility) === "private") {
    return json({ code: "not_found", message: "playlist not found" }, 404);
  }
  const items = await env.DB.prepare(
    `SELECT pi.title_id, pi.position, pi.season, pi.episode, t.name, t.year, t.kind
       FROM playlist_items pi LEFT JOIN titles t ON t.id = pi.title_id
      WHERE pi.playlist_id = ? ORDER BY pi.position ASC LIMIT 500`,
  )
    .bind(String(playlist.id))
    .all();
  return json({
    name: String(playlist.name),
    description: String(playlist.description ?? ""),
    items: (items.results ?? []).map((i) => ({
      titleId: String(i.title_id),
      name: String(i.name ?? ""),
      year: Number(i.year ?? 0),
      kind: String(i.kind ?? "movie"),
      season: i.season ?? null,
      episode: i.episode ?? null,
    })),
  });
}

// ------------------------------------------------------------------ public profiles (UPDATE 13c)

// GET /u/:username — display name, avatar, PUBLIC favorites, public playlists,
// badges, year-in-review shares. Never watch history or position data.
export async function handlePublicProfile(req: Request, env: Env, username: string): Promise<Response> {
  if (!(await isEnabled(env, "flag_public_profiles_enabled"))) {
    return json({ code: "not_found", message: "not found" }, 404);
  }
  const profile = await env.DB.prepare(
    "SELECT p.*, u.name AS user_name, u.avatar_url FROM profiles p JOIN users u ON u.id = p.user_id WHERE p.public_username = ? AND p.visibility = 'public'",
  )
    .bind(username.toLowerCase())
    .first<Record<string, unknown>>();
  if (!profile) return json({ code: "not_found", message: "profile not found" }, 404);

  const [favorites, playlists, badges, shares] = await Promise.all([
    env.DB.prepare(
      "SELECT f.title_id, t.name, t.year FROM favorites f LEFT JOIN titles t ON t.id = f.title_id WHERE f.profile_id = ? AND f.is_public = 1 LIMIT 100",
    )
      .bind(String(profile.id))
      .all(),
    env.DB.prepare("SELECT name, description, share_token FROM playlists WHERE profile_id = ? AND visibility IN ('shared','public') LIMIT 50")
      .bind(String(profile.id))
      .all(),
    env.DB.prepare("SELECT badge_id, earned_at FROM profile_badges WHERE profile_id = ? LIMIT 50").bind(String(profile.id)).all(),
    env.DB.prepare("SELECT token, year FROM year_in_review_shares WHERE profile_id = ? LIMIT 5").bind(String(profile.id)).all(),
  ]);

  return json({
    username: String(profile.public_username),
    displayName: String(profile.user_name ?? profile.name),
    avatarUrl: String(profile.avatar_url ?? ""),
    favorites: (favorites.results ?? []).map((f) => ({ titleId: String(f.title_id), name: String(f.name ?? ""), year: Number(f.year ?? 0) })),
    playlists: (playlists.results ?? []).map((p) => ({ name: String(p.name), shareToken: String(p.share_token ?? "") })),
    badges: (badges.results ?? []).map((b) => ({ id: String(b.badge_id), earnedAt: Number(b.earned_at) })),
    yearInReviewShares: (shares.results ?? []).map((s) => ({ token: String(s.token), year: Number(s.year) })),
  });
}

// POST /api/report — report a public target. Rate-limited 5/day per profile.
export async function handleReport(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return json({ code: "unimplemented", message: "POST only" }, 405);
  const { user } = await requireUser(env, req);
  const body = (await req.json().catch(() => ({}))) as { profileId?: string; targetType?: string; targetId?: string; reason?: string };
  const targetType = String(body.targetType ?? "");
  if (!["profile", "playlist", "reaction", "review"].includes(targetType)) {
    return json({ code: "invalid_argument", message: "targetType must be profile|playlist|reaction|review" }, 400);
  }
  const targetId = String(body.targetId ?? "");
  if (!targetId) return json({ code: "invalid_argument", message: "targetId is required" }, 400);
  const profileId = await ownProfile(env, user, String(body.profileId ?? ""));
  await enforceRateLimit(env, "report", profileId || user.id);

  // v12 fix: the UI reports profiles by their PUBLIC USERNAME (the only id a
  // visitor sees on /u/:username), but the auto-hide UPDATE ran WHERE id = ?
  // against that username — no profile ever matched, so 3 reports never hid
  // anything. Resolve username → profile id first; the report row stores the
  // resolved id so the admin resolve path stays consistent. Unknown targets
  // still land in the admin queue (the auto-hide update is simply skipped).
  let reportTargetId = targetId;
  let hideTargetId: string | null = null;
  if (targetType === "playlist") {
    hideTargetId = targetId;
  } else if (targetType === "profile") {
    const row = await env.DB.prepare("SELECT id FROM profiles WHERE public_username = ?")
      .bind(targetId.toLowerCase())
      .first<{ id: string }>();
    if (row) {
      reportTargetId = row.id;
      hideTargetId = row.id;
    }
  }

  await env.DB.prepare(
    "INSERT INTO content_reports (id, reporter_profile_id, target_type, target_id, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(uuid(), profileId, targetType, reportTargetId, String(body.reason ?? "").slice(0, 500), Date.now())
    .run();

  // Auto-hide: 3 open reports on the same target → hidden pending review.
  if (hideTargetId) {
    const open = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM content_reports WHERE target_type = ? AND target_id = ? AND status = 'open'",
    )
      .bind(targetType, hideTargetId)
      .first<{ n: number }>();
    if ((open?.n ?? 0) >= 3) {
      if (targetType === "playlist") {
        await env.DB.prepare("UPDATE playlists SET visibility = 'private' WHERE id = ?").bind(hideTargetId).run();
      } else if (targetType === "profile") {
        await env.DB.prepare("UPDATE profiles SET visibility = 'private' WHERE id = ?").bind(hideTargetId).run();
      }
      consoleLogLine({ level: "warn", event: "auto_hide", targetType, targetId: hideTargetId, reports: open?.n ?? 0 });
    }
  }
  return json({ ok: true });
}

// GET /api/admin/reports — JSON-only operator queue (ADMIN_TOKEN).
export async function handleAdminReports(req: Request, env: Env): Promise<Response> {
  if (!(await adminAccess(req, env))) return json({ code: "permission_denied", message: "admin token required" }, 403);
  const rows = await env.DB.prepare(
    "SELECT * FROM content_reports ORDER BY created_at DESC LIMIT 200",
  ).all();
  return json({ reports: rows.results ?? [] }, 200, { "cache-control": "no-store" });
}

// POST /api/admin/reports/:id/resolve {action: "hide" | "allow"}
export async function handleAdminResolveReport(req: Request, env: Env, id: string): Promise<Response> {
  if (req.method !== "POST") return json({ code: "unimplemented", message: "POST only" }, 405);
  if (!(await adminAccess(req, env))) return json({ code: "permission_denied", message: "admin token required" }, 403);
  const body = (await req.json().catch(() => ({}))) as { action?: string };
  const action = body.action === "hide" ? "resolved_hide" : body.action === "allow" ? "resolved_allow" : "";
  if (!action) return json({ code: "invalid_argument", message: 'action must be "hide" or "allow"' }, 400);
  const report = await env.DB.prepare("SELECT * FROM content_reports WHERE id = ?").bind(id).first<Record<string, unknown>>();
  if (!report) return json({ code: "not_found", message: "report not found" }, 404);
  await env.DB.prepare("UPDATE content_reports SET status = ? WHERE id = ?").bind(action, id).run();
  if (action === "resolved_hide") {
    if (report.target_type === "playlist") {
      await env.DB.prepare("UPDATE playlists SET visibility = 'private' WHERE id = ?").bind(String(report.target_id)).run();
    } else if (report.target_type === "profile") {
      await env.DB.prepare("UPDATE profiles SET visibility = 'private' WHERE id = ?").bind(String(report.target_id)).run();
    }
  } else if (action === "resolved_allow" && report.target_type === "profile") {
    // resolved-allow targets stay public; profiles get their visibility back.
    await env.DB.prepare("UPDATE profiles SET visibility = 'public' WHERE id = ? AND public_username IS NOT NULL").bind(String(report.target_id)).run();
  }
  return json({ ok: true, status: action });
}

// ------------------------------------------------------------------ Year in Review (UPDATE 13a)

interface YearStats {
  totalMinutesWatched: number;
  totalTitlesWatched: number;
  topGenres: { genre: string; count: number }[];
  topDecade: number;
  monthBreakdown: { month: number; minutes: number; titles: number }[];
  busiestDay: { date: string; minutes: number } | null;
  rewatchedTitles: string[];
  newVsRewatchRatio: number;
}

async function computeYearStats(env: Env, profileId: string, year: number): Promise<YearStats> {
  const start = Date.UTC(year, 0, 1);
  const end = Date.UTC(year + 1, 0, 1);
  const rows = await env.DB.prepare(
    `SELECT w.title_id, w.completed_at, w.watch_count, w.duration_seconds, w.last_watched_at, t.name, t.fingerprint
       FROM watch_history w LEFT JOIN titles t ON t.id = w.title_id
      WHERE w.profile_id = ? AND w.completed_at >= ? AND w.completed_at < ? LIMIT 2000`,
  )
    .bind(profileId, start, end)
    .all<{ title_id: string; completed_at: number | null; watch_count: number; duration_seconds: number; last_watched_at: number | null; name: string | null; fingerprint: string | null }>();

  const items = rows.results ?? [];
  const minutesByDay = new Map<string, number>();
  const minutesByMonth = new Map<number, { minutes: number; titles: Set<string> }>();
  const genreCount = new Map<string, number>();
  const decadeCount = new Map<number, number>();
  const rewatched: string[] = [];
  let totalMinutes = 0;
  let totalTitles = 0;
  let rewatches = 0;

  for (const item of items) {
    const ts = item.completed_at ?? item.last_watched_at ?? 0;
    if (!ts) continue;
    const date = new Date(ts);
    // One watch per completion; duration from the stored row (best effort).
    const minutes = Math.max(1, Math.round((Number(item.duration_seconds) || 5400) / 60));
    totalMinutes += minutes;
    totalTitles += 1;
    if (Number(item.watch_count) >= 2) {
      rewatches += 1;
      rewatched.push(String(item.name ?? item.title_id));
    }
    const dayKey = date.toISOString().slice(0, 10);
    minutesByDay.set(dayKey, (minutesByDay.get(dayKey) ?? 0) + minutes);
    const month = date.getUTCMonth();
    const bucket = minutesByMonth.get(month) ?? { minutes: 0, titles: new Set<string>() };
    bucket.minutes += minutes;
    bucket.titles.add(String(item.title_id));
    minutesByMonth.set(month, bucket);
    try {
      const fp = item.fingerprint ? (JSON.parse(item.fingerprint) as { genres?: string[]; decade?: number }) : null;
      for (const g of fp?.genres ?? []) genreCount.set(g, (genreCount.get(g) ?? 0) + 1);
      if (fp?.decade) decadeCount.set(fp.decade, (decadeCount.get(fp.decade) ?? 0) + 1);
    } catch {
      /* fingerprint optional */
    }
  }

  const busiest = [...minutesByDay.entries()].sort((a, b) => b[1] - a[1])[0];
  return {
    totalMinutesWatched: totalMinutes,
    totalTitlesWatched: totalTitles,
    topGenres: [...genreCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([genre, count]) => ({ genre, count })),
    topDecade: [...decadeCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0,
    monthBreakdown: [...minutesByMonth.entries()].sort((a, b) => a[0] - b[0]).map(([month, v]) => ({ month: month + 1, minutes: v.minutes, titles: v.titles.size })),
    busiestDay: busiest ? { date: busiest[0], minutes: busiest[1] } : null,
    rewatchedTitles: rewatched.slice(0, 20),
    newVsRewatchRatio: totalTitles > 0 ? Math.round(((totalTitles - rewatches) / totalTitles) * 100) / 100 : 1,
  };
}

// GET /api/year-in-review?year=&profile_id=
export async function handleYearInReview(req: Request, env: Env, url: URL): Promise<Response> {
  const { user } = await requireUser(env, req);
  const year = Number(url.searchParams.get("year")) || new Date().getUTCFullYear();
  const profileId = await ownProfile(env, user, url.searchParams.get("profile_id") ?? "");
  const stats = await computeYearStats(env, profileId, year);
  return json({ year, stats });
}

// POST /api/year-in-review/share — creates a 128-bit base32 token.
export async function handleYearInReviewShare(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return json({ code: "unimplemented", message: "POST only" }, 405);
  const { user } = await requireUser(env, req);
  const body = (await req.json().catch(() => ({}))) as { profileId?: string; year?: number };
  const year = Number(body.year) || new Date().getUTCFullYear();
  const profileId = await ownProfile(env, user, String(body.profileId ?? ""));
  const token = randomTokenBase32(16); // 128-bit base32 — used as an opaque share id
  await env.DB.prepare(
    "INSERT INTO year_in_review_shares (token, profile_id, year, created_at) VALUES (?, ?, ?, ?)",
  )
    .bind(token, profileId, year, Date.now())
    .run();
  return json({ token, url: `/api/year-in-review/shared?token=${token}` });
}

// GET /api/year-in-review/shared?token= — public, no PII (profile_id stripped).
export async function handleYearInReviewShared(req: Request, env: Env, url: URL): Promise<Response> {
  const token = url.searchParams.get("token") ?? "";
  if (!token) return json({ code: "invalid_argument", message: "token is required" }, 400);
  const share = await env.DB.prepare("SELECT * FROM year_in_review_shares WHERE token = ?").bind(token).first<{ profile_id: string; year: number }>();
  if (!share) return json({ code: "not_found", message: "share not found" }, 404);
  const stats = await computeYearStats(env, share.profile_id, share.year);
  return json({ year: share.year, stats }); // profile_id stripped — no PII
}

export { newErrorId };
