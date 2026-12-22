// Kids / Moral / custom profile gating.
//
// One decision pipeline for every list surface (search, home rows, recs,
// playlists, transcripts, decide-for-me).
//
// Decision order (each step can block; a later step never overrides a block):
//   1. MPAA ceiling            — always enforced, unknown rating = Unrated.
//   2. Advisory category rules — configured limits (category → max severity)
//                                are enforced INDEPENDENTLY of Screenwise. A
//                                Screenwise pass never bypasses them.
//   3. Screenwise scores       — aggregate thresholds for kids/moral.
//   4. Parents Guide           — detailed categories when Screenwise is absent.
//   5. Unknown-data policy     — "fail_closed" (kids default): missing advisory
//                                data for a required category = insufficient;
//                                "mpaa_only" (moral default): MPAA already
//                                passed, so allow.
//   6. Warning-only mode       — category / threshold violations become
//                                "allowed_with_warning" instead of "blocked".
//                                Missing data stays "insufficient" (a warning
//                                cannot be shown about data nobody has).
//
// Outcomes: allowed | blocked | allowed_with_warning | insufficient.
//
// Rules come from profiles.rules_json (object) and profile_rules rows:
//   rules_json: { "nudity": "mild", "gore": "none", "sex": "blocked",
//                 "warn": true, "unknown": "fail_closed" }
//   profile_rules rows: rule = category name ("nudity", "gore", …) or
//                       "category.nudity.max" / "warn" / "unknown",
//                       value = severity ("none"|"mild"|"moderate"|"severe"),
//                       "blocked", "true", "fail_closed", "mpaa_only".
//
// PIN lock: PBKDF2-SHA256, 16-byte salt, WebCrypto deriveBits — zero new deps.
// The Workers runtime caps PBKDF2 at 100,000 iterations; going above it throws.

import type { Env } from "../env";
import { b64u, b64uDecode, enc } from "../util";
import { fetchParentsGuide, fetchScreenwise, fetchTitleMeta } from "./meta";

export type ProfileKind = "adult" | "kids" | "moral";
export type Severity = "none" | "mild" | "moderate" | "severe" | "unknown";
export type AdvisoryCategory =
  | "nudity"
  | "sex"
  | "violence"
  | "gore"
  | "language"
  | "drugs"
  | "frightening";
export type UnknownPolicy = "fail_closed" | "mpaa_only";
export type GateOutcome = "allowed" | "blocked" | "allowed_with_warning" | "insufficient";

export const ADVISORY_CATEGORIES: AdvisoryCategory[] = [
  "nudity",
  "sex",
  "violence",
  "gore",
  "language",
  "drugs",
  "frightening",
];

export const SEVERITY_ORDER: Exclude<Severity, "unknown">[] = ["none", "mild", "moderate", "severe"];

export interface GateRules {
  /** category → maximum allowed severity. Severity "unknown" here = block if data is unknown. */
  categoryLimits: Partial<Record<AdvisoryCategory, Exclude<Severity, "unknown">>>;
  blockedCategories: AdvisoryCategory[];
  warnings: AdvisoryCategory[];
  warningOnly: boolean;
  unknownPolicy: UnknownPolicy | null;
}

export interface GateProfile {
  id: string;
  kind: ProfileKind;
  maxMpaa?: string | null;
  maxRecommendedAge?: number | null;
  minScreenwiseSafe?: number | null;
  minScreenwiseWholesome?: number | null;
  /** Parsed policy; when undefined, gateTitle() loads it from the DB by id. */
  rules?: GateRules;
  /** Profile-level override of the unknown-data policy. */
  unknownPolicy?: UnknownPolicy | null;
}

export const MPAA_ORDER = ["G", "PG", "PG-13", "R", "NC-17", "Unrated"];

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

export interface GateExternal {
  screenwise: { safe: number; wholesome: number; recommendedAge: number } | null;
  parents: {
    nuditySeverity: string;
    goreAdvisory: boolean;
    categories?: Record<string, string>;
  } | null;
}

export interface GateDecision {
  allowed: boolean;
  outcome: GateOutcome;
  reason: string;
  warnings: AdvisoryCategory[];
  categories: Record<AdvisoryCategory, Severity>;
}

export function emptyRules(): GateRules {
  return { categoryLimits: {}, blockedCategories: [], warnings: [], warningOnly: false, unknownPolicy: null };
}

