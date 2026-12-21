// Skip endpoints (UPDATE 3c/3d): SkipDB + IntroDB + scenes + Parents Guide +
// Screenwise, plus the HMAC-authenticated scene ingest.

import type { Env } from "../env";
import { ConnectError, json } from "../http";
import { hmacB64u, timingSafeEq } from "../util";
import { requireUser } from "../auth/session";
import { lookupSegments, normalizeSceneSegments, scenesKey } from "../skip/skipdb";
import { kvGet, kvPut } from "../lib/kv";
import { fetchParentsGuide, fetchScreenwise } from "../lib/meta";

const IMDB_RE = /^tt\d+$/;

function intParam(url: URL, name: string): number {
  const v = Number(url.searchParams.get(name));
  return Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0;
}

// GET /api/skip/:imdbId?s=&e=&duration=&numbering=seasonal|absolute
// Player behavior: intro → "Skip Intro" (bottom-left, thumb-zone safe); recap /
// outro / next_time_preview → same button, different label; miss → no button.
export async function handleSkipLookup(req: Request, env: Env, url: URL, imdbId: string): Promise<Response> {
  await requireUser(env, req);
  if (!IMDB_RE.test(imdbId)) return json({ code: "invalid_argument", message: "imdb id must look like tt1234567" }, 400);
  const duration = intParam(url, "duration");
  if (duration <= 0) return json({ code: "invalid_argument", message: "duration (seconds) is required" }, 400);
  const season = intParam(url, "s");
  const episode = intParam(url, "e");
  const numbering = url.searchParams.get("numbering") === "absolute" ? "absolute" : "seasonal";

  const result = await lookupSegments(env, { imdbId, season, episode, durationSeconds: duration, animeNumbering: numbering });
  return json(result, 200, { "cache-control": "private, max-age=600" });
}

// GET /api/scenes/:imdbId — scene-level skip segments (review-before-skip UI).
export async function handleScenesLookup(req: Request, env: Env, imdbId: string): Promise<Response> {
  await requireUser(env, req);
  if (!IMDB_RE.test(imdbId)) return json({ code: "invalid_argument", message: "imdb id must look like tt1234567" }, 400);
  const scenes = await kvGet<unknown[]>(env, scenesKey(imdbId));
  return json({ scenes: Array.isArray(scenes) ? scenes : [] });
}

// GET /api/parents/:imdbId — IMDb Parents Guide (hard gate fallback).
export async function handleParentsLookup(req: Request, env: Env, imdbId: string): Promise<Response> {
  await requireUser(env, req);
  if (!IMDB_RE.test(imdbId)) return json({ code: "invalid_argument", message: "imdb id must look like tt1234567" }, 400);
  const guide = await fetchParentsGuide(env, imdbId);
  return json(guide ?? { nuditySeverity: "unknown", goreAdvisory: false });
}

// GET /api/screenwise/:imdbId — Screenwise safe / wholesome / recommendedAge.
export async function handleScreenwiseLookup(req: Request, env: Env, imdbId: string): Promise<Response> {
  await requireUser(env, req);
  if (!IMDB_RE.test(imdbId)) return json({ code: "invalid_argument", message: "imdb id must look like tt1234567" }, 400);
  const scores = await fetchScreenwise(env, imdbId);
  return json(scores ?? { safe: -1, wholesome: -1, recommendedAge: -1 });
}

// POST /internal/scene-sync — HMAC-authenticated manual scene import
// (GetSkipIt / SceneSkipper have no open programmatic API that Niva is allowed
// to scrape; ingest happens through this signed endpoint instead).
export async function handleSceneSync(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return json({ code: "unimplemented", message: "POST only" }, 405);
  const raw = await req.text();
  const sig = req.headers.get("x-niva-signature") ?? "";
  if (!sig || !timingSafeEq(sig, await hmacB64u(env.INTERNAL_HMAC_SECRET, raw))) {
    return json({ code: "unauthenticated", message: "bad signature" }, 401);
  }
  let body: { imdbId?: string; segments?: unknown };
  try {
    body = JSON.parse(raw) as { imdbId?: string; segments?: unknown };
  } catch {
    return json({ code: "invalid_argument", message: "body is not valid JSON" }, 400);
  }
  if (!body.imdbId || !IMDB_RE.test(body.imdbId)) {
    return json({ code: "invalid_argument", message: "imdbId is required" }, 400);
  }
  const segments = normalizeSceneSegments(body.segments);
  await kvPut(env, scenesKey(body.imdbId), segments, { ttlSeconds: 7 * 24 * 3600 });
  return json({ ok: true, stored: segments.length });
}
