// Content gating: MPAA, category limits, fail-closed unknown data, warning-only
// mode, Screenwise + parents-guide interplay, and DB rule loading.

import { describe, expect, it } from "vitest";
import { fakeD1, fakeEnv } from "./helpers";
import {
  decideGate,
  loadGateProfile,
  parseRules,
  mpaaAllowed,
  evaluateGate,
  type GateProfile,
} from "../src/lib/gate";
import { parseParentsGuide } from "../src/lib/meta";

const kids = (extra: Partial<GateProfile> = {}): GateProfile => ({ id: "", kind: "kids", ...extra });
const moral = (extra: Partial<GateProfile> = {}): GateProfile => ({ id: "", kind: "moral", ...extra });

describe("mpaa ceiling", () => {
  it("rejects R/NC-17/Unrated for kids; allows G/PG", () => {
    expect(mpaaAllowed("PG", "G")).toBe(true);
    expect(mpaaAllowed("PG", "PG")).toBe(true);
    expect(mpaaAllowed("PG", "PG-13")).toBe(false);
    expect(mpaaAllowed("PG-13", "R")).toBe(false);
    expect(mpaaAllowed("PG-13", "Unrated")).toBe(false);
  });

  it("adult profiles are always allowed", () => {
    const d = decideGate({ id: "", kind: "adult" }, { imdbId: null, mpaa: "NC-17" }, { screenwise: null, parents: null });
    expect(d).toMatchObject({ allowed: true, outcome: "allowed" });
  });
});

describe("decideGate — kids", () => {
  it("blocks an unrated title even with no other data", () => {
    const d = decideGate(kids(), { imdbId: null, mpaa: null }, { screenwise: null, parents: null });
    expect(d.outcome).toBe("blocked");
    expect(d.allowed).toBe(false);
  });

  it("passes with Screenwise above thresholds", () => {
    const d = decideGate(
      kids(),
      { imdbId: "tt1", mpaa: "PG" },
      { screenwise: { safe: 85, wholesome: 80, recommendedAge: 6 }, parents: null },
    );
    expect(d).toMatchObject({ allowed: true, outcome: "allowed", reason: "screenwise" });
  });

  it("fails closed (insufficient) with PG and no advisory data", () => {
    const d = decideGate(kids(), { imdbId: "tt1", mpaa: "PG" }, { screenwise: null, parents: null });
    expect(d).toMatchObject({ allowed: false, outcome: "insufficient" });
  });

  it("blocks on parents-guide nudity above mild", () => {
    const d = decideGate(
      kids(),
      { imdbId: "tt1", mpaa: "PG" },
      {
        screenwise: null,
        parents: {
          nuditySeverity: "moderate",
          goreAdvisory: false,
          categories: { nudity: "moderate", gore: "none", sex: "none", violence: "none", language: "none", drugs: "none", frightening: "none" },
        },
      },
    );
    expect(d.outcome).toBe("blocked");
    expect(d.reason).toContain("nudity");
  });

  it("allows with parents-guide data within limits", () => {
    const d = decideGate(
      kids(),
      { imdbId: "tt1", mpaa: "PG" },
      {
        screenwise: null,
        parents: {
          nuditySeverity: "mild",
          goreAdvisory: false,
          categories: { nudity: "mild", gore: "none", sex: "none", violence: "none", language: "none", drugs: "none", frightening: "none" },
        },
      },
    );
    expect(d).toMatchObject({ allowed: true, outcome: "allowed" });
  });
});

