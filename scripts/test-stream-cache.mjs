// v48 verification: the range-aware streaming cache must behave exactly as
// the product spec (Part 3) demands. This script loads the REAL ui/public/
// vrange.js and the REAL ui/public/sw.js into a Node sandbox (stub Cache
// Storage + a synthetic /stream/ server) and drives actual Range requests
// through the service worker's fetch handler.
//
//   node scripts/test-stream-cache.mjs
//
// Cases: network→persist, cache hit (no second network hit), partial
// coverage falls through, ETag change invalidates ranges, sc=0 opt-out,
// disabled message wipes + stops interception, LRU eviction respects the
// byte budget and never evicts the media being streamed, corrupt index
// recovers, quota failure flips sessionOff without breaking playback.
import { readFileSync } from "node:fs";
import vm from "node:vm";
import assert from "node:assert";

const ROOT = new URL("../ui/public/", import.meta.url);
const vrSrc = readFileSync(new URL("vrange.js", ROOT), "utf8");
const swSrc = readFileSync(new URL("sw.js", ROOT), "utf8");

let passed = 0;
let failed = 0;
async function ok(name, fn) {
  try {
    await fn();
    passed++;
    console.log("  ok — " + name);
  } catch (e) {
    failed++;
    console.error("  FAIL — " + name + ": " + (e && e.message));
    process.exitCode = 1;
  }
}

// ---------------------------------------------------------------- sandbox --
function makeSandbox({ fileBytes = 1000, etag = '"drive-1000"', failQuota = false } = {}) {
  const sandbox = {
    // Standard Web APIs the SW code relies on (Node provides the real ones);
    // `fetch` is overridden below to answer from the stub stream server.
    URL, Request, Response, Headers, Blob, setTimeout, clearTimeout,
  };
  vm.createContext(sandbox);

  // Synthetic /stream/ server: answers Range requests with real 206s.
  let networkHits = 0;
  let currentEtag = etag;
  const streamServer = {
    respond(req) {
      networkHits++;
      const range = req.headers.get("range") || "";
      const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      let start = 0, end = fileBytes - 1;
      if (m) {
        if (m[1] !== "") start = Number(m[1]);
        if (m[2] !== "") end = Number(m[2]);
        else if (m[1] === "") { start = fileBytes - Number(m[2]); }
      }
      const slice = new Uint8Array(fileBytes).slice(start, end + 1);
      // Deterministic pattern: byte i has value i % 251 — assertions can
      // verify exact bytes across reassembly.
      for (let i = 0; i < slice.length; i++) slice[i] = (start + i) % 251;
      return new Response(slice, {
        status: 206,
        headers: {
          "content-type": "video/mp4",
          "content-length": String(slice.length),
          "content-range": `bytes ${start}-${end}/${fileBytes}`,
          "accept-ranges": "bytes",
          etag: currentEtag,
        },
      });
    },
    get networkHits() { return networkHits; },
    set etag(v) { currentEtag = v; },
  };
  sandbox.fetch = (input) => Promise.resolve(streamServer.respond(input));
  sandbox.streamServer = streamServer;

  // Cache Storage stub (Map-backed, string-or-request keys).
  function makeCache() {
    const store = new Map(); // url -> { key, res }
    return {
      async put(key, res) {
        if (failQuota) throw new Error("QuotaExceededError");
        const url = typeof key === "string" ? key : key.url;
        store.set(url, { key, res });
      },
      async match(key) {
        const url = typeof key === "string" ? key : key.url;
        const hit = store.get(url);
        return hit ? hit.res.clone() : undefined;
      },
      async keys() {
        return [...store.values()].map((v) => (typeof v.key === "string" ? { url: v.key } : v.key));
      },
      async delete(key) {
        const url = typeof key === "string" ? key : key.url;
        return store.delete(url);
      },
      get size() { return store.size; },
    };
  }
  const cachesStore = new Map();
  sandbox.caches = {
    async open(name) {
      if (!cachesStore.has(name)) cachesStore.set(name, makeCache());
      return cachesStore.get(name);
    },
    async keys() { return [...cachesStore.keys()]; },
    async delete(name) { return cachesStore.delete(name); },
    _store: cachesStore,
  };

  // Synthetic /stream/ server details live above; this stub replaces the
  // network for the SW under test.

  sandbox.location = { origin: "https://app.test" };
  sandbox.importScripts = () => {}; // vrange.js is loaded below, before sw.js

  // The captured fetch handler + message handler from the real sw.js.
  const listeners = {};
  sandbox.addEventListener = (type, fn) => { listeners[type] = fn; };

  // Load vrange (attaches NivaVRange to the sandbox `self`), then the SW.
  vm.runInContext("var self = this;", sandbox);
  vm.runInContext(vrSrc, sandbox, { filename: "vrange.js" });
  vm.runInContext(swSrc, sandbox, { filename: "sw.js" });

  const VR = sandbox.NivaVRange;
  assert.ok(VR, "vrange.js must export NivaVRange");

  async function drive(url, rangeHeader) {
    const req = new Request(url, {
      headers: rangeHeader ? { range: rangeHeader } : {},
    });
    const event = {
      request: req,
      _waited: [],
      responded: undefined,
      respondWith(p) { this.responded = p; },
      waitUntil(p) { this._waited.push(p); },
    };
    listeners.fetch(event);
    if (!event.responded) return { bypassed: true };
    const res = await event.responded;
    await Promise.all(event._waited.map((p) => Promise.resolve(p).catch(() => {})));
    return { bypassed: false, res };
  }

  return { sandbox, VR, listeners, drive, cachesStore };
}

