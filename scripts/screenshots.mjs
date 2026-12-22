// Capture real rendered screens through the deterministic stub server.
// Run: node scripts/screenshots.mjs  → docs/screenshots/*.jpg
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { startStubServer } from "./stub-server.mjs";

const OUT = new URL("../docs/screenshots/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

const SHOTS = [
  { name: "home-desktop", hash: "#/home", w: 1440, h: 900, authed: true },
  { name: "home-phone", hash: "#/home", w: 390, h: 844, authed: true },
  { name: "home-tv", hash: "#/home", w: 1920, h: 1080, authed: true, tv: true },
  { name: "library-desktop", hash: "#/library", w: 1440, h: 900, authed: true },
  { name: "library-tablet", hash: "#/library", w: 768, h: 1024, authed: true },
  { name: "discover-phone", hash: "#/discover", w: 390, h: 844, authed: true },
  { name: "downloads-phone", hash: "#/downloads", w: 390, h: 844, authed: true },
  { name: "settings-desktop", hash: "#/settings", w: 1440, h: 900, authed: true },
  { name: "detail-desktop", hash: "#/catalog/tt0903747", w: 1440, h: 900, authed: true },
  { name: "detail-phone", hash: "#/catalog/tt0903747", w: 390, h: 844, authed: true },
];

async function main() {
  const { server, url } = await startStubServer();
  const browser = await chromium.launch();
  const errors = [];
  let seq = 0;
  for (const shot of SHOTS) {
    await fetch(`${url}/__test/session?on=${shot.authed ? 1 : 0}`);
    const ctx = await browser.newContext({ viewport: { width: shot.w, height: shot.h }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`${shot.name}: ${e.message}`));
    const qs = `?r=${seq++}${shot.tv ? "&tv=1" : ""}`;
    await page.goto(`${url}/${qs}${shot.hash}`);
    await page.waitForTimeout(1400);
    await page.screenshot({ path: `${OUT}${shot.name}.jpg`, type: "jpeg", quality: 72, fullPage: false });
    console.log(`shot ${shot.name} (${shot.w}x${shot.h})`);
    await ctx.close();
  }
  await browser.close();
  server.close();
  if (errors.length) {
    console.log("PAGE ERRORS:", errors.join(" | "));
    process.exit(1);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
