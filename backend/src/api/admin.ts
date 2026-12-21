// Admin dashboard API (v11). Session-authenticated: the signed-in library admin
// (see isDriveAdmin) can read the overview and moderate reports from the apps.
// The ADMIN_TOKEN header (x-niva-admin) keeps working for curl / ops scripts.
import type { Env } from "../env";
import { json } from "../http";
import { requireUser } from "../auth/session";
import { getDriveAccessToken, getDriveUsage, isDriveAdmin } from "../drive";
import { computeOpsMetrics } from "../lib/ops";
import { getAdminSettings, getStatusMap, putAdminSettings, revokeAllSessions, setUserStatus } from "../lib/admin-settings";
import { timingSafeEq } from "../util";
import { insertPasswordUser, setUserPassword } from "./credentials";

const NO_STORE = { "cache-control": "no-store" };

/** True for the operator token OR a signed-in library admin. */
export async function adminAccess(req: Request, env: Env): Promise<boolean> {
  // Timing-safe compare (v12 fix) — same semantics as ===, incl. empty token.
  if (env.ADMIN_TOKEN && timingSafeEq(req.headers.get("x-niva-admin") ?? "", env.ADMIN_TOKEN)) return true;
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
    // v17: storage is per user — the overview shows the ADMIN's own Drive
    // quota (the person looking at this dashboard).
    const adminUser = await requireUser(env, req);
    drive = await getDriveUsage(await getDriveAccessToken(env, adminUser.user.id));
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
    "SELECT id, provider, provider_uid AS username, name, created_at, last_login_at FROM users ORDER BY created_at ASC LIMIT 500",
  ).all<{ id: string }>();
  const status = await getStatusMap(env);
  let you = "";
  try { you = (await requireUser(env, req)).user.id; } catch { /* token access */ }
  const users = (rows.results ?? []).map((u) => ({ ...u, status: status[u.id] ?? "active", you: u.id === you }));
  return json({ users }, 200, NO_STORE);
}

// GET /api/admin/settings · POST /api/admin/settings {signupMode?, maxUsers?}
export async function handleAdminSettings(req: Request, env: Env): Promise<Response> {
  if (!(await adminAccess(req, env))) return json({ code: "permission_denied", message: "Admin only" }, 403);
  if (req.method === "POST") {
    const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    try {
      return json({ settings: await putAdminSettings(env, b) }, 200, NO_STORE);
    } catch (e) {
      return json({ code: "invalid_argument", message: (e as Error).message }, 400);
    }
  }
  return json({ settings: await getAdminSettings(env) }, 200, NO_STORE);
}

// POST /api/admin/users/create {username, password, approved?}
export async function handleAdminCreateUser(req: Request, env: Env): Promise<Response> {
  if (!(await adminAccess(req, env))) return json({ code: "permission_denied", message: "Admin only" }, 403);
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const username = String(b.username ?? "").trim().toLowerCase();
  const password = String(b.password ?? "");
  if (!/^[a-z0-9_.-]{3,32}$/.test(username)) return json({ code: "invalid_argument", message: "Username: 3-32 letters, digits, . _ -" }, 400);
  if (password.length < 10 || password.length > 128) return json({ code: "invalid_argument", message: "Password: 10-128 characters" }, 400);
  const taken = await env.DB.prepare("SELECT id FROM users WHERE provider = 'password' AND provider_uid = ?").bind(username).first();
  if (taken) return json({ code: "already_exists", message: "That username is taken" }, 409);
  const id = await insertPasswordUser(env, username, password);
  return json({ ok: true, id, username }, 200, NO_STORE);
}

// POST /api/admin/users/:id/(approve|disable|enable|reset-password)
export async function handleAdminUserAction(req: Request, env: Env, id: string, action: string): Promise<Response> {
  if (!(await adminAccess(req, env))) return json({ code: "permission_denied", message: "Admin only" }, 403);
  const target = await env.DB.prepare("SELECT id FROM users WHERE id = ?").bind(id).first();
  if (!target) return json({ code: "not_found", message: "No such account" }, 404);
  if (action === "approve" || action === "enable") {
    await setUserStatus(env, id, null);
    return json({ ok: true, status: "active" }, 200, NO_STORE);
  }
  if (action === "disable") {
    try {
      if ((await requireUser(env, req)).user.id === id) return json({ code: "failed_precondition", message: "You cannot disable your own account" }, 400);
    } catch { /* token access */ }
    await setUserStatus(env, id, "disabled");
    await revokeAllSessions(env, id);
    return json({ ok: true, status: "disabled" }, 200, NO_STORE);
  }
  if (action === "reset-password") {
    const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const password = String(b.password ?? "");
    if (password.length < 10 || password.length > 128) return json({ code: "invalid_argument", message: "Password: 10-128 characters" }, 400);
    await setUserPassword(env, id, password);
    await revokeAllSessions(env, id);
    return json({ ok: true }, 200, NO_STORE);
  }
  return json({ code: "invalid_argument", message: "Unknown action" }, 400);
}

// GET /api/auth/config — public: lets sign-in screens show or hide "Create account".
export async function handleAuthConfig(env: Env): Promise<Response> {
  const total = (await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first<{ n: number }>().catch(() => null))?.n ?? 0;
  const s = await getAdminSettings(env);
  const full = s.maxUsers > 0 && total >= s.maxUsers;
  const signup = total === 0 ? "open" : full ? "closed" : s.signupMode;
  return json({ signup }, 200, NO_STORE);
}
