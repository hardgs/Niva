// Niva vrange — the pure, testable core of the "cache while streaming" range
// cache (v48). Loaded by sw.js via importScripts; unit-tested by
// scripts/test-stream-cache.mjs (no DOM/SW APIs here so both run it
// byte-for-byte). Spec Part 3 rules: media identity = the stream PATH (the
// ?t= token rotates hourly and is never a cache key); content identity = the
// Worker ETag — a change invalidates that media's ranges; only bounded 206
// pieces are persisted; the cache is byte-budgeted with per-media LRU
// eviction; cached ranges are never a download (no ?dl=1 interplay).
(function (global) {
  "use strict";

  // Persisted pieces are capped: browsers ask for huge tail ranges
  // (`bytes=<size-64k>-`) but ALSO sometimes issue open-ended ranges that a
  // server answers with the rest of the file — a single entry must never
  // swallow the whole media.
  var MAX_PERSIST_BYTES = 32 * 1024 * 1024;
  // After this many range islands a media entry is beyond repair (the
  // player is hopping all over the file) — evict instead of growing forever.
  var MAX_RANGES = 96;

  function isNum(n) {
    return typeof n === "number" && isFinite(n);
  }

  /** RFC 9110 single-range parser (same shape as the Worker's parseRange).
   *  Returns {start,end} inclusive, "invalid" for a malformed/unusable
   *  header, or null when there is no header at all. */
  function parseRange(header, size) {
    if (header == null || header === "") return null;
    var m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
    if (!m) return "invalid";
    var a = m[1], b = m[2];
    if (a === "" && b === "") return "invalid";
    if (a === "") {
      var suffix = Number(b);
      if (!isFinite(suffix) || suffix <= 0) return "invalid";
      return { start: Math.max(0, size - suffix), end: size - 1 };
    }
    var start = Number(a);
    if (!isFinite(start) || start >= size) return "invalid";
    var end = b === "" ? size - 1 : Math.min(Number(b), size - 1);
    if (end < start) return "invalid";
    return { start: start, end: end };
  }

  /** Parse `content-range: bytes A-B/Total` → {start, end, size}.
   *  `*` totals (unknown size) yield null — nothing can be cached safely. */
  function parseContentRange(header) {
    if (!header) return null;
    var m = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(String(header).trim());
    if (!m) return null;
    var total = m[3] === "*" ? NaN : Number(m[3]);
    return {
      start: Number(m[1]),
      end: Number(m[2]),
      size: isFinite(total) ? total : null,
    };
  }

  /** Normalize a range list: sorted, exact duplicates and fully-subsumed
   *  islands dropped. ADJACENT islands are NOT fused — each island here maps
   *  1:1 to one stored response body (key = media|start-end); fusing would
   *  make the index claim coverage the storage doesn't have. Coverage math
   *  (covers) works fine on unfused islands. */
  function normalizeRanges(list) {
    var sorted = (list || [])
      .filter(function (r) { return r && isNum(r.start) && isNum(r.end) && r.end >= r.start; })
      .map(function (r) { return { start: r.start, end: r.end }; })
      .sort(function (a, b) { return a.start - b.start || a.end - b.end; });
    var out = [];
    for (var i = 0; i < sorted.length; i++) {
      var cur = sorted[i];
      var last = out[out.length - 1];
      if (last && cur.end <= last.end) continue; // duplicate or subsumed
      out.push({ start: cur.start, end: cur.end });
    }
    // Second pass: an island subsumed by a LATER one (not caught above).
    return out.filter(function (r) {
      return !out.some(function (other) {
        return other !== r && other.start <= r.start && other.end >= r.end;
      });
    });
  }

  /** Storage key for one persisted island — MUST be identical in resolve()
   *  and in the service worker's cache.put. encodeURIComponent keeps the
   *  key free of characters that browsers rewrite inside URLs. */
  function pieceKey(mediaKey, start, end) {
    return encodeURIComponent(mediaKey) + "|" + start + "-" + end;
  }

  /** Prefix matching ALL stored islands of one media (the "|" separator
   *  cannot occur inside encodeURIComponent output, so this can never
   *  collide with a different media whose encoded path merely shares a
   *  prefix). */
  function piecePrefix(mediaKey) {
    return encodeURIComponent(mediaKey) + "|";
  }

  /** Does the cached range set fully cover [start, end] inclusive? */
  function covers(ranges, start, end) {
    var need = start;
    var sorted = (ranges || []).slice().sort(function (a, b) { return a.start - b.start; });
    for (var i = 0; i < sorted.length; i++) {
      var r = sorted[i];
      if (r.start > need) return false;
      if (r.end >= need) need = r.end + 1;
      if (need > end) return true;
    }
    return need > end;
  }

  /** Byte intersection of [aStart,aEnd] and [bStart,bEnd], or null. */
  function intersect(aStart, aEnd, bStart, bEnd) {
    var s = Math.max(aStart, bStart);
    var e = Math.min(aEnd, bEnd);
    return s <= e ? { start: s, end: e } : null;
  }

  /** Persist decision for one network response. */
  function shouldPersist(status, contentRangeHeader, rangeHeaderValue) {
    if (status !== 206) return false; // only verifiable partial content
    var cr = parseContentRange(contentRangeHeader);
    if (!cr || cr.size == null) return false;
    var bytes = cr.end - cr.start + 1;
    if (bytes <= 0) return false;
    if (bytes > MAX_PERSIST_BYTES) return false;
    // Refuse degenerate open-ended ranges that were answered with a giant
    // tail — the cap above already handles the giant part, this keeps the
    // math honest when the header lies.
    var req = parseRange(rangeHeaderValue, cr.size);
    if (req === "invalid" || req === null) return false;
    return true;
  }

  /** Eviction plan: evict WHOLE media entries (LRU by lastAccess, then the
   *  smallest-at-front is irrelevant — coldest first) until under budget.
   *  Returns the media keys to delete. Never returns the entry currently in
   *  use (`activeKey`) — playback data is never evicted out from under a
   *  running stream. */
  function trimPlan(index, maxBytes, activeKey) {
    var keys = [];
    for (var k in index) {
      if (Object.prototype.hasOwnProperty.call(index, k) && k !== activeKey) {
        keys.push(k);
      }
    }
    keys.sort(function (a, b) {
      var ea = index[a], eb = index[b];
      return (ea.lastAccess || 0) - (eb.lastAccess || 0) || (ea.bytes || 0) - (eb.bytes || 0);
    });
    var total = 0;
    for (var m in index) {
      if (Object.prototype.hasOwnProperty.call(index, m)) total += index[m].bytes || 0;
    }
    var victims = [];
    for (var i = 0; i < keys.length && total > maxBytes; i++) {
      victims.push(keys[i]);
      total -= index[keys[i]].bytes || 0;
    }
    return victims;
  }

  /** Safe index load: unknown shapes become an empty index instead of
   *  poisoning the SW (corrupt/missing index entries must recover). */
  function indexFrom(json) {
    var out = {};
    if (!json || typeof json !== "object") return out;
    for (var key in json) {
      if (!Object.prototype.hasOwnProperty.call(json, key)) continue;
      var e = json[key];
      if (!e || typeof e !== "object") continue;
      var ranges = normalizeRanges(e.ranges || []);
      if (ranges.length > MAX_RANGES) continue; // beyond repair — drop
      var sum = 0;
      for (var i = 0; i < ranges.length; i++) {
        sum += ranges[i].end - ranges[i].start + 1;
      }
      out[key] = {
        etag: typeof e.etag === "string" ? e.etag : "",
        size: isNum(e.size) && e.size > 0 ? e.size : 0,
        ranges: ranges,
        // Recompute bytes from ranges when the accounting drifted — stored
        // entries are the source of truth, the sum is bookkeeping.
        bytes: sum,
        lastAccess: isNum(e.lastAccess) ? e.lastAccess : 0,
        name: typeof e.name === "string" ? e.name : "",
      };
    }
    return out;
  }

  /** The whole v48 streaming-cache decision for one Range request.
   *  Returns:
   *    { kind: "serve", start, end, pieces: [{key, sliceStart, sliceEnd}] }
   *      — fully covered by cache; pieces reference stored entries in order.
   *    { kind: "network" } — go to the wire (and maybe persist afterwards).
   */
  function resolve(index, mediaKey, rangeHeader) {
    var entry = index[mediaKey];
    if (!entry || !entry.size || !entry.etag) return { kind: "network" };
    var req = parseRange(rangeHeader, entry.size);
    if (req === "invalid" || req === null) return { kind: "network" };
    if (!covers(entry.ranges, req.start, req.end)) return { kind: "network" };
    var pieces = [];
    var cursor = req.start;
    var sorted = entry.ranges.slice().sort(function (a, b) { return a.start - b.start; });
    while (cursor <= req.end) {
      for (var i = 0; i < sorted.length; i++) {
        var hit = intersect(cursor, req.end, sorted[i].start, sorted[i].end);
        if (hit) {
          pieces.push({
            // Storage key of the island's FULL stored body…
            key: pieceKey(mediaKey, sorted[i].start, sorted[i].end),
            // …and the byte window INSIDE that body for this request:
            sliceStart: hit.start - sorted[i].start,
            sliceEnd: hit.end - sorted[i].start,
            start: hit.start,
            end: hit.end,
          });
          cursor = hit.end + 1;
          break;
        }
      }
    }
    if (!pieces.length) return { kind: "network" };
    return { kind: "serve", start: req.start, end: req.end, pieces: pieces, size: entry.size };
  }

  /** Index update after persisting one 206 piece. Mutates nothing — returns
   *  { index, added, fragmented }. `added=false` when the island was already
   *  covered (skip the redundant cache.put — an orphan piece would waste
   *  quota). `fragmented=true` when the media exceeded MAX_RANGES: the media
   *  entry was dropped and the caller must delete its stored pieces too.
   *  ETag mismatch wipes the media's old ranges first. */
  function applyPersist(index, mediaKey, opts) {
    var cr = opts && opts.contentRange;
    var etag = opts && opts.etag || "";
    var name = opts && opts.name || "";
    var now = (opts && opts.now) || 0;
    if (!cr || cr.size == null) return { index: index, added: false, fragmented: false };
    var out = {};
    for (var k in index) {
      if (Object.prototype.hasOwnProperty.call(index, k)) out[k] = index[k];
    }
    var entry = out[mediaKey] || {
      etag: "", size: 0, ranges: [], bytes: 0, lastAccess: 0, name: name,
    };
    // Validators changed → the cached ranges belong to a different content
    // version and must never mix (spec Part 3: "do not mix ranges").
    if (entry.etag && etag && entry.etag !== etag) {
      entry = { etag: etag, size: cr.size, ranges: [], bytes: 0, lastAccess: now, name: name };
    } else {
      entry.etag = etag || entry.etag;
      entry.size = cr.size;
      entry.name = name || entry.name;
    }
    var before = entry.ranges.length;
    entry.ranges = normalizeRanges(entry.ranges.concat([{ start: cr.start, end: cr.end }]));
    var added = entry.ranges.length !== before ||
      !entry.ranges.some(function (r) {
        return r.start <= cr.start && r.end >= cr.end;
      });
    if (entry.ranges.length > MAX_RANGES) {
      // Fragmentation doom-loop: drop the media (its entries are deleted by
      // the caller using this signal) rather than caching forever.
      delete out[mediaKey];
      return { index: out, added: false, fragmented: true };
    }
    var sum = 0;
    for (var i = 0; i < entry.ranges.length; i++) {
      sum += entry.ranges[i].end - entry.ranges[i].start + 1;
    }
    entry.bytes = sum;
    entry.lastAccess = now;
    out[mediaKey] = entry;
    return { index: out, added: added, fragmented: false };
  }

  global.NivaVRange = {
    MAX_PERSIST_BYTES: MAX_PERSIST_BYTES,
    MAX_RANGES: MAX_RANGES,
    parseRange: parseRange,
    parseContentRange: parseContentRange,
    normalizeRanges: normalizeRanges,
    pieceKey: pieceKey,
    piecePrefix: piecePrefix,
    covers: covers,
    intersect: intersect,
    shouldPersist: shouldPersist,
    trimPlan: trimPlan,
    indexFrom: indexFrom,
    resolve: resolve,
    applyPersist: applyPersist,
  };
})(typeof self !== "undefined" ? self : this);
