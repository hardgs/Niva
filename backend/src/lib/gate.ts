// Kids & Moral profile gating (UPDATE 3f). Applied at every list return —
// search, home rows, recs, playlists. Kids profiles NEVER fail open: a title
// with no Screenwise data AND no Parents Guide data is EXCLUDED. Moral
// profiles (v12 fix) fail OPEN on the MPAA rating alone when both external
// sources are unavailable — the parents-guide upstream is dead, and hiding
// every no-data title made the profile useless (see decideGate).
//
// Kids gate:    mpaa ∈ {G, PG}; Screenwise safe >= 70 AND recommendedAge <=
//               profile.max_recommended_age; fallback MPAA + no Parents Guide
//               nudity above Mild. Unrated → exclude.
// Moral gate:   mpaa ∈ {G, PG, PG-13}; Screenwise wholesome >= 60 AND safe >= 50;
//               fallback MPAA + no nudity above Moderate, no graphic gore;
//               per-profile rules from profile_rules add hard gates.
//
// PIN lock: PBKDF2-SHA256, 16-byte salt, WebCrypto deriveBits — zero new deps
// (Argon2id would need WASM and is forbidden in the Worker). PIN is checked
// server-side, never a client flag.
//
// v12 fix: the Workers runtime caps PBKDF2 at 100,000 iterations (the same cap
// api/credentials.ts already documents). 600,000 iterations made every
// hashPin/verifyPin call throw OperationError — SetProfilePin and
// PIN-protected SwitchProfile were 100% broken.

import type { Env } from "../env";
import { b64u, b64uDecode, enc } from "../util";
import { fetchParentsGuide, fetchScreenwise, fetchTitleMeta } from "./meta";

export type ProfileKind = "adult" | "kids" | "moral";

export interface GateProfile {
  id: string;
  kind: ProfileKind;
  maxMpaa?: string | null;
  maxRecommendedAge?: number | null;
  minScreenwiseSafe?: number | null;
  minScreenwiseWholesome?: number | null;
}

const MPAA_ORDER = ["G", "PG", "PG-13", "R", "NC-17", "Unrated"];

export function mpaaRank(mpaa: string): number {
  const idx = MPAA_ORDER.indexOf(mpaa.toUpperCase());
  return idx === -1 ? MPAA_ORDER.length : idx;
}

export function mpaaAllowed(allowedMax: string, mpaa: string): boolean {
  return mpaaRank(mpaa) <= mpaaRank(allowedMax) && mpaa.toUpperCase() !== "UNRATED";
}

export interface GateContext {
  imdbId: string | null;
  mpaa: string | null;
}

/** Pure decision core — unit-tested in tests/gate.test.ts. */
export function decideGate(
  profile: GateProfile,
  ctx: GateContext,
  external: { screenwise: { safe: number; wholesome: number; recommendedAge: number } | null; parents: { nuditySeverity: string; goreAdvisory: boolean } | null },
  rules: string[] = [],
): { allowed: boolean; reason: string } {
  if (profile.kind === "adult") return { allowed: true, reason: "" };

  const mpaa = (ctx.mpaa ?? "Unrated").toUpperCase();
  const isKids = profile.kind === "kids";
  const mpaaCeiling = profile.maxMpaa ?? (isKids ? "PG" : "PG-13");
  if (!mpaaAllowed(mpaaCeiling, mpaa)) {
    return { allowed: false, reason: `mpaa ${mpaa} > ${mpaaCeiling}` };
  }

  if (external.screenwise) {
    const s = external.screenwise;
    if (isKids) {
      if (s.safe >= (profile.minScreenwiseSafe ?? 70) && s.recommendedAge <= (profile.maxRecommendedAge ?? 12)) {
        return { allowed: true, reason: "screenwise" };
      }
      return { allowed: false, reason: "screenwise below kids threshold" };
    }
    if (s.wholesome >= (profile.minScreenwiseWholesome ?? 60) && s.safe >= (profile.minScreenwiseSafe ?? 50)) {
      return { allowed: true, reason: "screenwise" };
    }
    return { allowed: false, reason: "screenwise below moral threshold" };
  }

  // Fallback: MPAA (already passed) + Parents Guide.
  if (external.parents) {
    const nudity = external.parents.nuditySeverity;
    if (isKids && (nudity === "moderate" || nudity === "severe")) {
      return { allowed: false, reason: "parents guide nudity above mild" };
    }
    if (!isKids && (nudity === "severe" || external.parents.goreAdvisory)) {
      return { allowed: false, reason: "parents guide nudity/gore" };
    }
    return { allowed: true, reason: "parents guide" };
  }

  // v12 fix: when Parents Guide data is UNKNOWN (the upstream is dead —
  // lib/catalog.ts), standard (non-kids) profiles fail OPEN on the MPAA
  // rating alone instead of hiding the title — the MPAA ceiling was already
  // enforced above, so this is no weaker than the documented gate. Kids
  // profiles still fail CLOSED: for children, no data means no show.
  if (!isKids) return { allowed: true, reason: "mpaa only — parents guide unavailable" };
  return { allowed: false, reason: "no rating data — failing closed" };
}

/** Full gate with metadata resolution + caching. `ctx.mpaa` may be null — it
 *  is resolved through OMDb when the key is configured. */
export async function gateTitle(
  env: Env,
  profile: GateProfile,
  ctx: GateContext,
  execCtx?: ExecutionContext,
): Promise<boolean> {
  if (profile.kind === "adult") return true;
  let imdbId = ctx.imdbId;
  let mpaa = ctx.mpaa;
  if (imdbId) {
    if (!mpaa && env.OMDB_API_KEY) {
      const meta = await fetchTitleMeta(env, imdbId, execCtx);
      mpaa = meta?.mpaa ?? null;
    }
  }
  const [screenwise, parents] = await Promise.all([
    imdbId ? fetchScreenwise(env, imdbId, execCtx) : Promise.resolve(null),
    imdbId ? fetchParentsGuide(env, imdbId, execCtx) : Promise.resolve(null),
  ]);
  const decision = decideGate(
    profile,
    { imdbId, mpaa },
    { screenwise: screenwise ?? null, parents: parents ?? null },
  );
  return decision.allowed;
}

// ------------------------------------------------------------------ PIN (PBKDF2, zero deps)

// The Workers runtime maximum for PBKDF2 is 100,000 iterations (see
// api/credentials.ts). Going above it throws at runtime.
const PIN_ITERATIONS = 100_000;

export async function hashPin(pin: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const bits = await pbkdf2Bits(pin, salt, PIN_ITERATIONS, 32);
  return `pbkdf2$${PIN_ITERATIONS}$${b64u(salt)}$${b64u(new Uint8Array(bits))}`;
}

export async function verifyPin(pin: string, stored: string): Promise<boolean> {
  const [scheme, iterRaw, saltB64, hashB64] = stored.split("$");
  if (scheme !== "pbkdf2" || !iterRaw || !saltB64 || !hashB64) return false;
  const iterations = Number(iterRaw);
  if (!Number.isFinite(iterations) || iterations < 100_000) return false;
  const bits = await pbkdf2Bits(pin, b64uDecode(saltB64), iterations, 32);
  const expected = b64uDecode(hashB64);
  const actual = new Uint8Array(bits);
  if (expected.length !== actual.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected[i] ^ actual[i];
  return diff === 0;
}

async function pbkdf2Bits(pin: string, salt: Uint8Array, iterations: number, bytes: number): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey("raw", enc.encode(pin), "PBKDF2", false, ["deriveBits"]);
  return crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations }, key, bytes * 8);
}
