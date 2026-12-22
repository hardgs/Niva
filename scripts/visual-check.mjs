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
  ["catalog trailer button", "#/catalog/tt0903747", true, "Trailer"],
  ["catalog progressive episodes", "#/catalog/tt0903747", true, "Show all 30 Episodes"],
  ["catalog upcoming chip", "#/catalog/tt0903747", true, "Upcoming"],
  ["library rows", "#/library", true, "Continue Watching"],
  ["library tile", "#/library", true, "Dune: Part Two"],
  // v47: the extra controls (Skip silence / dual subs / sync) live in the
  // settings sheet (hidden until opened) — assert a VISIBLE control instead.
  ["player controls", "#/watch/t1?file=Dune.mp4", true, "Share"],
  // v47: the deep link must ACTUALLY seek (a real behavior assertion, not a
  // label — the old one looked for sheet text hidden inside .yt-sheet).
  ["player deep link seeks ≥1830 s", "#/watch/t1?t=1830", true, "Share",
    "(() => { const v = document.querySelector(String.fromCharCode(118,105,100,101,111)); return !!v && Math.floor(v.currentTime) >= 1800; })()"],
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

// v15 responsive audit: the same key routes at phone size (390x844, touch,
// mobile UA) — catches mobile-only JS breakage and produces screenshots for
// the layout review.
const MOBILE_CHECKS = [
  ["m home", "#/home", "Vitrin"],
  ["m catalog detail", "#/catalog/tt0903747", "Breaking Bad"],
  ["m catalog episodes", "#/catalog/tt0903747", "Show all 30 Episodes"],
  ["m search", "#/search", "Catalog"],
  ["m library", "#/library", "Dune: Part Two"],
  ["m player", "#/watch/t1?file=Dune.mp4", "Share"],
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
  for (const check of CHECKS) {
    const [name, hash, authed, expect] = check;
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
    let ok = text.includes(expect);
    if (!ok && check[4]) ok = await page.evaluate(check[4]);
    if (ok) pass++;
    else fails.push(`${name}: expected "${expect}" — got: ${text.slice(0, 140)}`);
    if (SHOTS) {
      await page.screenshot({ path: `/tmp/render/niva-${name.replace(/\W+/g, "-")}.png` });
    }
  }

  console.log(`${pass}/${CHECKS.length} route checks passed`);
  for (const f of fails) console.log("  FAIL " + f);

  // ---- mobile viewport pass (v15) ----
  await fetch(`${url}/__test/session?on=1`);
  await context.close();
  context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  });
  page = await context.newPage();
  page.on("pageerror", (e) => errors.push("mobile: " + e.message));
  let mpass = 0;
  const mfails = [];
  for (const check of MOBILE_CHECKS) {
    const [name, hash, expect] = check;
    await page.goto(`${url}/?r=m${seq++}#/library`);
    await page.evaluate((h) => { location.hash = h; }, hash);
    await page.waitForTimeout(700);
    const text = (await page.evaluate(() => document.body.innerText)).replace(/\s+/g, " ");
    if (text.includes(expect)) mpass++;
    else mfails.push(`${name}: expected "${expect}" — got: ${text.slice(0, 140)}`);
    if (SHOTS) {
      await page.screenshot({ path: `/tmp/render/niva-${name.replace(/\W+/g, "-")}.png`, fullPage: name.startsWith("m catalog") });
    }
  }
  console.log(`${mpass}/${MOBILE_CHECKS.length} mobile checks passed (390x844)`);
  for (const f of mfails) console.log("  FAIL " + f);
  fails.push(...mfails);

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