const STREAM = "https://app.test/stream/tt0903747/movie.mkv";
const bytes = async (res) => new Uint8Array(await res.arrayBuffer());

// ------------------------------------------------------------------ units --
console.log("NivaVRange unit logic:");
const { VR } = makeSandbox();
await ok("parseRange: suffix, open-ended, invalid, no header", () => {
    assert.deepEqual(VR.parseRange("bytes=-100", 1000), { start: 900, end: 999 });
    assert.deepEqual(VR.parseRange("bytes=100-", 1000), { start: 100, end: 999 });
    assert.equal(VR.parseRange("bytes=1000-", 1000), "invalid");
    assert.equal(VR.parseRange("wibble", 1000), "invalid");
    assert.equal(VR.parseRange(null, 1000), null);
});
await ok("normalizeRanges: subsumed islands dropped, adjacent NOT fused", () => {
    assert.deepEqual(
      VR.normalizeRanges([{ start: 500, end: 999 }, { start: 0, end: 499 }, { start: 200, end: 300 }]),
      [{ start: 0, end: 499 }, { start: 500, end: 999 }],
    );
    assert.deepEqual(VR.normalizeRanges([{ start: 0, end: 99 }, { start: 100, end: 199 }]), [
      { start: 0, end: 99 },
      { start: 100, end: 199 },
    ]);
});
await ok("covers + intersect math", () => {
    const r = [{ start: 0, end: 499 }, { start: 500, end: 999 }];
    assert.equal(VR.covers(r, 0, 999), true);
    assert.equal(VR.covers(r, 100, 1099), false);
    assert.deepEqual(VR.intersect(10, 20, 15, 30), { start: 15, end: 20 });
});
await ok("shouldPersist refuses 200s, unknown totals and 32 MiB+ pieces", () => {
    assert.equal(VR.shouldPersist(200, null, "bytes=0-"), false);
    assert.equal(VR.shouldPersist(206, "bytes 0-1/*", "bytes=0-1"), false);
    assert.equal(
      VR.shouldPersist(206, `bytes 0-${33 * 1024 * 1024}/100000000`, `bytes=0-${33 * 1024 * 1024}`),
      false,
    );
    assert.equal(VR.shouldPersist(206, "bytes 0-999/1000", "bytes=0-"), true);
});
await ok("applyPersist: subsumed island adds nothing; new island adds", () => {
    let r = VR.applyPersist({}, "/m", { contentRange: { start: 0, end: 99, size: 1000 }, etag: '"a"', now: 1 });
    assert.equal(r.added, true);
    r = VR.applyPersist(r.index, "/m", { contentRange: { start: 10, end: 50, size: 1000 }, etag: '"a"', now: 2 });
    assert.equal(r.added, false, "fully covered island must not store a duplicate piece");
    r = VR.applyPersist(r.index, "/m", { contentRange: { start: 100, end: 199, size: 1000 }, etag: '"a"', now: 3 });
    assert.equal(r.added, true);
    assert.deepEqual(r.index["/m"].ranges, [
      { start: 0, end: 99 },
      { start: 100, end: 199 },
    ]);
  });
await ok("applyPersist mixes nothing across ETag versions", () => {
    let r = VR.applyPersist({}, "/m", { contentRange: { start: 0, end: 99, size: 1000 }, etag: '"a"', now: 1 });
    r = VR.applyPersist(r.index, "/m", { contentRange: { start: 100, end: 199, size: 1000 }, etag: '"b"', now: 2 });
    assert.deepEqual(r.index["/m"].ranges, [{ start: 100, end: 199 }]);
    assert.equal(r.index["/m"].etag, '"b"');
  });
