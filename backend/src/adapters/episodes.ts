// Smart episode/season detection for release names (v14) — the "smart searcher".
//
// Release names come from 18 different indexers and scene/Anime/fan groups,
// so the numbering vocabulary is wide. Every pattern below was collected from
// scene naming standards, Kodi/Plex/Sonarr conventions and live indexer
// results (Torlock, The Black Hole Bay, nyaa, EZTV, Knaben probes):
//
//   Seasonal (western TV)
//     Show.Name.S01E05.1080p.BluRay.x265       — scene standard
//     Show.Name.S01.E05 / S01_E05 / S01-E05    — separator variants
//     Show.S01E05E06 / S01E05-E06 / S01E05-06  — multi-episode files
//     Show.1x05.HDTV.x264 / 2x05               — classic "1x05" form
//     Show.Season.1.Episode.5 / Season 1 Ep 5  — word form
//     Show.E05.720p / Show Episode 5 / EP 5    — bare episode markers
//     Show.S01E00.Pilot / S00E05 / OVA / SP05  — specials (season 0)
//   Packs
//     Show.S01.1080p / Show Season 1 / S01 Complete / Season 1 Pack
//     Show.S01-S05.COMPLETE / Seasons 1-5 / The Complete Series
//   Date-based (daily shows: talk/late-night)
//     Show.2026.12.21.1080p.WEB.h264 / Show 12-21-2026
//   Absolute (anime + long-runners)
//     [Group] Show - 12 [1080p][AAC] / Show - 12v2 - Ep Title [1080p]
//     Show.Name.-.12.[1080p] / [Group] Show 12 [1080p] / Show #12
//     [SubsPlease] Show - 12 (1080p)          — paren-quality form (v48)
//     [Group][Show][12][1080p]                — bracket-bracket form (v48)
//     Show - 29-38 [BDRip]                    — absolute RANGE batch (v48)
//     [Group] Show 第12話 [1080p]              — CJK episode token (v48)
//   Hybrid season+absolute (Sonarr parses these as SxxEyy — v48, verified on
//   live Knaben/nyaa rows like "[SubsPlease] Frieren S2 - 10 (1080p)")
//     Show S2 - 10 (1080p) / Show.S02.10 / Show S2 10
//   Guarded against look-alikes: 1920x1080, x264/x265, H.264, AAC2.0,
//     "10bit", years like ".2013.", "Se7en", resolution tokens, "S.W.A.T".
//
// The matcher is TITLE-SAFE: the wanted show title must appear (as an
// ordered token subsequence, diacritic-folded) in the release text BEFORE the
// numbering marker — "Better.Call.Saul.S01E02" can never match "Breaking Bad".
//
// Everything is pure + unit-tested (tests/episode-filter.test.ts); it is
// consumed by SearchTitles (episode mode) and by the structured adapters
// (Torlock tvsearch / BHB season queries) via splitQueryEpisode().

/** What a release name says about its episode numbering. */
export interface EpisodeInfo {
  /** episode = a specific episode file; pack = one or more whole seasons;
   *  absolute = anime-style flat numbering; date = daily-show date;
   *  special = S00/OVA/SP; none = no episode marker found. */
  kind: "episode" | "pack" | "absolute" | "date" | "special" | "none";
  season: number | null;
  /** Inclusive upper season for multi-season packs ("S01-S05"). */
  seasonEnd: number | null;
  episode: number | null;
  /** Inclusive upper episode for multi-episode files ("S01E05-E08"). */
  episodeEnd: number | null;
  /** Anime flat episode number, or null. */
  absolute: number | null;
  /** Inclusive upper absolute for range batches ("[29-38]", v48). */
  absoluteEnd: number | null;
  /** "YYYY-MM-DD" for date-based daily shows. */
  date: string | null;
  /** Text before the numbering marker — the show-title region. */
  titlePart: string;
}

