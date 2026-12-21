// Admin dashboard API (v11). Session-authenticated: the signed-in library admin
// (see isDriveAdmin) can read the overview and moderate reports from the apps.
// The ADMIN_TOKEN header (x-niva-admin) keeps working for curl / ops scripts.
import type { Env } from "../env";
import { json } from "../http";
import { requireUser } from "../auth/session";
import { getDriveAccessToken, getDriveUsage, isDriveAdmin } from "../drive";
import { computeOpsMetrics } from "../lib/ops";

const NO_STORE = { "cache-control": "no-store" };

/** True for the operator token OR a signed-in library admin. */
export async function adminAccess(req: Request, env: Env): Promise<boolean> {
  if (env.ADMIN_TOKEN && req.headers.get("x-niva-admin") === env.ADMIN_TOKEN) return true;
  try {
    const { user } = await requireUser(env, req);
    return await isDriveAdmin(env, user);
  } catch {
    return false;
  }
}

async function count(env: Env, sql: string, ...binds: unknown[]): Promise<number> {
  try {
    const row = await env.DB.prepare(sql).bind(...binds).first<{ n: number }>();
    return row?.n ?? 0;
  } catch {
    return 0;
  }
}

// GET /api/admin/overview
export async function handleAdminOverview(req: Request, env: Env): Promise<Response> {
  if (!(await adminAccess(req, env))) return json({ code: "permission_denied", message: "Admin only" }, 403);
  const day = Date.now() - 86400_000;
  const [users, titles, files, jobsActive, jobsFailed, reportsOpen] = await Promise.all([
    count(env, "SELECT COUNT(*) AS n FROM users"),
    count(env, "SELECT COUNT(*) AS n FROM titles"),
    count(env, "SELECT COUNT(*) AS n FROM drive_files"),
    count(env, "SELECT COUNT(*) AS n FROM jobs WHERE status IN ('queued','running')"),
    count(env, "SELECT COUNT(*) AS n FROM jobs WHERE status = 'failed' AND updated_at > ?", day),
    count(env, "SELECT COUNT(*) AS n FROM content_reports WHERE status = 'open'"),
  ]);
  let storageBytes = 0;
  try {
    const r = await env.DB.prepare("SELECT COALESCE(SUM(size),0) AS n FROM drive_files").first<{ n: number }>();
    storageBytes = r?.n ?? 0;
  } catch { /* ignore */ }
  let drive: { limit?: number; usage?: number } | null = null;
  try {
    drive = await getDriveUsage(await getDriveAccessToken(env));
  } catch { /* Drive not connected yet */ }
  let metrics = null;
  try { metrics = await computeOpsMetrics(env); } catch { /* ignore */ }
  const recentJobs = await env.DB.prepare(
    "SELECT id, kind, status, stage, progress, release_name, error, updated_at FROM jobs ORDER BY updated_at DESC LIMIT 12",
  ).all().catch(() => ({ results: [] }));
  return json({
    counts: { users, titles, files, jobsActive, jobsFailed24h: jobsFailed, reportsOpen },
    storageBytes,
    drive,
    metrics,
    recentJobs: recentJobs.results ?? [],
  }, 200, NO_STORE);
}

// GET /api/admin/users — accounts (never hashes, tokens or keys)
export async function handleAdminUsers(req: Request, env: Env): Promise<Response> {
  if (!(await adminAccess(req, env))) return json({ code: "permission_denied", message: "Admin only" }, 403);
  const rows = await env.DB.prepare(
    "SELECT id, provider, provider_uid AS username, name, created_at, last_login_at FROM users ORDER BY created_at ASC LIMIT 200",
  ).all();
  return json({ users: rows.results ?? [] }, 200, NO_STORE);
}
