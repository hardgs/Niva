// UI verification harness (v54): renders the real UI against the deterministic
// stub API in Chromium, across the responsive matrix, and reports layout and
// accessibility defects.
//
//   node scripts/ui-verify.mjs                 full viewport matrix, no images
//   node scripts/ui-verify.mjs --shots         also write screenshots to /tmp/ui-shots
//   node scripts/ui-verify.mjs --axe           run axe-core (WCAG 2.0/2.1/2.2 A+AA)
//   node scripts/ui-verify.mjs --out=DIR       screenshot directory
//
// Exit code 1 on: page errors, console errors, horizontal overflow, failed
// images, or an axe critical/serious violation.
import { chromium } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";
import { mkdirSync } from "node:fs";
import { startStubServer } from "./stub-server.mjs";

const args = process.argv.slice(2);
const SHOTS = args.includes("--shots");
const AXE = args.includes("--axe");
const OUT = (args.find((a) => a.startsWith("--out=")) || "--out=/tmp/ui-shots").slice(6);
const ONLY = (args.find((a) => a.startsWith("--vp=")) || "").slice(5);
const ONLY_ROUTES = (args.find((a) => a.startsWith("--routes=")) || "").slice(9);

const VIEWPORTS = [
  { name: "360x800", w: 360, h: 800 },
  { name: "390x844", w: 390, h: 844 },
  { name: "430x932", w: 430, h: 932 },
  { name: "600x900", w: 600, h: 900 },
  { name: "768x1024", w: 768, h: 1024 },
  { name: "1024x768", w: 1024, h: 768 },
  { name: "1280x800", w: 1280, h: 800 },
  { name: "1440x900", w: 1440, h: 900 },
  { name: "1920x1080-tv", w: 1920, h: 1080, tv: true },
  { name: "2560x1440", w: 2560, h: 1440 },
  { name: "3840x2160", w: 3840, h: 2160 },
].filter((v) => !ONLY || ONLY.split(",").includes(v.name));

const ROUTES = [
  { name: "home", hash: "home" },
  { name: "discover", hash: "discover" },
  { name: "library", hash: "library" },
  { name: "downloads", hash: "downloads" },
  { name: "search", hash: "search" },
  { name: "catalog", hash: "catalog/tt15239678" },
  { name: "title", hash: "title/t1" },
  { name: "player", hash: "watch/t1?file=Dune.mp4" },
  { name: "settings", hash: "settings" },
  { name: "profiles", hash: "profiles" },
  { name: "calendar", hash: "calendar" },
  { name: "playlists", hash: "playlists" },
  { name: "jobs", hash: "jobs" },
  { name: "year", hash: "year" },
].filter((r) => !ONLY_ROUTES || ONLY_ROUTES.split(",").includes(r.name));

// Screenshots requested for the v54 collection: a focused set per device class.
const SHOT_SET = new Set([
  "1440x900:home", "1440x900:discover", "1440x900:library", "1440x900:downloads",
  "1440x900:search", "1440x900:catalog", "1440x900:player", "1440x900:settings",
  "1440x900:profiles",
  "390x844:home", "390x844:discover", "390x844:library", "390x844:downloads",
  "390x844:catalog", "390x844:player", "390x844:settings",
  "768x1024:home", "768x1024:discover", "768x1024:library", "768x1024:catalog",
  "1920x1080-tv:home", "1920x1080-tv:discover", "1920x1080-tv:catalog", "1920x1080-tv:player",
]);

async function main() {
  if (SHOTS) mkdirSync(OUT, { recursive: true });
  const { server, url } = await startStubServer();
  const browser = await chromium.launch();
  const fails = [];
  let checks = 0;
  let seq = 0;

  for (const vp of VIEWPORTS) {
    const ctx = await browser.newContext({
      viewport: { width: vp.w, height: vp.h },
      isMobile: vp.w < 700,
      hasTouch: vp.w < 700,
      deviceScaleFactor: 1,
    });
    const page = await ctx.newPage();
    let errs = [];
    page.on("pageerror", (e) => errs.push("pageerror: " + e.message));
    page.on("console", (m) => {
      if (m.type() !== "error") return;
      const txt = m.text();
      // The stub server disables the service worker on purpose (sw.js 404) and
      // rejects the jobs WebSocket so the client falls back to polling.
      if (/service worker|sw\.js|a bad http response code|status of 404|WebSocket connection to .*\/ws\/jobs/i.test(txt)) return;
      errs.push("console: " + txt.slice(0, 140));
    });

    for (const route of ROUTES) {
      errs = [];
      await fetch(`${url}/__test/session?on=1`);
      await page.goto(`${url}/?r=${seq++}${vp.tv ? "&tv=1" : ""}#/${route.hash}`, { waitUntil: "load" });
      await page.waitForTimeout(route.name === "player" ? 2000 : 1200);
      const m = await page.evaluate(() => {
        const de = document.documentElement;
        const broken = [...document.images].filter((i) => {
          const r = i.getBoundingClientRect();
          return r.width > 0 && i.complete && i.naturalWidth === 0;
        }).length;
        const hero = document.querySelector(".hero-carousel, .feature-hero");
        const hr = hero ? hero.getBoundingClientRect() : null;
        const inHScroll = (el) => {
          for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
            const ox = getComputedStyle(p).overflowX;
            if (ox === "auto" || ox === "scroll") return true;
          }
          return false;
        };
        const clipped = [...document.querySelectorAll(".page > *, main > *, .card, .row-item")].filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.right > window.innerWidth + 1 && !inHScroll(el);
        }).length;
        return {
          overflow: Math.max(0, de.scrollWidth - window.innerWidth),
          broken,
          heroH: hr ? Math.round(hr.height) : 0,
          heroPct: hr ? Math.round((hr.height / window.innerHeight) * 100) : 0,
          clipped,
          h1: (document.querySelector("h1")?.textContent || "").trim().slice(0, 36),
        };
      });
      checks++;
      const tag = `${vp.name}:${route.name}`;
      if (m.overflow > 1) fails.push(`${tag}: horizontal overflow ${m.overflow}px`);
      if (m.broken) fails.push(`${tag}: ${m.broken} broken visible image(s)`);
      if (m.clipped) fails.push(`${tag}: ${m.clipped} element(s) past the right edge`);
      if (errs.length) fails.push(`${tag}: ${[...new Set(errs)].slice(0, 2).join(" | ")}`);

      if (AXE) {
        const res = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
        const bad = res.violations.filter((v) => v.impact === "critical" || v.impact === "serious");
        if (bad.length) fails.push(`${tag}: axe ${bad.map((v) => `${v.id}(${v.nodes.length})`).join(", ")}`);
        console.log(`axe ${tag.padEnd(26)} ${bad.length ? "FAIL " + bad.map((v) => v.id).join(",") : "ok"} (${res.violations.length} total)`);
      }

      if (SHOTS && SHOT_SET.has(tag)) {
        await page.screenshot({ path: `${OUT}/v54-${route.name}-${vp.name}.png` });
      }
      if (m.overflow > 1 || m.broken || m.clipped || errs.length || (route.name === "home" && ONLY)) {
        console.log(`${tag.padEnd(28)} overflow=${m.overflow} broken=${m.broken} clipped=${m.clipped} hero=${m.heroH}px(${m.heroPct}%) h1="${m.h1}"`);
      }
    }
    console.log(`viewport ${vp.name.padEnd(14)} done`);
    await ctx.close();
  }

  await browser.close();
  server.close();
  console.log(`\n${checks} viewport-route checks. ${fails.length} problem(s).`);
  for (const f of fails) console.log("  FAIL " + f);
  if (fails.length) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