function normCategory(raw: string): AdvisoryCategory | null {
  const s = raw.toLowerCase().trim();
  if ((ADVISORY_CATEGORIES as string[]).includes(s)) return s as AdvisoryCategory;
  if (s === "sexual" || s === "sexual_content" || s === "sexuality") return "sex";
  if (s === "profanity" || s === "language") return "language";
  if (s === "substance" || s === "substances" || s === "drug_use" || s === "alcohol") return "drugs";
  if (s === "blood" || s === "graphic_violence") return "gore";
  if (s === "fear" || s === "intense") return "frightening";
  return null;
}

/** Merge rules from profiles.rules_json and profile_rules rows into one policy. */
export function parseRules(rulesJson: string | null | undefined, rows: { rule: string; value: string }[] = []): GateRules {
  const rules = emptyRules();
  const entries: [string, unknown][] = [];
  if (rulesJson) {
    try {
      const obj = JSON.parse(rulesJson) as unknown;
      if (Array.isArray(obj)) {
        for (const item of obj) if (typeof item === "string") entries.push([item, "true"]);
      } else if (obj && typeof obj === "object") {
        for (const [k, v] of Object.entries(obj as Record<string, unknown>)) entries.push([k, v]);
      }
    } catch {
      /* malformed rules_json never widens access — defaults stay */
    }
  }
  for (const r of rows) entries.push([r.rule, r.value]);

  for (const [rawKey, rawVal] of entries) {
    const key = rawKey.toLowerCase().trim();
    const val = String(rawVal ?? "").toLowerCase().trim();
    if (key === "warn" || key === "warn_only" || key === "warning_only") {
      if (val === "true" || val === "1" || val === "yes") rules.warningOnly = true;
      continue;
    }
    if (key === "unknown" || key === "unknown_policy" || key === "unknown_data") {
      if (val === "fail_closed" || val === "closed") rules.unknownPolicy = "fail_closed";
      else if (val === "mpaa_only" || val === "open" || val === "fail_open") rules.unknownPolicy = "mpaa_only";
      continue;
    }
    // "category.nudity.max" / "nudity.max" / "nudity"
    let catRaw = key;
    let mode: "max" | "warn" | "block" = "max";
    if (key.startsWith("category.")) catRaw = key.slice("category.".length);
    if (catRaw.endsWith(".max")) {
      catRaw = catRaw.slice(0, -4);
      mode = "max";
    } else if (catRaw.endsWith(".warn")) {
      catRaw = catRaw.slice(0, -5);
      mode = "warn";
    } else if (catRaw.endsWith(".block")) {
      catRaw = catRaw.slice(0, -6);
      mode = "block";
    }
    const cat = normCategory(catRaw);
    if (!cat) continue;
    if (mode === "block" || val === "blocked" || val === "block" || val === "true" || val === "1") {
      if (!rules.blockedCategories.includes(cat)) rules.blockedCategories.push(cat);
      rules.categoryLimits[cat] = "none";
    } else if (mode === "warn" || val === "warn") {
      if (!rules.warnings.includes(cat)) rules.warnings.push(cat);
    } else {
      // String rule "nudity<=mild" or value severity
      const sev = val.replace(/^<=?/, "") as Exclude<Severity, "unknown">;
      if ((SEVERITY_ORDER as string[]).includes(sev)) rules.categoryLimits[cat] = sev;
    }
  }
  return rules;
}

/** Load a profile's complete gate policy (limits + rules) from D1. */
export async function loadGateProfile(env: Env, userId: string, profileId: string): Promise<GateProfile> {
  if (!profileId) return { id: "", kind: "adult", rules: emptyRules() };
  const row = await env.DB.prepare(
    "SELECT id, kind, max_mpaa, max_recommended_age, min_screenwise_safe, min_screenwise_wholesome, rules_json FROM profiles WHERE id = ? AND user_id = ?",
  )
    .bind(profileId, userId)
    .first<Record<string, unknown>>();
  if (!row) return { id: profileId, kind: "adult", rules: emptyRules() };
  const ruleRows = await env.DB.prepare("SELECT rule, value FROM profile_rules WHERE profile_id = ?")
    .bind(profileId)
    .all<{ rule: string; value: string }>()
    .catch(() => ({ results: [] as { rule: string; value: string }[] }));
  const rules = parseRules(row.rules_json ? String(row.rules_json) : null, ruleRows.results ?? []);
  const kind = row.kind === "kids" || row.kind === "moral" ? row.kind : "adult";
  return {
    id: profileId,
    kind,
    maxMpaa: row.max_mpaa ? String(row.max_mpaa) : null,
    maxRecommendedAge: row.max_recommended_age ? Number(row.max_recommended_age) : null,
    minScreenwiseSafe: row.min_screenwise_safe ? Number(row.min_screenwise_safe) : null,
    minScreenwiseWholesome: row.min_screenwise_wholesome ? Number(row.min_screenwise_wholesome) : null,
    rules,
  };
}

