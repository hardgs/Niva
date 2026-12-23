// Username/password sign-in and per-account API keys (encrypted at rest).
//
// This is the ONLY way to sign in to the platform: a username + a password.
// Google / GitHub OAuth login was removed (v6 product decision) — those
// providers live exclusively behind the one-click "Connect to …" service
// buttons (see auth/providers.ts and drive/index.ts).
//
// Browsers get the cookie+redirect session; native clients (desktop Tauri,
// Android) send `x-niva-client: native` and receive both tokens in JSON.
import type { Env } from "../env";
import { json } from "../http";
import { issueSessionJson, issueSessionResponse, requireUser } from "../auth/session";
import { enforceRateLimit } from "../lib/ratelimit";
import { hmacB64u, timingSafeEq } from "../util";
import { getAdminSettings, getStatusMap, setUserStatus } from "../lib/admin-settings";
import { ensureDefaultProfile } from "../lib/profiles";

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

/** Insert a password account; returns its id. Caller has validated username/password. */
export async function insertPasswordUser(env: Env, username: string, password: string): Promise<string> {
  const id = crypto.randomUUID();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO users (id, provider, provider_uid, email, name, avatar_url, created_at, last_login_at) VALUES (?, 'password', ?, '', ?, '', ?, ?)")
      .bind(id, username, username, now, now),
    env.DB.prepare("INSERT INTO user_passwords (user_id, salt, hash) VALUES (?, ?, ?)")
      .bind(id, b64(salt), await derive(password, salt)),
  ]);
  // v53: a new account starts with a real "Main" profile so every
  // profile-scoped write has a valid profile_id (previously "").
  await ensureDefaultProfile(env, { id });
  return id;
}

/** Replace a user's password (admin reset). */
export async function setUserPassword(env: Env, userId: string, password: string): Promise<void> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  await env.DB.prepare("UPDATE user_passwords SET salt = ?, hash = ? WHERE user_id = ?")
    .bind(b64(salt), await derive(password, salt), userId).run();
}

export async function handlePasswordAuth(req: Request, env: Env, url: URL, signup: boolean): Promise<Response> {
  await enforceRateLimit(env, "/api/auth/password", req.headers.get("cf-connecting-ip") ?? "local");
  const b = await body(req);
  const username = String(b.username ?? "").trim().toLowerCase();
  const password = String(b.password ?? "");
  if (!/^[a-z0-9_.-]{3,32}$/.test(username)) return bad("Username: 3-32 letters, digits, . _ -");
  // The 10-128 length policy is enforced ONLY when a password is being SET
  // (sign-up). Login never validates length: a stored password of any length
  // must be able to sign in, and "Password: 10-128 characters" must never
  // block the login screen (v7 fix — a valid 10-character password was
  // being rejected at login).
  if (signup && (password.length < 10 || password.length > 128)) return bad("Password: 10-128 characters");

  const find = () => env.DB.prepare(
    "SELECT u.*, p.salt, p.hash FROM users u JOIN user_passwords p ON p.user_id = u.id WHERE u.provider = 'password' AND u.provider_uid = ?",
  ).bind(username).first<any>();
  let row = await find();

  let pendingApproval = false;
  if (signup) {
    // The library is shared, so strangers must not be able to join by default.
    // The admin picks the mode in the dashboard (open | approval | closed);
    // ALLOW_SIGNUP="true" is only the default until they do. The very first
    // account (the future admin) can always be created.
    const total = (await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first<{ n: number }>())?.n ?? 0;
    const settings = await getAdminSettings(env);
    if (total > 0) {
      if (settings.signupMode === "closed") return bad("Sign-up is turned off by the administrator", 403);
      if (settings.maxUsers > 0 && total >= settings.maxUsers) return bad("This server has reached its account limit", 403);
    }
    if (row) return bad("That username is taken", 409);
    const id = await insertPasswordUser(env, username, password);
    if (total > 0 && settings.signupMode === "approval") {
      await setUserStatus(env, id, "pending");
      pendingApproval = true;
    }
    row = await find();
    if (pendingApproval) {
      return json({ pending: true, message: "Account created. The administrator has to approve it before you can sign in." }, 202);
    }
  } else {
    // Derive even for unknown users so timing does not reveal which names exist.
    const hash = await derive(password, row ? unb64(row.salt) : new Uint8Array(16));
    if (!row || !timingSafeEq(hash, row.hash)) return bad("Wrong username or password", 401);
  }
  // Pending / disabled accounts (checked only after the password was right).
  const status = (await getStatusMap(env))[row!.id];
  if (status === "pending") return bad("Your account is waiting for the administrator's approval", 403);
  if (status === "disabled") return bad("This account has been disabled by the administrator", 403);
  // Native clients (desktop / Android): both tokens in the JSON body — they
  // hold no cookie jar. Refresh via POST /api/refresh + x-niva-refresh.
  if (req.headers.get("x-niva-client") === "native") return issueSessionJson(env, row!, req);
  // Browsers: HttpOnly cookies + redirect (the app reads GET /api/session).
  return issueSessionResponse(env, row!, "web", url.origin, url.protocol === "https:");
}