describe("decideGate — category restrictions are independent of Screenwise", () => {
  it("a Screenwise pass cannot bypass a configured nudity limit", () => {
    const profile = kids({
      rules: parseRules(JSON.stringify({ nudity: "mild" })),
    });
    const d = decideGate(
      profile,
      { imdbId: "tt1", mpaa: "PG" },
      {
        screenwise: { safe: 95, wholesome: 95, recommendedAge: 5 },
        parents: {
          nuditySeverity: "moderate",
          goreAdvisory: false,
          categories: { nudity: "moderate", gore: "none", sex: "none", violence: "none", language: "none", drugs: "none", frightening: "none" },
        },
      },
    );
    expect(d.outcome).toBe("blocked");
    expect(d.reason).toContain("nudity");
  });

  it("a Screenwise pass cannot bypass an explicitly blocked category", () => {
    const profile = kids({ rules: parseRules(JSON.stringify({ language: "blocked" })) });
    const d = decideGate(
      profile,
      { imdbId: "tt1", mpaa: "PG" },
      {
        screenwise: { safe: 95, wholesome: 95, recommendedAge: 5 },
        parents: {
          nuditySeverity: "none",
          goreAdvisory: false,
          categories: { nude: "none", nudity: "none", gore: "none", sex: "none", violence: "none", language: "mild", drugs: "none", frightening: "none" },
        },
      },
    );
    expect(d.outcome).toBe("blocked");
    expect(d.reason).toContain("language");
  });
});

describe("decideGate — partial and missing advisory data", () => {
  it("kids: a limited category with unknown data is insufficient, not safe", () => {
    const profile = kids({ rules: parseRules(JSON.stringify({ sex: "mild" })) });
    const d = decideGate(
      profile,
      { imdbId: "tt1", mpaa: "PG" },
      {
        // Screenwise passes, but the Parents Guide has no sex advisory.
        screenwise: { safe: 90, wholesome: 90, recommendedAge: 6 },
        parents: {
          nuditySeverity: "none",
          goreAdvisory: false,
          categories: { nudity: "none", gore: "none", violence: "none", language: "none", drugs: "none", frightening: "none" },
        },
      },
    );
    expect(d).toMatchObject({ allowed: false, outcome: "insufficient" });
    expect(d.reason).toContain("sex");
  });

  it("moral profile: unknown data falls back to MPAA by default", () => {
    const d = decideGate(moral(), { imdbId: "tt1", mpaa: "PG-13" }, { screenwise: null, parents: null });
    expect(d).toMatchObject({ allowed: true, outcome: "allowed" });
  });

  it("moral profile: explicit fail_closed policy returns insufficient", () => {
    const profile = moral({ rules: parseRules(JSON.stringify({ unknown: "fail_closed" })) });
    const d = decideGate(profile, { imdbId: "tt1", mpaa: "PG-13" }, { screenwise: null, parents: null });
    expect(d).toMatchObject({ allowed: false, outcome: "insufficient" });
  });

  it("moral profile: fail_closed still applies when Screenwise passes but a limited category is unknown", () => {
    const profile = moral({ rules: parseRules(JSON.stringify({ unknown: "fail_closed", violence: "mild" })) });
    const d = decideGate(
      profile,
      { imdbId: "tt1", mpaa: "PG-13" },
      {
        screenwise: { safe: 80, wholesome: 80, recommendedAge: 13 },
        parents: {
          nuditySeverity: "none",
          goreAdvisory: false,
          categories: { nudity: "none", gore: "none", language: "none", drugs: "none", frightening: "none" },
        },
      },
    );
    expect(d).toMatchObject({ allowed: false, outcome: "insufficient" });
    expect(d.reason).toContain("violence");
  });
});