function normSeverity(raw: unknown): Severity {
  const s = String(raw ?? "").toLowerCase().trim();
  return (SEVERITY_ORDER as string[]).includes(s) ? (s as Exclude<Severity, "unknown">) : "unknown";
}

/** Read the per-category severities from the Parents Guide payload (with the
 *  legacy nudity/gore-only shape supported). Missing categories = unknown. */
export function advisoryCategories(guide: GateExternal["parents"]): Record<AdvisoryCategory, Severity> {
  const out = {} as Record<AdvisoryCategory, Severity>;
  for (const c of ADVISORY_CATEGORIES) out[c] = "unknown";
  if (!guide) return out;
  if (guide.categories) {
    for (const c of ADVISORY_CATEGORIES) out[c] = normSeverity(guide.categories[c]);
  }
  // Legacy fields always contribute (never downgrade a category already known).
  if (out.nudity === "unknown") out.nudity = normSeverity(guide.nuditySeverity);
  if (guide.goreAdvisory && SEVERITY_ORDER.indexOf((out.gore === "unknown" ? "moderate" : out.gore) as Exclude<Severity, "unknown">) < 2) {
    out.gore = out.gore === "unknown" ? "moderate" : out.gore;
  }
  return out;
}

/** Category limits that apply by default even with no explicit rules. */
function defaultsFor(kind: ProfileKind, rules: GateRules): GateRules {
  const limits: GateRules["categoryLimits"] = { ...rules.categoryLimits };
  const blocked = [...rules.blockedCategories];
  const warnings = [...rules.warnings];
  if (kind === "kids") {
    // no nudity above mild; gore/violence above mild are not for kids
    if (!limits.nudity) limits.nudity = "mild";
    if (!limits.gore) limits.gore = "mild";
  } else if (kind === "moral") {
    if (!limits.nudity) limits.nudity = "moderate";
    if (!limits.gore) limits.gore = "mild";
  }
  return { ...rules, categoryLimits: limits, blockedCategories: blocked, warnings };
}

function sevRank(s: Severity): number {
  return s === "unknown" ? -1 : SEVERITY_ORDER.indexOf(s as Exclude<Severity, "unknown">);
}

