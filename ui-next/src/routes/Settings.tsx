import { useLocation } from "preact-iso";
import { theme } from "@/lib/state";
import { applyTheme } from "@/lib/theme";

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
        <h3 class="font-semibold mb-2">Account</h3>
        <p class="text-sm text-[var(--muted)]">Manage your profile, parental controls and service connections in the full settings. This is the next-UI preview.</p>
        <div class="mt-3">
          <a class="btn btn-ghost btn-small" href="/auth" onClick={(e) => { e.preventDefault(); route("/auth"); }}>Sign in</a>
        </div>
      </div>
    </div>
  );
}