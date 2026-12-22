// Catalog smoke test (v10 — the IMDb-driven product).
// Drives the PWA against the server-side stub through the WHOLE flow:
//   1. Home: IMDb catalog shelves render (vitrin / new / best …) with posters
//      — the home page is never empty, even with zero downloaded sources.
//   2. Catalog details (#/catalog/tt0903747): Netflix-style page with plot,
//      My list toggle and SEASONS + EPISODES.
//   3. Play-time torrent research: an episode's Play opens the release picker;
//      picking a release fires StartJob with the canonical title + magnet.
//   4. Search: "breaking bad" → IMDb suggestions (posters, ranks) → details page.
// Run: node scripts/search-smoke.mjs

import { chromium } from "@playwright/test";
import { startStubServer } from "./stub-server.mjs";

async function textOf(page) {
  return (await page.evaluate(() => document.body.innerText)).replace(/\s+/g, " ");
}

async function main() {
  const { server, url } = await startStubServer();
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));

  const fails = [];
  const check = (ok, label) => { if (ok) console.log("  ok  " + label); else fails.push(label); };

  // ---- 1. Home: the IMDb catalog IS the library (never empty).
  await page.goto(`${url}/?r=1#/home`);
  await page.waitForTimeout(1200);
  let text = await textOf(page);
  check(text.includes("Vitrin"), "Vitrin shelf rendered");
  check(text.includes("New movies & shows"), "new shelf rendered");
  check(text.includes("Top 10 movies"), "best-movies shelf rendered (Top 10 style)");
  check(text.includes("Best series"), "best series shelf rendered");
  check(text.includes("Best animation"), "best animation shelf rendered");
  check(text.includes("Breaking Bad"), "seed title visible");
  const posters = await page.locator(".shelf .art img").count();
  check(posters >= 10, `posters render (${posters} found)`);

  // ---- 2. Catalog details: seasons + episodes + My list.
  await page.goto(`${url}/?r=2#/catalog/tt0903747`);
  await page.waitForTimeout(1200);
  text = await textOf(page);
  check(text.includes("Breaking Bad"), "catalog detail title shown");
  check(text.includes("IMDb 9.5"), "IMDb rating chip shown");
  check(text.includes("Get S1E1"), "series default action is Get S1E1");
  check(text.includes("Episodes"), "episodes card shown");
  check(text.includes("Pilot"), "S1E1 Pilot listed");
  check(text.includes("S1") && text.includes("S2"), "season tabs S1/S2 shown");
  // Switch to S2 → episode list changes.
  await page.getByRole("tab", { name: "S2", exact: true }).click();
  await page.waitForTimeout(400);
  text = await textOf(page);
  check(text.includes("Feb 3, 2008"), "S2 episode airdate rendered (localized)");

  // ---- 3. My list toggle fires SetWanted. (v47: the "+" moved into the
  // icon — the accessible label is now plain "My list".)
  await page.getByRole("button", { name: "My list", exact: true }).click();
  await page.waitForTimeout(700);
  text = await textOf(page);
  check(text.includes("✓ My list"), "My list toggled on");

  // ---- 4. Play-time torrent picker on an episode (v47 label: "Find").
  await page.getByRole("tab", { name: "S1", exact: true }).click();
  await page.waitForTimeout(300);
  const playButtons = page.locator(".ep-row button", { hasText: "Find" });
  await playButtons.first().click();
  await page.waitForTimeout(900);
  text = await textOf(page);
  check(text.includes("Choose a release"), "release picker modal opened");
  check(text.includes("Breaking.Bad.S01.COMPLETE.1080p.BluRay.x265"), "best release listed in picker");
  check(text.includes("Get this"), "per-release Get this offered");
  await page.getByRole("button", { name: "Get this" }).first().click();
  await page.waitForTimeout(900);
  check(page.url().includes("#/jobs"), "routed to jobs after acquire");
  const payload = await (await fetch(`${url}/__test/last-start-job`)).json();
  check(payload.kind === "acquire", "StartJob kind=acquire");
  check(payload.titleName === "Breaking Bad", "StartJob carries canonical titleName");
  check(payload.year === 2008, "StartJob carries canonical year");
  check(payload.magnet === "magnet:?xt=urn:btih:aaaabbbbccccdddd0000", "StartJob carries the best release magnet");
  check(payload.makeSubtitle === false, "AI subtitles default OFF (explicit opt-in)");

  // ---- 5. Search: IMDb suggestions with poster art → details page.
  await page.goto(`${url}/?r=3#/search?q=breaking%20bad`);
  await page.waitForTimeout(900);
  text = await textOf(page);
  check(text.includes("From IMDb"), "IMDb suggestions section visible");
  check(text.includes("Find torrents"), "Find torrents action offered");
  await page.locator(".row-item .row-title", { hasText: "Breaking Bad" }).first().click();
  await page.waitForTimeout(900);
  check(page.url().includes("#/catalog/tt0903747"), "suggestion row opens the catalog page");

  // ---- 6. Empty catalog search shows guidance, not a blank page.
  await page.goto(`${url}/?r=4#/search?q=zzzznothing`);
  await page.waitForTimeout(900);
  text = await textOf(page);
  check(text.includes("Nothing matched"), "empty catalog state explains itself");

  console.log("");
  console.log(errors.length ? "PAGE ERRORS:" : "no page errors");
  for (const e of [...new Set(errors)]) console.log("  " + e);

  await context.close();
  await browser.close();
  server.close();
  if (fails.length || errors.length) {
    console.log("FAILED: " + fails.join(" | "));
    process.exit(1);
  }
  console.log("catalog smoke: ALL CHECKS PASSED");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