const NONE = (name: string): EpisodeInfo => ({
  kind: "none", season: null, seasonEnd: null, episode: null,
  episodeEnd: null, absolute: null, absoluteEnd: null, date: null, titlePart: name,
});

/** Word→number for "Complete First Season"-style packs. */
const SEASON_WORDS: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6,
  seventh: 7, eighth: 8, ninth: 9, tenth: 10, eleventh: 11, twelfth: 12,
};

// -- regexes (commented, most-specific first) --------------------------------

// S01E05 (+multi): S01E05 · S01.E05 · S01 E05 · S01-E05 · S01E05E06 ·
// S01E05-E06 · S01E05-06 · S01E05to06 · S01E05A (split episodes take the first
// number). \b before s so "Shows01e05" is not hit; not preceded by a digit or
// letter so "1920xs01" nonsense can't appear.
const SXXEYY_RE =
  /\bs(\d{1,2})[\s._-]*e(\d{1,3})(?:[\s._-]*(?:e|-|to|–)[\s._-]*(\d{1,3}))?/i;

// v48 HYBRID season+absolute: "Frieren S2 - 10 (1080p)" · "Show.S02.10" ·
// "Show S1 05" — the anime convention that lost the "E". Sonarr parses these
// as SxxEyy, so we do too. Runs RIGHT AFTER SXXEYY (which owns "S01-E05") and
// BEFORE the season-pack token (which would otherwise read "S2" as a pack).
// Guards: the trailing number is 1-3 digits, not followed by a letter/digit
// ("S01 1080p" / "S01 720p" / "S01 10bit" / "S01 x265" never fire) nor by a
// single-decimal audio token ("S01 5.1", "S01 2.0" — but "S01.10.1080p" still
// parses, because ".10" then "80" is not a lone decimal); year-like followers
// ("S01 2024") are rejected in the parser body. Separator {1,3} covers the
// live-verified "S2 - 10" spacing (space-dash-space).
const SXX_NUM_RE =
  /\bs(\d{1,2})[\s._-]{1,3}(\d{1,3})(?![\da-z]|\.\d(?!\d))/i;

// "Season 1 Episode 5" · "Season.1.Episode.5" · "Season 1, Episode 5" ·
// "Season 1 Ep 5" · "Season 1 E5" (the last one is deliberately last-resort
// among the word forms because "E5" alone is weaker).
const SEASON_EP_WORDS_RE =
  /\bseason[\s._-]*(\d{1,2})(?!\d)[\s._,-]*(?:episode|ep\.?|e)[\s._-]*(\d{1,3})(?!\d)/i;

// Dates: 2026.12.21 / 2026-12-21 / 2026 12 21 / 12.21.2026 (US order).
const DATE_ISO_RE = /(?<!\d)(\d{4})[\s._-](\d{1,2})[\s._-](\d{1,2})(?!\d)/;
const DATE_US_RE = /(?<!\d)(\d{1,2})[\s._-](\d{1,2})[\s._-](\d{4})(?!\d)/;

// 1x05 / 01x05 / 2X05. Guards: not preceded by a digit ("1920x1080" can
// never be a season) nor by a decimal ("5.1.x265" audio tokens); the codec
// pair 0x264/0x265 is rejected in the parser below. "Show.1x05" (dot form)
// stays allowed — the dot is not part of a decimal there.
const XYY_RE = /(?<!\d)(?<!\d\.)(\d{1,2})[\s._]*[x][\s._]*(\d{1,3})(?!\d)/i;

