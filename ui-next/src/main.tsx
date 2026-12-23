import { render } from "preact";
import "./styles.css";
import { App } from "./app";
import { theme } from "./lib/state";
import { applyTheme } from "./lib/theme";

try { applyTheme(theme.value); } catch {}

const root = document.getElementById("app");
if (root) render(<App />, root);