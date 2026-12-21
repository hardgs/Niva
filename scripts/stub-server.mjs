// Shared test harness: serves ui/public AND stubs the entire API surface
// server-side. Deterministic — no Playwright route interception (whose
// `**/api/**` glob races with navigation), no service worker (sw.js 404s).

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, extname } from "node:path";

const ROOT = new URL("../ui/public/", import.meta.url).pathname;

export const FIXTURES = {
  title: {
    id: "t1", name: "Dune: Part Two", year: 2024, kind: "movie", createdAt: 1,
    releases: [{
      releaseName: "Dune.Part.Two.2024.1080p.WEB.h265", source: "knaben", sizeBytes: 4200000000,
      seeders: 220, magnet: "", infohash: "", score: 0.92, reasons: ["HEVC/x265", "1080p"],
      file: "Dune.mp4", hasSubtitle: true,
    }],
    imdbId: "tt15239678", mpaa: "PG-13", runtimeMinutes: 166, aliases: [], followed: true,
    leavingSoonAt: null, parsedSeason: null, parsedEpisode: null, episodeNumbering: "seasonal",
    chapters: [{ start_ms: 0, end_ms: 900000, title: "Opening" }], hdrFormat: null,
    sourceHealth: "green", lastSourceCheckAt: Date.now(),
  },
  session: {
    user: { id: "u1", email: "watcher@example.com", name: "Ava Watcher", avatar_url: "", provider: "google", created_at: 1, last_login_at: 1 },
    access_token: "test-token", expires_in: 900,
    profiles: [{ id: "p1", user_id: "u1", name: "Main", avatar: "", is_kid: 0, kind: "adult", created_at: 1 }],
  },
  rowCard: { titleId: "t1", name: "Dune: Part Two", year: 2024, kind: "movie", season: null, episode: null, progressFraction: 0.42, positionSeconds: 4200, durationSeconds: 9960, updatedAt: Date.now(), watchCount: 0 },
};

export function rpcReplies(fix) {
  return {
    GetMe: fix.session.user,
    ListProfiles: { profiles: fix.session.profiles },
    ListTitles: { titles: [fix.title] },
    GetTitle: fix.title,
    ListFavorites: { favorites: [] },
    ListWatchlist: { items: [] },
    ListHomeRows: { continueWatching: [fix.rowCard], watchNext: [], recentlyWatched: [] },
    ListHistory: { items: [] },
    GetStreamToken: { url: "/stream/t1/Dune.mp4", token: "tok", mode: "STREAM_MODE_DIRECT", expiresAt: Date.now() + 3600_000 },
    GetPlayerSettings: {},
    GetSharedPlaylist: { name: "Cozy rewatch", description: "shared with you", items: [{ titleId: "t1", name: "Dune: Part Two", year: 2024, kind: "movie", season: null, episode: null }] },
    ListPlaylists: { playlists: [{ id: "pl1", name: "Cozy rewatch", visibility: "shared", shareToken: "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", smart: false, updatedAt: Date.now(), items: [{ titleId: "t1", name: "Dune: Part Two", year: 2024, kind: "movie", season: null, episode: null }] }, { id: "smart:unfinished", name: "Unfinished", visibility: "private", shareToken: "", smart: true, updatedAt: Date.now(), items: [] }] },
    ListJobs: { jobs: [] },
    ListNotifications: { notifications: [] },
    ListPendingDownloads: { items: [] },
    SuggestTitles: { suggestions: [], local: [] },
    SearchTitles: { releases: [] },
    RecommendMore: { similar: [] },
  };
}

