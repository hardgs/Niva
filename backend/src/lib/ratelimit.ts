// Application-level rate limits (UPDATE 7g) — counters in the D1 kv table
// (`v1:ratelimit:{route}:{profile}:{window}`), TTL = the window itself.
// Cloudflare Rate Limiting Rules (dashboard) cover the per-IP layer; these
// counters cover the per-account layer. Full list in docs/OPS.md.

import type { Env } from "../env";
import { ConnectError, json } from "../http";
import { kvIncr } from "./kv";

export interface RateRule {
  limit: number;
  windowSeconds: number;
}

export const RATE_RULES: Record<string, RateRule> = {
  "/api/import/letterboxd": { limit: 5, windowSeconds: 3600 },
  "/api/import/trakt": { limit: 10, windowSeconds: 3600 },
  "/api/trakt/sync": { limit: 30, windowSeconds: 3600 },
  "/api/playlists/suggest": { limit: 20, windowSeconds: 3600 },
  "/api/auth/password": { limit: 10, windowSeconds: 600 },
  "/api/export": { limit: 3, windowSeconds: 86400 },
  "/api/decide": { limit: 30, windowSeconds: 3600 },
  "/api/backup/encrypted": { limit: 10, windowSeconds: 86400 },
  "report": { limit: 5, windowSeconds: 86400 },
  "/api/transcript-search": { limit: 120, windowSeconds: 3600 },
  "/api/dict/lookup": { limit: 300, windowSeconds: 3600 },
  // v47: the 18-indexer search fan-out and profile switching both got caps.
  // Search: 60 distinct queries / 10 min per account is far above any human
  // typing rhythm but stops query enumeration (IP bans, subrequest ceiling).
  "SearchTitles": { limit: 60, windowSeconds: 600 },
  // PIN check: 4-digit PINs are ~10k guesses — PBKDF2 is slow but not slow
  // enough for an unthrottled endpoint. 10 attempts / 10 min.
  "SwitchProfile": { limit: 10, windowSeconds: 600 },
};

function windowStart(nowMs: number, windowSeconds: number): number {
  return Math.floor(nowMs / (windowSeconds * 1000));
}

/** Increments the counter for `rule` and returns the current count. */
export async function rateHit(env: Env, rule: string, actor: string): Promise<number> {
  const def = RATE_RULES[rule];
  if (!def) return 0;
  const window = windowStart(Date.now(), def.windowSeconds);
  const key = `v1:ratelimit:${rule}:${actor}:${window}`;
  return kvIncr(env, key, { ttlSeconds: def.windowSeconds * 2 });
}

/** Throws a Connect 429 (with Retry-After) when the limit is exceeded. */
export async function enforceRateLimit(env: Env, rule: string, actor: string): Promise<void> {
  const def = RATE_RULES[rule];
  if (!def) return;
  const count = await rateHit(env, rule, actor);
  if (count > def.limit) {
    throw new RateLimitError(def, count);
  }
}

export class RateLimitError extends ConnectError {
  constructor(
    public rule: RateRule,
    public count: number,
  ) {
    super("resource_exhausted", `rate limit exceeded — retry in at most ${rule.windowSeconds}s`);
    this.name = "RateLimitError";
  }
}

/** 429 response with Retry-After, matching the Connect error body shape. */
export function rateLimitResponse(err: RateLimitError): Response {
  return json(
    { code: "resource_exhausted", message: err.message, retryAfter: err.rule.windowSeconds },
    429,
    { "retry-after": String(err.rule.windowSeconds) },
  );
}
