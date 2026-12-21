// Visual + functional route check: drives the PWA against the server-side
// stub and asserts that every route renders its expected content.
// Run: node scripts/visual-check.mjs [--shots]

import { chromium } from "@playwright/test";
import { startStubServer } from "./stub-server.mjs";

const SHOTS = process.argv.includes("--shots");

const CHECKS = [
  ["landing", "#/", false, "Username & password"],
  ["home vitrin", "#/home", true, "Vitrin"],
  ["home catalog rows", "#/home", true, "Best animation"],
  ["catalog detail", "#/catalog/tt0903747", true, "Breaking Bad"],
  ["catalog episodes", "#/catalog/tt0903747", true, "Pilot"],
  ["library rows", "#/library", true, "Continue Watching"],
  ["library tile", "#/library", true, "Dune: Part Two"],
  ["player controls", "#/watch/t1?file=Dune.mp4", true, "Skip silence"],
  ["player deep link", "#/watch/t1?t=1830", true, "Dual subtitles"],
  ["search tabs", "#/search", true, "Catalog"],
  ["playlists", "#/playlists", true, "Cozy rewatch"],
  ["smart playlists", "#/playlists", true, "Unfinished"],
  ["calendar", "#/calendar", true, "December 2026"],
  ["downloads", "#/downloads", true, "Completed"],
  ["discover moods", "#/discover", true, "Family Movie Night"],
  ["discover results", "#/discover", true, "Dune: Part Two"],
  ["jobs", "#/jobs", true, "No jobs yet"],
  ["year in review", "#/year", true, "34"],
  ["year minutes", "#/year", true, "42,000"],
  ["settings", "#/settings", true, "Ava Watcher"],
  ["settings drive", "#/settings", true, "Google Drive storage"],
  ["shared playlist", "#/p/ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", true, "shared with you"],
];

async function main() {
  const { server, url } = await startStubServer();
  const browser = await chromium.launch();
  let context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  let page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));

  let pass = 0;
  const fails = [];
  let seq = 0;
  for (const [name, hash, authed, expect] of CHECKS) {
    // Unauthed checks run in a FRESH context with the server session OFF;
    // every iteration navigates with a UNIQUE QUERY so the document fully
    // reloads (hash-only gotos never re-boot the app).
    if (!authed) {
      await fetch(`${url}/__test/session?on=0`);
      await context.close();
      const fresh = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      context = fresh;
      page = await fresh.newPage();
      await page.goto(`${url}/?r=${seq++}`);
      await page.evaluate((h) => { location.hash = h; }, hash);
      await fetch(`${url}/__test/session?on=1`);
    } else {
      await page.goto(`${url}/?r=${seq++}#/library`);
      await page.evaluate((h) => { location.hash = h; }, hash);
    }
    await page.waitForTimeout(700);
    const text = (await page.evaluate(() => document.body.innerText)).replace(/\s+/g, " ");
    if (text.includes(expect)) pass++;
    else fails.push(`${name}: expected "${expect}" — got: ${text.slice(0, 140)}`);
    if (SHOTS) {
      await page.screenshot({ path: `/tmp/render/niva-${name.replace(/\W+/g, "-")}.png` });
    }
  }

  console.log(`${pass}/${CHECKS.length} route checks passed`);
  for (const f of fails) console.log("  FAIL " + f);
  if (errors.length) {
    console.log("page errors:");
    for (const e of [...new Set(errors)]) console.log("  " + e);
  }
  await context.close();
  await browser.close();
  server.close();
  if (fails.length || errors.length) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
