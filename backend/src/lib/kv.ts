// D1-backed key/value store, TTL semantics and feature flags (UPDATE 0).
//
// Niva binds NO Cloudflare KV — every "kv" in Niva is the D1 `kv` table.
//  - Values are JSON envelopes `{v, exp}` (exp = epoch ms or null).
//  - Rows never auto-expire in SQLite: kvGet treats expired rows as a miss and
//    deletes them lazily; the hourly cron (scheduled()) sweeps in batches.
//  - Payloads above KV_MAX_BYTES are refused with a typed error so callers
//    (e.g. the cache layer) can pass through uncached (D1 statement limit).
//  - Legacy raw rows written before this module (the sealed Drive refresh
//    token, the Drive folder id) keep working: they are returned as-is.

import type { Env } from "../env";

export const KV_MAX_BYTES = 90 * 1024; // D1 statements cap out around ~100 KB
export const FLAGS_KEY = "v1:flags:global";
const SWEEP_BATCH = 500;

/** Typed error thrown by kvPut when a payload exceeds the D1 statement budget. */
export class KvPayloadTooLarge extends Error {
  constructor(
    public key: string,
    public bytes: number,
  ) {
    super(`kv payload too large (${bytes} > ${KV_MAX_BYTES} bytes): ${key}`);
    this.name = "KvPayloadTooLarge";
  }
}

interface Envelope {
  v: unknown;
  exp: number | null;
}

function encodeEnvelope(value: unknown, ttlSeconds?: number): string {
  const exp = ttlSeconds && ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : null;
  return JSON.stringify({ v: value, exp } satisfies Envelope);
}

function decodeEnvelope(raw: string): Envelope | null {
  try {
    const parsed = JSON.parse(raw) as Partial<Envelope>;
    if (parsed !== null && typeof parsed === "object" && "v" in parsed && "exp" in parsed) {
      return parsed as Envelope;
    }
  } catch {
    /* not JSON — legacy raw row */
  }
  return null;
}

// ------------------------------------------------------------------ core API

export async function kvGet<T>(env: Env, key: string): Promise<T | null> {
  const row = await env.DB.prepare("SELECT value FROM kv WHERE key = ?").bind(key).first<{ value: string }>();
  const raw = row?.value;
  if (raw === undefined || raw === null) return null;
  const envelope = decodeEnvelope(raw);
  if (!envelope) {
    // Legacy raw row (sealed Drive token / folder id) — return as-is.
    try {
      return JSON.parse(raw) as T;
    } catch {
      return raw as unknown as T;
    }
  }
  if (envelope.exp !== null && envelope.exp <= Date.now()) {
    await kvDel(env, key); // lazy delete
    return null;
  }
  return envelope.v as T;
}

export async function kvPut(env: Env, key: string, value: unknown, opts: { ttlSeconds?: number } = {}): Promise<void> {
  const encoded = encodeEnvelope(value, opts.ttlSeconds);
  if (encoded.length > KV_MAX_BYTES) throw new KvPayloadTooLarge(key, encoded.length);
  await env.DB.prepare(
    "INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  )
    .bind(key, encoded, Date.now())
    .run();
}

export async function kvDel(env: Env, key: string): Promise<void> {
  await env.DB.prepare("DELETE FROM kv WHERE key = ?").bind(key).run();
}

/** Read-modify-write counter. Good enough for per-window rate counters: the
 *  window is already encoded in the key, so a lost race only resets a bucket. */
export async function kvIncr(env: Env, key: string, opts: { ttlSeconds: number }): Promise<number> {
  const current = await kvGet<number>(env, key);
  const next = (typeof current === "number" && Number.isFinite(current) ? current : 0) + 1;
  await kvPut(env, key, next, { ttlSeconds: opts.ttlSeconds });
  return next;
}

// ------------------------------------------------------------------ flags

/** Feature flags live in the D1 kv table under `v1:flags:global`
 *  (JSON object {flag: bool}). Flags default OFF when key or flag is absent. */
export async function getFlags(env: Env): Promise<Record<string, boolean>> {
  const flags = await kvGet<Record<string, unknown>>(env, FLAGS_KEY);
  if (!flags || typeof flags !== "object") return {};
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(flags)) out[k] = v === true;
  return out;
}

export async function isEnabled(env: Env, flag: string): Promise<boolean> {
  const flags = await getFlags(env);
  return flags[flag] === true;
}

export async function setFlag(env: Env, flag: string, on: boolean): Promise<void> {
  const flags = await getFlags(env);
  flags[flag] = on;
  await kvPut(env, FLAGS_KEY, flags);
}

// ------------------------------------------------------------------ sweep

/** Deletes expired envelope rows in batches (hourly cron). Envelope rows carry
 *  `exp` (epoch ms); raw legacy rows never match. Returns rows deleted. */
export async function sweepExpiredKv(env: Env): Promise<number> {
  let total = 0;
  // Hard loop bound keeps a single sweep well under the cron time budget.
  for (let i = 0; i < 40; i++) {
    const res = await env.DB.prepare(
      `DELETE FROM kv WHERE key IN (
         SELECT key FROM kv
          WHERE json_valid(value)
            AND json_type(value) = 'object'
            AND json_extract(value, '$.exp') IS NOT NULL
            AND CAST(json_extract(value, '$.exp') AS INTEGER) <= ?
          LIMIT ${SWEEP_BATCH}
       )`,
    )
      .bind(Date.now())
      .run();
    const n = res.meta?.changes ?? 0;
    total += n;
    if (n < SWEEP_BATCH) break;
  }
  return total;
}
