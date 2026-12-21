// Admin dashboard: users and global settings. Password admins (or ADMIN_EMAIL) only.
import type { Env } from "../env";
import { json } from "../http";
import { requireUser } from "../auth/session";
import { isDriveAdmin } from "../drive";
import { createPasswordUser, setPassword, signupAllowed, validNew } from "./credentials";

const bad = (message: string, status = 400) => json({ code: "invalid_argument", message }, status);

export async function handleAdmin(req: Request, env: Env): Promise<Response> {
  const { user } = await requireUser(env, req);
  if (!(await isDriveAdmin(env, user))) return bad("Admin only", 403);

  if (req.method === "POST") {
    if (!req.headers.get("content-type")?.includes("application/json")) return bad("JSON required");
    const b = (await req.json()) as { action?: string; username?: string; password?: string; userId?: string; allowSignup?: boolean };
    const name = String(b.username ?? "").trim().toLowerCase();
    const password = String(b.password ?? "");
    const id = String(b.userId ?? "");
    if (b.action === "signup") {
      await env.DB.prepare("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('allow_signup', ?)")
        .bind(b.allowSignup ? "true" : "false").run();
    } else if (b.action === "create") {
      const problem = validNew(name, password);
      if (problem) return bad(problem);
      if (!(await createPasswordUser(env, name, password, false, true))) return bad("That username is taken", 409);
    } else if (b.action === "reset") {
      if (password.length < 10 || password.length > 128) return bad("Password: 10-128 characters");
      await setPassword(env, id, password, true);
    } else if (b.action === "delete") {
      if (id === user.id) return bad("You cannot delete yourself");
      await env.DB.batch(["refresh_tokens", "sessions", "user_secrets", "user_passwords"]
        .map((t) => env.DB.prepare(`DELETE FROM ${t} WHERE user_id = ?`).bind(id))
        .concat(env.DB.prepare("DELETE FROM users WHERE id = ?").bind(id)));
    } else return bad("Unknown action");
  }

  const users = await env.DB.prepare("SELECT id, name, provider, last_login_at FROM users ORDER BY created_at LIMIT 200").all();
  return json({ me: user.id, users: users.results ?? [], allowSignup: await signupAllowed(env) }, 200, { "cache-control": "no-store" });
}
