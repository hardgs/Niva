import { token, setToken, signOutLocal } from "./state";

const READS = /^(List(?!Notifications)|Get(?!StreamToken)|Search|Suggest|Browse)/;

function authHeaders(): Record<string, string> {
  const h: Record<string, string> = { "content-type": "application/json", "connect-protocol-version": "1" };
  if (token.value) h.authorization = "Bearer " + token.value;
  return h;
}

async function netFetch(url: string, opts: any, safe: boolean) {
  const tries = safe ? 3 : 1;
  for (let i = 1; ; i++) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), safe ? 15000 : 60000);
    try {
      const res = await fetch(url, { ...(opts || {}), signal: ctl.signal });
      if (i >= tries || ![502, 503, 504].includes(res.status)) return res;
    } catch (e: any) {
      if (i >= tries) { const err = new Error("Network problem."); (err as any).offline = true; throw err; }
    } finally { clearTimeout(timer); }
    await new Promise((r) => setTimeout(r, 500 * Math.pow(2, i - 1) + Math.random() * 300));
  }
}

async function tryRefresh(): Promise<boolean> {
  try {
    const res = await fetch("/api/refresh", { method: "POST" });
    if (!res.ok) return false;
    const r = await res.json();
    if (r.access_token) setToken(r.access_token);
    return true;
  } catch { return false; }
}

export async function rpcRaw(method: string, body?: any): Promise<any> {
  const res = await netFetch("/niva.v1.Api/" + method, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify(body || {}),
  }, READS.test(method));
  if (res.status === 401) {
    const refreshed = await tryRefresh();
    if (!refreshed) { signOutLocal(); throw new Error("Session expired."); }
    return rpcRaw(method, body);
  }
  if (!res.ok) {
    let err: any = {};
    try { err = await res.json(); } catch {}
    const e: any = new Error(err.message || err.code || "request failed (" + res.status + ")");
    e.status = res.status;
    throw e;
  }
  return res.json();
}

const mem = new Map<string, { at: number; p: Promise<any> }>();

export function rpc(method: string, body?: any): Promise<any> {
  const key = method + JSON.stringify(body || {});
  if (READS.test(method)) {
    const hit = mem.get(key);
    if (hit && Date.now() - hit.at < 20000) return hit.p.then((d) => JSON.parse(JSON.stringify(d)));
    const p = rpcRaw(method, body).then((data) => {
      try { localStorage.setItem("niva.c." + key, JSON.stringify(data)); } catch {}
      return data;
    }).catch((e) => {
      mem.delete(key);
      if (e?.offline || e?.status >= 500) {
        const old = localStorage.getItem("niva.c." + key);
        if (old) return JSON.parse(old);
      }
      throw e;
    });
    mem.set(key, { at: Date.now(), p });
    return p.then((d) => JSON.parse(JSON.stringify(d)));
  }
  mem.clear();
  return rpcRaw(method, body).finally(() => mem.clear());
}

export async function rest(path: string, opts?: any): Promise<Response> {
  return netFetch(path, { ...(opts || {}), headers: { ...(opts?.headers || {}), ...(token.value ? { authorization: "Bearer " + token.value } : {}) } }, /^\/api\/(discover|family\/row|incoming|calendar|coming)/.test(path));
}

export async function restJson(path: string, opts?: any): Promise<any> {
  const res = await rest(path, opts);
  if (!res.ok) throw new Error("request failed (" + res.status + ")");
  return res.json();
}