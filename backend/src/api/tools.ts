// Player + client tools: /api/jobs fallback polling (UPDATE 8), session
// handoff (UPDATE 11), dictionary + vocabulary (UPDATE 12), subtitle pairs,
// transcript search (UPDATE 10), notifications (UPDATE 6n), title extras.

import type { Env } from "../env";
import { json } from "../http";
import { requireUser } from "../auth/session";
import { isEnabled, kvGet, kvPut } from "../lib/kv";
import { enforceRateLimit } from "../lib/ratelimit";
import { getOrFetch } from "../lib/cache";
import { ownProfile } from "./watch";
import { gateTitle } from "../lib/gate";
import { jobRowToProtoJSON } from "../rpc/api";
import { fetchDriveMedia } from "../drive";
import { uuid } from "../util";
import { getFlags } from "../lib/kv";

// ------------------------------------------------------------------ /api/jobs (UPDATE 8 fallback)

export async function handleJobsFallback(req: Request, env: Env, url: URL): Promise<Response> {
  const { user } = await requireUser(env, req);
  const since = Number(url.searchParams.get("since")) || 0;
  const rows = await env.DB.prepare(
    "SELECT id, user_id, kind, status, stage, progress, detail, error, title_id, release_name, payload, created_at, updated_at FROM jobs WHERE user_id = ? AND (? = 0 OR updated_at > ?) ORDER BY updated_at DESC LIMIT 100",
  )
    .bind(user.id, since, since)
    .all();
  // v12: emit the SAME camelCase shape as the ListJobs RPC (raw rows broke
  // the PWA jobs page: cancellable/releaseName/updatedAt read wrong keys).
  return json({ jobs: (rows.results ?? []).map((r) => jobRowToProtoJSON(r as Record<string, unknown>)), t: Date.now() }, 200, { "cache-control": "no-store" });
}

// ------------------------------------------------------------------ handoff (UPDATE 11)

