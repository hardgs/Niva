// Smart cleanup: suggest Drive files to remove. Admin only; deletes one title per explicit request.
import type { Env } from "../env";
import { json } from "../http";
import { requireUser } from "../auth/session";
import { getDriveAccessToken, getDriveUsage, isDriveAdmin, legacyDriveOwnerId } from "../drive";

const DAY = 86400_000;

export async function handleCleanup(req: Request, env: Env): Promise<Response> {
  const { user } = await requireUser(env, req);
  if (!(await isDriveAdmin(env, user))) return json({ code: "permission_denied", message: "Admin only" }, 403);

  if (req.method === "POST") {
    if (!req.headers.get("content-type")?.includes("application/json")) return json({ code: "invalid_argument" }, 400);
    const { titleId } = (await req.json().catch(() => ({}))) as { titleId?: string };
    const files = await env.DB.prepare("SELECT file, drive_id, owner FROM drive_files WHERE title_id = ?")
      .bind(String(titleId ?? "")).all<{ file: string; drive_id: string; owner: string | null }>();

    // v17 per-user storage: every file is deleted from ITS owner's Drive.
    // Legacy rows (owner NULL) resolve to the library owner. One access token
    // per owner, resolved lazily and cached by the drive layer.
    const legacyOwner = await legacyDriveOwnerId(env);
    const tokens = new Map<string, string>();
    for (const f of files.results ?? []) {
      const owner = (f.owner ?? "").trim() || legacyOwner;
      if (!owner) continue;
      if (!tokens.has(owner)) {
        const token = await getDriveAccessToken(env, owner).catch(() => null);
        if (!token) {
          return json({ code: "unavailable", message: "That account's Google Drive is not connected — reconnect it in Settings, then retry the cleanup" }, 503);
        }
        tokens.set(owner, token);
      }
      const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(f.drive_id)}?supportsAllDrives=true`,
        { method: "DELETE", headers: { authorization: `Bearer ${tokens.get(owner)}` } });
      // Keep the record if Drive refused, so nothing is orphaned.
      if (!res.ok && res.status !== 404) return json({ code: "unavailable", message: "Drive refused the delete" }, 502);
      await env.DB.prepare("DELETE FROM drive_files WHERE title_id = ? AND file = ?").bind(titleId, f.file).run();
    }
    const row = await env.DB.prepare("SELECT releases FROM titles WHERE id = ?").bind(titleId).first<{ releases: string }>();
    if (row) {
      const releases = (JSON.parse(row.releases) as Record<string, unknown>[]).map((r) => ({ ...r, file: "", hasSubtitle: false }));
      await env.DB.prepare("UPDATE titles SET releases = ? WHERE id = ?").bind(JSON.stringify(releases), titleId).run();
    }
    return json({ ok: true });
  }

  // Never suggest anything on a watchlist, in favorites, or from a followed series.
  const rows = await env.DB.prepare(
    `SELECT t.id, t.name, SUM(d.size) AS size, MAX(d.created_at) AS added,
       (SELECT MAX(updated_at) FROM watch_history w WHERE w.title_id = t.id) AS watched
     FROM titles t JOIN drive_files d ON d.title_id = t.id
     WHERE t.followed = 0
       AND t.id NOT IN (SELECT title_id FROM watchlist)
       AND t.id NOT IN (SELECT title_id FROM favorites)
     GROUP BY t.id
     HAVING (watched IS NOT NULL AND watched < ?) OR (watched IS NULL AND added < ?)
     ORDER BY size DESC LIMIT 20`,
  ).bind(Date.now() - 30 * DAY, Date.now() - 60 * DAY).all();
  // v17: usage shown is the signed-in admin's own Drive quota.
  const ownToken = await getDriveAccessToken(env, user.id).catch(() => null);
  return json({ usage: ownToken ? await getDriveUsage(ownToken) : null, items: rows.results ?? [] }, 200, { "cache-control": "no-store" });
}
