// Per-profile player settings + small kv-backed preferences (UPDATE 6).
// Everything lives in the D1 kv table under `v1:profile:{id}:…` keys.

import type { Env } from "../env";
import { kvGet, kvPut } from "./kv";

export interface PlayerSettings {
  default_speed?: number;          // 0.5–3 (default 1)
  auto_skip_intro?: boolean;       // default false
  skip_silence?: boolean;          // default false
  loudness_normalize?: boolean;    // default false (native only)
  audio_preference?: "original" | "dub" | "ask";
  smart_speed_rewatch?: boolean;   // default false
  skip_watched_scenes?: boolean;   // default false
  max_bandwidth_kbps?: number;     // 0 = unlimited (native only)
  auto_subtitle_update?: boolean;  // default true
  dim_known_words?: boolean;       // default false (UPDATE 12)
  replay_behavior?: "seek_and_pause" | "loop" | "slow_replay";
  subtitle_style?: string;         // "minimal" | "cinema" | "accessible" | "custom"
  subtitle_style_custom?: Record<string, unknown>;
}

export function playerSettingsKey(profileId: string): string {
  return `v1:profile:${profileId}:player_settings`;
}

export async function getPlayerSettings(env: Env, profileId: string): Promise<PlayerSettings> {
  const stored = await kvGet<PlayerSettings>(env, playerSettingsKey(profileId));
  return stored && typeof stored === "object" ? stored : {};
}

export async function patchPlayerSettings(env: Env, profileId: string, patch: PlayerSettings): Promise<PlayerSettings> {
  const current = await getPlayerSettings(env, profileId);
  const next: PlayerSettings = { ...current, ...patch };
  await kvPut(env, playerSettingsKey(profileId), next);
  return next;
}

// ------------------------------------------------------------------ specific keys

export function subtitleOffsetKey(profileId: string, titleId: string, lang: string): string {
  return `v1:profile:${profileId}:subtitle_offset:${titleId}:${lang}`;
}

export function scenePrefsKey(profileId: string, imdbId: string): string {
  return `v1:profile:${profileId}:scene_prefs:${imdbId}`;
}

export function audioPrefKey(profileId: string, titleId: string): string {
  return `v1:profile:${profileId}:audio_pref:${titleId}`;
}

export function downloadQuotaKey(profileId: string): string {
  return `v1:profile:${profileId}:download_quota_bytes`;
}

export function downloadMaxResolutionKey(profileId: string): string {
  return `v1:profile:${profileId}:download_max_resolution`;
}

export function autoDownloadLeavingKey(profileId: string): string {
  return `v1:profile:${profileId}:auto_download_leaving`;
}

export const DEFAULT_DOWNLOAD_QUOTA_BYTES = 32 * 1024 * 1024 * 1024; // 32 GB
