import { defineConfig } from "vite";
import preact from "@preact/preset-vite";
import tailwindcss from "@tailwindcss/vite";

import { resolve } from "path";

export default defineConfig({
  plugins: [preact(), tailwindcss()],
  resolve: { alias: { "@": resolve(__dirname, "src") } },
  build: {
    outDir: "../ui/public",
    emptyOutDir: true,
    target: "es2022",
  },
  server: {
    port: 5173,
    host: "0.0.0.0",
  },
});