export function restReplies(fix) {
  return {
    "/api/session": fix.session,
    "/api/drive": { connected: true, admin: true, usage: { limit: 15_000_000_000_000, usage: 4_200_000_000 } },
    "/api/incoming": { comingSoon: [], newThisWeek: [] },
    "/api/calendar": { month: "2026-12", items: [] },
    "/api/family/row": { items: [], badge: "" },
    "/api/discover": { mood: "All", items: [{ titleId: "t1", name: "Dune: Part Two", year: 2024, score: 0.8 }] },
    "/api/year-in-review": { year: 2026, stats: { totalMinutesWatched: 42000, totalTitlesWatched: 34, topGenres: [{ genre: "Sci-Fi", count: 9 }], topDecade: 2020, monthBreakdown: [{ month: 3, minutes: 900, titles: 4 }], busiestDay: { date: "2026-07-04", minutes: 310 }, rewatchedTitles: ["Dune"], newVsRewatchRatio: 0.9 } },
    "/api/sessions": { sessions: [], now: Date.now() },
    "/api/connect": { drive: { connected: true }, github: { connected: true, login: "ava", last4: "a1b2", connectedAt: Date.now() } },
    "/api/trakt/status": { connected: false, lastSyncAt: null },
    "/api/flags": { flags: {} },
    "/api/notifications": { notifications: [] },
    "/api/jobs": { jobs: [], t: Date.now() },
    "/api/skip/tt15239678": { segments: [{ type: "intro", startSeconds: 0, endSeconds: 42, source: "skipdb" }], introLengthEstimateMs: null },
    "/api/scenes/tt15239678": { scenes: [] },
    "/api/subtitle-pairs": { pairs: [], available: false },
    "/api/transcript-search": { hits: [] },
    "/api/time-machine": { events: [], days: 30 },
  };
}

const MIME = {
  ".html": "text/html", ".css": "text/css", ".js": "application/javascript",
  ".json": "application/json", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json",
  ".png": "image/png", ".txt": "text/plain",
};

export async function startStubServer({ session = true } = {}) {
  const fix = FIXTURES;
  const rpc = rpcReplies(fix);
  const rest = restReplies(fix);
  const state = { sessionOn: session };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const send = (data, status = 200, type = "application/json") => {
      res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
      res.end(typeof data === "string" ? data : JSON.stringify(data));
    };

    // Test-only control endpoint: flip the session on/off to exercise both
    // the signed-in app and the true unauthed landing.
    if (url.pathname === "/__test/session") {
      state.sessionOn = url.searchParams.get("on") !== "0";
      return send({ sessionOn: state.sessionOn });
    }

    // The service worker must fail to register — SW fetches can't be stubbed.
    if (url.pathname === "/sw.js") return send("no sw in tests", 404, "application/javascript");
    if (url.pathname === "/healthz") return send({ status: "ok" });
    // WebSocket handshakes fail fast (the client falls back to /api/jobs polling).
    if (url.pathname === "/ws/jobs") return send({ code: "failed_precondition", message: "websocket upgrade required" }, 426);

    // REST surface (server-side — deterministic). /api/session MUST be answered
    // from the map before the generic /api/* catch-all.
    if (url.pathname === "/api/session") {
      if (!state.sessionOn) return send({ code: "unauthenticated", message: "no session" }, 401);
      return send(fix.session);
    }
    if (req.method === "GET" && url.pathname in rest) return send(rest[url.pathname]);
    if (req.method === "GET" && url.pathname.startsWith("/api/")) return send({ items: [], stats: rest["/api/year-in-review"].stats });
    if (url.pathname.startsWith("/stream/")) {
      res.writeHead(200, { "content-type": "video/mp4", "content-length": "0" });
      return res.end();
    }

    // Connect-JSON RPC dispatch.
    if (url.pathname.startsWith("/niva.v1.Api/") && req.method === "POST") {
      let body = "{}";
      for await (const chunk of req) body += chunk;
      const method = url.pathname.slice("/niva.v1.Api/".length);
      if (method in rpc) return send(rpc[method]);
      return send({}); // unknown method → empty reply (the app treats it as empty data)
    }

    // Static files.
    let path = url.pathname === "/" ? "/index.html" : url.pathname;
    try {
      const file = await readFile(join(ROOT, path));
      res.writeHead(200, { "content-type": MIME[extname(path)] ?? "application/octet-stream" });
      return res.end(file);
    } catch {
      return send("not found", 404, "text/plain");
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  return { server, port, url: `http://127.0.0.1:${port}` };
}
