// POST /internal/job-update — runner -> worker callback.
//
// Auth: HMAC-SHA256 over the raw body in base64url, header x-nova-signature.
// Runners compute:  printf '%s' "$body" | openssl dgst -sha256 -binary
//                     -hmac "$NOVA_INTERNAL_SECRET" | openssl base64 -A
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
//   "result": { ... }   // stored verbatim on the job row
// }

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
  result?: Record<string, unknown>;
  title?: {
    name?: string;
    year?: number;
    kind?: string;
    releases?: ReleaseJSON[];
  };
}

const VALID_STATUS = new Set(["queued", "running", "done", "failed", "cancelled"]);
const VALID_STAGE = new Set(["search", "acquire", "transcribe", "translate", "sync", "mirror", "finalize"]);

async function upsertTitle(env: Env, title: NonNullable<InternalUpdate["title"]>): Promise<string> {
  const name = title.name ?? "";
  if (!name) return "";
  const year = Math.trunc(title.year ?? 0);
  const kind = title.kind ?? "movie";

  const existing = await env.DB.prepare("SELECT id, releases FROM titles WHERE name = ? AND year = ?")
    .bind(name, year)
    .first<{ id: string; releases: string }>();

  let releases: ReleaseJSON[] = [];
  try {
    const parsed = JSON.parse(existing?.releases ?? "[]");
    if (Array.isArray(parsed)) releases = parsed as ReleaseJSON[];
  } catch {
    releases = [];
  }

  for (const r of title.releases ?? []) {
    if (!r.releaseName) continue;
    const dupe = releases.some(
      (x) => x.releaseName === r.releaseName && (x.infohash ?? "") === (r.infohash ?? ""),
    );
    if (!dupe) releases.push(r);
  }

  if (existing) {
    await env.DB.prepare("UPDATE titles SET releases = ?, kind = ? WHERE id = ?")
      .bind(JSON.stringify(releases), kind, existing.id)
      .run();
    return existing.id;
  }

  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO titles (id, name, year, kind, releases, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(id, name, year, kind, JSON.stringify(releases), Date.now())
    .run();
  return id;
}

export async function handleInternalUpdate(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") {
    return json({ code: "unimplemented", message: "POST only" }, 405);
  }

  const raw = await req.text();
  const sig = req.headers.get("x-nova-signature") ?? "";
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

  let titleId = update.titleId ?? "";
  if (update.title?.name) {
    titleId = await upsertTitle(env, update.title);
  }

  if (update.jobId) {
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
      await env.DB.prepare(`UPDATE jobs SET ${sets.join(", ")} WHERE id = ?`).bind(...binds, update.jobId).run();
    }
  }

  return json({ ok: true, titleId });
}
