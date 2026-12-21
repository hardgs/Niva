// Screenshots of the new catalog search flow for visual verification.
import { chromium } from "@playwright/test";
import { startStubServer } from "./stub-server.mjs";
import { mkdirSync } from "node:fs";

const { server, url } = await startStubServer();
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
mkdirSync("/tmp/render", { recursive: true });

// 1. Catalog results for "breaking bad" (the fixed bug: IMDb suggestions).
await page.goto(`${url}/?r=1#/search?q=breaking%20bad`);
await page.waitForTimeout(900);
await page.screenshot({ path: "/tmp/render/search-catalog.png" });

// 2. After "Find torrents" on the first suggestion.
await page.getByRole("button", { name: "Find torrents" }).first().click();
await page.waitForTimeout(900);
await page.screenshot({ path: "/tmp/render/search-releases.png" });

// 3. Library + IMDb sections for "dune".
await page.goto(`${url}/?r=2#/search?q=dune`);
await page.waitForTimeout(900);
await page.screenshot({ path: "/tmp/render/search-dune.png" });

await browser.close();
server.close();
console.log("shots saved to /tmp/render/search-*.png");
