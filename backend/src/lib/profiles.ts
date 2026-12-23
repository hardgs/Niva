// v53: every account needs a real default profile.
//
// Before this, signup created zero profiles. The web UI showed a synthetic
// "Main" row with id "", and profile-scoped RPCs stored favorites / history /
// watchlist rows with profile_id = ''. As soon as the user created a real
// profile and switched to it, those rows disappeared from view.
//
// ensureDefaultProfile() returns the user's first profile id and creates a
// "Main" profile when none exists. On creation it also adopts any legacy
// profile_id = '' rows into the new profile (same user only).
import type { Env } from "../env";

export const DEFAULT_PROFILE_NAME = "Main";

// Only tables that are keyed by BOTH user_id and profile_id.
const LEGACY_TABLES = ["favorites", "watch_history", "watchlist", "playlists", "title_ratings"];

export async function ensureDefaultProfile(env: Env, user: { id: string }): Promise<string> {
  const first = await env.DB.prepare(
    "SELECT id FROM profiles WHERE user_id = ? ORDER BY created_at ASC LIMIT 1",
  )
    .bind(user.id)
    .first<{ id: string }>();
  if (first?.id) return first.id;

  const id = crypto.randomUUID();
  const now = Date.now();
  const stmts = [
    env.DB.prepare(
      "INSERT INTO profiles (id, user_id, name, avatar, is_kid, kind, created_at) VALUES (?, ?, ?, '', 0, 'adult', ?)",
    ).bind(id, user.id, DEFAULT_PROFILE_NAME, now),
  ];
  for (const table of LEGACY_TABLES) {
    stmts.push(
      env.DB.prepare(`UPDATE ${table} SET profile_id = ? WHERE user_id = ? AND profile_id = ''`).bind(id, user.id),
    );
  }
  // Two concurrent first requests can both insert; the second SELECT below
  // returns the oldest row, so both callers converge on one profile.
  await env.DB.batch(stmts);
  const winner = await env.DB.prepare(
    "SELECT id FROM profiles WHERE user_id = ? ORDER BY created_at ASC LIMIT 1",
  )
    .bind(user.id)
    .first<{ id: string }>();
  return winner?.id ?? id;
}
