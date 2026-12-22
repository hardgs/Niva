// POST /internal/job-update — runner -> worker callback.
//
// Auth: HMAC-SHA256 over the raw body in base64url, header x-niva-signature.
// Runners compute:  printf '%s' "$body" | openssl dgst -sha256 -binary
//                     -hmac "$NIVA_INTERNAL_SECRET" | openssl base64 -A
//                     | tr '+/' '-_' | tr -d '='
//
// Body (camelCase):
// {
//   "jobId": "...", "status": "running", "stage": "acquire", "progress": 0.4,
//   "detail": "aria2: 42%", "error": "",
//   "title": { "name": "...", "year": 2021, "kind": "movie",
//              "releases": [{ releaseName, source, sizeBytes, seeders,
//                             magnet, infohash, score, reasons,
//                             file?, hasSubtitle? }] },
//   "files": [{ "name": "Movie.2021.mp4", "driveId": "<Google Drive file id>", "size": 123 }],
//   "result": { ... }   // stored verbatim on the job row
// }

import { parseEpisodes, canonicalSeries } from "./lib/episodes";
import { jobLog } from "./jobs/log";
import type { Env } from "./env";
import { json } from "./http";
import { hmacB64u, timingSafeEq } from "./util";
import type { ReleaseJSON } from "./rpc/api";

interface InternalUpdate {
  jobId?: string;
  status?: string;
  stage?: string;
  progress?: number;
  detail?: string;
  error?: string;
  titleId?: string;
  files?: { name?: string; driveId?: string; size?: number }[];
  result?: Record<string, unknown>;
  title?: {
    name?: string;
    year?: number;
    kind?: string;
    releases?: ReleaseJSON[];
    imdbId?: string;
    mpaa?: string;
    runtimeMinutes?: number;
    parsedSeason?: number | null;
    parsedEpisode?: number | null;
    chapters?: { start_ms?: number; end_ms?: number; title?: string }[];
    hdrFormat?: "hdr10" | "hdr10+" | "dolby_vision" | null;
  };
}

const VALID_STATUS = new Set(["queued", "running", "done", "failed", "cancelled"]);
const VALID_STAGE = new Set(["search", "acquire", "transcribe", "translate", "sync", "mirror", "finalize"]);

