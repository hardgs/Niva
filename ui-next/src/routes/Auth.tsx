import { useState } from "preact/hooks";
import { useLocation } from "preact-iso";
import { setToken, setRefresh, user } from "@/lib/state";
import { restJson } from "@/lib/api";
import { showToast } from "@/lib/state";

export function Auth() {
  const { route } = useLocation();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");

  async function submit(e: Event) {
    e.preventDefault();
    setLoading(true); setErr("");
    try {
      const r = await restJson("/api/auth/login", { method: "POST", body: JSON.stringify({ username, password }) });
      if (r.access_token) setToken(r.access_token);
      if (r.refresh_token) setRefresh(r.refresh_token);
      user.value = r.user || { id: r.userId, username };
      showToast("Signed in");
      route("/home");
    } catch (e: any) {
      setErr(e?.message || "Sign in failed");
    } finally { setLoading(false); }
  }

  return (
    <div class="max-w-md mx-auto mt-12 card">
      <h1 class="text-2xl font-bold mb-1">Sign in</h1>
      <p class="text-sm text-[var(--muted)] mb-4">Welcome back to Niva.</p>
      <form onSubmit={submit} class="flex flex-col gap-3">
        <label class="text-sm text-[var(--muted)]" for="u">Username</label>
        <input id="u" class="input" value={username} onInput={(e) => setUsername((e.target as HTMLInputElement).value)} placeholder="Username" autoComplete="username" />
        <label class="text-sm text-[var(--muted)]" for="p">Password</label>
        <input id="p" type="password" class="input" value={password} onInput={(e) => setPassword((e.target as HTMLInputElement).value)} placeholder="Password" autoComplete="current-password" />
        {err && <div class="text-[var(--danger)] text-sm" role="alert">{err}</div>}
        <button class="btn btn-primary mt-1" disabled={loading}>{loading ? "Signing in…" : "Sign in"}</button>
      </form>
    </div>
  );
}