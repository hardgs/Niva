// Username/password sign-in and per-account API keys (encrypted at rest).
import type { Env } from "../env";
import { json } from "../http";
import { issueSessionResponse, requireUser } from "../auth/session";
import { enforceRateLimit } from "../lib/ratelimit";
import { hmacB64u, timingSafeEq } from "../util";

const PROVIDERS = ["groq", "google", "openai", "openrouter"];
const enc = new TextEncoder();
const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b as ArrayBuffer)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const bad = (message: string, status = 400) => json({ code: "invalid_argument", message }, status);

// JSON only: a cross-site HTML form cannot send it, which blocks login CSRF.
async function body(req: Request): Promise<Record<string, unknown>> {
  if (!req.headers.get("content-type")?.includes("application/json")) return {};
  return ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
}

async function derive(password: string, salt: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  // 100k is the Workers runtime maximum for PBKDF2.
  return b64(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100_000 }, key, 256));
}

export function validNew(username: string, password: string): string | null {
  if (!/^[a-z0-9_.-]{3,32}$/.test(username)) return "Username: 3-32 letters, digits, . _ -";
  if (password.length < 10 || password.length > 128) return "Password: 10-128 characters";
  return null;
}

export async function signupAllowed(env: Env): Promise<boolean> {
  const row = await env.DB.prepare("SELECT value FROM app_settings WHERE key = 'allow_signup'").first<{ value: string }>();
  return (row?.value ?? env.ALLOW_SIGNUP) === "true";
}

const find = (env: Env, username: string) => env.DB.prepare(
  "SELECT u.*, p.salt, p.hash, p.must_change FROM users u JOIN user_passwords p ON p.user_id = u.id WHERE u.provider = 'password' AND u.provider_uid = ?",
).bind(username).first<any>();

export async function createPasswordUser(env: Env, username: string, password: string, admin: boolean, mustChange: boolean): Promise<boolean> {
  if (username === "admin" && !admin) return false; // reserved
  if (await find(env, username)) return false;
  const id = crypto.randomUUID();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO users (id, provider, provider_uid, email, name, avatar_url, created_at, last_login_at) VALUES (?, 'password', ?, '', ?, '', ?, ?)")
      .bind(id, username, username, now, now),
    env.DB.prepare("INSERT INTO user_passwords (user_id, salt, hash, is_admin, must_change) VALUES (?, ?, ?, ?, ?)")
      .bind(id, b64(salt), await derive(password, salt), admin ? 1 : 0, mustChange ? 1 : 0),
  ]);
  return true;
}

/** Changing a password also signs out every other device. */
export async function setPassword(env: Env, userId: string, password: string, mustChange: boolean): Promise<void> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  await env.DB.batch([
    env.DB.prepare("UPDATE user_passwords SET salt = ?, hash = ?, must_change = ? WHERE user_id = ?")
      .bind(b64(salt), await derive(password, salt), mustChange ? 1 : 0, userId),
    env.DB.prepare("DELETE FROM refresh_tokens WHERE user_id = ?").bind(userId),
  ]);
}

export async function handlePasswordAuth(req: Request, env: Env, url: URL, signup: boolean): Promise<Response> {
  await enforceRateLimit(env, "/api/auth/password", req.headers.get("cf-connecting-ip") ?? "local");
  const b = await body(req);
  const username = String(b.username ?? "").trim().toLowerCase();
  const password = String(b.password ?? "");
  const next = String(b.newPassword ?? "");
  if (!username || !password || password.length > 128) return bad("Enter a username and password");

  if (signup) {
    if (!(await signupAllowed(env))) return bad("Sign-up is turned off by the administrator", 403);
    const problem = validNew(username, password);
    if (problem) return bad(problem);
    if (!(await createPasswordUser(env, username, password, false, false))) return bad("That username is taken", 409);
  } else if (username === "admin" && password === "ADMIN") {
    // First run only: seed the default admin, which must change its password before any session exists.
    const any = await env.DB.prepare("SELECT 1 AS x FROM user_passwords WHERE is_admin = 1").first();
    if (!any) await createPasswordUser(env, "admin", "ADMIN", true, true);
  }

  const row = await find(env, username);
  // Derive even for unknown users so timing does not reveal which names exist.
  const hash = await derive(password, row ? unb64(row.salt) : new Uint8Array(16));
  if (!row || !timingSafeEq(hash, row.hash)) return bad("Wrong username or password", 401);
  if (next) {
    if (next.length < 10 || next.length > 128 || next === password) return bad("New password: 10-128 characters, different from the old one");
    await setPassword(env, row.id, next, false);
  } else if (row.must_change) {
    return json({ mustChange: true });
  }
  return issueSessionResponse(env, row, "web", url.origin, url.protocol === "https:");
}

async function aesKey(env: Env): Promise<CryptoKey> {
  if (!env.KEYS_SECRET) throw new Error("KEYS_SECRET is not set");
  const raw = await crypto.subtle.digest("SHA-256", enc.encode(env.KEYS_SECRET));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function handleKeys(req: Request, env: Env): Promise<Response> {
  const { user } = await requireUser(env, req);
  if (req.method === "POST") {
    const b = await body(req);
    const provider = String(b.provider ?? "");
    const value = String(b.value ?? "").trim();
    if (!PROVIDERS.includes(provider) || value.length > 500) return bad("Unknown provider or key too long");
    if (!value) {
      await env.DB.prepare("DELETE FROM user_secrets WHERE user_id = ? AND provider = ?").bind(user.id, provider).run();
    } else {
      if (!/^\S{8,}$/.test(value)) return bad("That does not look like an API key");
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(env), enc.encode(value));
      await env.DB.prepare("INSERT OR REPLACE INTO user_secrets (user_id, provider, iv, cipher, last4) VALUES (?, ?, ?, ?, ?)")
        .bind(user.id, provider, b64(iv), b64(cipher), value.slice(-4)).run();
    }
  }
  const rows = await env.DB.prepare("SELECT provider, last4 FROM user_secrets WHERE user_id = ?").bind(user.id).all();
  return json({ providers: PROVIDERS, keys: rows.results ?? [] }, 200, { "cache-control": "no-store" });
}

// Runner only (HMAC over the raw body): the Groq key of the job's owner.
export async function handleRunnerKey(req: Request, env: Env): Promise<Response> {
  const raw = await req.text();
  const expected = await hmacB64u(env.INTERNAL_HMAC_SECRET, raw);
  if (!timingSafeEq(req.headers.get("x-niva-signature") ?? "", expected)) return bad("bad signature", 401);
  const { jobId } = JSON.parse(raw) as { jobId?: string };
  const row = await env.DB.prepare(
    "SELECT s.iv, s.cipher FROM jobs j JOIN user_secrets s ON s.user_id = j.user_id AND s.provider = 'groq' WHERE j.id = ?",
  ).bind(String(jobId ?? "")).first<{ iv: string; cipher: string }>();
  if (!row) return new Response("");
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(row.iv) }, await aesKey(env), unb64(row.cipher));
  return new Response(new TextDecoder().decode(plain), { headers: { "cache-control": "no-store" } });
}