async function upsertTitle(env: Env, title: NonNullable<InternalUpdate["title"]>): Promise<string> {
  if (!title.name) return "";
  const rel = title.releases?.[0]?.releaseName ?? "";
  const ep = parseEpisodes(rel);
  let poster = "";
  if (ep) {
    const c = await canonicalSeries(env, ep.series || title.name);
    title = { ...title, name: c.name, year: c.year, kind: "series", ...(c.imdbId ? { imdbId: c.imdbId } : {}) };
    poster = c.poster;
  }
  const name = title.name ?? "";
  const year = Math.trunc(title.year ?? 0);
  const kind = title.kind ?? "movie";

  // Extra metadata the runner reports from ffprobe (UPDATE 6g/6o/3b): MKV
  // chapters, HDR format, season/episode parsed from the release name.
  // Built as {col, val} pairs with every value bound as a parameter, so the
  // INSERT and DO UPDATE arms share one code path and the bind count always
  // matches the placeholder count (a literal like 'release_name' is a bound
  // value, never inlined SQL).
  const extra: { col: string; val: string | number | null }[] = [];
  if (typeof title.imdbId === "string" && /^tt\d+$/.test(title.imdbId)) {
    extra.push({ col: "imdb_id", val: title.imdbId });
  }
  if (typeof title.mpaa === "string" && title.mpaa) {
    extra.push({ col: "mpaa", val: title.mpaa });
  }
  if (typeof title.runtimeMinutes === "number" && title.runtimeMinutes > 0) {
    extra.push({ col: "runtime_minutes", val: Math.trunc(title.runtimeMinutes) });
  }
  if (title.parsedSeason != null || title.parsedEpisode != null) {
    extra.push({ col: "parsed_season", val: title.parsedSeason ?? null });
    extra.push({ col: "parsed_episode", val: title.parsedEpisode ?? null });
    extra.push({ col: "season_episode_source", val: "release_name" });
  }
  if (Array.isArray(title.chapters) && title.chapters.length > 0) {
    const chapters = title.chapters
      .filter((c) => Number.isFinite(Number(c.start_ms)) && Number.isFinite(Number(c.end_ms)))
      .slice(0, 200)
      .map((c) => ({ start_ms: Number(c.start_ms), end_ms: Number(c.end_ms), title: String(c.title ?? "") }));
    extra.push({ col: "chapters", val: JSON.stringify(chapters) });
  }
  if (title.hdrFormat) {
    extra.push({ col: "hdr_format", val: title.hdrFormat });
  }

  // v12 fix: the old SELECT-then-INSERT raced between concurrent job runners —
  // two runners could both see "no row" and both INSERT, one dying on the
  // UNIQUE(name,year) constraint (the whole /internal/job-update call 500'd).
  // One atomic INSERT … ON CONFLICT(name,year) DO UPDATE instead; the row id
  // (fresh or existing) comes back via RETURNING. Releases are merged in a
  // second step below — deliberately NOT inside the DO UPDATE, so a racing
  // loser cannot clobber the winner's stored releases with its own empty read.
  const id = crypto.randomUUID();
  const cols = extra.map((e) => e.col);
  const row = await env.DB.prepare(
    `INSERT INTO titles (id, name, year, kind, releases, created_at${cols.length ? `, ${cols.join(", ")}` : ""})
     VALUES (?, ?, ?, ?, ?, ?${", ?".repeat(cols.length)})
     ON CONFLICT(name, year) DO UPDATE SET kind = excluded.kind${extra.length ? `, ${extra.map((e) => `${e.col} = excluded.${e.col}`).join(", ")}` : ""}
     RETURNING id`,
  )
    .bind(id, name, year, kind, "[]", Date.now(), ...extra.map((e) => e.val))
    .first<{ id: string }>();
  const titleId = row?.id ?? "";
  if (!titleId) return "";
  if (poster) await env.DB.prepare("UPDATE titles SET poster_url = ? WHERE id = ? AND poster_url = ''").bind(poster, titleId).run();

  // Merge this job's releases into the row that now certainly exists
  // (read-merge-write — the same last-writer-wins semantics the old UPDATE
  // path had, minus the UNIQUE(name,year) crash on the insert arm).
  const stored = await env.DB.prepare("SELECT releases FROM titles WHERE id = ?")
    .bind(titleId)
    .first<{ releases: string }>();
  let releases: ReleaseJSON[] = [];
  try {
    const parsed = JSON.parse(stored?.releases ?? "[]");
    if (Array.isArray(parsed)) releases = parsed as ReleaseJSON[];
  } catch {
    releases = [];
  }

  for (const r of title.releases ?? []) {
    if (!r.releaseName) continue;
    const idx = releases.findIndex(
      (x) => x.releaseName === r.releaseName && (x.infohash ?? "") === (r.infohash ?? ""),
    );
    if (idx === -1) releases.push(r);
    else releases[idx] = { ...releases[idx], ...r }; // UPDATE 13: re-acquiring a
    // release refreshes file / hasSubtitle / tracks instead of leaving the
    // stale row behind (the old skip-if-dupe could never update a release).
  }

  await env.DB.prepare("UPDATE titles SET releases = ? WHERE id = ?")
    .bind(JSON.stringify(releases), titleId)
    .run();
  return titleId;
}

