// Cross-verification harness: encode/decode the SAME fixtures with the Worker
// TS codec (proto.ts) and print hex so it can be compared 1:1 with the Rust
// codec (core/src/proto.rs) via `cargo test proto_cross -- --nocapture`.
import { encodeMessage, decodeMessage } from "../backend/src/rpc/proto.ts";

const fixtures = [
  ["GetStreamTokenRequest", { titleId: "tt0111161", file: "movie.mkv" }],
  ["StreamToken", { url: "/stream/tt0111161/movie.mkv", token: "abc.def", mode: "STREAM_MODE_DIRECT", expiresAt: 1700000000000 }],
  ["UpdateWatchPositionRequest", {
    profileId: "p1", titleId: "tt0111161", season: 1, episode: 3,
    positionSeconds: 1234.5, durationSeconds: 7200.0,
    eventAt: 1700000000000, eventId: "e-1", deviceId: "d-1",
  }],
  ["WatchPositionResult", { row: { titleId: "tt0111161", progressFraction: 0.17 }, deduplicated: true }],
  ["Release", { reasons: ["", "hevc"], sizeBytes: 2147483648, seeders: 42, title: "Show S01E01 1080p" }],
  ["PlayerSettingsResult", { settings: { volume: 0.8, autoNext: true } }],
  ["SearchTitlesRequest", { query: "the matrix", season: 2, episode: 5 }],
  // v15 — pins trailerId + the episode imageFull srcset partner + the
  // ListWanted poster/kind enrichment on the Worker side.
  ["CatalogDetails", {
    imdbId: "tt0903747", title: "Breaking Bad", year: 2008, kind: "series",
    poster: "p.jpg", posterFull: "p_full.jpg", plot: "A chemistry teacher.",
    imdbRating: 9.5, totalSeasons: 1, trailerId: "HhesaQXLuRY",
    seasons: [{ season: 1, episodes: [{ episode: 1, name: "Pilot", image: "m.jpg", imageFull: "o.jpg", season: 1 }] }],
  }],
  ["WantedItem", { imdbId: "tt0903747", title: "Breaking Bad", year: 2008, addedAt: 1700000000000, poster: "p.jpg", kind: "series" }],
];

for (const [msg, obj] of fixtures) {
  const bytes = encodeMessage(msg, obj);
  console.log(`ENCODE ${msg} ${Buffer.from(bytes).toString("hex")}`);
  const back = decodeMessage(msg, bytes);
  console.log(`DECODE ${msg} ${JSON.stringify(back)}`);
}
