// JWT HS256 round-trip and rejection tests.
import { describe, expect, it } from "vitest";
import { signJwt, verifyJwt } from "../src/auth/jwt";

const SECRET = "test-secret-0123456789abcdef";

describe("signJwt / verifyJwt", () => {
  it("round-trips claims", async () => {
    const token = await signJwt({ sub: "user-1", email: "a@b.c", name: "Ada" }, SECRET, 900);
    const payload = await verifyJwt(token, SECRET);
    expect(payload).not.toBeNull();
    expect(payload!.sub).toBe("user-1");
    expect(payload!.email).toBe("a@b.c");
    expect(payload!.iss).toBe("nova");
    expect(payload!.aud).toBe("nova-api");
    expect(payload!.exp).toBeGreaterThan(payload!.iat);
  });

  it("rejects a different secret", async () => {
    const token = await signJwt({ sub: "user-1" }, SECRET, 900);
    expect(await verifyJwt(token, "wrong-secret")).toBeNull();
  });

  it("rejects tampered payloads", async () => {
    const token = await signJwt({ sub: "user-1" }, SECRET, 900);
    const parts = token.split(".");
    const forged = JSON.stringify({ sub: "admin", iss: "nova", aud: "nova-api", iat: 1, exp: 2 ** 40 });
    const tampered = `${parts[0]}.${btoa(forged).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}.${parts[2]}`;
    expect(await verifyJwt(tampered, SECRET)).toBeNull();
  });

  it("rejects expired tokens", async () => {
    const token = await signJwt({ sub: "user-1" }, SECRET, -10);
    expect(await verifyJwt(token, SECRET)).toBeNull();
  });

  it("rejects malformed input", async () => {
    expect(await verifyJwt("not-a-jwt", SECRET)).toBeNull();
    expect(await verifyJwt("a.b.c", SECRET)).toBeNull();
  });
});
