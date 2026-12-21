// Targeted viewport shot: scroll to the Episodes card on the mobile catalog
// page and screenshot ONLY the viewport (fixed elements render truthfully).
import { chromium } from "@playwright/test";
import { startStubServer } from "./stub-server.mjs";

const { server, url } = await startStubServer();
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
  userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
});
const page = await context.newPage();
await page.goto(`${url}/?r=tabs1#/catalog/tt0903747`);
await page.waitForTimeout(1200);
// scroll until the Episodes heading is comfortably in view
await page.evaluate(() => {
  const el = [...document.querySelectorAll("h2")].find((h) => h.textContent === "Episodes");
  if (el) el.scrollIntoView({ block: "start" });
});
await page.waitForTimeout(400);
await page.screenshot({ path: "/tmp/render/tabs-viewport.png" });
// also click S2 to prove the tabs work
const s2 = await page.evaluateHandle(() => [...document.querySelectorAll(".tab")].find((t) => t.textContent.trim() === "S2"));
if (s2) {
  await s2.asElement().click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: "/tmp/render/tabs-s2-viewport.png" });
  const text = await page.evaluate(() => document.body.innerText.replace(/\s+/g, " "));
  console.log("S2 active:", /S2E1/.test(text) ? "yes (S2E1 visible)" : "NO — " + text.slice(0, 200));
} else {
  console.log("S2 tab NOT FOUND");
}
// Trailer modal smoke: click the Trailer button, verify iframe + close
const trailerBtn = await page.evaluateHandle(() => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Trailer"));
if (trailerBtn) {
  await trailerBtn.asElement().click();
  await page.waitForTimeout(600);
  const modal = await page.evaluate(() => {
    const m = document.querySelector(".trailer-modal");
    const frame = m && m.querySelector("iframe");
    return { open: !!m, src: frame ? frame.getAttribute("src") : "", hasOpenLink: !!(m && m.textContent.includes("Open on YouTube")) };
  });
  console.log("trailer modal:", JSON.stringify(modal));
  await page.screenshot({ path: "/tmp/render/trailer-modal-mobile.png" });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  console.log("after ESC closed:", await page.evaluate(() => !document.querySelector(".trailer-modal")));
} else {
  console.log("Trailer button NOT FOUND");
}
// "Show all" expansion check (desktop-ish, but same page): count rows before/after
await page.evaluate(() => { location.hash = "#/catalog/tt0903747"; });
await page.waitForTimeout(800);
const before = await page.evaluate(() => document.querySelectorAll(".ep-row").length);
await page.evaluate(() => {
  const btn = [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Show all 30"));
  if (btn) btn.click();
});
await page.waitForTimeout(400);
const after = await page.evaluate(() => document.querySelectorAll(".ep-row").length);
console.log(`episodes rendered before expand: ${before}, after: ${after}`);

await browser.close();
server.close();
process.exit(0);
