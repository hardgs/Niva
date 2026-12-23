// Shared test harness: serves ui/public AND stubs the entire API surface
// server-side. Deterministic — no Playwright route interception (whose
// `**/api/**` glob races with navigation), no service worker (sw.js 404s).

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, extname } from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// The REAL catalog seed (built by scripts/build-catalog-seed.mjs) — the stub
// serves the same verified IMDb rows the production worker serves.
const SEED = JSON.parse(readFileSync(fileURLToPath(new URL("../backend/src/lib/catalog-seed.json", import.meta.url)), "utf8"));
const seedRow = (id, title) => ({
  id,
  title,
  items: SEED.titles.filter((t) => t.rows.includes(id)).map((t) => ({
    imdbId: t.imdbId, title: t.title, year: t.year, kind: t.kind,
    poster: t.poster, posterFull: t.posterFull, stars: t.stars, rank: t.rank,
  })),
});

const WAV_B64 =
  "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" +
  "R/kQ+gb7Ivxb/an+"; // 1 s 8 kHz tone, base64 (UPDATE 13 test fixture) // 1 s 8 kHz tone, base64 (UPDATE 13 test fixture)
const ROOT = new URL("../ui/public/", import.meta.url).pathname;

export const FIXTURES = {
  title: {
    id: "t1", name: "Dune: Part Two", year: 2024, kind: "movie", createdAt: 1,
    posterUrl: SEED.titles.find((t) => t.imdbId === "tt15239678")?.poster || "",
    releases: [{
      releaseName: "Dune.Part.Two.2024.1080p.WEB.h265", source: "knaben", sizeBytes: 4200000000,
      seeders: 220, magnet: "", infohash: "", score: 0.92, reasons: ["HEVC/x265", "1080p"],
      file: "Dune.mp4", hasSubtitle: true,
      tracks: [ // UPDATE 13 — per-track exports (every track is its own Drive file)
        { kind: "video", index: 0, ordinal: 0, codec: "h264", language: "", title: "", file: "Dune.v00.h264.mkv", size: 3900000000, web: false },
        { kind: "audio", index: 1, ordinal: 0, codec: "aac", language: "eng", title: "English 5.1", file: "Dune.a00.eng.aac.m4a", size: 210000000, web: true },
        { kind: "audio", index: 2, ordinal: 1, codec: "ac3", language: "jpn", title: "Japanese 2.0", file: "Dune.a01.jpn.ac3.mka", size: 260000000, web: false },
        { kind: "subtitle", index: 3, ordinal: 0, codec: "subrip", language: "eng", title: "English", file: "Dune.s00.eng.srt", size: 88000, web: true },
        { kind: "subtitle", index: 4, ordinal: 1, codec: "ass", language: "swe", title: "Swedish", file: "Dune.s01.swe.ass", size: 64000, web: false },
      ],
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
    ListHistory: {
      items: [
        { titleId: "t1", file: "Dune.Part.Two.2024.1080p.mkv", season: null, episode: null, positionSeconds: 9960, durationSeconds: 9960, progressFraction: 1, watchCount: 1, completedAt: Date.now() - 2 * 86400_000, updatedAt: Date.now() - 2 * 86400_000, name: "Dune: Part Two", year: 2024 },
        { titleId: "t1", file: "Dune.Part.Two.2024.1080p.mkv", season: null, episode: null, positionSeconds: 4200, durationSeconds: 9960, progressFraction: 0.42, watchCount: 0, completedAt: null, updatedAt: Date.now() - 5 * 3600_000, name: "Dune: Part Two", year: 2024 },
        { titleId: "t2", file: "Severance.S01E01.mkv", season: 1, episode: 1, positionSeconds: 3000, durationSeconds: 3000, progressFraction: 1, watchCount: 1, completedAt: Date.now() - 9 * 86400_000, updatedAt: Date.now() - 9 * 86400_000, name: "Severance", year: 2022 },
      ],
    },
    GetStreamToken: { url: "/stream/t1/Dune.mp4", token: "tok", mode: "STREAM_MODE_DIRECT", expiresAt: Date.now() + 3600_000 },
    GetPlayerSettings: {},
    GetSharedPlaylist: { name: "Cozy rewatch", description: "shared with you", items: [{ titleId: "t1", name: "Dune: Part Two", year: 2024, kind: "movie", season: null, episode: null }] },
    ListPlaylists: { playlists: [{ id: "pl1", name: "Cozy rewatch", visibility: "shared", shareToken: "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", smart: false, updatedAt: Date.now(), items: [{ titleId: "t1", name: "Dune: Part Two", year: 2024, kind: "movie", season: null, episode: null }] }, { id: "smart:unfinished", name: "Unfinished", visibility: "private", shareToken: "", smart: true, updatedAt: Date.now(), items: [] }] },
    ListJobs: { jobs: [] },
    ListNotifications: { notifications: [] },
    ListPendingDownloads: { items: [] },
    SuggestTitles: { suggestions: [], local: [] },
    BrowseCatalog: {
      rows: [
        seedRow("vitrin", "Vitrin"),
        seedRow("new", "New movies & shows"),
        seedRow("recommended", "Recommended for you"),
        seedRow("best_movies", "Best movies"),
        seedRow("best_series", "Best series"),
        seedRow("best_animation", "Best animation"),
      ],
    },
    ListWanted: { items: [{ imdbId: "tt0903747", title: "Breaking Bad", year: 2008, addedAt: 1, poster: SEED.titles.find((t) => t.imdbId === "tt0903747")?.poster || "", kind: "series" }] },
    SearchTitles: { releases: [] },
    RecommendMore: { similar: [] },
  };
}

export function restReplies(fix) {
  return {
    "/api/session": fix.session,
    "/api/drive": { connected: true, admin: true, usage: { limit: 15_000_000_000_000, usage: 4_200_000_000 } },
    "/api/incoming": { comingSoon: [], newThisWeek: [] },
    "/api/coming": { sources: ["tvmaze", "anilist"], items: (() => {
      const poster = (title) => SEED.titles.find((t) => t.title === title)?.poster || "";
      const now = Date.now();
      return [
        { id: "anime:154587:12", title: "Frieren: Beyond Journey's End", kind: "anime", season: 1, episode: 12, episodeName: "A Real Hero", network: "Nippon TV", country: "JP", imdbId: "", posterUrl: poster("Attack on Titan"), weight: 9, airStamp: now + 2 * 3600_000, airDate: "2026-12-22" },
        { id: "anime:176496:3", title: "Solo Leveling", kind: "anime", season: 2, episode: 3, episodeName: "The Hunt", network: "Tokyo MX", country: "JP", imdbId: "", posterUrl: poster("Jujutsu Kaisen"), weight: 8, airStamp: now + 20 * 3600_000, airDate: "2026-12-23" },
        { id: "anime:21:1090", title: "One Piece", kind: "anime", season: 21, episode: 1090, episodeName: "A New Dawn", network: "Fuji TV", country: "JP", imdbId: "", posterUrl: poster("Klaus"), weight: 7, airStamp: now + 58 * 3600_000, airDate: "2026-12-24" },
        { id: "tv:9001", title: "Stranger Things", kind: "series", season: 5, episode: 4, episodeName: "The Turn", network: "Netflix", country: "US", imdbId: "tt4574334", posterUrl: poster("Stranger Things"), weight: 9, airStamp: now + 30 * 3600_000, airDate: "2026-12-23" },
        { id: "movie:tt15239678", title: "Dune: Part Two", kind: "movie", season: 0, episode: 0, episodeName: "", network: "", country: "US", imdbId: "tt15239678", posterUrl: poster("Dune: Part Two"), weight: 6, airStamp: now + 3 * 86400_000, airDate: "2026-12-25" },
      ];
    })() },
    "/api/calendar": { month: "2026-12", items: [] },
    "/api/family/row": { items: [], badge: "" },
    "/api/discover": { mood: "All", items: [{ titleId: "t1", name: "Dune: Part Two", year: 2024, score: 0.8, kind: "movie" }] },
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
    // Test-only: the last StartJob payload (the search smoke test asserts the
    // canonical title/year/magnet were carried through the catalog flow).
    if (url.pathname === "/__test/last-start-job") {
      return send(state.lastStartJob ?? {});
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
    if (req.method === "GET" && url.pathname.startsWith("/api/parents/")) {
      return send({ imdbId: url.pathname.split("/").pop(), source: "stub", categories: { violence: "moderate", language: "mild", frightening: "moderate", drugs: "none", nudity: "none" }, goreAdvisory: false });
    }
    if (req.method === "GET" && url.pathname.startsWith("/api/screenwise/")) {
      return send({ safe: 78, wholesome: 64, recommendedAge: 13 });
    }
    if (req.method === "GET" && url.pathname.startsWith("/api/")) return send({ items: [], stats: rest["/api/year-in-review"].stats });
    if (url.pathname.startsWith("/stream/")) {
      // UPDATE 13 — audio-track exports get REAL playable bytes (a 1 s 8 kHz
      // tone) so the player's external <audio> can actually load in tests.
      // v47: the muxed video gets a REAL fixture too — synthesized once at
      // boot with ffmpeg (31 min at 64x48 so deep links can actually seek;
      // the old empty body made loadedmetadata never fire and every
      // resume/deep-link behavior untestable). No ffmpeg → empty-body
      // fallback (old behavior).
      const AUDIO_RE = /\.(m4a|mp3|opus|ogg|flac|mka|aac)$/i;
      if (AUDIO_RE.test(url.pathname)) {
        const wav = Buffer.from(WAV_B64, "base64");
        res.writeHead(200, { "content-type": "audio/wav", "content-length": String(wav.length) });
        return res.end(wav);
      }
      try {
        const fixture = await videoFixture();
        if (fixture) {
          const range = req.headers.range;
          if (range && /^bytes=(\d+)-(\d*)$/.test(range)) {
            const [, a, b] = range.match(/^bytes=(\d+)-(\d*)$/);
            const start = Number(a);
            const end = b ? Math.min(Number(b), fixture.length - 1) : fixture.length - 1;
            res.writeHead(206, {
              "content-type": "video/mp4",
              "content-length": String(end - start + 1),
              "content-range": `bytes ${start}-${end}/${fixture.length}`,
              "accept-ranges": "bytes",
            });
            return res.end(fixture.subarray(start, end + 1));
          }
          res.writeHead(200, { "content-type": "video/mp4", "content-length": String(fixture.length), "accept-ranges": "bytes" });
          return res.end(fixture);
        }
      } catch { /* fall through to the empty body */ }
      res.writeHead(200, { "content-type": "video/mp4", "content-length": "0" });
      return res.end();
    }

    // Connect-JSON RPC dispatch.
    if (url.pathname.startsWith("/niva.v1.Api/") && req.method === "POST") {
      // BUGFIX (v8): the body started as "{}" and was APPENDED to, so every
      // JSON.parse failed and request-aware fixtures never saw the payload.
      let body = "";
      for await (const chunk of req) body += chunk;
      const method = url.pathname.slice("/niva.v1.Api/".length);
      // UPDATE 13: the token echoes the REQUESTED file so per-track URLs
      // point at the real track path (the static fixture always said Dune.mp4).
      if (method === "GetStreamToken") {
        let f = "Dune.mp4";
        try { f = JSON.parse(body).file || f; } catch {}
        return send({ url: "/stream/t1/" + f, token: "tok", mode: "STREAM_MODE_DIRECT", expiresAt: Date.now() + 3600_000 });
      }
      // UPDATE (catalog search): request-aware fixtures so the search smoke
      // test can drive the full Netflix-style flow — catalog suggestions →
      // find torrents → acquire the best release.
      if (method === "SuggestTitles") {
        let query = "";
        try { query = String(JSON.parse(body).query || ""); } catch {}
        const lq = query.toLowerCase();
        const suggestions = lq.includes("breaking")
          ? [
              { imdbId: "tt0903747", title: "Breaking Bad", year: 2008, kind: "series", aliases: [] },
              { imdbId: "tt9243946", title: "El Camino", year: 2019, kind: "movie", aliases: [] },
            ]
          : [];
        const local = lq.includes("dune")
          ? [{ titleId: "t1", name: "Dune: Part Two", year: 2024, kind: "movie", score: 1, reasons: ["title exact", "exact year"] }]
          : [];
        return send({ suggestions, local });
      }
      if (method === "SearchTitles") {
        let query = "";
        try { query = String(JSON.parse(body).query || ""); } catch {}
        const releases = query.toLowerCase().includes("breaking")
          ? [
              {
                releaseName: "Breaking.Bad.S01.COMPLETE.1080p.BluRay.x265",
                source: "knaben+yts",
                sizeBytes: 4_600_000_000,
                seeders: 240,
                magnet: "magnet:?xt=urn:btih:aaaabbbbccccdddd0000",
                infohash: "aaaabbbbccccdddd0000",
                score: 0.82,
                reasons: ["hevc", "1080p"],
              },
              {
                releaseName: "Breaking.Bad.S01.720p.WEB.x264",
                source: "1337x",
                sizeBytes: 2_100_000_000,
                seeders: 90,
                magnet: "magnet:?xt=urn:btih:eeeeffff00001111aaaa",
                infohash: "eeeeffff00001111aaaa",
                score: 0.55,
                reasons: ["720p"],
              },
            ]
          : [];
        return send({ releases });
      }
      if (method === "GetCatalogTitle") {
        let id = "";
        try { id = String(JSON.parse(body).imdbId || ""); } catch {}
        const hit = SEED.titles.find((t) => t.imdbId === id);
        if (!hit) return send({ code: "not_found", message: "unknown IMDb title" }, 404);
        // v15 stub: 30-episode season 1 (exercises the progressive list),
        // real TVMaze-style stills (image + imageFull srcset), a future
        // airdate (the "Upcoming" chip) and a trailer id (the Trailer button).
        const seasons = id === "tt0903747"
          ? [1, 2].map((sn) => ({
              season: sn,
              episodes: Array.from({ length: sn === 1 ? 30 : 3 }, (_, i) => {
                const en = i + 1;
                const withStill = sn === 1 && en <= 2;
                const d = new Date(2008, sn - 1, Math.min(en * 3, 28));
                return {
                  episode: en,
                  name: sn === 1 && en === 1 ? "Pilot" : `Episode ${en}`,
                  airdate: sn === 1 && en === 3 ? "2027-05-01" : d.toISOString().slice(0, 10),
                  runtimeMinutes: 50,
                  rating: 8.5,
                  image: withStill ? "https://static.tvmaze.com/uploads/images/medium_landscape/405/1012681.jpg" : "",
                  imageFull: withStill ? "https://static.tvmaze.com/uploads/images/original_untouched/405/1012681.jpg" : "",
                  summary: "A chemistry teacher turns to cooking crystal meth.",
                  season: sn,
                };
              }),
            }))
          : [];
        return send({
          imdbId: id,
          title: hit.title,
          year: hit.year,
          kind: hit.kind,
          poster: hit.poster,
          posterFull: hit.posterFull,
          stars: hit.stars,
          rank: hit.rank,
          plot: "Stub plot — a high-school chemistry teacher diagnosed with cancer partners with a former student.",
          genres: ["Drama", "Crime", "Thriller"],
          runtimeMinutes: hit.kind === "movie" ? 120 : 0,
          mpaa: "TV-MA",
          imdbRating: 9.5,
          director: "Vince Gilligan",
          cast: ["Bryan Cranston", "Aaron Paul", "Anna Gunn"],
          totalSeasons: seasons.length,
          seasons,
          trailerId: "HhesaQXLuRY",
          local: null,
        });
      }
      if (method === "GetCatalogTitle") {
        let payload = {};
        try { payload = JSON.parse(body); } catch {}
        const seed = SEED.titles.find((t) => t.imdbId === payload.imdbId);
        if (!seed) return send({ error: "not found" });
        return send({
          imdbId: seed.imdbId, title: seed.title, year: seed.year, kind: seed.kind,
          poster: seed.poster, posterFull: seed.posterFull, stars: seed.stars, rank: seed.rank,
          plot: "A deterministic catalog entry from the bundled IMDb seed (" + seed.title + ").",
          imdbRating: 8.6, runtimeMinutes: seed.kind === "movie" ? 128 : 52, mpaa: "PG-13",
          genres: ["Drama", "Sci-Fi"], director: "", cast: String(seed.stars || "").split(", "),
          seasons: [], local: null, trailerId: "",
        });
      }
      if (method === "SetWanted") {
        let payload = {};
        try { payload = JSON.parse(body); } catch {}
        return send({ on: payload.on !== false });
      }
      if (method === "StartJob") {
        let payload = {};
        try { payload = JSON.parse(body); } catch {}
        state.lastStartJob = payload;
        return send({
          id: "job-smoke-1",
          kind: payload.kind || "acquire",
          status: "JOB_STATUS_QUEUED",
          stage: "JOB_STAGE_SEARCH",
          progress: 0,
          titleId: "t1",
          title: payload.titleName || "Dune: Part Two",
          createdAt: Date.now(),
          updatedAt: Date.now(),
        });
      }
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
