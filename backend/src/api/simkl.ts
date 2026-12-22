// simkl.org incoming + calendar (UPDATE 3e / 3i).
//
//  - simkl per-user calendars need user OAuth tokens; Niva aggregates per
//    TITLE summaries (api.simkl.com/tv/summary?id=<imdb>&extended=full) for
//    the titles the profile follows — see docs/DECISIONS.md.
//  - Cache rule: never written to the D1 kv store, response is
//    Cache-Control: no-store. A per-isolate Map holds 5-minute entries
//    (air-date freshness ceiling).
//  - is_new_within_24h is computed server-side from UTC — never trust the
//    browser timezone for the badge. air_date_local uses profiles.timezone.

import type { Env, UserRow } from "../env";
import { json } from "../http";
import { requireUser } from "../auth/session";
import { ownProfile } from "./watch";

const SIMKL = "https://api.simkl.com";
const INCOMING_TTL_MS = 5 * 60 * 1000;

interface IncomingItem {
  titleId: string;
  imdbId: string;
  title: string;
  kind: "movie" | "series" | "anime";
  season: number;
  episode: number;
  airedAt: number; // epoch ms, UTC
  airDateUtc: string;
  airDateLocal: string;
  posterUrl: string;
  isNewWithin24h: boolean;
}

// Per-isolate 5-minute cache (profile+title keyed). Never persisted.
const isolateCache = new Map<string, { at: number; items: IncomingItem[] }>();

interface SimklSummary {
  title?: string;
  poster?: string;
  next_episode?: { season?: number; episode?: number; aired?: string; title?: string };
  last_episode?: { season?: number; episode?: number; aired?: string; title?: string };
  last_aired_episode?: { season?: number; episode?: number; aired?: string };
}

async function fetchSimklSummary(env: Env, imdbId: string): Promise<SimklSummary | null> {
  if (!env.SIMKL_CLIENT_ID) return null;
  try {
    const res = await fetch(`${SIMKL}/tv/summary?id=${encodeURIComponent(imdbId)}&extended=full`, {
      headers: { "x-api-key": env.SIMKL_CLIENT_ID, "simkl-api-key": env.SIMKL_CLIENT_ID, accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    return (await res.json()) as SimklSummary;
  } catch {
    return null;
  }
}

async function buildIncoming(env: Env, user: UserRow, profileId: string): Promise<IncomingItem[]> {
  const cacheKey = `${user.id}:${profileId}`;
  const cached = isolateCache.get(cacheKey);
  if (cached && Date.now() - cached.at < INCOMING_TTL_MS) return cached.items;

  const followed = await env.DB.prepare(
    "SELECT id, name, imdb_id, kind FROM titles WHERE followed = 1 AND imdb_id IS NOT NULL LIMIT 100",
  ).all<{ id: string; name: string; imdb_id: string; kind: string }>();
  const titles = followed.results ?? [];
  if (titles.length === 0) {
    isolateCache.set(cacheKey, { at: Date.now(), items: [] });
    return [];
  }

  let timezone = "UTC";
  if (profileId) {
    const p = await env.DB.prepare("SELECT timezone FROM profiles WHERE id = ? AND user_id = ?").bind(profileId, user.id).first<{ timezone: string }>();
    timezone = p?.timezone || "UTC";
  }

  const items: IncomingItem[] = [];
  await Promise.all(
    titles.slice(0, 40).map(async (t) => {
      const summary = await fetchSimklSummary(env, t.imdb_id);
      if (!summary) return;
      for (const ep of [summary.next_episode, summary.last_episode ?? summary.last_aired_episode]) {
        if (!ep?.aired || !ep.episode) continue;
        const airedAt = Date.parse(ep.aired.endsWith("Z") ? ep.aired : `${ep.aired}Z`);
        if (!Number.isFinite(airedAt)) continue;
        items.push({
          titleId: t.id,
          imdbId: t.imdb_id,
          title: summary.title ?? t.name,
          // v48: the title's REAL kind flows through — anime titles finally
          // badge as anime on the personal incoming shelves instead of
          // masquerading as generic "series" (the type always allowed it).
          kind: t.kind === "anime" ? "anime" : "series",
          season: Number(ep.season ?? 1),
          episode: Number(ep.episode),
          airedAt,
          airDateUtc: new Date(airedAt).toISOString(),
          airDateLocal: new Intl.DateTimeFormat("en-US", { timeZone: timezone, dateStyle: "medium", timeStyle: "short" }).format(new Date(airedAt)),
          posterUrl: summary.poster ?? "",
          isNewWithin24h: Date.now() - airedAt < 24 * 3600 * 1000 && airedAt <= Date.now(),
        });
        break; // next OR last — one item per title
      }
    }),
  );
  items.sort((a, b) => b.airedAt - a.airedAt);
  const trimmed = items.slice(0, 60);
  isolateCache.set(cacheKey, { at: Date.now(), items: trimmed });
  return trimmed;
}

// GET /api/incoming — "Coming Soon" (next 7 days) + "New this week" (last 7d).
export async function handleIncoming(req: Request, env: Env, url: URL): Promise<Response> {
  const { user } = await requireUser(env, req);
  const profileId = await ownProfile(env, user, url.searchParams.get("profile_id") ?? "");
  const all = await buildIncoming(env, user, profileId);
  const now = Date.now();
  const day = 86400_000;
  return json(
    {
      comingSoon: all.filter((i) => i.airedAt > now && i.airedAt <= now + 7 * day),
      newThisWeek: all.filter((i) => i.airedAt <= now && i.airedAt > now - 7 * day),
    },
    200,
    { "cache-control": "no-store" },
  );
}

// GET /api/calendar?month=YYYY-MM&profile_id= — upcoming + recently aired.
export async function handleCalendar(req: Request, env: Env, url: URL): Promise<Response> {
  const { user } = await requireUser(env, req);
  const profileId = await ownProfile(env, user, url.searchParams.get("profile_id") ?? "");
  const month = /^(\d{4})-(\d{2})$/.exec(url.searchParams.get("month") ?? "");
  const now = new Date();
  const year = month ? Number(month[1]) : now.getUTCFullYear();
  const mon = month ? Number(month[2]) : now.getUTCMonth() + 1;
  const start = Date.UTC(year, mon - 1, 1);
  const end = Date.UTC(year, mon, 1);

  const all = await buildIncoming(env, user, profileId);
  const inMonth = all.filter((i) => i.airedAt >= start && i.airedAt < end);
  return json({ month: `${year}-${String(mon).padStart(2, "0")}`, items: inMonth }, 200, { "cache-control": "no-store" });
}
