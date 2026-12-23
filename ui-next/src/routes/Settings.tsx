import { useState, useEffect } from "preact/hooks";
import { useLocation } from "preact-iso";
import { theme } from "@/lib/state";
import { applyTheme } from "@/lib/theme";
import { applyAppearance, loadAppearance } from "@/lib/theme";
import { restJson } from "@/lib/api";
import { showToast } from "@/lib/state";

const THEME_LIST = [
  { id: "midnight", label: "Midnight", swatch: "#05070f" },
  { id: "aurora", label: "Aurora", swatch: "#06070f" },
  { id: "sunset", label: "Sunset", swatch: "#12060f" },
  { id: "forest", label: "Forest", swatch: "#04120e" },
  { id: "noir", label: "Noir", swatch: "#0c0f0e" },
  { id: "daylight", label: "Daylight", swatch: "#f4f6fb" },
  { id: "matcha", label: "Matcha", swatch: "#0c120e" },
];

const SWATCH_ACCENT: Record<string, string> = {
  midnight: "#8b5cf6", aurora: "#a78bfa", sunset: "#f472b6", forest: "#34d399",
  noir: "#eef2fb", daylight: "#8b5cf6", matcha: "#86efac",
};

export function Settings() {
  const { route } = useLocation();
  const [appearance, setAppearance] = useState<any>(() => loadAppearance());
  const [connect, setConnect] = useState<any>(null);

  useEffect(() => {
    (async () => {
      try {
        const c = await restJson("/api/connect");
        setConnect(c);
      } catch {}
    })();
  }, []);

  function updateAppearance(patch: any) {
    const next = { ...appearance, ...patch };
    setAppearance(next);
    applyAppearance(next);
  }

  async function connectDrive() {
    try {
      await restJson("/api/connect/drive/token", { method: "POST" });
      showToast("Drive connected");
    } catch (e: any) { showToast(e?.message || "Failed"); }
  }

  return (
    <div class="max-w-3xl">
      <div class="page-head">
        <div>
          <h1 class="page-title">Settings</h1>
          <p class="page-sub">Personalize your experience.</p>
        </div>
      </div>

      <div class="card mb-4">
        <h3 class="font-semibold mb-3">Theme</h3>
        <div class="flex flex-wrap gap-2">
          {THEME_LIST.map((t) => {
            const active = theme.value === t.id;
            return (
              <button key={t.id}
                class={`btn btn-small ${active ? "btn-primary" : "btn-ghost"}`}
                onClick={() => applyTheme(t.id)}
                aria-pressed={active}>
                <span style={`display:inline-block;width:10px;height:10px;border-radius:50%;background:${SWATCH_ACCENT[t.id]};border:1px solid rgba(255,255,255,.2)`} />
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      <div class="card mb-4">
        <h3 class="font-semibold mb-3">Appearance</h3>
        <div class="grid gap-3 sm:grid-cols-2">
          <div>
            <label class="text-sm text-[var(--muted)]">Accent color</label>
            <input class="input" value={appearance.accent} onInput={(e) => updateAppearance({ accent: (e.target as HTMLInputElement).value })} placeholder="#8b5cf6" />
          </div>
          <div>
            <label class="text-sm text-[var(--muted)]">Density</label>
            <select class="input" value={appearance.density} onChange={(e) => updateAppearance({ density: (e.target as HTMLSelectElement).value })}>
              <option value="comfortable">Comfortable</option>
              <option value="compact">Compact</option>
            </select>
          </div>
          <div>
            <label class="text-sm text-[var(--muted)]">Poster size</label>
            <select class="input" value={appearance.poster} onChange={(e) => updateAppearance({ poster: (e.target as HTMLSelectElement).value })}>
              <option value="small">Small</option>
              <option value="medium">Medium</option>
              <option value="large">Large</option>
            </select>
          </div>
          <div>
            <label class="text-sm text-[var(--muted)]">Radius</label>
            <select class="input" value={appearance.radius} onChange={(e) => updateAppearance({ radius: (e.target as HTMLSelectElement).value })}>
              <option value="sharp">Sharp</option>
              <option value="soft">Soft</option>
              <option value="round">Round</option>
            </select>
          </div>
          <div>
            <label class="text-sm text-[var(--muted)]">Scale ({appearance.scale}%)</label>
            <input type="range" min="85" max="130" value={appearance.scale} onInput={(e) => updateAppearance({ scale: Number((e.target as HTMLInputElement).value) })} class="w-full" />
          </div>
          <div>
            <label class="text-sm text-[var(--muted)]">Motion</label>
            <select class="input" value={appearance.motion} onChange={(e) => updateAppearance({ motion: (e.target as HTMLSelectElement).value })}>
              <option value="auto">Auto</option>
              <option value="reduced">Reduced</option>
            </select>
          </div>
        </div>
      </div>

      <div class="card mb-4">
        <h3 class="font-semibold mb-2">Account</h3>
        <p class="text-sm text-[var(--muted)]">Manage your profile, parental controls and service connections.</p>
        <div class="mt-3 flex flex-wrap gap-2">
          <a class="btn btn-ghost btn-small" href="/profiles" onClick={(e) => { e.preventDefault(); route("/profiles"); }}>Profiles</a>
          <a class="btn btn-ghost btn-small" href="/auth" onClick={(e) => { e.preventDefault(); route("/auth"); }}>Sign in</a>
          <button class="btn btn-ghost btn-small" onClick={connectDrive}>Connect Drive</button>
        </div>
        {connect && (
          <div class="mt-3 text-xs text-[var(--muted)]">
            Drive: {connect?.drive?.connected ? "connected" : "not connected"} · GitHub: {connect?.github?.connected ? "connected" : "not connected"}
          </div>
        )}
      </div>

      <div class="card mb-4">
        <h3 class="font-semibold mb-2">Danger zone</h3>
        <button class="btn btn-danger btn-small" onClick={() => { try { localStorage.clear(); } catch {}; location.reload(); }}>Reset local settings</button>
      </div>
    </div>
  );
}