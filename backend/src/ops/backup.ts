// Nightly D1 → Google Drive backup (UPDATE 7e) + retention.
//
//  - Exports D1 tables to the Drive folder "Niva Backups/" (created through
//    the existing drive.file OAuth session — an ensureRootFolder sibling) as
//    JSONL: users, profiles, watch_history, title_ratings, watchlist,
//    favorites, playlists, playlist_items, profile_rules, profile_badges, kv
//    (sealed Drive refresh token included — ciphertext only; a restore needs
//    the original JWT_SECRET, documented in docs/OPS.md), drive_files.
//    Skip refresh_tokens, skip jobs.
//  - Backups are tiny JSONL metadata — Drive's 750 GB/day upload cap is
//    irrelevant; media is never re-uploaded.
//  - Retention: 30 daily + 12 monthly; the cron deletes older Drive files
//    itself.
//  - Restore: `npm run restore -- --date=YYYY-MM-DD` (dry-run by default)
//    downloads via GET /api/ops/backup?date=… (ADMIN_TOKEN) and applies with
//    wrangler d1 execute --remote.

import type { Env } from "../env";
import { ensureRootFolder, ensureSubFolder, getDriveAccessToken, listDriveFolder, deleteDriveFile, uploadDriveText } from "../drive";
import { consoleLogLine } from "../lib/ops";

const BACKUP_TABLES = [
  "users",
  "profiles",
  "watch_history",
  "title_ratings",
  "watchlist",
  "favorites",
  "playlists",
  "playlist_items",
  "profile_rules",
  "profile_badges",
  "kv",
  "drive_files",
] as const;

const DAILY_KEEP = 30;
const MONTHLY_KEEP = 12;

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function dailyName(now: Date): string {
  return `daily-${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}.jsonl`;
}

function monthlyName(now: Date): string {
  return `monthly-${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}.jsonl`;
}

/** v47: keyset pagination — the old `LIMIT 5000` silently truncated any
 *  table past 5000 rows (watch_history gets there first), so every nightly
 *  backup lost rows without anyone noticing. Walks by rowid in chunks. */
async function dumpTable(env: Env, table: string, chunk = 500): Promise<string[]> {
  const out: string[] = [];
  let lastRowid = 0;
  for (;;) {
    const rows = await env.DB
      .prepare(`SELECT rowid AS _rowid, * FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT ?`)
      .bind(lastRowid, chunk)
      .all<Record<string, unknown>>();
    const batch = rows.results ?? [];
    if (!batch.length) break;
    for (const { _rowid, ...row } of batch) {
      lastRowid = Math.max(lastRowid, Number(_rowid) || 0);
      out.push(JSON.stringify({ table, row }));
    }
    if (batch.length < chunk) break;
  }
  return out;
}

/** Runs the nightly backup. Returns the written file name + row count. */
export async function runNightlyBackup(env: Env): Promise<{ name: string; rows: number; monthly: boolean } | null> {
  const token = await getDriveAccessToken(env, null, { fresh: true }).catch(() => null);
  if (!token) {
    consoleLogLine({ level: "warn", msg: "backup skipped", reason: "drive not connected" });
    return null;
  }
  const root = await ensureRootFolder(env, token, null);
  const folder = await ensureSubFolder(env, token, root, "Niva Backups");

  const lines: string[] = [];
  let rows = 0;
  for (const table of BACKUP_TABLES) {
    const dumped = await dumpTable(env, table).catch(() => [] as string[]);
    lines.push(...dumped);
    rows += dumped.length;
  }
  const now = new Date();
  const manifest = JSON.stringify({ table: "_manifest", row: { rows, tables: BACKUP_TABLES, ts: now.getTime(), version: 1 } });
  const content = `${manifest}\n${lines.join("\n")}\n`;

  // Daily file; on the 1st of the month also write a monthly snapshot.
  await uploadDriveText(token, { name: dailyName(now), content, mimeType: "application/jsonl", parents: [folder] });
  let monthly = false;
  if (now.getUTCDate() === 1) {
    await uploadDriveText(token, { name: monthlyName(now), content, mimeType: "application/jsonl", parents: [folder] });
    monthly = true;
  }

  await enforceRetention(token, folder).catch(() => {
    /* retention is best-effort */
  });
  return { name: dailyName(now), rows, monthly };
}

async function enforceRetention(token: string, folderId: string): Promise<void> {
  const files = await listDriveFolder(token, folderId);
  const dailies = files
    .filter((f) => /^daily-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f.name))
    .sort((a, b) => b.name.localeCompare(a.name));
  const monthlies = files
    .filter((f) => /^monthly-\d{4}-\d{2}\.jsonl$/.test(f.name))
    .sort((a, b) => b.name.localeCompare(a.name));
  for (const f of [...dailies.slice(DAILY_KEEP), ...monthlies.slice(MONTHLY_KEEP)]) {
    await deleteDriveFile(token, f.id);
  }
}

/** Admin download of a specific backup (GET /api/ops/backup?date=YYYY-MM-DD). */
export async function fetchBackupFile(env: Env, date: string): Promise<Response> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return Response.json({ code: "invalid_argument", message: "date must be YYYY-MM-DD" }, { status: 400 });
  }
  const token = await getDriveAccessToken(env, null, { fresh: true }).catch(() => null);
  if (!token) return Response.json({ code: "unavailable", message: "Google Drive is not connected" }, { status: 503 });
  const root = await ensureRootFolder(env, token, null);
  const folder = await ensureSubFolder(env, token, root, "Niva Backups");
  const files = await listDriveFolder(token, folder);
  const hit = files.find((f) => f.name === `daily-${date}.jsonl` || f.name === `monthly-${date.slice(0, 7)}.jsonl`);
  if (!hit) return Response.json({ code: "not_found", message: `no backup for ${date}` }, { status: 404 });
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(hit.id)}?alt=media`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!res.ok || !res.body) return Response.json({ code: "unavailable", message: `Drive read failed (${res.status})` }, { status: 502 });
  return new Response(res.body, {
    headers: {
      "content-type": "application/jsonl",
      "content-disposition": `attachment; filename="niva-backup-${date}.jsonl"`,
      "cache-control": "no-store",
    },
  });
}
