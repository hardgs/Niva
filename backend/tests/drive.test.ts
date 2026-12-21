// Drive helpers: AES-GCM sealing of the refresh token + runner-session freshness.
import { describe, expect, it } from "vitest";
import { openSecret, sealSecret, tsFresh } from "../src/drive";

describe("sealSecret / openSecret", () => {
  it("round-trips and never leaks the plaintext", async () => {
    const sealed = await sealSecret("jwt-secret", "1//refresh-token-value");
    expect(sealed.startsWith("v1.")).toBe(true);
    expect(sealed).not.toContain("refresh-token-value");
    expect(await openSecret("jwt-secret", sealed)).toBe("1//refresh-token-value");
  });

  it("uses a fresh IV each time", async () => {
    expect(await sealSecret("k", "x")).not.toBe(await sealSecret("k", "x"));
  });

  it("fails with the wrong secret or a tampered value", async () => {
    const sealed = await sealSecret("right", "token");
    await expect(openSecret("wrong", sealed)).rejects.toThrow();
    const parts = sealed.split(".");
    parts[2] = parts[2].slice(0, -2) + (parts[2].endsWith("AA") ? "BB" : "AA");
    await expect(openSecret("right", parts.join("."))).rejects.toThrow();
    await expect(openSecret("right", "garbage")).rejects.toThrow();
  });
});

describe("tsFresh", () => {
  const now = 1_700_000_000_000;
  it("accepts timestamps within 5 minutes", () => {
    expect(tsFresh(now / 1000, now)).toBe(true);
    expect(tsFresh(now / 1000 - 299, now)).toBe(true);
    expect(tsFresh(now / 1000 + 299, now)).toBe(true);
  });
  it("rejects stale, future and non-numeric values", () => {
    expect(tsFresh(now / 1000 - 301, now)).toBe(false);
    expect(tsFresh(now / 1000 + 301, now)).toBe(false);
    expect(tsFresh("1700000000", now)).toBe(false);
    expect(tsFresh(undefined, now)).toBe(false);
    expect(tsFresh(Number.NaN, now)).toBe(false);
  });
});