await ok("trimPlan: LRU by media, active entry never evicted", () => {
    const idx = {
      cold: { etag: "e", size: 10, ranges: [], bytes: 900, lastAccess: 1 },
      warm: { etag: "e", size: 10, ranges: [], bytes: 100, lastAccess: 2 },
      active: { etag: "e", size: 10, ranges: [], bytes: 50, lastAccess: 0 },
    };
    assert.deepEqual(VR.trimPlan(idx, 200, "active"), ["cold"]);
  });

// -------------------------------------------------------- sw behaviorals --
console.log("Service worker streaming cache (real sw.js):");

await ok("first Range request goes to network and the piece is persisted", async () => {
  const { drive, cachesStore } = makeSandbox();
  const r1 = await drive(STREAM, "bytes=0-99");
  assert.equal(r1.bypassed, false);
  assert.equal(r1.res.status, 206);
  assert.equal(r1.res.headers.get("x-niva-cache"), undefined);
  const vr = cachesStore.get("niva-vrange-v1");
  assert.ok(vr.size >= 2, "piece + index stored");
  const idx = JSON.parse(await (await vr.match("__niva-vrange-index__")).text());
  assert.equal(idx["/stream/tt0903747/movie.mkv"].etag, '"drive-1000"');
});

await ok("second covered Range request is served from the cache (zero network)", async () => {
  const { drive, cachesStore, sandbox } = makeSandbox();
  await drive(STREAM, "bytes=0-99");
  const hitsBefore = sandbox.streamServer.networkHits;
  const r2 = await drive(STREAM, "bytes=0-99");
  assert.equal(r2.res.status, 206);
  assert.equal(r2.res.headers.get("x-niva-cache"), "vrange");
  assert.equal(r2.res.headers.get("content-range"), "bytes 0-99/1000");
  assert.equal(sandbox.streamServer.networkHits, hitsBefore, "no network hit for a covered range");
  const got = await bytes(r2.res);
  for (let i = 0; i < 100; i++) assert.equal(got[i], i % 251, "byte " + i + " exact");
});

await ok("multi-piece request is reassembled across cached islands", async () => {
  const { drive, sandbox } = makeSandbox();
  await drive(STREAM, "bytes=0-99");
  await drive(STREAM, "bytes=100-199");
  const hitsBefore = sandbox.streamServer.networkHits;
  const r = await drive(STREAM, "bytes=0-199");
  assert.equal(r.res.headers.get("x-niva-cache"), "vrange");
  assert.equal(r.res.headers.get("content-range"), "bytes 0-199/1000");
  const got = await bytes(r.res);
  assert.equal(got.length, 200);
  for (let i = 0; i < 200; i++) assert.equal(got[i], i, "byte " + i + " must be exact");
  assert.equal(sandbox.streamServer.networkHits, hitsBefore);
});

await ok("uncovered range falls through to the network and extends the cache", async () => {
  const { drive, sandbox, cachesStore } = makeSandbox();
  await drive(STREAM, "bytes=0-99");
  const r = await drive(STREAM, "bytes=500-599");
  assert.equal(r.res.status, 206);
  assert.equal(r.res.headers.get("x-niva-cache"), undefined);
  const vr = cachesStore.get("niva-vrange-v1");
  const idx = JSON.parse(await (await vr.match("__niva-vrange-index__")).text());
  assert.deepEqual(idx["/stream/tt0903747/movie.mkv"].ranges, [
    { start: 0, end: 99 },
    { start: 500, end: 599 },
  ]);
});

await ok("ETag change invalidates the old version's ranges on next network touch", async () => {
  const { drive, sandbox, cachesStore } = makeSandbox();
  await drive(STREAM, "bytes=0-99");
  sandbox.streamServer.etag = '"drive-1000-v2"';
  // A covered range keeps being served from cache (cache-first, like the
  // browser's own HTTP cache — content changes are detected when a network
  // response arrives). Drive an UNCOVERED range to force the network:
  const r = await drive(STREAM, "bytes=500-599");
  assert.equal(r.res.status, 206);
  assert.equal(r.res.headers.get("etag"), '"drive-1000-v2"');
  const vr = cachesStore.get("niva-vrange-v1");
  const idx = JSON.parse(await (await vr.match("__niva-vrange-index__")).text());
  const e = idx["/stream/tt0903747/movie.mkv"];
  assert.equal(e.etag, '"drive-1000-v2"');
  assert.deepEqual(e.ranges, [{ start: 500, end: 599 }], "old version's ranges wiped, only the new version's piece remains");
});