// POST /api/handoff/create {titleId, state} → {code, qrPayload}
export async function handleHandoffCreate(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return json({ code: "unimplemented", message: "POST only" }, 405);
  if (!(await isEnabled(env, "flag_handoff_enabled"))) {
    return json({ code: "not_found", message: "not found" }, 404);
  }
  const { user } = await requireUser(env, req);
  const body = (await req.json().catch(() => ({}))) as { titleId?: string; state?: Record<string, unknown>; profileId?: string; deviceId?: string };
  const titleId = String(body.titleId ?? "");
  if (!titleId) return json({ code: "invalid_argument", message: "titleId is required" }, 400);
  const state = body.state && typeof body.state === "object" ? body.state : {};
  if (JSON.stringify(state).length > 4000) return json({ code: "invalid_argument", message: "state too large" }, 400);

  // 6-digit code, 90 s TTL, single use.
  const code = String(Math.floor(100000 + Math.random() * 900000));
  await env.DB.prepare(
    "INSERT INTO session_handoffs (code, source_device_id, user_id, profile_id, title_id, state_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(code, String(body.deviceId ?? "").slice(0, 64), user.id, String(body.profileId ?? ""), titleId, JSON.stringify(state), Date.now() + 90_000)
    .run();
  return json({ code, qrPayload: `niva://handoff/${code}`, expiresAt: Date.now() + 90_000 });
}

// POST /api/handoff/claim {code} → {titleId, state}; second claim → 410 Gone.
export async function handleHandoffClaim(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return json({ code: "unimplemented", message: "POST only" }, 405);
  if (!(await isEnabled(env, "flag_handoff_enabled"))) {
    return json({ code: "not_found", message: "not found" }, 404);
  }
  const { user } = await requireUser(env, req);
  const body = (await req.json().catch(() => ({}))) as { code?: string; deviceId?: string };
  const code = String(body.code ?? "").trim();
  if (!/^\d{6}$/.test(code)) return json({ code: "invalid_argument", message: "code must be 6 digits" }, 400);

  const row = await env.DB.prepare("SELECT * FROM session_handoffs WHERE code = ?").bind(code).first<{
    code: string;
    user_id: string;
    title_id: string;
    state_json: string;
    expires_at: number;
    claimed_by_device_id: string | null;
    source_device_id: string;
  }>();
  if (!row || row.user_id !== user.id) return json({ code: "gone", message: "handoff code is invalid or expired" }, 410);
  if (row.claimed_by_device_id !== null) return json({ code: "gone", message: "handoff code already used" }, 410);
  if (row.expires_at < Date.now()) return json({ code: "gone", message: "handoff code expired" }, 410);

  const claimed = await env.DB.prepare(
    "UPDATE session_handoffs SET claimed_by_device_id = ? WHERE code = ? AND claimed_by_device_id IS NULL",
  )
    .bind(String(body.deviceId ?? "").slice(0, 64), code)
    .run();
  if ((claimed.meta?.changes ?? 0) === 0) return json({ code: "gone", message: "handoff code already used" }, 410);
  await env.DB.prepare("DELETE FROM session_handoffs WHERE code = ?").bind(code).run();

  // "Continued on <device>" toast on the source device (via the JobHub DO).
  if (env.JOB_HUB) {
    try {
      const stub = env.JOB_HUB.get(env.JOB_HUB.idFromName(row.user_id));
      void stub.fetch("https://do/broadcast", {
        method: "POST",
        body: JSON.stringify({ type: "handoff_claimed", code, at: Date.now() }),
      }).catch(() => {
        /* toast is best-effort */
      });
    } catch {
      /* DO unavailable — the source device just misses the toast */
    }
  }

  return json({ titleId: row.title_id, state: JSON.parse(row.state_json || "{}") });
}

// ------------------------------------------------------------------ dictionary (UPDATE 12b)

interface DictEntry {
  word: string;
  lemma: string;
  definition: string;
  partOfSpeech: string;
  source: string;
}

export function porterStem(word: string): string {
  // Light English stemmer (Porter-style suffix stripping, ~50 lines).
  const w = word.toLowerCase();
  if (w.length < 4) return w;
  let out = w.replace(/(sses|ies)$/, (m) => (m === "ies" ? "i" : "ss")).replace(/(ss)$/, "ss").replace(/([^s])s$/, "$1");
  if (/(ll)$/.test(out) && out.length > 4) out = out.slice(0, -1);
  if (/eed$/.test(out)) {
    out = out.replace(/eed$/, "ee");
  } else if (/(ed|ing)$/.test(out)) {
    const stem = out.replace(/(ed|ing)$/, "");
    if (stem.length >= 3 && /[aeiou]/.test(stem)) {
      out = stem.replace(/(at|bl|iz)$/, "$1e").replace(/([^aeiou])\1$/, "$1");
    }
  }
  out = out
    .replace(/(ational)$/, "ate").replace(/(izer)$/, "ize").replace(/(tional)$/, "tion")
    .replace(/(enci)$/, "ence").replace(/(anci)$/, "ance")
    .replace(/(fulness)$/, "ful").replace(/(iveness)$/, "ive").replace(/(ousness)$/, "ous")
    .replace(/(aliti|alize)$/, "al").replace(/([^aeiou])y$/, "$1i");
  return out || w;
}

// GET /api/dict/lookup?word=&lang= — English via dictionaryapi.dev, others via
// the Wiktionary REST API. kv cache 30 days. Full dictionary NEVER loaded
// into the Worker (docs/DECISIONS.md).
export async function handleDictLookup(req: Request, env: Env, url: URL): Promise<Response> {
  const { user } = await requireUser(env, req);
  const word = (url.searchParams.get("word") ?? "").trim().toLowerCase().slice(0, 40);
  const lang = (url.searchParams.get("lang") ?? "en").trim().slice(0, 5) || "en";
  if (!/^[a-zA-Z\u00c0-\u024f'-]+$/.test(word)) return json({ code: "invalid_argument", message: "word is required" }, 400);
  await enforceRateLimit(env, "/api/dict/lookup", user.id);

  const entry = await getOrFetch(
    env,
    `v1:dict:${lang}:${encodeURIComponent(word)}`,
    30 * 24 * 3600,
    async (): Promise<DictEntry | null> => {
      if (lang === "en") {
        try {
          const res = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`, {
            signal: AbortSignal.timeout(8000),
          });
          if (res.ok) {
            const data = (await res.json()) as { word?: string; meanings?: { partOfSpeech?: string; definitions?: { definition?: string }[] }[] }[];
            const first = data?.[0];
            const meaning = first?.meanings?.[0];
            if (first?.word) {
              return {
                word: first.word,
                lemma: porterStem(word),
                definition: String(meaning?.definitions?.[0]?.definition ?? "").slice(0, 300),
                partOfSpeech: String(meaning?.partOfSpeech ?? ""),
                source: "dictionaryapi.dev",
              };
            }
          }
        } catch {
          /* fall through */
        }
      }
      try {
        const res = await fetch(
          `https://${lang}.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(word)}`,
          { signal: AbortSignal.timeout(8000), headers: { accept: "application/json" } },
        );
        if (res.ok) {
          const data = (await res.json()) as Record<string, { partOfSpeech?: string; definitions?: { definition?: string }[] }[]>;
          const group = data?.[lang]?.[0] ?? Object.values(data ?? {})[0]?.[0];
          const def = group?.definitions?.[0]?.definition ?? "";
          if (def) {
            return {
              word,
              lemma: word,
              definition: def.replace(/<[^>]+>/g, "").slice(0, 300),
              partOfSpeech: String(group?.partOfSpeech ?? ""),
              source: "wiktionary",
            };
          }
        }
      } catch {
        /* fall through */
      }
      return null;
    },
    { namespace: "v1:dict" },
  );
  if (!entry) return json({ code: "not_found", message: "no definition found" }, 404);
  return json(entry);
}

// ------------------------------------------------------------------ vocabulary (UPDATE 12b)

// POST /api/vocab — set a word's known/learning/unknown state.
export async function handleVocabSet(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return json({ code: "unimplemented", message: "POST only" }, 405);
  const { user } = await requireUser(env, req);
  const body = (await req.json().catch(() => ({}))) as { profileId?: string; language?: string; lemma?: string; state?: string };
  const lemma = String(body.lemma ?? "").trim().toLowerCase().slice(0, 40);
  const state = String(body.state ?? "");
  const language = (String(body.language ?? "en").slice(0, 5)) || "en";
  if (!lemma || !["known", "learning", "unknown"].includes(state)) {
    return json({ code: "invalid_argument", message: "lemma and state (known|learning|unknown) are required" }, 400);
  }
  const profileId = await ownProfile(env, user, String(body.profileId ?? ""));
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO profile_vocab (profile_id, language, lemma, state, seen_count, first_seen_at, last_seen_at)
     VALUES (?, ?, ?, ?, 1, ?, ?)
     ON CONFLICT(profile_id, language, lemma) DO UPDATE SET state = excluded.state, seen_count = seen_count + 1, last_seen_at = excluded.last_seen_at`,
  )
    .bind(profileId, language, lemma, state, now, now)
    .run();
  return json({ ok: true });
}

// GET /api/vocab/export?language=en — CSV (Anki-friendly; no direct Anki export).
export async function handleVocabExport(req: Request, env: Env, url: URL): Promise<Response> {
  const { user } = await requireUser(env, req);
  const language = url.searchParams.get("language") ?? "en";
  const profileId = await ownProfile(env, user, url.searchParams.get("profile_id") ?? "");
  const rows = await env.DB.prepare(
    "SELECT lemma, state, seen_count, first_seen_at, last_seen_at FROM profile_vocab WHERE profile_id = ? AND language = ? ORDER BY lemma ASC LIMIT 5000",
  )
    .bind(profileId, language)
    .all();
  // v47: lemmas are user-authored text — a value like `=HYPERLINK(...)` used
  // to become a live spreadsheet formula on import. Quote every field and
  // neutralize formula-leading characters (= + - @ per OWASP CSV guidance).
  const cell = (v: unknown): string => {
    const s = String(v ?? "");
    return '"' + (/^[=+\-@\t\r]/.test(s) ? "'" + s : s).replace(/"/g, '""') + '"';
  };
  const csv = [
    "lemma,state,seen_count,first_seen_at,last_seen_at",
    ...(rows.results ?? []).map((r) =>
      [cell(r.lemma), cell(r.state), cell(r.seen_count), cell(r.first_seen_at), cell(r.last_seen_at)].join(","),
    ),
  ].join("\n");
  return new Response(csv, {
    headers: { "content-type": "text/csv", "content-disposition": `attachment; filename="niva-vocab-${language}.csv"`, "cache-control": "no-store" },
  });
}

// ------------------------------------------------------------------ subtitle pairs (UPDATE 12a)

interface Cue {
  startMs: number;
  endMs: number;
  text: string;
}

export function parseSrt(srt: string): Cue[] {
  const cues: Cue[] = [];
  const blocks = srt.replace(/\r/g, "").split(/\n\s*\n/);
  for (const block of blocks) {
    const lines = block.split("\n");
    const timeIdx = lines.findIndex((l) => l.includes("-->"));
    if (timeIdx === -1) continue;
    const m = /(\d{2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2})[,.](\d{3})/.exec(lines[timeIdx]);
    if (!m) continue;
    const start = Number(m[1]) * 3600000 + Number(m[2]) * 60000 + Number(m[3]) * 1000 + Number(m[4]);
    const end = Number(m[5]) * 3600000 + Number(m[6]) * 60000 + Number(m[7]) * 1000 + Number(m[8]);
    const text = lines.slice(timeIdx + 1).join(" ").trim();
    if (text) cues.push({ startMs: start, endMs: end, text });
  }
  return cues;
}

/** Pair source/target cues whose midpoints are within 500 ms. */
export function pairCues(src: Cue[], dst: Cue[]): { startMs: number; endMs: number; srcText: string; dstText: string }[] {
  const pairs: { startMs: number; endMs: number; srcText: string; dstText: string }[] = [];
  let j = 0;
  for (const s of src) {
    const mid = (s.startMs + s.endMs) / 2;
    while (j < dst.length && (dst[j].startMs + dst[j].endMs) / 2 < mid - 500) j++;
    if (j < dst.length && Math.abs((dst[j].startMs + dst[j].endMs) / 2 - mid) <= 500) {
      pairs.push({ startMs: s.startMs, endMs: Math.max(s.endMs, dst[j].endMs), srcText: s.text, dstText: dst[j].text });
    }
  }
  return pairs;
}

async function fetchSrt(env: Env, titleId: string, file: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT drive_id, size, owner FROM drive_files WHERE title_id = ? AND file = ?")
    .bind(titleId, file)
    .first<{ drive_id: string; size: number; owner: string | null }>();
  if (!row || row.size > 2_000_000) return null;
  // v17: the file lives in its OWNER's Drive — proxy with that account's token.
  const res = await fetchDriveMedia(env, row.owner, row.drive_id);
  if (!res.ok) return null;
  return res.text();
}

// GET /api/subtitle-pairs?title_id=&file= — paired original/translated cues,
// cached in kv. When only one language exists the pairs list is empty and the
// dual-subtitle toggle disables client-side (no silent fallback to single).
export async function handleSubtitlePairs(req: Request, env: Env, url: URL): Promise<Response> {
  const { user } = await requireUser(env, req);
  const titleId = url.searchParams.get("title_id") ?? "";
  const file = url.searchParams.get("file") ?? "";
  if (!titleId || !file) return json({ code: "invalid_argument", message: "title_id and file are required" }, 400);
  const base = file.replace(/\.[^.]+$/, "");

  const key = `v1:subtitle_pairs:${titleId}:${base}`;
  const cached = await kvGet<{ pairs: { startMs: number; endMs: number; srcText: string; dstText: string }[] }>(env, key);
  if (cached && Array.isArray(cached.pairs)) {
    // Permissive by design (matches the stream-token model): subtitle text is
    // readable by any signed-in user — no per-title ownership check, same as
    // GetStreamToken. requireUser above is the only gate.
    return json(cached);
  }

  const [translated, original] = await Promise.all([fetchSrt(env, titleId, `${base}.srt`), fetchSrt(env, titleId, `${base}.orig.srt`)]);
  if (!translated || !original) {
    return json({ pairs: [], available: false });
  }
  const pairs = pairCues(parseSrt(original), parseSrt(translated));
  const payload = { pairs, available: pairs.length > 0 };
  try {
    await kvPut(env, key, payload, { ttlSeconds: 14 * 24 * 3600 });
  } catch (err) {
    // Long movies can exceed the D1 statement budget (~2000 cues) — serve
    // uncached rather than failing the request.
    if (!(err instanceof (await import("../lib/kv")).KvPayloadTooLarge)) throw err;
  }
  return json(payload);
}

// ------------------------------------------------------------------ transcript search (UPDATE 10)

// GET /api/transcript-search?q=&profile_id= — FTS5 MATCH, Kids/Moral gated,
// snippet() highlight, TTL 1 h profile-keyed cache. The client appends "*" to
// the last token for prefix matching (FTS5 default behavior).
export async function handleTranscriptSearch(req: Request, env: Env, url: URL): Promise<Response> {
  const { user } = await requireUser(env, req);
  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 120);
  if (q.length < 2) return json({ code: "invalid_argument", message: "q is required" }, 400);
  const profileId = await ownProfile(env, user, url.searchParams.get("profile_id") ?? "");
  await enforceRateLimit(env, "/api/transcript-search", user.id);

  // Guard the FTS5 query: allow AND OR NOT "phrase" and prefix* only.
  const sanitized = q.replace(/[^\w\s"*()-]/g, " ").trim();
  if (!sanitized) return json({ hits: [] });

  // v12 fix: the sanitizer still lets through malformed MATCH strings
  // (e.g. `a AND (`), which D1 turns into a 500. Fail soft to [].
  let rows: { results?: Record<string, unknown>[] };
  try {
    rows = await env.DB.prepare(
      `SELECT tr.title_id, tr.season, tr.episode, tr.start_ms, tr.end_ms, tr.text,
              snippet(transcripts_fts, 0, '<mark>', '</mark>', '…', 12) AS snippet,
              t.name, t.imdb_id, t.mpaa
         FROM transcripts_fts
         JOIN transcripts tr ON tr.rowid_id = transcripts_fts.rowid
         LEFT JOIN titles t ON t.id = tr.title_id
        WHERE transcripts_fts MATCH ?
        LIMIT 30`,
    )
      .bind(sanitized)
      .all();
  } catch {
    return json({ hits: [] });
  }

  // v12 fix: apply the profile gate — kids/moral profiles now never receive
  // transcript hits for adult-rated titles (the comment always claimed this).
  const profile = profileId
    ? await env.DB.prepare("SELECT kind FROM profiles WHERE id = ? AND user_id = ?").bind(profileId, user.id).first<{ kind: string }>()
    : null;
  const kind = profile?.kind ?? "adult";
  const hits: Record<string, unknown>[] = [];
  for (const r of rows.results ?? []) {
    if (kind !== "adult") {
      const allowed = await gateTitle(env, { id: profileId, kind: kind as "kids" | "moral" }, { imdbId: r.imdb_id ? String(r.imdb_id) : null, mpaa: r.mpaa ? String(r.mpaa) : null });
      if (!allowed) continue;
    }
    hits.push({
      titleId: String(r.title_id),
      name: String(r.name ?? ""),
      season: r.season ?? null,
      episode: r.episode ?? null,
      startMs: Number(r.start_ms ?? 0),
      endMs: Number(r.end_ms ?? 0),
      text: String(r.text ?? ""),
      snippet: String(r.snippet ?? ""),
    });
  }
  return json({ hits });
}

// ------------------------------------------------------------------ notifications (UPDATE 6n)

export async function handleListNotifications(req: Request, env: Env, url: URL): Promise<Response> {
  const { user } = await requireUser(env, req);
  const profileId = await ownProfile(env, user, url.searchParams.get("profile_id") ?? "");
  const rows = await env.DB.prepare(
    "SELECT id, kind, title_id, payload, created_at, read_at FROM notifications WHERE profile_id = ? ORDER BY created_at DESC LIMIT 50",
  )
    .bind(profileId)
    .all();
  return json({
    notifications: (rows.results ?? []).map((n) => ({
      id: String(n.id),
      kind: String(n.kind),
      titleId: String(n.title_id ?? ""),
      payload: JSON.parse(String(n.payload ?? "{}")),
      createdAt: Number(n.created_at),
      read: n.read_at !== null && n.read_at !== undefined,
    })),
  });
}

export async function handleNotificationsRead(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return json({ code: "unimplemented", message: "POST only" }, 405);
  const { user } = await requireUser(env, req);
  const body = (await req.json().catch(() => ({}))) as { profileId?: string };
  const profileId = await ownProfile(env, user, String(body.profileId ?? ""));
  await env.DB.prepare("UPDATE notifications SET read_at = ? WHERE profile_id = ? AND read_at IS NULL").bind(Date.now(), profileId).run();
  return json({ ok: true });
}

// ------------------------------------------------------------------ flags (settings UI)

export async function handleFlags(req: Request, env: Env): Promise<Response> {
  await requireUser(env, req);
  const flags = await getFlags(env);
  return json({ flags });
}

export { uuid };
