// Connect error mapping + R2 stream token + HTTP Range parsing tests.
import { describe, expect, it } from "vitest";
import { connectErrorResponse, ConnectError } from "../src/http";
import { parseRange, signStreamToken, verifyStreamToken } from "../src/stream";

describe("Connect error mapping", () => {
  it("maps Connect codes to HTTP statuses", async () => {
    const cases: [string, number][] = [
      ["invalid_argument", 400],
      ["unauthenticated", 401],
      ["permission_denied", 403],
      ["not_found", 404],
      ["already_exists", 409],
      ["resource_exhausted", 429],
      ["unavailable", 503],
      ["internal", 500],
    ];
    for (const [code, status] of cases) {
      const res = connectErrorResponse(code as never, "boom");
      expect(res.status).toBe(status);
      const body = (await res.json()) as { code: string; message: string };
      expect(body.code).toBe(code);
      expect(body.message).toBe("boom");
    }
  });

  it("ConnectError carries the code", () => {
    const err = new ConnectError("unauthenticated", "no token");
    expect(err.code).toBe("unauthenticated");
  });
});

describe("stream tokens", () => {
  const env = { STREAM_HMAC_SECRET: "stream-secret" } as never as Parameters<typeof signStreamToken>[0];

  it("round-trips a signed token", async () => {
    const { token, expiresAt } = await signStreamToken(env, "tid-1", "Movie.2021.mp4", "user-9");
    const claim = await verifyStreamToken(env, token);
    expect(claim).not.toBeNull();
    expect(claim!.titleId).toBe("tid-1");
    expect(claim!.file).toBe("Movie.2021.mp4");
    expect(claim!.sub).toBe("user-9");
    expect(claim!.exp * 1000).toBe(expiresAt);
  });

  it("rejects tampered and wrong-secret tokens", async () => {
    const { token } = await signStreamToken(env, "tid-1", "Movie.mp4", "u");
    expect(await verifyStreamToken(env, token.slice(0, -2) + "XX")).toBeNull();
    expect(await verifyStreamToken({ STREAM_HMAC_SECRET: "nope" } as never, token)).toBeNull();
    expect(await verifyStreamToken(env, "garbage")).toBeNull();
  });
});

describe("parseRange", () => {
  const SIZE = 1000;

  it("parses open ranges", () => {
    expect(parseRange("bytes=0-", SIZE)).toEqual({ start: 0, end: 999 });
    expect(parseRange("bytes=500-599", SIZE)).toEqual({ start: 500, end: 599 });
    expect(parseRange("bytes=500-", SIZE)).toEqual({ start: 500, end: 999 });
    expect(parseRange("bytes=500-2000", SIZE)).toEqual({ start: 500, end: 999 }); // clamped
  });

  it("parses suffix ranges", () => {
    expect(parseRange("bytes=-100", SIZE)).toEqual({ start: 900, end: 999 });
    expect(parseRange("bytes=-5000", SIZE)).toEqual({ start: 0, end: 999 });
  });

  it("rejects malformed or unsatisfiable ranges", () => {
    expect(parseRange("items=0-5", SIZE)).toBe("invalid");
    expect(parseRange("bytes=-", SIZE)).toBe("invalid");
    expect(parseRange("bytes=1000-", SIZE)).toBe("invalid");
    expect(parseRange("bytes=600-500", SIZE)).toBe("invalid");
    expect(parseRange("bytes=-0", SIZE)).toBe("invalid");
  });
});
