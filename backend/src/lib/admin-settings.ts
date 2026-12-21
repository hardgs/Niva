// Admin-controlled server settings (v11). Stored in the D1 kv table so no new
// migration is needed: one settings object + one small {userId: status} map.
import type { Env } from "../env";
import { kvGet, kvPut } from "./kv";

export type SignupMode = "open" | "approval" | "closed";
export interface AdminSettings {
  signupMode: SignupMode; // who may create an account themselves
  maxUsers: number;       // 0 = unlimited
}
export type UserStatus = "pending" | "disabled";

const SETTINGS_KEY = "v1:admin:settings";
const STATUS_KEY = "v1:admin:user_status";

export async function getAdminSettings(env: Env): Promise<AdminSettings> {
  const stored = (await kvGet<Partial<AdminSettings>>(env, SETTINGS_KEY)) ?? {};
  const fallback: SignupMode = env.ALLOW_SIGNUP === "true" ? "open" : "closed";
  const mode = stored.signupMode;
  return {
    signupMode: mode === "open" || mode === "approval" || mode === "closed" ? mode : fallback,
    maxUsers: Number.isFinite(stored.maxUsers) && (stored.maxUsers as number) > 0 ? Math.floor(stored.maxUsers as number) : 0,
  };
}

export async function putAdminSettings(env: Env, patch: Record<string, unknown>): Promise<AdminSettings> {
  const cur = await getAdminSettings(env);
  const next: AdminSettings = { ...cur };
  if (patch.signupMode !== undefined) {
    if (patch.signupMode !== "open" && patch.signupMode !== "approval" && patch.signupMode !== "closed") {
      throw new Error("signupMode must be open, approval or closed");
    }
    next.signupMode = patch.signupMode;
  }
  if (patch.maxUsers !== undefined) {
    const n = Number(patch.maxUsers);
    if (!Number.isFinite(n) || n < 0 || n > 100000) throw new Error("maxUsers must be 0 (unlimited) or a positive number");
    next.maxUsers = Math.floor(n);
  }
  await kvPut(env, SETTINGS_KEY, next);
  return next;
}

export async function getStatusMap(env: Env): Promise<Record<string, UserStatus>> {
  return (await kvGet<Record<string, UserStatus>>(env, STATUS_KEY)) ?? {};
}

export async function setUserStatus(env: Env, userId: string, status: UserStatus | null): Promise<void> {
  const map = await getStatusMap(env);
  if (status) map[userId] = status;
  else delete map[userId];
  await kvPut(env, STATUS_KEY, map);
}

/** Sign every device of this user out (used when disabling or resetting a password). */
export async function revokeAllSessions(env: Env, userId: string): Promise<void> {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").bind(now, userId),
    env.DB.prepare("UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").bind(now, userId),
  ]);
}