/** Pure decision core — unit-tested in tests/gate.test.ts. */
export function decideGate(
  profile: GateProfile,
  ctx: GateContext,
  external: GateExternal,
  rulesInput?: GateRules | string[],
): GateDecision {
  const emptyCats = advisoryCategories(null);
  if (profile.kind === "adult") {
    return { allowed: true, outcome: "allowed", reason: "", warnings: [], categories: emptyCats };
  }

  const parsed: GateRules = Array.isArray(rulesInput)
    ? parseRules(JSON.stringify(rulesInput))
    : rulesInput ?? profile.rules ?? emptyRules();
  const warnings = [...parsed.warnings];
  const cats = advisoryCategories(external.parents);
  const unknownPolicy: UnknownPolicy =
    parsed.unknownPolicy ?? profile.unknownPolicy ?? (profile.kind === "kids" ? "fail_closed" : "mpaa_only");

  const finish = (outcome: GateOutcome, reason: string): GateDecision => {
    if (outcome === "blocked" && parsed.warningOnly) {
      return { allowed: true, outcome: "allowed_with_warning", reason: `${reason} (warning only)`, warnings, categories: cats };
    }
    return { allowed: outcome === "allowed" || outcome === "allowed_with_warning", outcome, reason, warnings, categories: cats };
  };

  // 1. MPAA ceiling — always enforced.
  const mpaa = (ctx.mpaa ?? "Unrated").toUpperCase();
  const isKids = profile.kind === "kids";
  const mpaaCeiling = profile.maxMpaa ?? (isKids ? "PG" : "PG-13");
  if (!mpaaAllowed(mpaaCeiling, mpaa)) {
    return { allowed: false, outcome: "blocked", reason: `mpaa ${mpaa} > ${mpaaCeiling}`, warnings, categories: cats };
  }

  // 2. Explicit category rules — enforced independently of Screenwise.
  const effective = defaultsFor(profile.kind, parsed);
  for (const cat of effective.blockedCategories) {
    if (cats[cat] === "unknown") continue; // decided by the unknown-data policy below
    return finish("blocked", `${cat} is blocked by profile rule (${cats[cat]})`);
  }
  const unmetUnknown: AdvisoryCategory[] = [];
  for (const [catRaw, limit] of Object.entries(effective.categoryLimits) as [AdvisoryCategory, Exclude<Severity, "unknown">][]) {
    const sev = cats[catRaw];
    if (sev === "unknown") {
      // Only EXPLICITLY configured limits require data under fail_closed; the
      // built-in defaults apply when data exists but do not turn a passing
      // Screenwise assessment into an unknown-data refusal.
      if (unknownPolicy === "fail_closed" && parsed.categoryLimits[catRaw]) unmetUnknown.push(catRaw);
      continue;
    }
    if (sevRank(sev) > sevRank(limit)) {
      return finish("blocked", `${catRaw} ${sev} above limit ${limit}`);
    }
  }

  // 3. Screenwise aggregate scores.
  if (external.screenwise) {
    const s = external.screenwise;
    if (isKids) {
      if (!(s.safe >= (profile.minScreenwiseSafe ?? 70) && s.recommendedAge <= (profile.maxRecommendedAge ?? 12))) {
        return finish("blocked", "screenwise below kids threshold");
      }
    } else if (!(s.wholesome >= (profile.minScreenwiseWholesome ?? 60) && s.safe >= (profile.minScreenwiseSafe ?? 50))) {
      return finish("blocked", "screenwise below moral threshold");
    }
    // Screenwise passed, but category rules still apply: fail closed when the
    // policy requires data for a limited category and that data is unknown.
    if (unmetUnknown.length) {
      return finish("insufficient", `no advisory data for ${unmetUnknown.join(", ")}`);
    }
    return { allowed: true, outcome: "allowed", reason: "screenwise", warnings, categories: cats };
  }

  // 4. Parents Guide detailed categories (limits + defaults above already ran).
  if (external.parents) {
    // Legacy gore advisory captured even when the category map was absent.
    if (!profile.kind.startsWith("adult") && external.parents.goreAdvisory && sevRank(cats.gore) <= sevRank("mild")) {
      return finish("blocked", "parents guide gore advisory");
    }
    if (unmetUnknown.length) {
      return finish("insufficient", `no advisory data for ${unmetUnknown.join(", ")}`);
    }
    return { allowed: true, outcome: "allowed", reason: "parents guide", warnings, categories: cats };
  }

  // 5. No external advisory data at all.
  if (unknownPolicy === "fail_closed") {
    // For kids the default limits (nudity, gore) are required, so unmetUnknown
    // always has entries; explicit policies still guard the same way.
    return finish("insufficient", `no advisory data for ${unmetUnknown.length ? unmetUnknown.join(", ") : "required categories"}`);
  }
  return { allowed: true, outcome: "allowed", reason: "mpaa only — advisory data unavailable", warnings, categories: cats };
}

/** Full gate with metadata resolution + policy loading. Returns the decision. */
export async function evaluateGate(
  env: Env,
  profile: GateProfile,
  ctx: GateContext,
  execCtx?: ExecutionContext,
): Promise<GateDecision> {
  if (profile.kind === "adult") return decideGate(profile, ctx, { screenwise: null, parents: null });
  let imdbId = ctx.imdbId;
  let mpaa = ctx.mpaa;
  if (imdbId && !mpaa && env.OMDB_API_KEY) {
    const meta = await fetchTitleMeta(env, imdbId, execCtx);
    mpaa = meta?.mpaa ?? null;
  }
  const [screenwise, parents] = await Promise.all([
    imdbId ? fetchScreenwise(env, imdbId, execCtx) : Promise.resolve(null),
    imdbId ? fetchParentsGuide(env, imdbId, execCtx) : Promise.resolve(null),
  ]);
  return decideGate(
    profile,
    { imdbId, mpaa },
    { screenwise: screenwise ?? null, parents: parents ?? null },
  );
}

/** Backwards-compatible boolean gate used by every list surface. */
export async function gateTitle(
  env: Env,
  profile: GateProfile,
  ctx: GateContext,
  execCtx?: ExecutionContext,
): Promise<boolean> {
  const d = await evaluateGate(env, profile, ctx, execCtx);
  return d.allowed;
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