describe("decideGate — warning-only mode", () => {
  it("turns a category violation into allowed_with_warning", () => {
    const profile = moral({ rules: parseRules(JSON.stringify({ violence: "mild", warn: true })) });
    const d = decideGate(
      profile,
      { imdbId: "tt1", mpaa: "PG-13" },
      {
        screenwise: null,
        parents: {
          nuditySeverity: "none",
          goreAdvisory: false,
          categories: { nudity: "none", sex: "none", violence: "moderate", gore: "none", language: "none", drugs: "none", frightening: "none" },
        },
      },
    );
    expect(d).toMatchObject({ allowed: true, outcome: "allowed_with_warning" });
    expect(d.reason).toContain("warning only");
  });

  it("does NOT turn an MPAA breach into a warning", () => {
    const profile = moral({ rules: parseRules(JSON.stringify({ warn: true })) });
    const d = decideGate(profile, { imdbId: "tt1", mpaa: "R" }, { screenwise: null, parents: null });
    expect(d).toMatchObject({ allowed: false, outcome: "blocked" });
  });

  it("keeps insufficient data insufficient", () => {
    const profile = kids({ rules: parseRules(JSON.stringify({ sex: "mild", warn: true })) });
    const d = decideGate(profile, { imdbId: "tt1", mpaa: "PG" }, { screenwise: null, parents: null });
    expect(d).toMatchObject({ allowed: false, outcome: "insufficient" });
  });
});

describe("parseRules", () => {
  it("merges rules_json and profile_rules rows", () => {
    const r = parseRules(
      JSON.stringify({ nudity: "mild", warn: true, unknown: "fail_closed", "category.gore.max": "none" }),
      [{ rule: "sex", value: "blocked" }, { rule: "language.max", value: "moderate" }],
    );
    expect(r.categoryLimits).toMatchObject({ nudity: "mild", gore: "none", language: "moderate" });
    expect(r.blockedCategories).toContain("sex");
    expect(r.warningOnly).toBe(true);
    expect(r.unknownPolicy).toBe("fail_closed");
  });

  it("malformed rules_json never widens access", () => {
    const r = parseRules("{not json", []);
    expect(r.categoryLimits).toEqual({});
    expect(r.warningOnly).toBe(false);
  });
});

describe("parseParentsGuide categories", () => {
  it("maps labels and keeps unreported categories unknown", () => {
    const guide = parseParentsGuide({
      items: [
        { label: "Nudity", severity: "mild" },
        { label: "Violence", severity: "severe" },
        { label: "Profanity", severity: "moderate" },
      ],
    });
    expect(guide.categories.nudity).toBe("mild");
    expect(guide.categories.violence).toBe("severe");
    expect(guide.categories.language).toBe("moderate");
    expect(guide.categories.sex).toBe("unknown");
    expect(guide.nuditySeverity).toBe("mild");
    expect(guide.goreAdvisory).toBe(true);
  });
});

describe("loadGateProfile", () => {
  it("loads thresholds and profile_rules from D1", async () => {
    const { db, sqlite } = fakeD1();
    const env = fakeEnv(db);
    sqlite.prepare("INSERT INTO profiles (id, user_id, name, kind, max_mpaa, pin_hash, rules_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run("p1", "u1", "Kid", "kids", "PG", "hash", JSON.stringify({ warn: true }), Date.now());
    sqlite.prepare("INSERT INTO profile_rules (profile_id, rule, value) VALUES (?, ?, ?)").run("p1", "gore", "none");
    const profile = await loadGateProfile(env, "u1", "p1");
    expect(profile.kind).toBe("kids");
    expect(profile.maxMpaa).toBe("PG");
    expect(profile.rules?.categoryLimits.gore).toBe("none");
    expect(profile.rules?.warningOnly).toBe(true);
  });

  it("does not load another user's profile", async () => {
    const { db, sqlite } = fakeD1();
    const env = fakeEnv(db);
    sqlite.prepare("INSERT INTO profiles (id, user_id, name, kind, created_at) VALUES (?, ?, ?, ?, ?)").run("p1", "u1", "Kid", "kids", Date.now());
    const profile = await loadGateProfile(env, "u2", "p1");
    expect(profile.kind).toBe("adult");
  });
});

describe("evaluateGate", () => {
  it("adult returns immediately without fetch", async () => {
    const { db } = fakeD1();
    const d = await evaluateGate(fakeEnv(db), { id: "", kind: "adult" }, { imdbId: "tt1", mpaa: "R" });
    expect(d.allowed).toBe(true);
  });
});
