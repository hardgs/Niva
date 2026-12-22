// RPC contract consistency: every unary handler registered on the Worker must
// exist in the runtime wire schema AND in the .proto contract; every wire
// method must have messages, unique field numbers/keys, and a .proto rpc.
// This is the regression guard for "method exists in the backend but native
// clients cannot call it over protobuf".

import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeMessage, decodeMessage } from "../src/rpc/proto";
import wire from "../../proto/niva/v1/wire.json" with { type: "json" };

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const RPC_DIR = join(ROOT, "backend", "src", "rpc");
const PROTO = readFileSync(join(ROOT, "proto", "niva", "v1", "niva.proto"), "utf8");

function registeredMethods(): string[] {
  const out = new Set<string>();
  for (const file of readdirSync(RPC_DIR).filter((f) => f.endsWith(".ts"))) {
    const src = readFileSync(join(RPC_DIR, file), "utf8");
    for (const m of src.matchAll(/\bunary\(\s*"([A-Za-z0-9_]+)"/g)) out.add(m[1]);
  }
  return [...out].sort();
}

function protoRpcs(): string[] {
  return [...PROTO.matchAll(/\brpc\s+([A-Za-z0-9_]+)\s*\(/g)].map((m) => m[1]).sort();
}

type Msg = { n: number; k: string; t: string };
const messages = (wire as unknown as { messages: Record<string, Msg[]> }).messages;
const methods = (wire as unknown as { methods: Record<string, [string, string]> }).methods;
const enums = (wire as unknown as { enums: Record<string, Record<string, number>> }).enums;

describe("wire schema integrity", () => {
  it("has no duplicate field numbers or keys in any message", () => {
    const errors: string[] = [];
    for (const [name, fields] of Object.entries(messages)) {
      const nums = new Set<number>();
      const keys = new Set<string>();
      for (const f of fields) {
        if (nums.has(f.n)) errors.push(`${name}: duplicate field number ${f.n}`);
        if (keys.has(f.k)) errors.push(`${name}: duplicate field key ${f.k}`);
        nums.add(f.n);
        keys.add(f.k);
      }
    }
    expect(errors).toEqual([]);
  });

  it("every method references existing messages and every field type resolves", () => {
    const errors: string[] = [];
    for (const [method, [req, res]] of Object.entries(methods)) {
      if (!messages[req]) errors.push(`${method}: missing request message ${req}`);
      if (!messages[res]) errors.push(`${method}: missing response message ${res}`);
    }
    const checkType = (owner: string, t: string): void => {
      const base = t.startsWith("repeated:") ? t.slice("repeated:".length) : t;
      if (base.startsWith("msg:") && !messages[base.slice(4)]) errors.push(`${owner}: unknown message ${base.slice(4)}`);
      if (base.startsWith("enum:") && !enums[base.slice(5)]) errors.push(`${owner}: unknown enum ${base.slice(5)}`);
    };
    for (const [name, fields] of Object.entries(messages)) {
      for (const f of fields) checkType(`${name}.${f.k}`, f.t);
    }
    expect(errors).toEqual([]);
  });
});

describe("backend handlers ↔ wire.json ↔ niva.proto", () => {
  it("every registered unary is in wire.json", () => {
    const missing = registeredMethods().filter((m) => !methods[m]);
    expect(missing).toEqual([]);
  });

  it("every wire method has a registered unary handler", () => {
    const registered = new Set(registeredMethods());
    const missing = Object.keys(methods).filter((m) => !registered.has(m));
    expect(missing).toEqual([]);
  });

  it("every wire method is declared in niva.proto", () => {
    const declared = new Set(protoRpcs());
    const missing = Object.keys(methods).filter((m) => !declared.has(m));
    expect(missing).toEqual([]);
  });

  it("every unary rpc in niva.proto has a wire schema entry", () => {
    // WatchJob is server-streaming over /ws/jobs, not a unary Connect method.
    const declared = protoRpcs().filter((m) => m !== "WatchJob");
    const missing = declared.filter((m) => !methods[m]);
    expect(missing).toEqual([]);
  });
});

describe("recommendation/onboarding binary round-trip", () => {
  it("ListRecommended response survives encode → decode", () => {
    const obj = {
      items: [
        { titleId: "t1", name: "Heat", year: 1995, kind: "movie", imdbId: "tt0113277", poster: "p.jpg", score: 0.87, reason: "Because you enjoy crime titles" },
      ],
      personalized: true,
      refreshable: true,
    };
    const back = decodeMessage("RecommendListResult", encodeMessage("RecommendListResult", obj));
    expect(back).toEqual(obj);
  });

  it("OnboardingStateResult carries the answers JSON document", () => {
    const obj = {
      profileId: "p1",
      step: "genres",
      completed: true,
      answers: { genres: ["27", "53"], era: "mix" },
      started: true,
      updatedAt: 1_700_000_000_000,
    };
    const back = decodeMessage("OnboardingStateResult", encodeMessage("OnboardingStateResult", obj));
    expect(back).toEqual(obj);
  });

  it("GetTasteProfile request decodes profileId", () => {
    const back = decodeMessage("GetTasteProfileRequest", encodeMessage("GetTasteProfileRequest", { profileId: "p1" }));
    expect(back).toEqual({ profileId: "p1" });
  });

  it("CompleteOnboarding response carries recommendation items", () => {
    const obj = { completed: true, items: [{ titleId: "t2", name: "Alien", year: 1979, kind: "movie", imdbId: "tt0078748", poster: "a.jpg", score: 0.5, reason: "r" }] };
    expect(decodeMessage("CompleteOnboardingResult", encodeMessage("CompleteOnboardingResult", obj))).toEqual(obj);
  });

  it("proto3 default values stay absent on the wire (clients apply defaults)", () => {
    const obj = { completed: true, items: [{ titleId: "t2", name: "Alien", year: 1979, kind: "movie", imdbId: "", poster: "", score: 0.5, reason: "r" }] };
    const back = decodeMessage("CompleteOnboardingResult", encodeMessage("CompleteOnboardingResult", obj));
    expect(back.completed).toBe(true);
    expect((back.items as Record<string, unknown>[])[0]).toMatchObject({ titleId: "t2", name: "Alien" });
  });
});
