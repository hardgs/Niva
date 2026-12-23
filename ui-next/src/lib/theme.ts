import { theme } from "./state";

const COLORS: Record<string, string> = {
  midnight: "#070a18", aurora: "#070810", sunset: "#12060f",
  forest: "#04120e", noir: "#0c0f0e", daylight: "#f2f5fc", matcha: "#0c120e",
};

export function applyTheme(id: string) {
  const name = COLORS[id] ? id : "midnight";
  document.documentElement.dataset.theme = name;
  try { localStorage.setItem("niva.theme", name); } catch {}
  theme.value = name;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", COLORS[name]);
  try { applyAppearance(loadAppearance()); } catch {}
}

const APPEARANCE_KEY = "niva.appearance";
const APPEARANCE_DEFAULTS = { accent: "", density: "comfortable", poster: "medium", radius: "soft", scale: 100, motion: "auto" };
const APPEARANCE_RADII: Record<string, string[]> = { sharp: ["8px", "6px", "4px"], soft: ["16px", "10px", "8px"], round: ["22px", "16px", "12px"] };

export function loadAppearance(): any {
  try { return Object.assign({}, APPEARANCE_DEFAULTS, JSON.parse(localStorage.getItem(APPEARANCE_KEY) || "{}") || {}); }
  catch { return Object.assign({}, APPEARANCE_DEFAULTS); }
}
function validHex(c: string) { return typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c); }
export function applyAppearance(prefs: any) {
  prefs = Object.assign({}, APPEARANCE_DEFAULTS, prefs || {});
  const root = document.documentElement;
  const accent = validHex(prefs.accent) ? prefs.accent : "";
  if (accent) {
    root.style.setProperty("--accent", accent);
    const rgb = [1, 3, 5].map((i) => parseInt(accent.slice(i, i + 2), 16));
    root.style.setProperty("--ring", "rgba(" + rgb.join(",") + ",.22)");
    root.style.setProperty("--focus-ring", accent);
  } else {
    ["--accent", "--ring", "--focus-ring"].forEach((v) => root.style.removeProperty(v));
  }
  root.dataset.density = prefs.density === "compact" ? "compact" : "comfortable";
  root.dataset.poster = ["small", "medium", "large"].indexOf(prefs.poster) >= 0 ? prefs.poster : "medium";
  root.dataset.motion = prefs.motion === "reduced" ? "reduced" : "auto";
  const scale = Number(prefs.scale);
  root.style.fontSize = scale >= 85 && scale <= 130 && scale !== 100 ? scale + "%" : "";
  const r = APPEARANCE_RADII[prefs.radius] || APPEARANCE_RADII.soft;
  ["--radius", "--radius-sm", "--radius-xs"].forEach((v, i) => root.style.setProperty(v, r[i]));
  try { localStorage.setItem(APPEARANCE_KEY, JSON.stringify(prefs)); } catch {}
  return true;
}