export async function handleInternalUpdate(req: Request, env: Env, execCtx?: ExecutionContext): Promise<Response> {
  if (req.method !== "POST") {
    return json({ code: "unimplemented", message: "POST only" }, 405);
  }

  const raw = await req.text();
  const sig = req.headers.get("x-niva-signature") ?? "";
  const expected = await hmacB64u(env.INTERNAL_HMAC_SECRET, raw);
  if (!sig || !timingSafeEq(sig, expected)) {
    return json({ code: "unauthenticated", message: "bad signature" }, 401);
  }

  let update: InternalUpdate;
  try {
    update = JSON.parse(raw) as InternalUpdate;
  } catch {
    return json({ code: "invalid_argument", message: "body is not valid JSON" }, 400);
  }

  const now = Date.now();

  // A cancelled job accepts nothing more; the runner reads this and stops.
  if (update.jobId) {
    const cur = await env.DB.prepare("SELECT status FROM jobs WHERE id = ?").bind(update.jobId).first<{ status: string }>();
    if (!cur || cur.status === "cancelled") return json({ ok: true, cancelled: true });
    if (update.status) {
      const log = (update as { log?: unknown }).log;
      const line = [update.stage, update.status, update.detail, update.error].filter(Boolean).join(" · ");
      await jobLog(env, update.jobId, typeof log === "string" && log ? `${line}\n${log.slice(-5000)}` : line);
    }
  }

  let titleId = update.titleId ?? "";
  if (update.title?.name) {
    titleId = await upsertTitle(env, update.title);
  }

  // Drive file ids reported by the runner after uploading (media + every
  // extracted track + subtitle sidecars — UPDATE 13 raised the cap from 20 to
  // 64 because one release can carry a dozen tracks).
  if (titleId && Array.isArray(update.files)) {
    // v17 per-user storage: the runner uploaded into the JOB OWNER's Drive —
    // record it so /stream/*, subtitle tools and /internal/drive-session can
    // proxy/resolve with THAT account's token (NULL → legacy library owner).
    let ownerId: string | null = null;
    if (update.jobId) {
      const job = await env.DB.prepare("SELECT user_id FROM jobs WHERE id = ?")
        .bind(update.jobId)
        .first<{ user_id: string }>();
      ownerId = job?.user_id ?? null;
    }
    const stmts: D1PreparedStatement[] = [];
    for (const f of update.files.slice(0, 64)) {
      if (!f.name || f.name.includes("/") || !f.driveId || !/^[A-Za-z0-9_-]{10,}$/.test(f.driveId)) continue;
      const size = Math.max(0, Math.trunc(Number(f.size) || 0));
      stmts.push(
        env.DB.prepare(
          "INSERT INTO drive_files (title_id, file, drive_id, size, owner, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(title_id, file) DO UPDATE SET drive_id = excluded.drive_id, size = excluded.size, owner = excluded.owner",
        ).bind(titleId, f.name, f.driveId, size, ownerId, now),
      );
    }
    if (stmts.length > 0) await env.DB.batch(stmts);
  }

  // A subtitle-only job reports no release, so flag the matching one here.
  const srts = (update.files ?? []).map((f) => f.name ?? "").filter((n) => n.endsWith(".srt"));
  if (titleId && update.status === "done" && srts.length) {
    const row = await env.DB.prepare("SELECT releases FROM titles WHERE id = ?").bind(titleId).first<{ releases: string }>();
    const list = JSON.parse(row?.releases || "[]") as ReleaseJSON[];
    for (const r of list) {
      const stem = r.file?.replace(/\.[^.]+$/, "");
      if (stem && srts.includes(`${stem}.srt`)) r.hasSubtitle = true;
    }
    await env.DB.prepare("UPDATE titles SET releases = ? WHERE id = ?").bind(JSON.stringify(list), titleId).run();
  }

  if (update.jobId) {
    // v47 fix (CRITICAL): the acquire workflow's final "done" job reports
    // `finalize done 1.0 "library updated"` for EVERY matrix leg — including
    // the legs that hit a Drive 403 upload quota and reported themselves as
    // `mirror queued "Drive upload quota reached — retrying tomorrow"`.
    // The unconditional upsert used to overwrite `queued` with `done`, which
    // made the nightly quota re-dispatcher (`WHERE status = 'queued' AND
    // detail LIKE '%quota%'`) permanently unable to match — the whole
    // "quota → retry next day" design was dead on arrival. A `done` report
    // now CANNOT overwrite a quota-deferred or cancelled job.
    if (update.status === "done") {
      const current = await env.DB.prepare("SELECT status, detail FROM jobs WHERE id = ?").bind(update.jobId).first<{ status: string; detail: string }>();
      if (current && current.status === "queued" && String(current.detail ?? "").includes("quota")) {
        console.log(JSON.stringify({ level: "info", msg: "job-update suppressed", jobId: update.jobId, reason: "quota-deferred — staying queued for the nightly retry" }));
        return json({ ok: true, suppressed: true });
      }
    }
    const sets: string[] = [];
    const binds: (string | number)[] = [];
    if (update.status && VALID_STATUS.has(update.status)) {
      sets.push("status = ?");
      binds.push(update.status);
      if (update.status === "done") sets.push("progress = 1");
    }
    if (update.stage && VALID_STAGE.has(update.stage)) {
      sets.push("stage = ?");
      binds.push(update.stage);
    }
    if (typeof update.progress === "number" && Number.isFinite(update.progress)) {
      sets.push("progress = ?");
      binds.push(Math.min(Math.max(update.progress, 0), 1));
    }
    if (typeof update.detail === "string") {
      sets.push("detail = ?");
      binds.push(update.detail.slice(0, 500));
    }
    if (typeof update.error === "string") {
      sets.push("error = ?");
      binds.push(update.error.slice(0, 500));
    }
    if (typeof update.result === "object" && update.result !== null) {
      sets.push("result = ?");
      binds.push(JSON.stringify(update.result).slice(0, 8000));
    }
    if (titleId) {
      sets.push("title_id = ?");
      binds.push(titleId);
    }
    if (sets.length > 0) {
      sets.push("updated_at = ?");
      binds.push(now);
      await env.DB.prepare(`UPDATE jobs SET ${sets.join(", ")} WHERE id = ? AND status != 'cancelled'`).bind(...binds, update.jobId).run();
    }

    // Source health (UPDATE 6f): green on the latest success, amber when the
    // latest attempt failed but the title has historical success, red when no
    // source has ever worked.
    if (titleId && update.status) {
      if (update.status === "done") {
        await env.DB.prepare("UPDATE titles SET source_health = 'green', last_source_check_at = ? WHERE id = ?").bind(now, titleId).run();
      } else if (update.status === "failed") {
        await env.DB.prepare(
          "UPDATE titles SET source_health = CASE WHEN source_health = 'green' THEN 'amber' ELSE 'red' END, last_source_check_at = ? WHERE id = ?",
        )
          .bind(now, titleId)
          .run();
      }
    }

    // Subtitle-update notifications (UPDATE 6n): when a subtitle job
    // finishes for a title someone already has in watchlist / favorites /
    // recent history, enqueue a "better subtitles available" chip.
    if (titleId && update.status === "done" && (update.files ?? []).some((f) => (f.name ?? "").endsWith(".srt"))) {
      const profiles = await env.DB.prepare(
        `SELECT DISTINCT p.id FROM profiles p WHERE p.id IN (
           SELECT profile_id FROM watchlist WHERE title_id = ?
           UNION SELECT profile_id FROM favorites WHERE title_id = ?
           UNION SELECT profile_id FROM watch_history WHERE title_id = ? AND updated_at > ?
         )`,
      )
        .bind(titleId, titleId, titleId, now - 30 * 86400_000)
        .all<{ id: string }>();
      for (const p of profiles.results ?? []) {
        await env.DB.prepare(
          "INSERT INTO notifications (id, profile_id, kind, title_id, payload, created_at) VALUES (?, ?, 'subtitle_update_available', ?, ?, ?)",
        )
          .bind(crypto.randomUUID(), p.id, titleId, JSON.stringify({ subtitle: true }), now)
          .run()
          .catch(() => {
            /* duplicate — fine */
          });
      }
    }

    // UPDATE 8: fan the update out through the JobHub DO (200 ms instead of
    // the old 2 s poll). D1 stays the source of truth; the DO is only the
    // notification channel. A DO failure is non-fatal — clients reconnect and
    // fall back to GET /api/jobs?since=…
    if (env.JOB_HUB && update.status) {
      const job = await env.DB.prepare("SELECT user_id FROM jobs WHERE id = ?").bind(update.jobId).first<{ user_id: string }>();
      if (job?.user_id) {
        execCtx?.waitUntil(
          (async () => {
            try {
              const stub = env.JOB_HUB!.get(env.JOB_HUB!.idFromName(job.user_id));
              await stub.fetch("https://do/notify", { method: "POST", body: raw });
            } catch {
              /* D1 write already landed — polling fallback covers it */
            }
          })(),
        );
      }
    }
  }

  return json({ ok: true, titleId });
}