// Bare episode: "E05" / "EP.5" / "Episode 5" / "ep05" — marker must start on a
// token boundary (start, space, dot, dash, underscore, bracket) and the number
// must not run into a letter ("E10bit") or digit ("E1080" as quality) or a
// decimal ("E2.0").
const BARE_EP_RE = /(?:^|[\s._\-(\[])(?:episode|ep\.?|e)[\s._-]?(\d{1,3})(?![\da-z])/i;

// Standalone season pack token: "S01" not followed by an E-part (checked by
// ordering: SXXEYY runs first). "S01 Complete" · "S01-E05" is NOT this.
const SXX_PACK_RE = /\bs(\d{1,2})(?![a-z0-9])/i;

// "Season 3" word pack (+ optional range "Seasons 1-5", "Season 1 to 5").
const SEASON_WORDS_RE = /\bseasons?[\s._-]*(\d{1,2})(?!\d)(?:[\s._-]*(?:-|to|–)[\s._]*(\d{1,2})(?!\d))?/i;

// Multi-season token packs: "S01-S05" / "S01-S05 Complete" / "S1 to S5".
const SXX_RANGE_RE = /\bs(\d{1,2})[\s._-]*(?:-|to|–)[\s._]*s(\d{1,2})(?!\d)/i;

// The Complete First Season / The Complete Season 1 / Complete Seasons 1-5.
const COMPLETE_SEASON_RE = /\bcomplete[\s._-]*(?:seasons?[\s._-]*)?((?:\d{1,2})|(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth))(?:[\s._-]*(?:-|to|–)[\s._]*(\d{1,2}))?(?!\d)/i;
// Whole-series packs: "The Complete Series" / "Complete Collection".
const COMPLETE_SERIES_RE = /\b(?:complete[\s._-]*(?:series|collection|seasons?[\s._-]*(?:set|pack)?)|the[\s._-]+whole[\s._-]+series)\b/i;

// Specials: S00E05 handled by SXXEYY; explicit OVA/ONA/OAV; "SP 5"/"Special 5";
// "NCOP/NCED" creditless openings. "Special Ops" (title) is guarded by
// requiring a number after "special"/"sp" or the OVA token to be delimited.
const SPECIAL_NUM_RE = /(?:^|[\s._\-(\[])(?:special|sp\.?)[\s._-]*(\d{1,3})(?![\da-z])/i;
const OVA_RE = /(?:^|[\s._\-(\[])(?:ova|oav|ona|ncoped|ncop|nced)(?=[\s._\)-]|$)/i;

// Absolute (anime) numbering, last resort:
//   "[Group] Show - 12 [1080p]"  → dash form, bracket lookahead
//   "[SubsPlease] Show - 12 (1080p)" → dash form, paren lookahead (v48 — the
//     single most common nyaa/SubsPlease shape; the old bracket-only lookahead
//     silently dropped EVERY one of these rows in episode mode)
//   "Show - 12 - Episode Title" → dash form, dash lookahead
//   "Show.Name.-.12.[1080p]"     → dotted dash form
//   "[Group] Show 12 [1080p]"     → space + opening bracket
//   "[Group] Show 12 (1080p)"     → space + paren (v48)
//   "][12][1080p]"               → bracket-bracket anime form (v48)
//   "Show #12"                   → hash form
//   "Show - 12v2 [1080p]"         → version suffix
//   "Show 第12話"                 → CJK episode token (v48, nyaa raws)
// Years (1920-2099) are rejected in dash/space forms ("Movie - 2019") — real
// anime episode counts stay well below that (the longest shows ever are <1200).
const ABS_DASH_RE = /[\s._-][-–]?[\s._]*(\d{1,4})(?:v\d)?[\s._]*(?=[\]\[)(\-–]|$)/;
const ABS_BRACKET_RE = /\s(\d{1,4})(?:v\d)?\s*\[/;
const ABS_PAREN_RE = /\s(\d{1,4})(?:v\d)?\s*\(/;
const ABS_BRACKETS_RE = /\[\s*(\d{1,4})(?:v\d)?\s*\]/;
const ABS_END_RE = /\s(\d{1,4})(?:v\d)?\s*$/;
const ABS_HASH_RE = /#(\d{1,4})(?![\da-z])/;
// Absolute RANGE batch: "Show - 29-38 [BDRip]" / "[Show][29-38][BDRip]" —
// one torrent carrying episodes 29 THROUGH 38 (common nyaa batch form). The
// matcher treats a want inside the range as an exact hit (v48).
const ABS_RANGE_RE = /(?:^|[\s._\[(【\[])\s*[-–]?\s*(\d{1,4})\s*[-–~]\s*(\d{1,4})(?![\da-z])/;
// CJK episode token: 第12話 / 第12话 — nyaa raw + Chinese fansub groups.
const ABS_CJK_RE = /[\s._[(【\[]?第\s*(\d{1,4})\s*[話话]/;
const isYearLike = (n: number) => n >= 1920 && n <= 2099;

// ---------------------------------------------------------------------------
// helpers

function nz(n: string | undefined): number | null {
  if (n == null) return null;
  const v = Number(n);
  return Number.isFinite(v) && v >= 0 ? v : null;
}

/** Normalizes a title or release fragment for fuzzy comparison:
 *  NFKD diacritic fold, lowercase, non-alphanumerics to spaces, collapsed. */
export function normalizeTitleText(s: string): string {
  try {
    s = s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  } catch {
    /* older runtimes without normalize — continue unfolded */
  }
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

const TITLE_STOPWORDS = new Set(["the", "a", "an", "of", "and", "to", "in", "on", "for"]);

/** True when every significant token of `title` appears in `haystack` as an
 *  ordered subsequence (extra tokens in the release are tolerated — region
 *  tags, "US", group names). CJK titles match as a substring. */
export function titleTokensIncluded(title: string, haystack: string): boolean {
  const t = normalizeTitleText(title);
  if (!t) return true;
  const h = normalizeTitleText(haystack);
  if (!h) return false;
  if (/[\u3040-\u9fff\uf900-\ufaff\uac00-\ud7af]/.test(t)) return h.includes(t);
  const want = t.split(" ").filter((w) => !TITLE_STOPWORDS.has(w) && w.length > 0);
  if (want.length === 0) want.push(...t.split(" "));
  let from = 0;
  for (const w of want) {
    const at = h.indexOf(w, from);
    if (at === -1) return false;
    from = at + w.length;
  }
  return true;
}

function validDate(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1950 || y > 2100) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------
// release-name parser

/** Parses EVERY known season/episode pattern out of a release name.
 *  Most-specific first; the first match wins. Pure, no allocation guarantees
 *  beyond one regex pass per form. */
export function parseReleaseEpisode(name: string): EpisodeInfo {
  const raw = String(name ?? "");
  if (!raw) return NONE(raw);

  // 1. S01E05 family (also S00E05 specials + multi-episode ranges).
  const se = SXXEYY_RE.exec(raw);
  if (se) {
    const season = nz(se[1]);
    const episode = nz(se[2]);
    const episodeEnd = se[3] ? nz(se[3]) : null;
    return {
      kind: season === 0 ? "special" : "episode",
      season,
      seasonEnd: null,
      episode,
      episodeEnd: episodeEnd && episode && episodeEnd > episode ? episodeEnd : null,
      absolute: null,
      absoluteEnd: null,
      date: null,
      titlePart: raw.slice(0, se.index),
    };
  }

  // 1b. v48 HYBRID season+number: "Frieren S2 - 10 (1080p)" → S02E10. Must run
  // before the season-pack token (which would swallow "S2" as a pack) and
  // after SXXEYY (which owns every form that keeps the "E"). Year-like or
  // zero followers are not episodes.
  const hy = SXX_NUM_RE.exec(raw);
  if (hy) {
    const season = nz(hy[1]);
    const episode = nz(hy[2]);
    if (season && episode && episode > 0 && !isYearLike(Number(hy[2])) && season !== 0) {
      return {
        kind: "episode",
        season,
        seasonEnd: null,
        episode,
        episodeEnd: null,
        absolute: null,
        absoluteEnd: null,
        date: null,
        titlePart: raw.slice(0, hy.index),
      };
    }
  }

  // 2. "Season 1 Episode 5" word form.
  const sw = SEASON_EP_WORDS_RE.exec(raw);
  if (sw) {
    return {
      kind: "episode",
      season: nz(sw[1]),
      seasonEnd: null,
      episode: nz(sw[2]),
      episodeEnd: null,
      absolute: null,
      absoluteEnd: null,
      date: null,
      titlePart: raw.slice(0, sw.index),
    };
  }

  // 3. Date-based daily shows (must run before the dash/absolute forms or
  //    "Show.2026.12.21" would parse the trailing "21" as an episode number).
  const di = DATE_ISO_RE.exec(raw);
  if (di) {
    const date = validDate(Number(di[1]), Number(di[2]), Number(di[3]));
    if (date) return { kind: "date", season: null, seasonEnd: null, episode: null, episodeEnd: null, absolute: null, absoluteEnd: null, date, titlePart: raw.slice(0, di.index) };
  }
  const du = DATE_US_RE.exec(raw);
  if (du) {
    const date = validDate(Number(du[3]), Number(du[1]), Number(du[2]));
    if (date) return { kind: "date", season: null, seasonEnd: null, episode: null, episodeEnd: null, absolute: null, absoluteEnd: null, date, titlePart: raw.slice(0, du.index) };
  }

  // 4. 1x05 form.
  const xy = XYY_RE.exec(raw);
  if (xy) {
    const season = nz(xy[1]);
    const episode = nz(xy[2]);
    // "0x264" / "1x265" / "2x265" are codec tokens ("Show.S01.x265",
    // "AAC2.0.x265"), never episodes — v48 rejects 264/265 in ANY season
    // (live-found pre-existing bug: "Show S01 x265" parsed as S01E265).
    if (!(episode === 264 || episode === 265)) {
      return {
        kind: "episode",
        season,
        seasonEnd: null,
        episode,
        episodeEnd: null,
        absolute: null,
        absoluteEnd: null,
        date: null,
        titlePart: raw.slice(0, xy.index),
      };
    }
  }

  // 5. Bare episode marker: "E05" / "Episode 5" / "EP.5".
  //    Season unknown — matches any season, episode number must equal.
  const be = BARE_EP_RE.exec(raw);
  if (be) {
    const episode = nz(be[1]);
    if (episode !== null && episode > 0) {
      return {
        kind: "episode",
        season: null,
        seasonEnd: null,
        episode,
        episodeEnd: null,
        absolute: null,
        absoluteEnd: null,
        date: null,
        titlePart: raw.slice(0, be.index),
      };
    }
  }

  // 6. Specials without S00E05: OVA/ONA/NCOP/"SP 5".
  const spn = SPECIAL_NUM_RE.exec(raw);
  if (spn) {
    return { kind: "special", season: 0, seasonEnd: null, episode: nz(spn[1]), episodeEnd: null, absolute: null, absoluteEnd: null, date: null, titlePart: raw.slice(0, spn.index) };
  }
  if (OVA_RE.test(raw)) {
    return { kind: "special", season: 0, seasonEnd: null, episode: null, episodeEnd: null, absolute: null, absoluteEnd: null, date: null, titlePart: raw };
  }

  // 7. Multi-season packs: "S01-S05" (before the single-season pack token —
  //    otherwise "S01" of "S01-S05" would win).
  const sr = SXX_RANGE_RE.exec(raw);
  if (sr) {
    const a = nz(sr[1]);
    const b = nz(sr[2]);
    return {
      kind: "pack",
      season: a,
      seasonEnd: b && a && b >= a ? b : a,
      episode: null,
      episodeEnd: null,
      absolute: null,
      absoluteEnd: null,
      date: null,
      titlePart: raw.slice(0, sr.index),
    };
  }

  // 8. "Seasons 1-5" / "Season 3" word packs.
  const swp = SEASON_WORDS_RE.exec(raw);
  if (swp) {
    const a = nz(swp[1]);
    const b = swp[2] ? nz(swp[2]) : null;
    return {
      kind: "pack",
      season: a,
      seasonEnd: b && a && b >= a ? b : a,
      episode: null,
      episodeEnd: null,
      absolute: null,
      absoluteEnd: null,
      date: null,
      titlePart: raw.slice(0, swp.index),
    };
  }

  // 9. "Complete First Season" / "Complete Season 1-5".
  const cs = COMPLETE_SEASON_RE.exec(raw);
  if (cs) {
    const a = /^\d+$/.test(cs[1]) ? Number(cs[1]) : SEASON_WORDS[cs[1].toLowerCase()];
    const b = cs[2] ? Number(cs[2]) : null;
    if (a) {
      return {
        kind: "pack",
        season: a,
        seasonEnd: b && b >= a ? b : a,
        episode: null,
        episodeEnd: null,
        absolute: null,
        absoluteEnd: null,
        date: null,
        titlePart: raw.slice(0, cs.index),
      };
    }
  }

  // 10. Whole-series packs: "The Complete Series" / "Complete Collection".
  if (COMPLETE_SERIES_RE.test(raw)) {
    return { kind: "pack", season: 1, seasonEnd: 99, episode: null, episodeEnd: null, absolute: null, absoluteEnd: null, date: null, titlePart: raw.slice(0, COMPLETE_SERIES_RE.exec(raw)?.index ?? 0) || raw };
  }

  // 11. Standalone "S01" season-pack token.
  const sp = SXX_PACK_RE.exec(raw);
  if (sp) {
    const a = nz(sp[1]);
    return {
      kind: "pack",
      season: a,
      seasonEnd: a,
      episode: null,
      episodeEnd: null,
      absolute: null,
      absoluteEnd: null,
      date: null,
      titlePart: raw.slice(0, sp.index),
    };
  }

  // 12. Absolute (anime) numbering — LAST resort, every guarded form.
  //     v48: RANGE batches first ("- 29-38" / "[29-38]" — one torrent with
  //     episodes 29 through 38), then the single-number forms.
  const hash = ABS_HASH_RE.exec(raw);
  if (hash) {
    const n = nz(hash[1]);
    if (n !== null && n > 0) {
      return { kind: "absolute", season: null, seasonEnd: null, episode: null, episodeEnd: null, absolute: n, absoluteEnd: null, date: null, titlePart: raw.slice(0, hash.index) };
    }
  }
  const range = ABS_RANGE_RE.exec(raw);
  if (range) {
    const a = nz(range[1]);
    const b = nz(range[2]);
    if (a !== null && a > 0 && b !== null && b > a && !isYearLike(b)) {
      return { kind: "absolute", season: null, seasonEnd: null, episode: null, episodeEnd: null, absolute: a, absoluteEnd: b, date: null, titlePart: raw.slice(0, range.index) };
    }
  }
  const cjk = ABS_CJK_RE.exec(raw);
  if (cjk) {
    const n = nz(cjk[1]);
    if (n !== null && n > 0 && !isYearLike(n)) {
      return { kind: "absolute", season: null, seasonEnd: null, episode: null, episodeEnd: null, absolute: n, absoluteEnd: null, date: null, titlePart: raw.slice(0, cjk.index) };
    }
  }
  for (const re of [ABS_DASH_RE, ABS_BRACKETS_RE, ABS_BRACKET_RE, ABS_PAREN_RE, ABS_END_RE]) {
    const m = re.exec(raw);
    if (!m) continue;
    const n = nz(m[1]);
    if (n === null || n === 0 || isYearLike(n)) continue;
    return { kind: "absolute", season: null, seasonEnd: null, episode: null, episodeEnd: null, absolute: n, absoluteEnd: null, date: null, titlePart: raw.slice(0, m.index) };
  }

  return NONE(raw);
}

// ---------------------------------------------------------------------------
// query parsing (the smart fallback for any client that only sends a string)

/** Splits "Show Name s01e05" → { title: "Show Name", season: 1, episode: 5 }.
 *  Also understands "1x05" and a trailing "S01". Used by SearchTitles so the
 *  filter works even from a plain search box, and by structured adapters that
 *  want the clean title for their tvsearch endpoints. */
export function splitQueryEpisode(query: string): { title: string; season: number | null; episode: number | null } {
  const q = String(query ?? "").trim();
  if (!q) return { title: q, season: null, episode: null };

  const se = /\bs(\d{1,2})[\s._-]*e(\d{1,3})$/i.exec(q) || SXXEYY_RE.exec(q);
  if (se) {
    return { title: q.slice(0, se.index).trim(), season: nz(se[1]), episode: nz(se[2]) };
  }
  const xy = XYY_RE.exec(q);
  if (xy) return { title: q.slice(0, xy.index).trim(), season: nz(xy[1]), episode: nz(xy[2]) };
  // v48 hybrid: "Frieren S2 - 10" — the anime form that lost the "E".
  // Year-like followers ("Show S01 2024") stay a title, not an episode.
  const hy = SXX_NUM_RE.exec(q);
  if (hy) {
    const s = nz(hy[1]);
    const e = nz(hy[2]);
    if (s && e && e > 0 && !isYearLike(Number(hy[2]))) {
      return { title: q.slice(0, hy.index).trim(), season: s, episode: e };
    }
  }
  // Trailing "S01" only — not an inner token ("S.W.A.T 2017" stays a title).
  const sp = /\bs(\d{1,2})$/i.exec(q);
  if (sp) return { title: q.slice(0, sp.index).trim(), season: nz(sp[1]), episode: null };
  return { title: q, season: null, episode: null };
}

// ---------------------------------------------------------------------------
// matcher

export interface EpisodeWant {
  title: string;
  season?: number;    // 0 = specials
  episode?: number;
  /** Episode airdate "YYYY-MM-DD" (daily-show date matching). */
  airDate?: string;
  /** Anime flat number, when the client can compute it from season lengths. */
  absolute?: number;
}

export interface EpisodeMatchResult {
  bucket: "exact" | "pack";
  /** "exact" | "range" | "absolute" | "date" | "special" | "season" | "pack" */
  match: string;
  label?: string;
}

/** Does `p` (parsed release) satisfy `want`? null = no match, drop the row. */
export function matchEpisode(p: EpisodeInfo, want: EpisodeWant): EpisodeMatchResult | null {
  const wSeason = want.season ?? null;
  const wEpisode = want.episode ?? null;

  // Specials.
  if (p.kind === "special") {
    if (wSeason === 0 && (wEpisode == null || p.episode == null || p.episode === wEpisode)) {
      return { bucket: "exact", match: "special" };
    }
    return null;
  }

  // Date-based daily shows.
  if (p.kind === "date") {
    if (want.airDate && p.date === want.airDate) return { bucket: "exact", match: "date" };
    return null;
  }

  // Anime absolute numbering.
  if (p.kind === "absolute") {
    const a = p.absolute;
    const aEnd = p.absoluteEnd ?? a; // v48: range batches ("- 29-38") carry an end
    if (a != null) {
      if (want.absolute != null && want.absolute >= a && want.absolute <= (aEnd ?? a)) {
        return {
          bucket: "exact",
          match: p.absoluteEnd && p.absoluteEnd !== a ? "range" : "absolute",
          label: p.absoluteEnd && p.absoluteEnd !== a ? `#${a}-${p.absoluteEnd}` : `#${a}`,
        };
      }
      // Fallback when the client could not compute an absolute number: a
      // first-season click (or an episode-only want) may still be numbered
      // absolutely by the release. Season-2+ wants must NOT fall back —
      // "S02E05" is rarely "#05" (Sonarr maps absolutes through TVDB first).
      if (wEpisode != null && wEpisode >= a && wEpisode <= (aEnd ?? a) && (wSeason == null || wSeason === 1)) {
        return {
          bucket: "exact",
          match: p.absoluteEnd && p.absoluteEnd !== a ? "range" : "absolute",
          label: p.absoluteEnd && p.absoluteEnd !== a ? `#${a}-${p.absoluteEnd}` : `#${a}`,
        };
      }
    }
    return null;
  }

  // Packs (one season or a range). The wanted season must be covered.
  if (p.kind === "pack") {
    if (wSeason != null && p.season != null && wSeason >= p.season && wSeason <= (p.seasonEnd ?? p.season)) {
      return {
        bucket: "pack",
        match: "pack",
        label: p.seasonEnd && p.seasonEnd !== p.season ? `S${p.season}-S${p.seasonEnd}` : `S${p.season}`,
      };
    }
    if (wSeason == null && wEpisode == null) return null;
    return null;
  }

  // Specific episode.
  if (p.kind === "episode") {
    // Season check: skip only when the release carries no season (bare "E05").
    if (p.season != null && wSeason != null && p.season !== wSeason) return null;
    if (p.episode == null) return null;
    if (wEpisode != null) {
      const end = p.episodeEnd ?? p.episode;
      if (wEpisode >= p.episode && wEpisode <= end) {
        return {
          bucket: "exact",
          match: p.episodeEnd ? "range" : "exact",
          label: p.episodeEnd && p.episodeEnd !== p.episode ? `E${p.episode}-E${p.episodeEnd}` : undefined,
        };
      }
      return null;
    }
    // Season-only want: every episode of the wanted season is a match.
    if (wSeason != null && p.season === wSeason) return { bucket: "exact", match: "season" };
    return null;
  }

  return null;
}

// ---------------------------------------------------------------------------
// the filter (SearchTitles episode mode)

/** Input row for filterEpisodeResults — the merged shape from index.ts. */
export interface FilterableRow {
  releaseName: string;
  season: number | null;
  episode: number | null;
}

export interface FilteredRow<T> {
  row: T;
  match: string;
  label?: string;
  season: number | null;
  episode: number | null;
}

/** Smart post-filter: keeps only releases that really contain the clicked
 *  episode, splits season packs into their own bucket, and drops everything
 *  else — including releases whose show title does not match. `rows` must
 *  already be merged + scored. */
export function filterEpisodeResults<T extends FilterableRow>(
  rows: T[],
  want: EpisodeWant,
): { releases: FilteredRow<T>[]; packs: FilteredRow<T>[] } {
  const releases: FilteredRow<T>[] = [];
  const packs: FilteredRow<T>[] = [];
  const w = { ...want };

  for (const row of rows) {
    // Subtitle-only torrents (.srt/.ass/…) contain the episode but nothing
    // watchable — the acquire pipeline would download a text file. Drop them.
    if (/\.(srt|vtt|ass|ssa|sub|idx)$/i.test(row.releaseName.trim())) continue;
    let p = parseReleaseEpisode(row.releaseName);
    // Sources that carry structured episode data (EZTV) are trusted when the
    // name itself carries no marker at all.
    if (p.kind === "none" && (row.season != null || row.episode != null)) {
      p = {
        kind: row.season != null && row.episode != null ? "episode" : row.season != null ? "pack" : p.kind,
        season: row.season,
        seasonEnd: row.season,
        episode: row.episode,
        episodeEnd: null,
        absolute: null,
        absoluteEnd: null,
        date: null,
        titlePart: row.releaseName,
      };
    }

    // Title safety: the wanted title must live in the title region of the
    // release (or the full name for "none"-kind rows we synthesized above).
    const titleRegion = p.titlePart && p.titlePart.trim() ? p.titlePart : row.releaseName;
    if (w.title && !titleTokensIncluded(w.title, titleRegion)) continue;

    const m = matchEpisode(p, w);
    if (!m) continue;

    const entry: FilteredRow<T> = {
      row,
      match: m.match,
      label: m.label,
      season: p.kind === "pack" ? p.season : p.season ?? row.season,
      episode: p.episode ?? row.episode,
    };
    if (m.bucket === "pack") packs.push(entry);
    else releases.push(entry);
  }

  return { releases, packs };
}
