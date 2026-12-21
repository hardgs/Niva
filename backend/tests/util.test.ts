// Unit tests for the zero-dependency utilities (Node's WebCrypto globals).
import { describe, expect, it } from "vitest";
import {
  b64u,
  b64uDecode,
  cookie,
  hmacB64u,
  parseCookies,
  randomToken,
  sha256Hex,
  timingSafeEq,
} from "../src/util";

describe("base64url", () => {
  it("round-trips arbitrary bytes", () => {
    const bytes = new Uint8Array(257);
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
    expect(Array.from(b64uDecode(b64u(bytes)))).toEqual(Array.from(bytes));
  });

  it("is URL-safe (no +, / or =)", () => {
    const out = b64u(new Uint8Array([251, 255, 190, 187, 236, 255]));
    expect(out).not.toMatch(/[+/=]/);
  });
});

describe("randomToken", () => {
  it("returns url-safe strings of the expected entropy", () => {
    const a = randomToken(32);
    const b = randomToken(32);
    expect(a.length).toBeGreaterThan(40);
    expect(a).not.toBe(b);
    expect(a).not.toMatch(/[+/=]/);
  });
});

describe("sha256Hex", () => {
  it("produces the known digest", async () => {
    expect(await sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});

describe("hmacB64u + timingSafeEq", () => {
  it("verifies a correct signature and rejects a wrong one", async () => {
    const sig = await hmacB64u("secret-key", "message");
    const other = await hmacB64u("other-key", "message");
    expect(timingSafeEq(sig, sig)).toBe(true);
    expect(timingSafeEq(sig, other)).toBe(false);
    expect(timingSafeEq(sig, sig.slice(0, -1))).toBe(false);
  });
});

describe("cookies", () => {
  it("parses multiple cookies and url-decodes values", () => {
    const req = new Request("https://niva.test/", {
      headers: { cookie: "niva_at=abc.def; niva_oauth_state=hello%20world" },
    });
    expect(parseCookies(req)).toEqual({ niva_at: "abc.def", niva_oauth_state: "hello world" });
  });

  it("serialises with attributes", () => {
    const out = cookie("niva_at", "t", { maxAge: 900, httpOnly: true, secure: true, sameSite: "Lax" });
    expect(out).toBe("niva_at=t; Path=/; Max-Age=900; HttpOnly; Secure; SameSite=Lax");
  });
});
