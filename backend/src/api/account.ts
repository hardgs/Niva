// Account surface (UPDATE 7): multi-device sessions, data export, ops
// metrics, admin backup download, encrypted cloud backup (ciphertext only).

import type { Env } from "../env";
import { json } from "../http";
import { requireUser } from "../auth/session";
import { enforceRateLimit } from "../lib/ratelimit";
import { computeOpsMetrics } from "../lib/ops";
import { fetchBackupFile } from "../ops/backup";
import { ensureRootFolder, ensureSubFolder, getDriveAccessToken, uploadDriveText } from "../drive";
import { ownProfile } from "./watch";
import { timingSafeEq, uuid } from "../util";

// Timing-safe compare (v12 fix): the x-niva-admin token was compared with
// ===, which leaks prefix matches under timing analysis.
export function adminOk(req: Request, env: Env): boolean {
  return !!env.ADMIN_TOKEN && timingSafeEq(req.headers.get("x-niva-admin") ?? "", env.ADMIN_TOKEN);
}

// ------------------------------------------------------------------ sessions (7c)

// GET /api/sessions — active sessions (refreshed on every rotation).
export async function handleListSessions(req: Request, env: Env): Promise<Response> {
  const { user } = await requireUser(env, req);
  const rows = await env.DB.prepare(
    "SELECT id, profile_id, ua, created_at, last_seen_at, revoked_at FROM sessions WHERE user_id = ? ORDER BY last_seen_at DESC LIMIT 100",
  )
    .bind(user.id)
    .all();
  const now = Date.now();
  return json({
    sessions: (rows.results ?? []).map((s) => ({
      id: String(s.id),
      profileId: String(s.profile_id ?? ""),
      ua: String(s.ua ?? "").slice(0, 120),
      createdAt: Number(s.created_at),
      lastSeenAt: Number(s.last_seen_at),
      revoked: s.revoked_at !== null && s.revoked_at !== undefined,
      current: false,
    })),
    now,
  });
}

// POST /api/sessions/:id/revoke
export async function handleRevokeSession(req: Request, env: Env, sessionId: string): Promise<Response> {
  const { user } = await requireUser(env, req);
  const now = Date.now();
  await env.DB.prepare("UPDATE sessions SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL")
    .bind(now, sessionId, user.id)
    .run();
  await env.DB.prepare(
    "UPDATE refresh_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL",
  )
    .bind(now, sessionId, user.id)
    .run();
  return json({ ok: true });
}

// POST /api/sessions/revoke-all — everything except the current refresh token.
export async function handleRevokeAllSessions(req: Request, env: Env): Promise<Response> {
  const { user } = await requireUser(env, req);
  const url = new URL(req.url);
  const keepId = url.searchParams.get("current") ?? "";
  const now = Date.now();
  await env.DB.prepare(
    "UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND id != ?",
  )
    .bind(now, user.id, keepId)
    .run();
  await env.DB.prepare(
    "UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND id != ?",
  )
    .bind(now, user.id, keepId)
    .run();
  return json({ ok: true });
}

// ------------------------------------------------------------------ export (7d)

// GET /api/export — one JSON bundle, works with no OAuth connected.
export async function handleExport(req: Request, env: Env): Promise<Response> {
  const { user } = await requireUser(env, req);
  await enforceRateLimit(env, "/api/export", user.id);
  const url = new URL(req.url);
  const profileId = await ownProfile(env, user, url.searchParams.get("profile_id") ?? "");

  const [profiles, history, ratings, watchlist, favorites, playlists, badges] = await Promise.all([
    env.DB.prepare("SELECT * FROM profiles WHERE user_id = ?").bind(user.id).all(),
    env.DB.prepare("SELECT * FROM watch_history WHERE user_id = ?").bind(user.id).all(),
    env.DB.prepare("SELECT * FROM title_ratings WHERE user_id = ?").bind(user.id).all(),
    env.DB.prepare("SELECT * FROM watchlist WHERE user_id = ?").bind(user.id).all(),
    env.DB.prepare("SELECT * FROM favorites WHERE user_id = ?").bind(user.id).all(),
    env.DB.prepare("SELECT * FROM playlists WHERE user_id = ?").bind(user.id).all(),
    profileId ? env.DB.prepare("SELECT * FROM profile_badges WHERE profile_id = ?").bind(profileId).all() : Promise.resolve({ results: [] }),
  ]);

  const bundle = {
    schema: "niva-export-v1",
    exported_at: Date.now(),
    profile: profileId,
    profiles: profiles.results ?? [],
    watch_history: history.results ?? [],
    title_ratings: ratings.results ?? [],
    watchlist: watchlist.results ?? [],
    favorites: favorites.results ?? [],
    playlists: playlists.results ?? [],
    badges: badges.results ?? [],
  };
  const headers: Record<string, string> = {
    "content-disposition": `attachment; filename="niva-export-${user.email.split("@")[0]}-${new Date().toISOString().slice(0, 10)}.json"`,
    "cache-control": "no-store",
  };
  return new Response(JSON.stringify(bundle), { headers: { "content-type": "application/json", ...headers } });
}

