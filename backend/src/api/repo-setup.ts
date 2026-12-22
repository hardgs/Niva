import type { Env } from "../env";
import { json } from "../http";
import { requireUser } from "../auth/session";
import { getGithubRunnerRepo, getGithubRunnerToken } from "../auth/providers";
import { RUNNER_FILES } from "../runner-files";
import { seal } from "../vendor/sealedbox";

const b64 = (b: Uint8Array) => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/\s/g, "")), (c) => c.charCodeAt(0));

/** POST /api/connect/github/setup - push runner files and secrets to the user's repo. */
export async function handleRepoSetup(req: Request, env: Env): Promise<Response> {
  const { user } = await requireUser(env, req);
  const token = await getGithubRunnerToken(env, user.id);
  const repo = await getGithubRunnerRepo(env, user.id);
  const log: string[] = [];
  const fail = (message: string) => json({ code: "failed_precondition", message, log }, 400);
  if (!token || !repo) return fail("Connect GitHub first");
  const gh = (path: string, init: RequestInit = {}) =>
    fetch(`https://api.github.com/repos/${repo}/${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "niva-worker" },
    });

  for (const [path, text] of Object.entries(RUNNER_FILES)) {
    const content = b64(new TextEncoder().encode(text));
    const cur = await gh(`contents/${path}`);
    const old = cur.ok ? ((await cur.json()) as { sha: string; content: string }) : null;
    if (old && old.content.replace(/\s/g, "") === content) { log.push(`unchanged ${path}`); continue; }
    const res = await gh(`contents/${path}`, { method: "PUT", body: JSON.stringify({ message: `Niva: add ${path}`, content, sha: old?.sha }) });
    if (!res.ok) return fail(`Could not write ${path} (HTTP ${res.status}). The token needs Contents and Workflows: Read and write.`);
    log.push(`written ${path}`);
  }

  const keyRes = await gh("actions/secrets/public-key");
  if (!keyRes.ok) return fail(`Could not read the secrets key (HTTP ${keyRes.status}). The token needs Secrets: Read and write.`);
  const key = (await keyRes.json()) as { key: string; key_id: string };
  const secrets = { NIVA_WORKER_URL: new URL(req.url).origin, INTERNAL_HMAC_SECRET: env.INTERNAL_HMAC_SECRET };
  for (const [name, value] of Object.entries(secrets)) {
    const encrypted_value = b64(seal(new TextEncoder().encode(value), unb64(key.key)));
    const res = await gh(`actions/secrets/${name}`, { method: "PUT", body: JSON.stringify({ encrypted_value, key_id: key.key_id }) });
    if (!res.ok) return fail(`Could not save secret ${name} (HTTP ${res.status})`);
    log.push(`secret ${name} saved`);
  }
  log.push("Repository is ready.");
  return json({ ok: true, log });
}