await ok("?sc=0 bypasses the cache entirely (genuine disabled mode)", async () => {
  const { drive, cachesStore } = makeSandbox();
  const r = await drive(STREAM + "?sc=0", "bytes=0-99");
  assert.equal(r.bypassed, true, "SW must not respond — browser handles it");
  assert.equal(cachesStore.get("niva-vrange-v1"), undefined);
});

await ok("disabled message wipes the cache and stops future interception", async () => {
  const { drive, listeners, cachesStore } = makeSandbox();
  await drive(STREAM, "bytes=0-99");
  const waited = [];
  listeners.message({ data: { type: "niva:streamcache", enabled: false }, waitUntil: (p) => waited.push(p) });
  await Promise.all(waited);
  assert.equal(cachesStore.get("niva-vrange-v1"), undefined, "cache wiped on disable");
  const r = await drive(STREAM, "bytes=0-99");
  assert.equal(r.bypassed, true, "disabled: no interception");
});

await ok("byte budget evicts the coldest media, never the streaming one", async () => {
  const { drive, listeners, cachesStore } = makeSandbox();
  // maxBytes must be ≥ 64 MiB per the guard, so use a real message with the
  // minimum and cache two media far apart in time.
  listeners.message({ data: { type: "niva:streamcache", enabled: true, maxBytes: 64 * 1024 * 1024 }, waitUntil: () => {} });
  const A = "https://app.test/stream/tt111/a.mkv";
  const B = "https://app.test/stream/tt222/b.mkv";
  await drive(A, "bytes=0-999999"); // ~1 MiB piece
  // Wait — the stub file is 1000 bytes; the server caps end at size-1, so
  // this persists a 1000-byte piece under /tt111/a.mkv. Use index surgery
  // instead: rewrite the index with two big media entries to force eviction.
  const vr = await cachesStore.get("niva-vrange-v1");
  const idxKey = "__niva-vrange-index__";
  const idx = JSON.parse(await (await vr.match(idxKey)).text());
  idx["/stream/tt222/b.mkv"] = {
    etag: '"e"',
    size: 100 * 1024 * 1024,
    // A real 70 MiB island — indexFrom recomputes bytes from ranges, so the
    // span itself must carry the size.
    ranges: [{ start: 0, end: 70 * 1024 * 1024 - 1 }],
    bytes: 70 * 1024 * 1024,
    lastAccess: 1,
  };
  idx["/stream/tt111/a.mkv"].lastAccess = Date.now();
  await vr.put(idxKey, new Response(JSON.stringify(idx)));
  // Now stream C: budget 64 MiB, b is 70 MiB cold → b must be evicted, a kept.
  const C = "https://app.test/stream/tt333/c.mkv";
  const r = await drive(C, "bytes=0-99");
  assert.equal(r.res.status, 206);
  const idx2 = JSON.parse(await (await vr.match(idxKey)).text());
  assert.equal(idx2["/stream/tt222/b.mkv"], undefined, "cold oversized media evicted");
  assert.ok(idx2["/stream/tt111/a.mkv"], "recent media survives");
  assert.ok(idx2["/stream/tt333/c.mkv"], "active media survives");
});

await ok("quota failure sets sessionOff but playback responses still flow", async () => {
  const { drive, cachesStore } = makeSandbox({ failQuota: true });
  const r = await drive(STREAM, "bytes=0-99");
  assert.equal(r.res.status, 206, "playback unaffected by quota failure");
  assert.equal(cachesStore.get("niva-vrange-v1").size, 0, "nothing persisted under quota failure");
  const r2 = await drive(STREAM, "bytes=0-99");
  assert.equal(r2.bypassed, true, "sessionOff stops further interception this session");
});

await ok("corrupt index recovers as empty instead of poisoning the SW", async () => {
  const { drive, sandbox, cachesStore } = makeSandbox();
  const vr = await sandbox.caches.open("niva-vrange-v1");
  await vr.put("__niva-vrange-index__", new Response("{not json"));
  const r = await drive(STREAM, "bytes=0-99");
  assert.equal(r.res.status, 206);
  const idx = JSON.parse(await (await vr.match("__niva-vrange-index__")).text());
  assert.ok(idx["/stream/tt0903747/movie.mkv"], "rebuilt from the network response");
});

await ok("index self-heals drifted byte accounting from stored ranges", () => {
  const { VR } = makeSandbox();
  const idx = VR.indexFrom({
    "/m": { etag: '"e"', size: 100, ranges: [{ start: 0, end: 49 }], bytes: 99999, lastAccess: 5 },
  });
  assert.equal(idx["/m"].bytes, 50, "bytes recomputed from ranges");
});

console.log("\n" + passed + " checks passed, " + failed + " failed");
if (process.exitCode) process.exit(1);