// ------------------------------------------------------------------ ops metrics (7a/7b)

// GET /api/ops/metrics — admin only (x-niva-admin header).
export async function handleOpsMetrics(req: Request, env: Env): Promise<Response> {
  if (!adminOk(req, env)) return json({ code: "permission_denied", message: "admin token required" }, 403);
  return json(await computeOpsMetrics(env), 200, { "cache-control": "no-store" });
}

// GET /api/ops/backup?date=YYYY-MM-DD — admin only.
export async function handleOpsBackup(req: Request, env: Env, url: URL): Promise<Response> {
  if (!adminOk(req, env)) return json({ code: "permission_denied", message: "admin token required" }, 403);
  return fetchBackupFile(env, url.searchParams.get("date") ?? "");
}

// ------------------------------------------------------------------ encrypted backup (7f)

// POST /api/backup/encrypted — the Worker stores CIPHERTEXT only. The client
// derives the key (Argon2id on native, PBKDF2-SHA256 on the PWA — the kdf
// name travels in the blob header) and never shares the passphrase.
export async function handleEncryptedBackup(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return json({ code: "unimplemented", message: "POST only" }, 405);
  const { user } = await requireUser(env, req);
  await enforceRateLimit(env, "/api/backup/encrypted", user.id);
  const body = (await req.json().catch(() => ({}))) as { profileId?: string; blob?: string; kdf?: string };
  const blob = String(body.blob ?? "");
  if (!blob || blob.length > 4_000_000) return json({ code: "invalid_argument", message: "blob (ciphertext) required, <= 4 MB" }, 400);
  const kdf = body.kdf === "pbkdf2" || body.kdf === "argon2id" ? body.kdf : null;
  if (!kdf) return json({ code: "invalid_argument", message: 'kdf must be "argon2id" or "pbkdf2"' }, 400);
  const profileId = await ownProfile(env, user, String(body.profileId ?? ""));

  // v17: encrypted backups go to THIS user's own Drive (their Niva Media /
  // Niva Backups folder) — storage is per user, never shared.
  const token = await getDriveAccessToken(env, user.id, { fresh: true }).catch(() => null);
  if (!token) return json({ code: "unavailable", message: "Google Drive is not connected for your account — Settings → Connect to Google, or use local export" }, 503);
  const root = await ensureRootFolder(env, token, user.id);
  const backups = await ensureSubFolder(env, token, root, "Niva Backups");
  const encrypted = await ensureSubFolder(env, token, backups, "encrypted");
  const profileFolder = await ensureSubFolder(env, token, encrypted, profileId || "main");
  await uploadDriveText(token, {
    name: "niva-backup.enc.json",
    content: blob,
    mimeType: "application/json",
    parents: [profileFolder],
  });

  // Backup-complete badge (UPDATE 6e — quiet, profile page only).
  if (profileId) {
    await env.DB.prepare(
      "INSERT INTO profile_badges (profile_id, badge_id, earned_at) VALUES (?, 'backup_complete', ?) ON CONFLICT(profile_id, badge_id) DO NOTHING",
    )
      .bind(profileId, Date.now())
      .run();
  }
  return json({ ok: true, backedUpAt: Date.now(), id: uuid() });
}
