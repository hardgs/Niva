import { useState } from "preact/hooks";
import { useLocation } from "preact-iso";
import { setToken, setRefresh, user, activeProfile } from "@/lib/state";
import { rpc, restJson } from "@/lib/api";
import { showToast } from "@/lib/state";

export function Auth() {
  const { route } = useLocation();
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");

  async function submit(e: Event) {
    e.preventDefault();
    setLoading(true); setErr("");
    try {
      const path = mode === "signup" ? "/api/auth/signup" : "/api/auth/login";
      const body: any = { username, password };
      if (mode === "signup") body.email = email;
      const r = await restJson(path, { method: "POST", body: JSON.stringify(body) });
      if (r.access_token) setToken(r.access_token);
      if (r.refresh_token) setRefresh(r.refresh_token);
      user.value = r.user || { id: r.userId, username };
      // load profiles
      try {
        const pr = await rpc("ListProfiles", {});
        const list = pr?.profiles || pr?.items || [];
        if (list.length) {
          if (!activeProfile.value) {
            activeProfile.value = list[0].id;
            try { localStorage.setItem("niva.profile", list[0].id); } catch {}
          }
        }
      } catch {}
      showToast(mode === "signup" ? "Account created" : "Signed in");
      route("/home");
    } catch (e: any) {
      setErr(e?.message || "Authentication failed");
    } finally { setLoading(false); }
  }

  return (
    <div class="max-w-md mx-auto mt-12 card">
      <h1 class="text-2xl font-bold mb-1">{mode === "login" ? "Sign in" : "Create account"}</h1>
      <p class="text-sm text-[var(--muted)] mb-4">Welcome to Niva.</p>
      <div class="flex gap-2 mb-4">
        <button class={"btn btn-small " + (mode === "login" ? "btn-primary" : "btn-ghost")} onClick={() => setMode("login")}>Sign in</button>
        <button class={"btn btn-small " + (mode === "signup" ? "btn-primary" : "btn-ghost")} onClick={() => setMode("signup")}>Sign up</button>
      </div>
      <form onSubmit={submit} class="flex flex-col gap-3">
        <label class="text-sm text-[var(--muted)]" for="u">Username</label>
        <input id="u" class="input" value={username} onInput={(e) => setUsername((e.target as HTMLInputElement).value)} placeholder="Username" autoComplete="username" />
        {mode === "signup" && (
          <>
            <label class="text-sm text-[var(--muted)]" for="e">Email</label>
            <input id="e" class="input" value={email} onInput={(e) => setEmail((e.target as HTMLInputElement).value)} placeholder="Email" autoComplete="email" />
          </>
        )}
        <label class="text-sm text-[var(--muted)]" for="p">Password</label>
        <input id="p" type="password" class="input" value={password} onInput={(e) => setPassword((e.target as HTMLInputElement).value)} placeholder="Password" autoComplete={mode === "login" ? "current-password" : "new-password"} />
        {err && <div class="text-[var(--danger)] text-sm" role="alert">{err}</div>}
        <button class="btn btn-primary mt-1" disabled={loading}>{loading ? "Working…" : (mode === "login" ? "Sign in" : "Create account")}</button>
      </form>
    </div>
  );
}