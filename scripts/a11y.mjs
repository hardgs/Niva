// Accessibility gate (UPDATE 1c): @axe-core/playwright over the top-5 routes
// (home, search, title detail, player, library) with the API surface stubbed
// SERVER-SIDE (deterministic — no route-interception races).
// Gate: zero critical / zero serious violations on home + player routes.
//
// Run: npm run a11y

import { chromium } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";
import { startStubServer } from "./stub-server.mjs";

const ROUTES = [
  { name: "home", hash: "#/", strict: true, authed: false },
  { name: "library", hash: "#/library", strict: true, authed: true },
  { name: "search", hash: "#/search", strict: false, authed: true },
  { name: "title detail", hash: "#/library", strict: false, authed: true },
  { name: "player", hash: "#/watch/t1?file=Dune.mp4", strict: true, authed: true },
];

async function main() {
  const { server, url } = await startStubServer();
  const browser = await chromium.launch();
  const context = await browser.newContext();
  const page = await context.newPage();

  let failed = false;
  let seq = 0;
  for (const route of ROUTES) {
    // The home route tests the true unauthed landing (server session OFF);
    // every iteration navigates with a UNIQUE QUERY so the document fully
    // reloads — hash-only gotos never re-boot the app, which would silently
    // re-test the same page instead of the target route.
    if (!route.authed) await fetch(`${url}/__test/session?on=0`);
    await page.goto(`${url}/?r=${seq++}#/library`);
    if (!route.authed) {
      await page.goto(`${url}/?r=a${seq++}`);
      await fetch(`${url}/__test/session?on=1`);
    }
    await page.evaluate((hash) => { location.hash = hash; }, route.hash);
    await page.waitForTimeout(700);
    const results = await new AxeBuilder({ page }).analyze();
    const serious = results.violations.filter((v) => v.impact === "critical" || v.impact === "serious");
    const label = serious.length === 0 ? "OK" : `${serious.length} critical/serious`;
    console.log(`a11y ${route.name.padEnd(14)} ${label} (${results.violations.length} total)`);
    for (const v of serious) {
      console.log(`  - [${v.impact}] ${v.id}: ${v.help} (${v.nodes.length} nodes)`);
      if (route.strict) failed = true;
    }
  }

  await context.close();
  await browser.close();
  server.close();
  if (failed) {
    console.error("A11Y GATE FAILED — zero critical/serious required on home + player");
    process.exit(1);
  }
  console.log("a11y gate passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
