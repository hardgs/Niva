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
}