async function aesKey(env: Env): Promise<CryptoKey> {
  if (!env.KEYS_SECRET) throw new Error("KEYS_SECRET is not set");
  const raw = await crypto.subtle.digest("SHA-256", enc.encode(env.KEYS_SECRET));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function seal(env: Env, userId: string, provider: string, value: string): Promise<void> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(env), enc.encode(value));
  await env.DB.prepare("INSERT OR REPLACE INTO user_secrets (user_id, provider, iv, cipher, last4) VALUES (?, ?, ?, ?, ?)")
    .bind(userId, provider, b64(iv), b64(cipher), provider === "ai" ? "" : value.slice(-4)).run();
}

async function open(env: Env, userId: string, provider: string): Promise<string> {
  const row = await env.DB.prepare("SELECT iv, cipher FROM user_secrets WHERE user_id = ? AND provider = ?")
    .bind(userId, provider).first<{ iv: string; cipher: string }>();
  if (!row) return "";
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(row.iv) }, await aesKey(env), unb64(row.cipher)));
}

export async function handleAiSettings(req: Request, env: Env): Promise<Response> {
  const { user } = await requireUser(env, req);
  let cfg = JSON.parse((await open(env, user.id, "ai")) || '{"llm":"groq","asr":"groq"}');
  if (req.method === "POST") {
    const b = await body(req);
    const llm = String(b.llm), asr = String(b.asr);
    const host = String(b.host ?? "").trim().replace(/\/+$/, ""), model = String(b.model ?? "").trim();
    if (!["groq", "cloudflare", "openai"].includes(llm) || !["groq", "cloudflare"].includes(asr)) return bad("Unknown type");
    if (llm === "openai" && (!/^https:\/\/\S+$/.test(host) || !model)) return bad("Enter an https host and a model name");
    // A saved key is only reused for the same host.
    const key = String(b.key ?? "").trim() || (host === cfg.host ? cfg.key : "");
    const langs = ["English", "Arabic", "Persian", "Turkish", "Kurdish", "Urdu", "Hindi", "Spanish", "French", "German", "Russian", "Chinese", "Japanese"];
    const target = langs.includes(String(b.target)) ? String(b.target) : "English";
    cfg = { llm, asr, host, model, key, target };
    await seal(env, user.id, "ai", JSON.stringify(cfg));
  }
  const { key, ...shown } = cfg;
  return json({ ...shown, hasKey: !!key }, 200, { "cache-control": "no-store" });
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
  const job = await env.DB.prepare("SELECT user_id FROM jobs WHERE id = ?").bind(String(jobId ?? "")).first<{ user_id: string }>();
  if (!job) return new Response("");
  const groq = await open(env, job.user_id, "groq");
  const ai = await open(env, job.user_id, "ai");
  const out = ai ? "cfg:" + btoa(JSON.stringify({ ...JSON.parse(ai), groq })) : groq;
  return new Response(out, { headers: { "cache-control": "no-store" } });
}

export async function handleRunnerAi(req: Request, env: Env): Promise<Response> {
  const raw = await req.arrayBuffer();
  const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", raw))].map((x) => x.toString(16).padStart(2, "0")).join("");
  if (!timingSafeEq(req.headers.get("x-niva-signature") ?? "", await hmacB64u(env.INTERNAL_HMAC_SECRET, digest))) return bad("bad signature", 401);
  const ai = (env as any).AI;
  const type = req.headers.get("content-type") ?? "";
  if (type.startsWith("multipart/")) {
    const file = (await new Response(raw, { headers: { "content-type": type } }).formData()).get("file") as unknown as Blob;
    const bytes = new Uint8Array(await file.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 32768) bin += String.fromCharCode(...bytes.subarray(i, i + 32768));
    const out = await ai.run("@cf/openai/whisper-large-v3-turbo", { audio: btoa(bin) });
    const ts = (n: number) => new Date(Math.round(n * 1000)).toISOString().slice(11, 23).replace(".", ",");
    return new Response((out.segments ?? []).map((g: any, i: number) => `${i + 1}\n${ts(g.start)} --> ${ts(g.end)}\n${g.text.trim()}\n`).join("\n"));
  }
  const { messages } = JSON.parse(new TextDecoder().decode(raw));
  const out = await ai.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", { messages, max_tokens: 4096 });
  return json({ choices: [{ message: { content: out.response } }] });
}
