/* Niva web client — vanilla JS, zero dependencies, no build step.
   Routes: #/ (landing / home), #/auth, #/home, #/library, #/title/<id>,
           #/search, #/discover, #/calendar, #/playlists, #/downloads, #/jobs,
           #/settings, #/year, #/u/<name>, #/p/<token>,
           #/watch/<titleId>?file=… (registered by player.js) */
(function () {
  "use strict";

  var AT_KEY = "niva.at";
  var RT_KEY = "niva.rt";
  var SERVER_KEY = "niva_server";
  var PROFILE_KEY = "niva.profile";
  var LANG_KEY = "niva.lang";
  var THEME_KEY = "niva.theme";
  var I18N = {};

  // Native shell detection (Tauri 2 — the Android/mobile webview). When the
  // local Rust core is available, ALL RPC/REST traffic routes through it via
  // window.__TAURI__.core.invoke: the webview never opens an external
  // connection itself — the core speaks binary protobuf over HTTPS
  // (application/proto) for niva.v1.Api. In a plain browser (PWA) everything
  // stays same-origin Connect-JSON.
  var HAS_TAURI = false;
  try { HAS_TAURI = !!(window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke); } catch (e) { /* browser */ }
  var TAURI = HAS_TAURI ? window.__TAURI__.core : null;

  /** Theme engine — every palette is a color-wheel (Newton) harmony set:
   *  one dominant hue for surfaces, a complementary accent, analogous
   *  support, all AA-checked. See styles.css "THEMES" for the color math. */
  var THEME_COLORS = {
    midnight: "#070a18",
    aurora: "#070810",
    sunset: "#12060f",
    forest: "#04120e",
    noir: "#0c0f0e",
    daylight: "#f2f5fc",
    matcha: "#0c120e",
  };
  function applyTheme(id) {
    var name = THEME_COLORS[id] ? id : "midnight";
    document.documentElement.dataset.theme = name;
    try { localStorage.setItem(THEME_KEY, name); } catch (e) { /* private mode */ }
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", THEME_COLORS[name]);
    // Re-check the accent override against the new background.
    applyAppearance(loadAppearance());
  }

  // Appearance Studio (v50): every control maps to <html> CSS vars / data attributes.
  var APPEARANCE_KEY = "niva.appearance";
  var APPEARANCE_DEFAULTS = { accent: "", density: "comfortable", poster: "medium", radius: "soft", scale: 100, motion: "auto" };
  var APPEARANCE_RADII = { sharp: ["8px", "6px", "4px"], soft: ["16px", "10px", "8px"], round: ["22px", "16px", "12px"] };
  function loadAppearance() {
    try { return Object.assign({}, APPEARANCE_DEFAULTS, JSON.parse(localStorage.getItem(APPEARANCE_KEY) || "{}") || {}); }
    catch (e) { return Object.assign({}, APPEARANCE_DEFAULTS); }
  }
  function validHexColor(c) { return typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c); }
  function relLum(hex) {
    var v = [1, 3, 5].map(function (i) { var c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); });
    return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
  }
  function cssHex(str, fallback) {
    str = String(str || "").trim();
    if (validHexColor(str)) return str;
    var m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/i.exec(str);
    return m ? "#" + [m[1], m[2], m[3]].map(function (n) { return ("0" + Number(n).toString(16)).slice(-2); }).join("") : fallback;
  }
  function applyAppearance(prefs) {
    prefs = Object.assign({}, APPEARANCE_DEFAULTS, prefs || {});
    var root = document.documentElement, ok = true;
    var accent = validHexColor(prefs.accent) ? prefs.accent : "";
    if (accent) {
      var la = relLum(accent), lb = relLum(cssHex(getComputedStyle(root).getPropertyValue("--bg"), "#0b0c10"));
      if ((Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05) < 3) { accent = ""; ok = false; }
    }
    if (accent) {
      var rgb = [1, 3, 5].map(function (i) { return parseInt(accent.slice(i, i + 2), 16); });
      root.style.setProperty("--accent", accent);
      root.style.setProperty("--ring", "rgba(" + rgb.join(",") + ",.22)");
      root.style.setProperty("--focus-ring", accent);
    } else { ["--accent", "--ring", "--focus-ring"].forEach(function (v) { root.style.removeProperty(v); }); }
    root.dataset.density = prefs.density === "compact" ? "compact" : "comfortable";
    root.dataset.poster = ["small", "medium", "large"].indexOf(prefs.poster) >= 0 ? prefs.poster : "medium";
    root.dataset.motion = prefs.motion === "reduced" ? "reduced" : "auto";
    var scale = Number(prefs.scale);
    root.style.fontSize = scale >= 85 && scale <= 130 && scale !== 100 ? scale + "%" : "";
    var r = APPEARANCE_RADII[prefs.radius] || APPEARANCE_RADII.soft;
    ["--radius", "--radius-sm", "--radius-xs"].forEach(function (v, i) { root.style.setProperty(v, r[i]); });
    return ok;
  }

  // v51: title cache shared by loadLibraryData / renderTitleDetail (was assigned
  // without a declaration after v50 removed its dead helper — strict mode threw
  // "titleCache is not defined" on Home and Library).
  var titleCache = [];

  var state = {
    user: null,
    token: localStorage.getItem(AT_KEY) || "",
    // Native only: the backend address picked on connect.html + the rotating
    // refresh token (the core keeps cookies out of the picture).
    server: localStorage.getItem(SERVER_KEY) || "",
    refresh: localStorage.getItem(RT_KEY) || "",
    profiles: [],
    activeProfile: localStorage.getItem(PROFILE_KEY) || "",
    favorites: {},
    watchlist: {},
    wanted: {},   // v10: catalog watchlist keyed by IMDb id ("My list")
    catalog: [],  // v10: cached BrowseCatalog items (flat) for "more like this"
    progress: {},
    jobs: [],
    playerSettings: {},
    notifications: null,
    ws: null,
    wsWanted: false,
    wsBackoff: 1000,
    wsPollTimer: null,
    booted: false,
    view: "",
    routeSeq: 0,
    offlineQueue: JSON.parse(localStorage.getItem("niva.watchq") || "[]"),
  };

  var app = document.getElementById("app");

  // ------------------------------------------------------------------ dom

  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === null || v === undefined || v === false) return;
        if (k === "class") el.className = v;
        else if (k === "dataset" && v && typeof v === "object") {
          Object.keys(v).forEach(function (dk) { el.dataset[dk] = String(v[dk]); });
        }
        else if (k.slice(0, 2) === "on" && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
        else el.setAttribute(k, v === true ? "" : String(v));
      });
    }
    for (var i = 2; i < arguments.length; i++) appendKid(el, arguments[i]);
    return el;
  }

  function appendKid(el, kid) {
    if (kid === null || kid === undefined || kid === false) return;
    if (Array.isArray(kid)) {
      kid.forEach(function (k) { appendKid(el, k); });
      return;
    }
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }

  function btn(label, iconName, attrs) {
    var b = h("button", Object.assign({ type: "button", class: "btn" }, attrs || {}));
    if (iconName && window.icon) b.append(window.icon(iconName));
    b.append(document.createTextNode(label));
    return b;
  }

  function chip(label, cls, iconName) {
    var c = h("span", { class: "chip" + (cls ? " chip-" + cls : "") });
    if (iconName && window.icon) c.append(window.icon(iconName));
    c.append(document.createTextNode(label));
    return c;
  }

  var toastHost = null;
  function toast(msg, kind) {
    if (!toastHost) {
      toastHost = h("div", { class: "toasts", "aria-live": "polite" });
    }
    document.body.append(toastHost);
    var t = h("div", { class: "toast" + (kind ? " toast-" + kind : "") }, msg);
    toastHost.append(t);
    setTimeout(function () { t.remove(); }, kind === "ok" && msg && msg.nodeType ? 15000 : 4200);
  }

  function fmtBytes(n) {
    if (n === 0) return "0 B"; // a real zero is a real number ("? of 10 GB" used to say "?")
    if (!n || n <= 0) return "?";
    var units = ["B", "KB", "MB", "GB", "TB"];
    var i = 0;
    var v = n;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return (i === 0 ? v : v.toFixed(1)) + " " + units[i];
  }

  function fmtDate(ms) {
    if (!ms) return "—";
    return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  }

  function shortStatus(s) { return String(s || "").replace("JOB_STATUS_", "").toLowerCase(); }
  function shortStage(s) { return String(s || "").replace("JOB_STAGE_", "").toLowerCase(); }

  // ------------------------------------------------------------------ i18n (UPDATE 1e)

  /** Accept-Language detection; English-only at launch, no machine translation. */
  function detectLang() {
    var stored = localStorage.getItem(LANG_KEY);
    if (stored) return stored;
    var langs = (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || "en"]);
    var pick = "en";
    for (var i = 0; i < langs.length; i++) {
      var l = String(langs[i] || "").slice(0, 2).toLowerCase();
      if (l) { pick = l; break; }
    }
    localStorage.setItem(LANG_KEY, pick);
    return pick;
  }

  function t(key, fallback) {
    var v = I18N[key];
    return v === undefined ? (fallback !== undefined ? fallback : key) : v;
  }

  function loadI18n() {
    var lang = detectLang();
    if (lang === "en") {
      return fetch("/i18n/en.json")
        .then(function (r) { return r.ok ? r.json() : {}; })
        .then(function (data) { I18N = data || {}; })
        .catch(function () { /* keys fall back to themselves */ });
    }
    return Promise.resolve(); // no second locale — fall back to en keys
  }

  // ------------------------------------------------------------------ api

  function authHeaders() {
    var headers = { "content-type": "application/json", "connect-protocol-version": "1" };
    if (state.token) headers.authorization = "Bearer " + state.token;
    return headers;
  }

  function rpcCall(method, body) {
    return netFetch("/niva.v1.Api/" + method, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(body || {}),
    }, READS.test(method) || method === "GetStreamToken");
  }

  // ---- resilient network: timeout, retry, short memory cache, offline copy ----
  var READS = /^(List(?!Notifications)|Get(?!StreamToken)|Search|Suggest|Browse)/;
  var REST_READS = /^\/api\/(discover|family\/row|incoming|calendar|coming)/;
  var mem = new Map(); // key -> { at, p }
  var refreshing = null;

  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  /** fetch with a 15s timeout; safe requests retry with backoff and jitter. */
  async function netFetch(url, opts, safe) {
    var tries = safe ? 3 : 1;
    for (var i = 1; ; i++) {
      var ctl = new AbortController();
      var timer = setTimeout(function () { ctl.abort(); }, safe ? 15000 : 60000);
      try {
        var res = await fetch(url, Object.assign({}, opts || {}, { signal: ctl.signal }));
        if (i >= tries || [502, 503, 504].indexOf(res.status) === -1) return res;
      } catch (e) {
        if (i >= tries) { var err = new Error("Network problem. Check your connection and try again."); err.offline = true; throw err; }
      } finally { clearTimeout(timer); }
      await wait(500 * Math.pow(2, i - 1) + Math.random() * 300);
    }
  }

  /** Share identical reads for 20s; if the network fails, use the last saved copy. */
  function cached(key, load) {
    var k = "niva.c." + ((state.user && state.user.id) || "") + "." + key;
    var hit = mem.get(k);
    if (hit && Date.now() - hit.at < 20000) return hit.p.then(clone);
    var p = load().then(function (data) {
      try { localStorage.setItem(k, JSON.stringify(data)); } catch (e) { /* quota */ }
      return data;
    }).catch(function (e) {
      mem.delete(k);
      var old = e.offline || e.status >= 500 ? localStorage.getItem(k) : null;
      if (old) return JSON.parse(old);
      throw e;
    });
    mem.set(k, { at: Date.now(), p: p });
    return p.then(clone);
  }
  function clone(d) { return JSON.parse(JSON.stringify(d)); }

  function clearSaved() {
    mem.clear();
    Object.keys(localStorage).forEach(function (k) {
      if (k.indexOf("niva.c.") === 0 || k === "niva.session") localStorage.removeItem(k);
    });
  }

  function rpc(method, body) {
    if (READS.test(method)) return cached(method + JSON.stringify(body || {}), function () { return rpcRaw(method, body); });
    if (method !== "GetStreamToken") mem.clear();
    return rpcRaw(method, body).finally(function () { if (method !== "GetStreamToken") mem.clear(); });
  }

  async function rpcRaw(method, body) {
    if (TAURI) return rpcViaCore(method, body);
    var res = await rpcCall(method, body);
    if (res.status === 401) {
      var refreshed = await tryRefresh();
      if (!refreshed) {
        signOutLocal();
        route();
        throw new Error("Session expired — please sign in again.");
      }
      res = await rpcCall(method, body);
    }
    if (!res.ok) {
      var err = {};
      try { err = await res.json(); } catch (e) { /* empty body */ }
      var e = new Error(err.message || err.code || "request failed (" + res.status + ")");
      e.errorId = err.error_id || "";
      e.status = res.status;
      throw e;
    }
    return res.json();
  }

  /** Native path: unary RPC through the local Rust core (binary protobuf
   *  over HTTPS). The core auto-refreshes on 401 when a refresh token is
   *  installed and reports the (possibly rotated) token pair back. */
  async function rpcViaCore(method, body) {
    try {
      var out = await TAURI.invoke("niva_call", {
        server: state.server,
        method: method,
        body: body || {},
        access: state.token || null,
        refresh: state.refresh || null,
      });
      saveNativeTokens(out);
      return out.result || {};
    } catch (e) {
      var msg = String((e && e.message) || e);
      if (msg.indexOf("unauthenticated") !== -1 || msg.indexOf("Session expired") !== -1) {
        var ok = await tryRefresh();
        if (ok) return rpcViaCore(method, body);
        signOutLocal();
        route();
        throw new Error("Session expired — please sign in again.");
      }
      var err = new Error(msg);
      err.status = 500;
      throw err;
    }
  }

  /** Persist the token pair the core reports back (refresh tokens rotate on
   *  EVERY use — dropping one kills the native session). */
  function saveNativeTokens(out) {
    if (!out) return;
    if (out.accessToken) {
      state.token = out.accessToken;
      localStorage.setItem(AT_KEY, state.token);
    }
    if (out.refreshToken) {
      state.refresh = out.refreshToken;
      localStorage.setItem(RT_KEY, state.refresh);
    }
  }

  /** Response-like shim over a core niva_rest result { status, retryAfter, body }. */
  function coreRestResponse(out) {
    return {
      status: out.status || 0,
      ok: (out.status || 0) >= 200 && (out.status || 0) < 300,
      headers: { get: function (name) { return String(name).toLowerCase() === "retry-after" ? (out.retryAfter || null) : null; } },
      json: async function () { return out.body === null || out.body === undefined ? {} : out.body; },
    };
  }

  async function rest(path, opts) {
    var o = Object.assign({}, opts || {});
    // Native: every REST call goes through the local core (niva_rest), so the
    // webview itself opens no external connections. Raw (non-JSON) bodies
    // (e.g. the CSV import) travel wrapped as {"__raw": ...} with their
    // declared content type.
    if (TAURI) {
      var ct = (o.headers && (o.headers["content-type"] || o.headers["Content-Type"])) || null;
      var payload = null;
      if (o.body != null) {
        if (typeof o.body === "string" && (!ct || ct.indexOf("json") !== -1)) {
          try { payload = JSON.parse(o.body); } catch (e) { payload = { __raw: o.body }; }
        } else if (typeof o.body === "string") {
          payload = { __raw: o.body };
        } else {
          payload = o.body;
        }
      }
      var out = await TAURI.invoke("niva_rest", {
        server: state.server,
        method: o.method || "GET",
        path: path,
        body: payload,
        access: state.token || null,
        contentType: ct,
        // v16: let the core revoke the refresh token on POST /api/logout
        // (harmless everywhere else — the core only sends it on that path).
        refresh: state.refresh || null,
      });
      if (out.status === 401 && (await tryRefresh())) return rest(path, opts);
      if (out.status === 429) {
        var rt = new Error("Too many requests — retry in " + (out.retryAfter || "60") + "s");
        rt.retryAfter = Number(out.retryAfter) || 60;
        throw rt;
      }
      return coreRestResponse(out);
    }
    // Merge, don't replace: a caller's content-type must not drop the auth header.
    o.headers = Object.assign({ authorization: "Bearer " + state.token }, o.headers || {});
    var safe = !o.method || o.method === "GET";
    if (!safe) mem.clear();
    var res = await netFetch(path, o, safe);
    if (res.status === 401 && await tryRefresh()) {
      o.headers.authorization = "Bearer " + state.token;
      res = await netFetch(path, o, safe);
    }
    if (res.status === 429) {
      var e = new Error("Too many requests — retry in " + (res.headers.get("retry-after") || "60") + "s");
      e.retryAfter = Number(res.headers.get("retry-after")) || 60;
      throw e;
    }
    if (!res.ok) {
      var body = {};
      try { body = await res.json(); } catch (er) { /* empty */ }
      var err = new Error(body.message || body.code || "request failed (" + res.status + ")");
      err.errorId = body.error_id || "";
      err.status = res.status;
      throw err;
    }
    return res;
  }

  function restJson(path, opts) {
    if (!opts && REST_READS.test(path)) return cached(path, function () { return restRaw(path); });
    return restRaw(path, opts);
  }

  async function restRaw(path, opts) {
    var res = await rest(path, opts);
    return res.status === 204 ? {} : res.json();
  }

  /** v47: fire-and-forget watch-position save that survives page unload.
   *  The regular rpc fetch is cancelled by the browser when the tab closes —
   *  the last position was lost on EVERY tab close. keepalive:true is the
   *  only reliable way to land that request (native clients go through the
   *  core, whose blocking call completes before the window tears down). */
  function savePositionKeepalive(evt) {
    try {
      var headers = { "content-type": "application/json", "connect-protocol-version": "1" };
      if (state.token) headers.authorization = "Bearer " + state.token;
      fetch("/niva.v1.Api/UpdateWatchPosition", {
        method: "POST",
        headers: headers,
        body: JSON.stringify(evt || {}),
        keepalive: true,
      }).catch(function () { /* best effort */ });
    } catch (e) { /* keepalive unsupported — the 60 s interval save still ran */ }
  }

  function tryRefresh() {
    if (!refreshing) refreshing = doRefresh().finally(function () { refreshing = null; });
    return refreshing;
  }

  async function doRefresh() {
    // Native: rotate via the core command (header-based — the webview has no
    // cookies for the backend origin).
    if (TAURI) {
      if (!state.refresh) return false;
      try {
        var out = await TAURI.invoke("niva_refresh", { server: state.server, refresh: state.refresh });
        state.token = out.accessToken || "";
        localStorage.setItem(AT_KEY, state.token);
        if (out.refreshToken) {
          state.refresh = out.refreshToken;
          localStorage.setItem(RT_KEY, state.refresh);
        }
        return true;
      } catch (e) {
        return false;
      }
    }
    var res = await netFetch("/api/refresh", { method: "POST" }, false);
    if (res.status === 401 || res.status === 403) return false;
    if (!res.ok) { var err = new Error("Server unavailable. Try again shortly."); err.status = res.status; throw err; }
    var data = await res.json();
    state.token = data.access_token;
    localStorage.setItem(AT_KEY, data.access_token);
    if (data.user) state.user = data.user;
    return true;
  }

  async function loadSession() {
    try {
      var res = await rest("/api/session");
      if (res.status >= 500) throw new Error("server");
      if (!res.ok) { clearSaved(); return null; }
      var data = await res.json();
      state.user = data.user;
      state.token = data.access_token || state.token;
      state.profiles = data.profiles || [];
      localStorage.setItem(AT_KEY, state.token);
      // Native: the session carries both tokens (x-niva-client native).
      if (data.refresh_token) {
        state.refresh = data.refresh_token;
        localStorage.setItem(RT_KEY, state.refresh);
      }
      try { localStorage.setItem("niva.session", JSON.stringify({ user: data.user, profiles: data.profiles || [] })); } catch (er) { /* quota */ }
      return data;
    } catch (e) {
      // Offline or server down: open with the last known account and saved data.
      var last = JSON.parse(localStorage.getItem("niva.session") || "null");
      if (last) { state.user = last.user; state.profiles = last.profiles; }
      return last;
    }
  }

  function signOutLocal() {
    state.user = null;
    state.token = "";
    state.profiles = [];
    closeJobsWs();
    localStorage.removeItem(AT_KEY);
    localStorage.removeItem(RT_KEY);
    state.refresh = "";
    clearSaved();
    try { caches.delete("niva-media-v1"); } catch (e) { /* no SW — fine */ }
  }

  window.addEventListener("offline", function () { toast("You are offline. Showing saved data.", "error"); });
  window.addEventListener("online", function () {
    mem.clear();
    toast("Back online");
    flushWatchQueue();
    // Don't interrupt playback or wipe a half-filled form.
    if (state.booted && !/^#\/(watch|settings)/.test(location.hash)) route();
  });

  async function signOut() {
    closeJobsWs();
    // Native: the logout POST goes through the core (best effort either way).
    try {
      await rest("/api/logout", { method: "POST" });
    } catch (e) { /* offline ok */ }
    signOutLocal();
    location.hash = "#/";
    route();
  }

  function setActiveProfile(id) {
    state.activeProfile = id;
    localStorage.setItem(PROFILE_KEY, id);
  }

  // ------------------------------------------------- offline watch queue (UPDATE 3a)

  /** Events queue locally while offline; flushed on reconnect, on
   *  visibilitychange, every 60 s while playing, on pause and on app close. */
  function queueWatchEvent(evt) {
    evt.eventId = evt.eventId || ("web-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8));
    state.offlineQueue.push(evt);
    localStorage.setItem("niva.watchq", JSON.stringify(state.offlineQueue.slice(-300)));
  }

  async function flushWatchQueue() {
    if (!state.offlineQueue.length || !navigator.onLine || !state.token) return;
    var batch = state.offlineQueue.splice(0, 20);
    localStorage.setItem("niva.watchq", JSON.stringify(state.offlineQueue));
    for (var i = 0; i < batch.length; i++) {
      try {
        await rpc("UpdateWatchPosition", batch[i]);
      } catch (e) {
        if (!navigator.onLine) {
          state.offlineQueue = batch.slice(i).concat(state.offlineQueue);
          localStorage.setItem("niva.watchq", JSON.stringify(state.offlineQueue));
          return;
        }
        // Idempotent on event_id — a rejected duplicate still counts as sent.
      }
    }
  }

  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible") flushWatchQueue();
  });
  window.addEventListener("online", function () {
    flushWatchQueue();
    setOfflineBanner(false);
  });
  window.addEventListener("offline", function () { setOfflineBanner(true); });

  // ------------------------------------------------------------------ ws (UPDATE 8)

  function connectJobsWs(onSnapshot) {
    state.wsWanted = true;
    if (state.ws) return;
    if (!state.token) return;
    var proto = location.protocol === "https:" ? "wss" : "ws";
    var ws;
    var wsHost = TAURI
      ? state.server.replace(/^http/, "ws").replace(/\/$/, "")
      : proto + "://" + location.host;
    try {
      ws = new WebSocket(wsHost + "/ws/jobs?token=" + encodeURIComponent(state.token));
    } catch (e) {
      scheduleWsReconnect(onSnapshot);
      return;
    }
    state.ws = ws;
    ws.onopen = function () {
      state.wsBackoff = 1000; // reset the exponential ladder on success
      stopPollFallback(onSnapshot);
    };
    ws.onmessage = function (ev) {
      try {
        var msg = JSON.parse(ev.data);
        if (msg.type === "jobs" && Array.isArray(msg.jobs)) {
          state.jobs = msg.jobs;
          if (typeof onSnapshot === "function") onSnapshot(msg.jobs);
        } else if (msg.type === "handoff_claimed") {
          toast("Continued on another device", "ok");
        }
      } catch (e) { /* ignore bad frames */ }
    };
    ws.onclose = function () {
      state.ws = null;
      if (state.wsWanted) scheduleWsReconnect(onSnapshot);
    };
    ws.onerror = function () {
      try { ws.close(); } catch (e) { /* already closed */ }
    };
  }

  function scheduleWsReconnect(onSnapshot) {
    // Exponential backoff 1s → 2s → 4s → 8s … max 60s, then poll fallback.
    var wait = Math.min(state.wsBackoff, 60000);
    state.wsBackoff = Math.min(state.wsBackoff * 2, 60000);
    setTimeout(function () {
      if (state.wsWanted && state.token) connectJobsWs(onSnapshot);
    }, wait);
    startPollFallback(onSnapshot);
  }

  function startPollFallback(onSnapshot) {
    if (state.wsPollTimer) return;
    state.wsPollTimer = setInterval(async function () {
      if (!state.wsWanted || state.ws) return stopPollFallback(onSnapshot);
      try {
        var data = await restJson("/api/jobs?since=0");
        if (Array.isArray(data.jobs)) {
          state.jobs = data.jobs;
          if (typeof onSnapshot === "function") onSnapshot(data.jobs);
        }
      } catch (e) { /* offline — keep polling slowly */ }
    }, 5000);
  }

  function stopPollFallback() {
    if (state.wsPollTimer) {
      clearInterval(state.wsPollTimer);
      state.wsPollTimer = null;
    }
  }

  function closeJobsWs() {
    state.wsWanted = false;
    stopPollFallback();
    if (state.ws) {
      try { state.ws.close(); } catch (e) { /* already closed */ }
      state.ws = null;
    }
  }

  // ------------------------------------------------------------------ shell

  function brandLink() {
    var a = h("a", { class: "brand", href: "#/" });
    var mark = h("span", { class: "brand-mark", "aria-hidden": "true" });
    if (window.icon) mark.append(window.icon("spark"));
    a.append(mark, document.createTextNode("Niva"));
    return a;
  }

  function goSearch(q) {
    var next = "#/search?q=" + encodeURIComponent(q);
    if (location.hash.indexOf("#/search") !== 0) { location.hash = next; return; }
    history.replaceState(null, "", next);
    route();
  }

  /** Live search in the sticky translucent nav (UPDATE 1a). */

  var installPromptEvent = null;
  window.addEventListener("beforeinstallprompt", function (ev) {
    ev.preventDefault();
    installPromptEvent = ev;
    maybeShowInstallChip();
  });

  function maybeShowInstallChip() {
    // Dismissible, persisted, shown once after 2 sessions (UPDATE 1b).
    var sessions = Number(localStorage.getItem("niva.sessions") || 0) + 1;
    localStorage.setItem("niva.sessions", String(sessions));
    if (sessions < 2 || localStorage.getItem("niva.install.dismissed") === "1" || !installPromptEvent) return;
    var dismiss = h("button", { class: "chip chip-accent", "aria-label": "Dismiss" }, "✕");
    dismiss.addEventListener("click", function () {
      localStorage.setItem("niva.install.dismissed", "1");
      chipEl.remove();
    });
    var chipEl = h("div", { class: "install-chip card", role: "dialog", "aria-label": t("install_niva") },
      h("span", null, t("install_niva")),
      h("button", {
        class: "btn btn-primary btn-small",
        onclick: async function () {
          installPromptEvent.prompt();
          localStorage.setItem("niva.install.dismissed", "1");
          chipEl.remove();
        },
      }, t("install_niva")),
      dismiss);
    document.body.append(chipEl);
  }

  var offlineBannerEl = null;
  function setOfflineBanner(show) {
    if (offlineBannerEl) offlineBannerEl.remove();
    offlineBannerEl = null;
    if (!show) return;
    offlineBannerEl = h("div", { class: "offline-banner", role: "status" },
      t("offline_banner"), " ",
      h("button", {
        class: "btn btn-small",
        onclick: function () { location.reload(); },
      }, t("retry")));
    document.body.append(offlineBannerEl);
  }

  // --------------------------------------------------- v5 redesign helpers

  /** Elegant artwork placeholder: deterministic gradient wash + initial.
   *  Uses the real posterUrl when a backend ever populates titles.poster_url;
   *  otherwise the title initial on a per-title hue wash (never blank gray). */
  function artBox(title, variant) {
    var name = String((title && title.name) || "?");
    var v = "v" + (1 + (Math.abs(hashStr(name)) % 6));
    var cls = "art " + v + (variant ? " " + variant : "");
    var box = h("div", { class: cls, "aria-hidden": "true", dataset: { initials: initials(name) } });
    if (title && title.posterUrl) box.append(resilientImg(title.posterUrl, box));
    else box.append(h("span", { class: "art-initial" }, initials(name)));
    return box;
  }
  function hashStr(s) {
    var hsh = 0;
    for (var i = 0; i < s.length; i++) hsh = ((hsh << 5) - hsh + s.charCodeAt(i)) | 0;
    return hsh;
  }
  function skeletonHero() { return h("div", { class: "skel skel-hero", "aria-hidden": "true" }); }
  function skeletonShelf(label) {
    var row = h("div", { class: "row-scroll", "aria-hidden": "true" });
    for (var i = 0; i < 6; i++) row.append(h("div", { class: "skel skel-tile", style: "width:170px;flex:none;border-radius:var(--radius)" }));
    return h("div", { class: "shelf" }, h("div", { class: "shelf-head" }, h("h2", { class: "skel skel-line", style: "width:180px" }, label)), row);
  }
  /** Renders the skeleton loading state and returns the content element
   *  (already attached to the DOM by shell) for the view to fill later. */
  function loadingView(active, titleKey) {
    var content = h("div");
    content.replaceChildren(
      h("h1", null, t(titleKey)),
      skeletonHero(),
      skeletonShelf("…"), skeletonShelf("…"), skeletonShelf("…"),
    );
    shell(content, active);
    return content;
  }

  /** Horizontal shelf with a heading and an optional "see all" link. */
  function shelf(titleText, tiles, seeAllHash) {
    if (!tiles || !tiles.length) return null;
    var head = h("div", { class: "shelf-head" }, h("h2", null, titleText));
    if (seeAllHash) head.append(h("a", { class: "see-all", href: seeAllHash }, t("see_all", "See all")));
    var row = h("div", { class: "row-scroll", role: "list", tabindex: "0" });
    tiles.forEach(function (c) {
      var wrap = h("div", { role: "listitem" });
      wrap.append(c);
      row.append(wrap);
    });
    return h("section", { class: "shelf", "aria-label": titleText }, head, row);
  }

  /** Slim poster card for shelves/home rows: art + resume chip + progress. */
  /** "Show.S01E02.1080p.WEB…" -> "Show · S1 E2"; releases become "1080p · 286 MB". */
  function quality(name) { return (/(2160p|1080p|720p|480p)/i.exec(name || "") || ["Video"])[0]; }
  function niceName(name) {
    var p = parseEpisodes(name);
    if (p && p.series) return p.series + " · S" + p.season + " E" + p.episodes[0] + (p.episodes.length > 1 ? "–" + p.episodes[p.episodes.length - 1] : "");
    return String(name || "").replace(/[._]+/g, " ").split(/\b(?:480p|720p|1080p|2160p)\b/i)[0].trim();
  }

  /** One place to save anything: favorite + any custom playlist. */
  async function saveMenu(titleId, name) {
    var box = h("div", { class: "card save-sheet", role: "dialog", "aria-label": "Save" });
    var back = h("div", { class: "save-back", onclick: function (e) { if (e.target === back) back.remove(); } }, box);
    document.body.append(back);
    function row(label, on, fn) {
      var el = h("button", { class: "ctx-item" + (on ? " on" : ""), type: "button" }, (on ? "✓ " : "+ ") + label);
      el.addEventListener("click", function () {
        fn().then(draw).catch(function (e) { toast(e.message, "error"); });
      });
      return el;
    }
    async function draw() {
      try {
        var res = await Promise.all([rpc("ListPlaylists", { profileId: state.activeProfile }), rpc("ListFavorites", { profileId: state.activeProfile })]);
        var fav = (res[1].favorites || []).some(function (f) { return f.titleId === titleId; });
        var input = h("input", { class: "input", placeholder: "New playlist", maxlength: "80" });
        box.replaceChildren(h("h3", null, name),
          row("Favorites", fav, async function () {
            await rpc(fav ? "RemoveFavorite" : "AddFavorite", { titleId: titleId, profileId: state.activeProfile });
            state.favorites[titleId] = !fav;
          }));
        (res[0].playlists || []).filter(function (p) { return String(p.id).indexOf("smart:") !== 0; }).forEach(function (p) {
          var has = (p.items || []).some(function (i) { return i.titleId === titleId; });
          box.append(row(p.name, has, function () {
            return rpc(has ? "RemoveFromPlaylist" : "AddToPlaylist", { playlistId: p.id, titleId: titleId });
          }));
        });
        box.append(input, row("Create and add", false, async function () {
          if (!input.value.trim()) throw new Error("Type a playlist name");
          var made = await rpc("CreatePlaylist", { name: input.value.trim(), profileId: state.activeProfile });
          await rpc("AddToPlaylist", { playlistId: made.id || made.playlist.id, titleId: titleId });
        }));
      } catch (e) {
        box.replaceChildren(errorBox(e));
      }
    }
    draw();
  }

  /** Poster opens the page; a single + saves it. */
  function withSave(tile, tt) {
    var art = tile.querySelector(".art");
    if (!art) return tile;
    art.style.cursor = "pointer";
    art.addEventListener("click", function () { location.hash = "#/title/" + tt.id; });
    // v47 a11y: the Save button is FOCUSABLE, so it must not sit inside the
    // aria-hidden poster container (axe aria-hidden-focus, serious). The
    // decorative layers (img, initials, chips) are hidden individually —
    // the container stays exposed and the button stays reachable.
    if (art.getAttribute("aria-hidden") === "true") {
      art.removeAttribute("aria-hidden");
      Array.prototype.forEach.call(art.children, function (kid) {
        kid.setAttribute("aria-hidden", "true");
      });
    }
    // v54: the poster itself is a real link — keyboard and TV-remote users get
    // one clear focus stop per card (the old build had only the Save button).
    art.append(h("a", { class: "poster-open", href: "#/title/" + tt.id, "aria-label": "Open " + tt.name }));
    art.append(h("button", { class: "save-btn", type: "button", "aria-label": "Save " + tt.name,
      title: "Save " + tt.name,
      onclick: function (e) { e.stopPropagation(); saveMenu(tt.id, tt.name); } }, window.icon ? window.icon("plus") : document.createTextNode("+")));
    return tile;
  }

  function shelfTile(tt, rowCard) {
    return withSave(shelfTileRaw(tt, rowCard), tt);
  }
  function shelfTileRaw(tt, rowCard) {
    var file = playableFile(tt);
    var p = rowCard || {};
    var meta = h("div", { class: "tile-meta" });
    if (tt.year) meta.append(chip(String(tt.year)));
    if (p.season) meta.append(chip("S" + p.season + (p.episode ? "E" + p.episode : ""), "accent"));
    var actions = h("div", { class: "tile-actions" });
    actions.append(btn(t("play"), "play", {
      class: "btn btn-primary btn-small",
      disabled: !file,
      onclick: function () { location.hash = "#/watch/" + tt.id + (file ? "?file=" + encodeURIComponent(file) : ""); },
    }));
    actions.append(btn(t("details", "Details"), "info", {
      class: "btn btn-ghost btn-small",
      onclick: function () { location.hash = "#/title/" + tt.id; },
    }));
    var art = artBox(tt, "art-poster");
    if (p.progressFraction > 0.05 && p.progressFraction < 0.9) {
      var rem = (p.durationSeconds || 0) - (p.positionSeconds || 0);
      if (rem > 0) art.append(h("span", { class: "resume-chip" }, fmtTime(rem) + " " + t("left", "left")));
    }
    return h("article", { class: "tile tile-slim", oncontextmenu: function (ev) { contextMenu(ev, tt, file); } },
      art,
      h("div", { class: "tile-body" },
        h("div", { class: "tile-title" }, tt.name),
        meta,
        progressBar(tt.id)),
      actions);
  }

  // ------------------------------------------------------------------ shell

  var NAV_ITEMS = [
    ["home", "nav_home", "home"],
    ["mycinema", "nav_mycinema", "film", "My Cinema"],
    ["discover", "nav_discover", "bolt"],
    ["library", "nav_library", "film"],
    ["downloads", "nav_downloads", "download"],
    ["search", "nav_search", "search"],
    ["calendar", "nav_calendar", "calendar", "Calendar"],
    ["playlists", "nav_playlists", "list", "Playlists"],
    ["jobs", "nav_jobs", "folder", "Jobs"],
    ["year", "nav_year", "clock", "Year"],
    ["profiles", "nav_profiles", "users", "Profiles"],
    ["settings", "nav_settings", "settings"],
  ];
  // v48: the THREE PRIMARY sections (Downloads / Library / Discover) sit
  // together in the primary nav and the mobile dock — Downloads was buried
  // in the "Manage" group, which hid a first-class section behind a label.
  var BOTTOM_ITEMS = ["home", "discover", "library", "downloads", "search"];
  var MORE_ITEMS = ["mycinema", "playlists", "jobs", "year", "profiles", "settings"];
  var ADMIN_NAV = ["admin", "nav_admin", "shield"];
  function isAdminUser() { return !!(state.user && (state.user.isAdmin || state.user.is_admin)); }
  function moreItems() { return isAdminUser() ? MORE_ITEMS.concat(["admin"]) : MORE_ITEMS; }

  function brandLink(href) {
    var a = h("a", { class: "brand", href: href || "#/home" });
    var mark = h("span", { class: "brand-mark", "aria-hidden": "true" });
    if (window.icon) mark.append(window.icon("spark"));
    a.append(mark, document.createTextNode("Niva"));
    return a;
  }

  /** Live search in the sticky translucent nav (UPDATE 1a). */
  function navSearch() {
    var input = h("input", {
      type: "search",
      class: "nav-search",
      placeholder: t("search_placeholder"),
      "aria-label": t("search_placeholder"),
    });
    var timer = null;
    input.addEventListener("input", function () {
      clearTimeout(timer);
      timer = setTimeout(function () {
        var q = input.value.trim();
        if (q.length >= 2) goSearch(q);
      }, 500);
    });
    input.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter") {
        ev.preventDefault();
        if (input.value.trim()) location.hash = "#/search?q=" + encodeURIComponent(input.value.trim());
      }
    });
    return input;
  }

  function closePopovers() {
    Array.prototype.forEach.call(document.querySelectorAll(".popover"), function (p) { p.remove(); });
  }
  function openPopover(anchor, build, label) {
    closePopovers();
    var pop = h("div", { class: "card popover", role: "dialog", "aria-label": label });
    build(pop);
    document.body.append(pop);
    var r = anchor.getBoundingClientRect();
    var popW = Math.min(380, Math.max(300, pop.offsetWidth));
    var left = Math.min(Math.max(8, r.right - popW), window.innerWidth - popW - 8);
    pop.style.left = left + "px";
    pop.style.top = Math.min(r.bottom + 8, window.innerHeight - pop.offsetHeight - 8) + "px";
    var first = pop.querySelector("button, a, input");
    if (first) first.focus();
    setTimeout(function () {
      document.addEventListener("click", function onDoc(ev) {
        if (!pop.contains(ev.target) && ev.target !== anchor && !anchor.contains(ev.target)) {
          pop.remove();
          document.removeEventListener("click", onDoc);
        }
      });
      document.addEventListener("keydown", function onKey(ev) {
        if (ev.key === "Escape") { pop.remove(); anchor.focus(); document.removeEventListener("keydown", onKey); }
      });
    }, 0);
    return pop;
  }

  var notifFetch = null;
  function ensureNotifications() {
    if (state.notifications !== null && notifFetch) return Promise.resolve(state.notifications);
    notifFetch = rpc("ListNotifications", { profileId: state.activeProfile })
      .then(function (d) { state.notifications = d.notifications || []; updateNotifDot(); return state.notifications; })
      .catch(function () { state.notifications = []; return state.notifications; });
    return notifFetch;
  }
  function updateNotifDot() {
    var b = document.getElementById("notif-btn");
    if (!b) return;
    var unread = (state.notifications || []).some(function (n) { return !n.read; });
    b.classList.toggle("has-unread", unread);
    var dot = b.querySelector(".dot");
    if (dot) dot.remove();
    if (unread) b.append(h("span", { class: "dot", "aria-hidden": "true" }));
  }

  function notifButton() {
    var b = h("button", {
      id: "notif-btn", class: "icon-btn", "aria-label": t("notifications", "Notifications"),
      onclick: function () { openNotifPopover(b); },
    });
    if (window.icon) b.append(window.icon("bell"));
    return b;
  }
  function openNotifPopover(anchor) {
    openPopover(anchor, function (pop) {
      pop.append(h("div", { class: "pop-head" },
        h("h3", { style: "margin:0" }, t("notifications", "Notifications")),
        btn(t("mark_read", "Mark read"), "check", {
          class: "btn btn-ghost btn-small",
          onclick: function () {
            rest("/api/notifications/read", {
              method: "POST", headers: { "content-type": "application/json" },
              body: JSON.stringify({ profileId: state.activeProfile }),
            }).then(function () {
              (state.notifications || []).forEach(function (n) { n.read = true; });
              updateNotifDot();
              closePopovers();
              toast(t("marked_read", "All caught up"), "ok");
            }).catch(function (e) { toast(e.message, "error"); });
          },
        })));
      var list = h("div", { class: "row-list" });
      pop.append(list);
      var items = state.notifications || [];
      if (!items.length) list.append(h("p", { class: "muted small", style: "margin:.4rem 0" }, t("no_notifications", "Nothing new — job updates and subtitle upgrades land here.")));
      items.slice(0, 20).forEach(function (n) {
        list.append(h("div", { class: "pop-item" + (n.read ? "" : " unread") },
          h("div", { class: "row-main" },
            h("div", { class: "pop-title" }, n.kind === "subtitle_update_available" ? t("sub_update", "Better subtitles available") : (n.kind || "update")),
            h("div", { class: "pop-sub" }, (n.titleName || n.titleId || "") + " · " + fmtDate(n.createdAt || Date.now())))));
      });
    }, t("notifications", "Notifications"));
    ensureNotifications().then(updateNotifDot);
  }

  function avatarButton() {
    var name = state.user ? state.user.name : "";
    var a = h("button", {
      class: "avatar", "aria-haspopup": "dialog",
      "aria-label": t("profile_menu", "Account menu") + " — " + initials(name),
      onclick: function () { openProfileMenu(a); },
    });
    if (state.user && state.user.avatar_url) a.append(h("img", { src: state.user.avatar_url, alt: "" }));
    else a.append(document.createTextNode(initials(name)));
    return a;
  }
  function openProfileMenu(anchor) {
    openPopover(anchor, function (pop) {
      if (state.user) pop.append(h("div", { style: "padding:.2rem .4rem .6rem" },
        h("b", null, state.user.name), h("div", { class: "muted small" }, state.user.email)));
      var prof = h("div", { class: "row-list", style: "margin:.4rem 0" });
      prof.append(h("div", { class: "side-label", style: "padding:.2rem .4rem" }, t("profiles")));
      var mainBtn = h("button", {
        class: "ctx-item" + (!state.activeProfile ? " on" : ""),
        onclick: function () { setActiveProfile(""); closePopovers(); route(); },
      }, "Main");
      prof.append(mainBtn);
      state.profiles.forEach(function (p) {
        prof.append(h("button", {
          class: "ctx-item" + (state.activeProfile === p.id ? " on" : ""),
          onclick: function () {
            closePopovers();
            if (p.pinLocked) { setActiveProfile(p.id); toast(t("pin_required", "PIN required — switch in Settings"), "error"); route(); return; }
            setActiveProfile(p.id); route();
          },
        }, (p.name || "Profile") + (p.kind === "kids" ? " · " + t("kid_mode", "kid") : p.kind === "moral" ? " · " + t("moral_mode", "moral") : "")));
      });
      pop.append(prof);
      var more = h("div", { class: "row-list" });
      moreItems().forEach(function (item) {
        var label = t("nav_" + item);
        more.append(h("a", { class: "ctx-item", href: "#/" + item }, label));
      });
      pop.append(more);
      pop.append(h("div", { style: "margin-top:.6rem;display:flex;gap:.5rem" },
        btn(t("sign_out"), "logout", { class: "btn btn-ghost btn-small", onclick: function () { closePopovers(); signOut(); } })));
    }, t("profile_menu", "Account menu"));
  }


  /** Rebuild the shell without losing what is being typed in the top-bar search. */
  function shell(content, active) {
    var old = document.activeElement;
    var keep = old && old.classList && old.classList.contains("nav-search")
      ? { value: old.value, start: old.selectionStart, end: old.selectionEnd } : null;
    buildShell(content, active);
    var next = keep && app.querySelector(".nav-search");
    if (next) {
      next.value = keep.value;
      next.focus();
      try { next.setSelectionRange(keep.start, keep.end); } catch (e) { /* unsupported */ }
    }
  }

  function buildShell(content, active) {
    closePopovers();
    app.replaceChildren();

    var skip = h("a", { class: "skip-link", href: "#main" }, "Skip to content");

    // ---- sidebar (≥768px; icon rail on tablet, full on desktop) ----
    function sideLink(item) {
      var label = t(item[1], item[3] || item[1]);
      var a = h("a", { class: "side-link", href: "#/" + item[0], title: label }, h("span", null, label));
      if (window.icon) a.prepend(window.icon(item[2]));
      if (active === item[0]) a.setAttribute("aria-current", "page");
      return a;
    }
    var sideNav = h("nav", { class: "side-links", "aria-label": "Primary" });
    NAV_ITEMS.slice(0, 5).forEach(function (item) { sideNav.append(sideLink(item)); });
    var sideNav2 = h("nav", { class: "side-links", "aria-label": "Collections" });
    (isAdminUser() ? NAV_ITEMS.concat([ADMIN_NAV]) : NAV_ITEMS).slice(5).forEach(function (item) { sideNav2.append(sideLink(item)); });
    var sideFoot = h("div", { class: "side-foot" });
    if (state.user) {
      var profBtn = h("button", {
        class: "side-profile",
        "aria-haspopup": "dialog",
        onclick: function () { openProfileMenu(profBtn); },
      });
      var avSmall = h("span", { class: "avatar", "aria-hidden": "true" });
      if (state.user && state.user.avatar_url) avSmall.append(h("img", { src: state.user.avatar_url, alt: "" }));
      else avSmall.append(document.createTextNode(initials(state.user ? state.user.name : "?")));
      profBtn.append(avSmall, h("span", { class: "who" },
        h("b", null, state.user ? state.user.name : ""),
        h("span", null, state.user ? state.user.email : "")));
      sideFoot.append(profBtn);
    } else {
      // Signed out (landing): the empty profile button had no accessible name
      // and nothing to open — offer sign-in instead.
      sideFoot.append(h("a", { class: "side-profile", href: "#/auth" },
        h("span", { class: "avatar", "aria-hidden": "true" }, window.icon ? window.icon("user") : "?"),
        h("span", { class: "who" }, h("b", null, t("landing_signin_cta", "Sign in below")))));
    }
    var brand = h("a", { class: "sidebar-brand", href: "#/home" },
      (function () { var m = h("span", { class: "brand-mark", "aria-hidden": "true" }); if (window.icon) m.append(window.icon("spark")); return m; })(),
      h("span", null, "Niva"));
    var collapseBtn = h("button", { class: "icon-btn side-collapse", type: "button", "aria-label": "Collapse sidebar", "aria-expanded": "true", title: "Collapse sidebar" });
    var sidebar = h("aside", { class: "sidebar" },
      h("div", { class: "sidebar-inner" }, h("div", { class: "sidebar-top" }, brand, collapseBtn), sideNav, h("div", { class: "side-label" }, t("manage_label", "Manage")), sideNav2, sideFoot));
    function setSidebarCollapsed(on) {
      sidebar.classList.toggle("collapsed", on);
      collapseBtn.setAttribute("aria-expanded", String(!on));
      collapseBtn.setAttribute("aria-label", on ? "Expand sidebar" : "Collapse sidebar");
      collapseBtn.title = on ? "Expand sidebar" : "Collapse sidebar";
      collapseBtn.replaceChildren(window.icon ? window.icon(on ? "chevronRight" : "chevronLeft") : document.createTextNode(on ? "›" : "‹"));
    }
    collapseBtn.addEventListener("click", function () {
      var on = !sidebar.classList.contains("collapsed");
      setSidebarCollapsed(on);
      try { localStorage.setItem("niva.sidebar", on ? "collapsed" : "expanded"); } catch (e) { /* private mode */ }
    });
    setSidebarCollapsed(localStorage.getItem("niva.sidebar") === "collapsed");

    // ---- topbar ----
    var actions = h("div", { class: "topbar-actions" });
    if (state.user) {
      actions.append(notifButton(), avatarButton());
    }

    var header = h(
      "header",
      { class: "topbar" },
      h(
        "div",
        { class: "wrap topbar-inner" },
        brandLink("#/home"),
        state.user ? h("div", { class: "nav-search-wrap" }, navSearch()) : h("span"),
        actions,
      ),
    );

    var main = h("main", { id: "main", tabindex: "-1" }, h("div", { class: "wrap page" }, content));
    var footer = h(
      "footer",
      null,
      h(
        "div",
        { class: "wrap footer-inner" },
        h("span", null, "Niva — your media, one click away."),
        h("span", null, "Runs on Cloudflare Workers + D1, storing media in your Google Drive."),
      ),
    );

    // ---- bottom navigation (mobile) ----
    var bottomNav = null;
    if (state.user) {
      var bnInner = h("div", { class: "bottom-nav-inner" });
      BOTTOM_ITEMS.forEach(function (key) {
        var item = NAV_ITEMS.filter(function (n) { return n[0] === key; })[0];
        var a = h("a", { href: "#/" + item[0] }, h("span", null, t(item[1], item[3] || item[1]).split(" ")[0]));
        if (window.icon) a.prepend(window.icon(item[2]));
        if (active === item[0]) a.setAttribute("aria-current", "page");
        bnInner.append(a);
      });
      bottomNav = h("nav", { class: "bottom-nav", "aria-label": "Bottom" }, bnInner);
    }

    app.append(
      skip,
      h("div", { class: "app-shell" },
        sidebar,
        h("div", { class: "main-col" }, header, main, footer)),
      bottomNav || h("span"),
    );
    document.body.classList.toggle("has-bottomnav", !!bottomNav);
    state.view = active || "landing";
    setOfflineBanner(!navigator.onLine);
    if (window.NivaPlayer && window.NivaPlayer.dock) window.NivaPlayer.dock(active);
    if (state.user && state.notifications === null) {
      state.notifications = [];
      ensureNotifications();
    }
  }

  // ------------------------------------------------------------------ landing

  function passwordCard() {
    var user = h("input", { type: "text", id: "niva-user", autocomplete: "username", required: "" });
    // No minlength here on purpose (v7): the login screen only verifies the
    // password, it never enforces the 10-128 set-password policy — length
    // rules belong to account creation only.
    var pass = h("input", { type: "password", id: "niva-pass", autocomplete: "current-password", required: "" });
    var msg = h("p", { class: "muted small", role: "alert" });
    // v16: in-flight lock — a double-submit (Enter key while the POST is
    // running) burned the /api/auth/password rate budget (10 per 10 min per
    // IP) and locked users out with "Too many requests" right after a logout.
    var busy = false;
    var submitBtn = btn("Sign in", "user", { class: "btn btn-primary", type: "submit" });
    var signupBtn = btn("Create account", "plus", { class: "btn btn-ghost", type: "button", onclick: function () { send("signup"); } });
    function setBusy(on) {
      busy = on;
      submitBtn.disabled = on;
      signupBtn.disabled = on;
      submitBtn.textContent = "";
      if (window.icon) submitBtn.append(window.icon("user"));
      submitBtn.append(document.createTextNode(on ? t("signing_in", "Signing in…") : "Sign in"));
    }
    async function send(kind) {
      if (busy) return;
      msg.textContent = "";
      setBusy(true);
      try {
        // Native: sign-in POST through the core — the `x-niva-client: native`
        // header (set by niva_rest) makes the backend return BOTH tokens in
        // the body, which we persist for the header-based core refresh flow.
        var res = await rest("/api/auth/" + kind, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ username: user.value, password: pass.value }),
        });
        var data = await res.json().catch(function () { return {}; });
        if (!res.ok) {
          pass.value = "";
          pass.focus();
          if (res.status === 429 || (data.code === "resource_exhausted")) {
            msg.textContent = "Too many attempts — wait " + ((data.retryAfter || 600) / 60).toFixed(0) + " minutes, then try again.";
          } else if (res.status === 401) {
            msg.textContent = data.message || "Wrong username or password.";
          } else {
            msg.textContent = data.message || "Sign-in failed (" + res.status + ")";
          }
          return;
        }
        if (data.pending) {
          user.value = ""; pass.value = "";
          msg.textContent = data.message || "Account created — waiting for approval.";
          return;
        }
        if (data.access_token) {
          state.token = data.access_token;
          localStorage.setItem(AT_KEY, state.token);
        }
        if (data.refresh_token) {
          state.refresh = data.refresh_token;
          localStorage.setItem(RT_KEY, state.refresh);
        }
        if (data.user) state.user = data.user;
        pass.value = "";
        msg.textContent = t("landing_signin_ok", "Signed in — loading your library…");
        await loadSession();
        // v19: if the user was bounced here from a connect page
        // (/#/auth?error=sign_in_first&next=/auth/drive), continue straight
        // into the OAuth flow now that the session cookies are armed.
        if (pendingConnect) {
          var target = pendingConnect;
          pendingConnect = null;
          location.href = target;
          return;
        }
        route();
      } catch (e) {
        pass.value = "";
        msg.textContent = (e && e.message) || "Network error — check your connection and try again.";
      } finally {
        setBusy(false);
      }
    }
    // Hide "Create account" while the admin has sign-up closed.
    rest("/api/auth/config").then(function (r) { return r.json(); }).then(function (c) {
      if (c && c.signup === "closed") { signupBtn.hidden = true; msg.textContent = "Sign-up is closed — ask the administrator for an account."; }
      else if (c && c.signup === "approval") signupBtn.title = "New accounts need the administrator's approval";
    }).catch(function () { /* offline: leave the button */ });
    return h("form", { class: "card", style: "max-width:420px;margin:1.5rem auto",
      onsubmit: function (ev) { ev.preventDefault(); send("login"); } },
      h("h2", null, "Sign in with a username"),
      h("div", { class: "field" }, h("label", { for: "niva-user" }, "Username"), user),
      h("div", { class: "field" }, h("label", { for: "niva-pass" }, "Password"), pass),
      submitBtn, " ",
      signupBtn,
      msg);
  }

  function keysCard() {
    var list = h("div");
    var card = h("div", { class: "card", style: "margin-bottom:1rem" }, h("h2", null, "My API keys"),
      null, list);
    function save(provider, value) {
      return restJson("/api/keys", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider: provider, value: value }) }).then(show).catch(fail);
    }
    function fail(e) {
      // v19: an empty "My API keys" card with no fields at all looked like the
      // feature was missing (the "no groq token field" report). Say what broke
      // and how to fix it — 500 = the Worker has no KEYS_SECRET yet.
      var m = (e && e.message) || "offline";
      list.replaceChildren(
        h("p", { class: "muted small", style: "margin:.4rem 0" },
          "Could not load your keys (" + m + ").",
          h("br"),
          m.indexOf("500") >= 0 || /internal|server/i.test(m)
            ? "The server is missing KEYS_SECRET — run npm run go once more (it generates the key), then reload Settings."
            : "Sign in again and reopen Settings."));
    }
    function show(data) {
      if (!data || !data.providers || !data.providers.length) {
        list.replaceChildren(h("p", { class: "muted small" }, "No key providers are enabled on this server."));
        return;
      }
      list.replaceChildren.apply(list, data.providers.map(function (p) {
        var found = data.keys.filter(function (k) { return k.provider === p; })[0];
        var input = h("input", { type: "password", autocomplete: "off", placeholder: found ? "saved ••••" + found.last4 : "not set" });
        return h("div", { class: "field" }, h("label", null, p === "groq" ? "Groq (AI subtitles)" : p), input,
          btn("Save", "check", { class: "btn btn-ghost btn-small", onclick: function () { if (input.value.trim()) save(p, input.value); } }),
          found ? btn("Remove", "close", { class: "btn btn-ghost btn-small", onclick: function () { save(p, ""); } }) : null);
      }));
    }
    restJson("/api/keys").then(show).catch(fail);
    return card;
  }

  function aiCard() {
    var pick = function (opts) { return h("select", null, opts.map(function (o) { return h("option", { value: o[0] }, o[1]); })); };
    var llm = pick([["groq", "Groq"], ["cloudflare", "Built-in Cloudflare"], ["openai", "OpenAI-compatible (your host)"]]);
    var asr = pick([["groq", "Groq"], ["cloudflare", "Built-in Cloudflare"]]);
    var target = pick("English Arabic Persian Turkish Kurdish Urdu Hindi Spanish French German Russian Chinese Japanese".split(" ").map(function (l) { return [l, l]; }));
    var host = h("input", { type: "url", placeholder: "https://api.example.com/v1" });
    var model = h("input", { placeholder: "Model name" });
    var key = h("input", { type: "password", autocomplete: "off" });
    var note = h("p", { class: "muted small" });
    // v52: real label/for pairs (axe found three unlabeled selects in this card).
    var fid = 0;
    var field = function (label, el) {
      if (!el.id) el.id = "ai-f" + (++fid);
      return h("div", { class: "field" }, h("label", { for: el.id }, label), el);
    };
    var custom = h("div", null, field("API host", host), field("Model", model), field("API key", key));
    var sync = function () { custom.hidden = llm.value !== "openai"; };
    llm.addEventListener("change", sync);
    function show(d) {
      // v47: sparse /api/ai responses used to BLANK the selects (setting
      // select.value to an unknown option deselects everything) — the user
      // saw three empty dropdowns. Default to the first choice instead.
      target.value = d.target || "English";
      llm.value = d.llm || "groq";
      if (llm.selectedIndex < 0) llm.selectedIndex = 0;
      asr.value = d.asr || "groq";
      if (asr.selectedIndex < 0) asr.selectedIndex = 0;
      host.value = d.host || ""; model.value = d.model || "";
      key.value = ""; key.placeholder = d.hasKey ? "saved" : "not set"; sync();
    }
    function fail(e) { note.textContent = "Could not save or load: " + e.message; }
    sync();
    restJson("/api/ai").then(show).catch(fail);
    return h("div", { class: "card", style: "margin-bottom:1rem" }, h("h2", null, "AI subtitles"),
      field("Translate subtitles to", target), field("Translation (LLM API)", llm), custom, field("Speech to text (Whisper API)", asr),
      h("p", { class: "muted small" }, "Cloudflare needs no key and uses your Workers AI allowance. The Groq key is set under My API keys."),
      btn("Save", "check", { class: "btn btn-small", onclick: function () {
        restJson("/api/ai", { method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ llm: llm.value, asr: asr.value, host: host.value, model: model.value, key: key.value, target: target.value }) })
          .then(function (d) { show(d); note.textContent = "Saved."; }).catch(fail);
      } }), note);
  }

  function renderLanding() {
    var feature = function (iconName, title, body) {
      var box = h("span", { class: "f-icon" });
      if (window.icon) box.append(window.icon(iconName));
      return h("div", { class: "card feature" }, box, h("h3", null, title), h("p", null, body));
    };

    var signIn = passwordCard();
    signIn.setAttribute("id", "niva-signin");
    var hero = h(
      "section",
      { class: "hero landing-hero" },
      h("span", { class: "hero-kicker" }, window.icon ? window.icon("user") : null, "Username & password — that's all"),
      h("h1", null, "Your media. ", h("span", { class: "grad" }, "One click away.")),
      h(
        "p",
        { class: "lede" },
        "Your movies and series, from your own Drive."),
      h(
        "div",
        { class: "hero-actions" },
        btn(t("landing_signin_cta", "Sign in below"), "user", {
          class: "btn btn-primary btn-auth",
          onclick: function () {
            var el = document.getElementById("niva-signin");
            if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
            var input = el && el.querySelector("input");
            if (input) input.focus();
          },
        }),
      ),
      h("div", { class: "trust-strip" },
        chip(t("landing_private", "Just a username & password"), "", "shield"),
        chip(t("landing_yours", "Media stays in your Drive"), "", "cloud"),
        chip(t("landing_fast", "Under 120 KB, served from the edge"), "", "bolt")),
    );

    var features = h(
      "div",
      { class: "grid grid-features" },
      feature("cc", "Automatic subtitles", "Speech-to-text, agentic translation and cue sync run automatically for every title."),
      feature("cloud", "Cloud streaming", "Instant playback with seeking, streamed straight from your own Google Drive."),
      feature("download", "Magnet to Drive", "Paste a magnet link and Niva downloads it to your Google Drive."),
      feature("kid", "Kid mode", "Separate kid profiles keep the youngest viewers in a safe, simple library."),
    );

    var trust = h(
      "div",
      { class: "grid grid-features", style: "margin-top:1rem" },
      feature("shield", "Privacy by design", "Clients never see provider credentials. Stream URLs are short-lived and signed."),
      feature("users", "One household, everyone welcome", "Profiles with PIN locks, kid-safe gating and watch progress that follows every device."),
    );

    shell(h("div", null, hero, signIn, h("h2", { class: "section-title" }, "What Niva does for you"), features, trust), "landing");
  }

  // ------------------------------------------------------------------ auth callback

  /** Legacy #/auth route. OAuth sign-in was removed — the page now points at
   *  the username/password card. Service-connect flows return to Settings,
   *  not here. */
  // v19: set by renderAuth when the Worker bounced a connect click to the
  // sign-in card (/#/auth?error=sign_in_first&next=/auth/…). After a
  // successful sign-in the app continues into that OAuth flow instead of
  // dropping the user on the home page. Whitelisted strictly below.
  var pendingConnect = null;

  function renderAuth(query) {
    if (state.user) {
      location.hash = "#/home";
      route();
      return;
    }
    var NEXT_OK = { "/auth/drive": "Google Drive", "/auth/github/connect": "GitHub" };
    var next = query && query.get("next") || "";
    if (NEXT_OK[next]) pendingConnect = next;
    else pendingConnect = null;
    var notice = query && query.get("error") === "sign_in_first"
      ? h("div", { class: "card", style: "max-width:520px;margin:1rem auto;border-left:4px solid var(--accent)" },
          h("p", { style: "margin:0" }, t("sign_in_first", "Sign in first — then you can connect Google Drive and GitHub from Settings.") +
            (pendingConnect ? " " + t("sign_in_continue", "After you sign in, we'll continue connecting " + NEXT_OK[pendingConnect] + " automatically.") : "")))
      : null;
    var card = h(
      "div",
      { class: "card", style: "max-width:520px;margin:3rem auto;text-align:center" },
      h("h1", null, "Sign in"),
      h(
        "p",
        { class: "muted" },
        "Niva signs you in with a username and a password. Google and GitHub are not login " +
          "options — they are services you connect in Settings once you are in.",
      ),
    );
    card.append(passwordCard());
    shell(notice ? h("div", null, notice, card) : card, "auth");
  }

  // ------------------------------------------------------------------ library (UPDATE 2d rows + 2g progress bars)

  function initials(name) {
    return String(name || "?")
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map(function (w) { return w[0].toUpperCase(); })
      .join("");
  }

  function playableFile(title) {
    var rel = (title.releases || []).filter(function (r) { return r.file; })[0];
    return rel ? rel.file : null;
  }

  function progressBadge(titleId) {
    var p = state.progress[titleId];
    if (!p) return null;
    if (p.progressFraction >= 0.9 || p.manual) return chip(t("watched"), "ok", "check");
    if (p.progressFraction > 0.05) return chip(t("in_progress"), "warn");
    return null;
  }

  function progressBar(titleId) {
    var p = state.progress[titleId];
    if (!p || !p.progressFraction || p.progressFraction >= 0.9) return null;
    var bar = h("span", { class: "progress", "aria-hidden": "true" });
    bar.append(h("span", { style: "width:" + Math.round(p.progressFraction * 100) + "%" }));
    return bar;
  }

  /** Shared home/library data loader: catalog rows (IMDb-driven — the library
   *  is the whole IMDb universe, not just downloaded files) + local titles +
   *  favorites + watchlist + wanted + home rows in parallel, then the
   *  optional personalized + family rows. */
  async function loadLibraryData(seq) {
    var results = await Promise.all([
      rpc("BrowseCatalog", { profileId: state.activeProfile }),
      rpc("ListTitles", { limit: 200 }),
      rpc("ListFavorites", { profileId: state.activeProfile }),
      rpc("ListWatchlist", { profileId: state.activeProfile }),
      rpc("ListWanted", {}),
      rpc("ListHomeRows", { profileId: state.activeProfile }),
      restJson("/api/library/sync").catch(function (e) { toast("Could not check Google Drive: " + e.message); return null; }),
    ]);
    state.catalog = ((results[0].rows || [])).reduce(function (acc, r) { return acc.concat(r.items || []); }, []);
    state.wanted = {};
    (results[4].items || []).forEach(function (w) { if (w.imdbId) state.wanted[w.imdbId] = w; });
    var titles = results[1].titles || [];
    var have = results[6] && results[6].ids;
    // v47: when the Drive mirror check FAILS (offline, 5xx) `have` is null —
    // the old filter then reduced the library to ZERO titles: the home page
    // and every shelf went empty from one dropped request. No ids ⇒ no
    // filter (the library view is fine; only the mirror badges are missing).
    if (have) titles = titles.filter(function (x) { return have.indexOf(x.id) >= 0; });
    state.favorites = {};
    (results[2].favorites || []).forEach(function (f) { state.favorites[f.titleId] = true; });
    state.watchlist = {};
    (results[3].items || []).forEach(function (w) { state.watchlist[w.titleId] = true; });
    var rows = results[5] || {};
    ["continueWatching", "watchNext", "recentlyWatched"].forEach(function (k) {
      if (!have) return; // mirror check failed — keep the rows, don't empty them
      rows[k] = (rows[k] || []).filter(function (c) { return have.indexOf(c.titleId) >= 0; });
    });
    (rows.continueWatching || []).concat(rows.watchNext || []).concat(rows.recentlyWatched || []).forEach(function (c) {
      state.progress[c.titleId] = { progressFraction: c.progressFraction, manual: false, positionSeconds: c.positionSeconds, durationSeconds: c.durationSeconds, season: c.season, episode: c.episode, watchCount: c.watchCount };
    });
    titleCache = titles;
    var pid = encodeURIComponent(state.activeProfile);
    var more = await Promise.all([
      restJson("/api/discover?max_minutes=0&profile_id=" + pid).catch(function () { return {}; }),
      restJson("/api/family/row?profile_id=" + pid).catch(function () { return {}; }),
      rpc("ListHistory", { profileId: state.activeProfile, limit: 100 }).catch(function () { return {}; }),
    ]);
    var extra = {
      recommended: more[0].items || [],
      family: more[1].items || [],
      familyBadge: more[1].badge || t("family_row"),
      history: more[2].items || [],
    };
    if (seq !== undefined && seq !== state.routeSeq) return null;
    return { catalogRows: results[0].rows || [], titles: titles, rows: rows, extra: extra };
  }

  function favoriteTiles(titles) {
    return titles.filter(function (tt) { return state.favorites[tt.id]; });
  }
  function watchlistTiles(titles) {
    return titles.filter(function (tt) { return state.watchlist[tt.id]; });
  }

  // ------------------------------------------------------------- catalog (v10)

  /** IMDb image URL transform: `…_V1_.jpg` (full render) → a QL75 N-px-wide
   *  JPG. Non-IMDb URLs pass through untouched. (v15 thumbnail choosing.) */
  function imdbRender(url, width) {
    if (!url) return "";
    if (/\._V1_\.jpg$/.test(url)) return url.replace(/\._V1_\.jpg$/, "._V1_QL75_UX" + width + "_.jpg");
    return url;
  }

  /** <img> that degrades gracefully: on load error it removes itself so the
   *  gradient + initials placeholder behind it stays the only layer (a
   *  broken image icon never shows, on any connection). */
  function resilientImg(src, fallbackHost) {
    var img = h("img", { src: src, alt: "", loading: "lazy", decoding: "async" });
    img.addEventListener("error", function () {
      img.remove();
      if (fallbackHost && !fallbackHost.querySelector(".art-initial")) {
        fallbackHost.append(h("span", { class: "art-initial" }, initials(fallbackHost.dataset.initials || "?")));
      }
    });
    return img;
  }

  /** Poster artwork box for a catalog item. v15 picks the source per shape:
   *  poster tiles take the 420px render with a 700/1280 srcset ladder (the
   *  browser downloads only what the slot + DPR need); heroes/backdrops take
   *  the 1280px render so wide crops never look soft. */
  function catalogArt(item, variant) {
    var isBackdrop = variant && /art-(backdrop|wide)/.test(variant);
    var base = item.posterFull || item.poster || "";
    var box = h("div", { class: "art " + (variant || "art-poster"), dataset: { initials: initials(item.title || "?") } });
    if (base) {
      var src = isBackdrop ? imdbRender(base, 1280) : imdbRender(item.poster || base, 420);
      var img = resilientImg(src, box);
      var ladder = isBackdrop ? [700, 1280] : [420, 700, 1280];
      var srcset = ladder
        .map(function (w) { var u = imdbRender(base, w); return u ? u + " " + w + "w" : ""; })
        .filter(Boolean)
        .join(", ");
      if (srcset) {
        img.setAttribute("srcset", srcset);
        img.setAttribute("sizes", isBackdrop
          ? "(max-width:767px) 96vw, min(96vw, 1280px)"
          : "(max-width:479px) 42vw, (max-width:767px) 138px, (min-width:1024px) 200px, 170px");
      }
      box.append(img);
    } else {
      box.append(h("span", { class: "art-initial" }, initials(item.title)));
    }
    return box;
  }

  /** Vitrin hero for a catalog item: big artwork, chips, Details + Find releases. */
  function catalogHero(item) {
    var meta = h("div", { class: "fh-meta" });
    if (item.year) meta.append(chip(String(item.year)));
    meta.append(chip(item.kind === "series" ? t("kind_series", "Series") : t("kind_movie", "Movie")));
    if (item.stars) meta.append(chip(item.stars.split(",")[0] || "", ""));
    meta.append(chip(t("vitrin_badge", "Featured"), "accent"));
    return h("section", { class: "feature-hero", "aria-label": item.title },
      catalogArt(item, "art-backdrop art-wide"),
      h("div", { class: "hero-overlay" },
        meta,
        h("h2", { class: "fh-title" }, item.title + (item.year ? "  (" + item.year + ")" : "")),
        h("div", { class: "fh-actions" },
          btn(t("details", "Details"), "info", {
            class: "btn btn-primary btn-large",
            onclick: function () { location.hash = "#/catalog/" + item.imdbId; },
          }),
          btn(t("find_releases", "Find releases"), "search", {
            class: "btn btn-ghost",
            onclick: function () { location.hash = "#/search?q=" + encodeURIComponent(item.title + (item.year ? " " + item.year : "")); },
          }))));
  }

  /** One hero slide for a local (playable) title. */
  function localHeroSlide(featured, featuredCard) {
    var file = playableFile(featured);
    var fhMeta = h("div", { class: "fh-meta" });
    if (featured.year) fhMeta.append(chip(String(featured.year)));
    fhMeta.append(chip(featured.kind === "series" ? t("kind_series", "Series") : t("kind_movie", "Movie")));
    if (featured.runtimeMinutes) fhMeta.append(chip(featured.runtimeMinutes + " " + t("min_short", "min")));
    if (featured.mpaa) fhMeta.append(chip(featured.mpaa));
    if ((featured.releases || []).some(function (r) { return r.hasSubtitle; })) fhMeta.append(chip(t("subtitles"), "accent", "cc"));
    var resume = featuredCard && featuredCard.progressFraction > 0.05 && featuredCard.progressFraction < 0.9;
    var heroMeta = h("div", { class: "fh-meta" });
    if (featuredCard && featuredCard.season) heroMeta.append(chip("S" + featuredCard.season + (featuredCard.episode ? "E" + featuredCard.episode : ""), "accent"));
    if (featuredCard && featuredCard.progressFraction > 0.01) {
      var bar = h("span", { class: "hero-progress-bar", style: "width:" + Math.round(Math.min(1, featuredCard.progressFraction) * 100) + "%" });
      heroMeta.append(h("span", { class: "hero-progress", role: "progressbar", "aria-label": t("progress", "Progress"), "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(Math.round(Math.min(1, featuredCard.progressFraction) * 100)) }, bar));
    }
    return h("div", { class: "hero-slide", role: "group", "aria-roledescription": "slide", "aria-label": featured.name, dataset: { heroTitle: featured.name } },
      artBox(featured, "art-backdrop art-wide"),
      h("div", { class: "hero-overlay" },
        heroMeta,
        h("h2", { class: "fh-title" }, featured.name + (featured.year ? "  (" + featured.year + ")" : "")),
        fhMeta,
        h("div", { class: "fh-actions" },
          btn(resume ? t("resume", "Resume") : t("play"), "play", {
            class: "btn btn-primary btn-large",
            disabled: !file,
            onclick: function () { location.hash = "#/watch/" + featured.id + (file ? "?file=" + encodeURIComponent(file) : ""); },
          }),
          btn(t("details", "Details"), "info", {
            class: "btn btn-ghost",
            onclick: function () { location.hash = "#/title/" + featured.id; },
          }))));
  }

  /** One hero slide for an IMDb catalog item (not in the local library yet). */
  function catalogHeroSlide(item) {
    var meta = h("div", { class: "fh-meta" });
    if (item.year) meta.append(chip(String(item.year)));
    meta.append(chip(item.kind === "series" ? t("kind_series", "Series") : t("kind_movie", "Movie")));
    if (item.stars) meta.append(chip("★ " + (String(item.stars).split(",")[0] || "")));
    meta.append(chip(t("vitrin_badge", "Featured"), "accent"));
    return h("div", { class: "hero-slide", role: "group", "aria-roledescription": "slide", "aria-label": item.title, dataset: { heroTitle: item.title } },
      catalogArt(item, "art-backdrop art-wide"),
      h("div", { class: "hero-overlay" },
        meta,
        h("h2", { class: "fh-title" }, item.title + (item.year ? "  (" + item.year + ")" : "")),
        h("div", { class: "fh-meta" }, h("span", { class: "muted small" }, "From the IMDb catalog · not in your library yet")),
        h("div", { class: "fh-actions" },
          btn(t("details", "Details"), "info", {
            class: "btn btn-primary btn-large",
            onclick: function () { location.hash = "#/catalog/" + item.imdbId; },
          }),
          btn(t("find_releases", "Find releases"), "search", {
            class: "btn btn-ghost",
            onclick: function () { location.hash = "#/search?q=" + encodeURIComponent(item.title + (item.year ? " " + item.year : "")); },
          }))));
  }

  /** Hero carousel: crossfade slides, dots, arrows, swipe, keyboard and paused auto-rotate. */
  function heroCarousel(slides) {
    var total = slides.length;
    var idx = 0, timer = null, paused = false;
    function reducedMotion() {
      return document.documentElement.dataset.motion === "reduced" ||
        !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    }
    var track = h("div", { class: "hero-track" });
    slides.forEach(function (s, i) {
      s.classList.add("hero-slide");
      if (i === 0) s.classList.add("on");
      else { s.setAttribute("aria-hidden", "true"); s.setAttribute("inert", ""); }
      track.append(s);
    });
    var dots = [];
    var dotWrap = h("div", { class: "hero-dots", role: "tablist", "aria-label": "Featured titles" });
    slides.forEach(function (s, i) {
      var name = s.dataset.heroTitle || ("Slide " + (i + 1));
      var d = h("button", { class: "hero-dot" + (i === 0 ? " on" : ""), type: "button", role: "tab", "aria-label": "Show " + name, "aria-selected": i === 0 ? "true" : "false" });
      d.addEventListener("click", function () { go(i, true); });
      dots.push(d);
      dotWrap.append(d);
    });
    var prev = h("button", { class: "hero-arrow prev", type: "button", "aria-label": "Previous featured title" }, window.icon ? window.icon("chevronLeft") : "‹");
    var next = h("button", { class: "hero-arrow next", type: "button", "aria-label": "Next featured title" }, window.icon ? window.icon("chevronRight") : "›");
    function go(n, fromUser) {
      n = ((n % total) + total) % total;
      if (n === idx || total < 2) return;
      slides[idx].classList.remove("on");
      slides[idx].setAttribute("aria-hidden", "true");
      slides[idx].setAttribute("inert", "");
      dots[idx].classList.remove("on");
      dots[idx].setAttribute("aria-selected", "false");
      idx = n;
      slides[idx].classList.add("on");
      slides[idx].removeAttribute("aria-hidden");
      slides[idx].removeAttribute("inert");
      dots[idx].classList.add("on");
      dots[idx].setAttribute("aria-selected", "true");
      if (fromUser) restart();
    }
    function stop() { if (timer) { clearInterval(timer); timer = null; } }
    function restart() {
      stop();
      if (total < 2 || reducedMotion() || paused) return;
      timer = setInterval(function () { if (!document.hidden && !paused) go(idx + 1, false); }, 7000);
    }
    prev.addEventListener("click", function () { go(idx - 1, true); });
    next.addEventListener("click", function () { go(idx + 1, true); });
    var host = h("section", { class: "feature-hero hero-carousel", role: "region", "aria-roledescription": "carousel", "aria-label": t("featured", "Featured") },
      track,
      total > 1 ? prev : null,
      total > 1 ? next : null,
      total > 1 ? dotWrap : null);
    host.addEventListener("pointerenter", function () { paused = true; stop(); });
    host.addEventListener("pointerleave", function () { paused = false; restart(); });
    host.addEventListener("focusin", function () { paused = true; stop(); });
    host.addEventListener("focusout", function () { paused = false; restart(); });
    host.addEventListener("keydown", function (ev) {
      if (ev.key === "ArrowLeft") { ev.preventDefault(); go(idx - 1, true); }
      else if (ev.key === "ArrowRight") { ev.preventDefault(); go(idx + 1, true); }
    });
    var touchX = null;
    host.addEventListener("touchstart", function (ev) { touchX = ev.touches.length === 1 ? ev.touches[0].clientX : null; }, { passive: true });
    host.addEventListener("touchend", function (ev) {
      if (touchX === null) return;
      var dx = ev.changedTouches[0].clientX - touchX;
      touchX = null;
      if (Math.abs(dx) > 45) go(dx < 0 ? idx + 1 : idx - 1, true);
    }, { passive: true });
    restart();
    return host;
  }

  /** Horizontal shelf of catalog tiles from a BrowseCatalog row. */
  function catalogShelf(row) {
    if (!row || !row.items || !row.items.length) return null;
    var head = h("div", { class: "shelf-head" },
      h("h2", null, row.id === "vitrin" ? t("vitrin", "Vitrin") : row.title),
      h("span", { class: "muted small" }, "IMDb"));
    var tiles = h("div", { class: "row-scroll", role: "list", tabindex: "0" });
    row.items.forEach(function (item) {
      var wrap = h("div", { role: "listitem" });
      wrap.append(catalogTile(item));
      tiles.append(wrap);
    });
    return h("section", { class: "shelf", "aria-label": row.title }, head, tiles);
  }

  /** Poster card for a catalog item → Netflix-style details page. */
  function catalogTile(item) {
    var meta = h("div", { class: "tile-meta" });
    if (item.year) meta.append(chip(String(item.year)));
    meta.append(chip(item.kind === "series" ? t("kind_series", "Series") : t("kind_movie", "Movie"), "accent"));
    if (state.wanted[item.imdbId]) meta.append(chip(t("my_list", "My list"), "ok", "check"));
    return h("article", { class: "tile tile-slim" },
      // The poster is decorative (aria-hidden): screen-reader users navigate
      // via the title text and the Details button below.
      (function () {
        var art = catalogArt(item);
        // v54: decorative children are hidden, the card link is the focus stop.
        Array.prototype.forEach.call(art.children, function (kid) { kid.setAttribute("aria-hidden", "true"); });
        art.style.cursor = "pointer";
        art.append(h("a", { class: "poster-open", href: "#/catalog/" + item.imdbId, "aria-label": "Open " + item.title }));
        return art;
      })(),
      h("div", { class: "tile-body" },
        h("div", { class: "tile-title", style: "cursor:pointer", onclick: function () { location.hash = "#/catalog/" + item.imdbId; } }, item.title),
        meta),
      h("div", { class: "tile-actions" },
        btn(t("details", "Details"), "info", { class: "btn btn-ghost btn-small", onclick: function () { location.hash = "#/catalog/" + item.imdbId; } }),
        item.kind === "series"
          ? null
          : btn(t("play"), "play", { class: "btn btn-primary btn-small", onclick: function () { torrentPicker({ title: item.title, year: item.year, imdbId: item.imdbId, query: item.title + (item.year ? " " + item.year : "") }); } })));
  }

  /** "My list" tile from ListWanted → catalog page. v15: the server enriches
   *  seed titles with poster + kind; anything outside the seed falls back to
   *  the cached BrowseCatalog rows, and only true unknowns render initials. */
  function wantedTile(w) {
    var known = state.catalog.filter(function (x) { return x.imdbId === w.imdbId; })[0];
    return catalogTile({
      imdbId: w.imdbId,
      title: w.title,
      year: w.year,
      kind: w.kind || (known && known.kind) || "movie",
      poster: w.poster || (known && known.poster) || "",
      posterFull: (known && known.posterFull) || "",
    });
  }

  /** In-app trailer modal (v15). youtube-nocookie keeps cookies off the
   *  user; the iframe dies with the overlay so playback stops on close.
   *  Works in the PWA and in both native webviews (their CSPs allow-list
   *  youtube-nocookie for frame-src) — and when a frame is still blocked,
   *  the "Open on YouTube" link is right there. */
  function trailerModal(title, videoId) {
    var overlay = h("div", { class: "overlay", role: "presentation" });
    var closeBtn = btn("", "close", { class: "icon-btn", "aria-label": t("close", "Close"), onclick: close });
    var card = h("div", { class: "card trailer-modal", role: "dialog", "aria-modal": "true", "aria-label": t("trailer", "Trailer") + " — " + title });
    var embed = h("div", { class: "video-embed" },
      h("iframe", {
        src: "https://www.youtube-nocookie.com/embed/" + encodeURIComponent(videoId) + "?autoplay=1&rel=0&modestbranding=1&playsinline=1",
        title: t("trailer", "Trailer") + " — " + title,
        allow: "autoplay; encrypted-media; picture-in-picture; fullscreen",
        allowfullscreen: true,
        loading: "lazy",
      }));
    card.append(
      h("div", { class: "pop-head" },
        h("h3", { style: "margin:0;flex:1;overflow-wrap:anywhere" }, title + " — " + t("trailer", "Trailer")),
        closeBtn),
      embed,
      h("p", { class: "muted small", style: "margin:.6rem 0 0" },
        h("a", { href: "https://youtu.be/" + videoId, target: "_blank", rel: "noopener noreferrer" }, t("open_on_youtube", "Open on YouTube"))));
    overlay.append(card);
    overlay.addEventListener("click", function (ev) { if (ev.target === overlay) close(); });
    document.body.append(overlay);
    closeBtn.focus();

    function close() {
      overlay.remove();
      document.removeEventListener("keydown", onKey);
    }
    function onKey(ev) { if (ev.key === "Escape") close(); }
    document.addEventListener("keydown", onKey);
  }

  // ------------------------------------------------------------------ torrent picker

  /** Play-time torrent research (the reverse-Plex flow): when the user wants
   *  to play a movie or an episode, Niva searches the indexers, ranks the
   *  releases and the USER picks one. The picked magnet becomes an acquire
   *  job → GitHub Actions downloads it, extracts every track and mirrors
   *  everything to Google Drive.
   *  v14 smart episode filter: when season/episode are known the backend
   *  parses every release name and returns ONLY torrents that really contain
   *  that episode — plus season packs that contain it, in their own shelf. */
  function torrentPicker(opts) {
    var episodeMode = (opts.season > 0) || (opts.episode > 0);
    var overlay = h("div", { class: "overlay", role: "presentation" });
    var card = h("div", { class: "card torrent-modal", role: "dialog", "aria-modal": "true", "aria-label": t("choose_release", "Choose a release") });
    var closeBtn = btn("", "close", { class: "icon-btn", "aria-label": t("close", "Close"), onclick: function () { overlay.remove(); } });
    card.append(h("div", { class: "pop-head" },
      h("h3", { style: "margin:0;flex:1" }, t("choose_release", "Choose a release") + " — " + opts.title + (episodeMode && opts.label ? " (" + opts.label + ")" : "")),
      closeBtn));
    var body = h("div", { class: "row-list", style: "margin-top:.6rem" });
    card.append(body);
    overlay.append(card);
    overlay.addEventListener("click", function (ev) { if (ev.target === overlay) overlay.remove(); });
    var esc = function (ev) { if (ev.key === "Escape") { overlay.remove(); document.removeEventListener("keydown", esc); } };
    document.addEventListener("keydown", esc);
    document.body.append(overlay);
    closeBtn.focus();

    var subOpt = h("input", { type: "checkbox" });
    card.append(h("label", { class: "checkline" }, subOpt, "AI subtitles (transcribe + translate)"));

    function startJob(r) {
      return rpc("StartJob", {
        kind: "acquire",
        magnet: r.magnet,
        releaseName: r.releaseName,
        titleName: opts.title,
        year: opts.year || 0,
        makeSubtitle: subOpt.checked,
        // v17 pack-file picks: only the pinned episode file inside the folder
        // torrent downloads (aria2c --select-file on the runner).
        ...(r.fileIndex ? { fileIndex: r.fileIndex, fileName: r.fileName || "" } : {}),
      }).then(function () {
        overlay.remove();
        toast(t("job_queued", "Job queued — download, extract and Drive mirror are on the way"), "ok");
        location.hash = "#/jobs";
      }).catch(function (err) { toast((err && err.message) || "failed to start job", "error"); });
    }

    var MATCH_LABELS = {
      exact: "match_exact",
      range: "match_range",
      absolute: "match_absolute",
      date: "match_date",
      special: "match_special",
      season: "match_season",
      pack: "match_pack",
      "pack-file": "match_pack_file",
    };

    function matchChips(r) {
      if (!r.match) return [];
      var chips = [];
      if (MATCH_LABELS[r.match]) chips.push(chip(t(MATCH_LABELS[r.match], r.match), "accent"));
      if (r.match === "absolute" && r.episode) chips.push(chip("#" + r.episode, "accent"));
      if (r.match === "pack-file") {
        // v17: the backend opened the season pack and pinned the clicked
        // episode's exact file inside it — say so, loudly.
        if (r.fileName) chips.push(chip(r.fileName, "accent"));
        chips.push(chip(t("only_this_episode", "only this episode downloads"), "ok"));
      }
      // v19: a raw season-pack row is the WHOLE season — label it so the
      // option above the episode rows is never mistaken for the episode.
      if (r.match === "pack") chips.push(chip(t("whole_season", "whole season downloads"), "warn"));
      return chips;
    }

    function releasePickRow(r, best) {
      var reasons = h("div", { class: "tile-meta" });
      matchChips(r).forEach(function (mChip) { reasons.append(mChip); });
      (r.reasons || []).slice(0, 4).forEach(function (x) { reasons.append(chip(x, "accent")); });
      var scoreBar = h("span", { class: "score-bar", "aria-hidden": "true" });
      scoreBar.append(h("span", { style: "width:" + Math.round((r.score || 0) * 100) + "%" }));
      return h("div", { class: "row-item" },
        h("div", { class: "row-main" },
          h("div", { class: "row-title" }, (best ? "★ " : "") + (r.match === "pack-file" && r.fileName ? r.fileName : r.releaseName)),
          h("div", { class: "tile-meta" },
            chip(r.source || "?"),
            chip(fmtBytes(r.sizeBytes)),
            chip((r.seeders || 0) + " " + t("seeders", "seeders"), (r.seeders || 0) >= 50 ? "ok" : ""),
            best ? chip(t("best_pick", "Best pick"), "ok") : null,
            r.match === "pack-file"
              ? chip(t("from_pack", "from") + " " + r.releaseName.slice(0, 44) + (r.releaseName.length > 44 ? "..." : ""))
              : null),
          reasons,
          h("div", { class: "row-sub" }, "score " + (r.score != null ? r.score : "?") + " ", scoreBar)),
        btn(r.match === "pack-file" ? t("get_this_episode", "Get this episode") : t("get_this", "Get this"), "download", {
          class: "btn btn-primary btn-small",
          onclick: function () { startJob(r); },
        }));
    }

    function runSearch(query, retry) {
      body.replaceChildren(h("p", { class: "muted" }, t("searching_torrents", "Searching indexers for the best release…")));
      var payload = {
        query: query,
        title: opts.title || "",
        year: opts.year || 0,
        imdbId: opts.imdbId || "",
        season: opts.season || 0,
        episode: opts.episode || 0,
        airDate: opts.airDate || "",
        absolute: opts.absolute || 0,
      };
      rpc("SearchTitles", payload).then(function (data) {
        var releases = (data.releases || []).slice();
        var packs = (data.packs || []).slice();
        body.replaceChildren();

        if (!releases.length) {
          if (packs.length && episodeMode) {
            // Nothing carries this episode alone — but season packs do.
            body.append(h("p", { class: "muted" }, t("only_packs_found", "No single-episode release matched — but these season packs contain it.")));
            packs.forEach(function (r) { body.append(releasePickRow(r, false)); });
            return;
          }
          if (!retry && !episodeMode) {
            // Episode queries ("Title s01e02") often miss — retry the bare title.
            body.append(h("p", { class: "muted" }, t("no_release_for_episode", "No exact release matched — trying the title alone…")));
            runSearch(opts.title, true);
            return;
          }
          var emptyBox = h("div", { class: "empty" }, t("no_releases_for_title", "No releases matched this title yet — try again later or pick a different release name."));
          if (episodeMode) {
            emptyBox.append(h("div", { style: "margin-top:.8rem" },
              btn(t("search_unfiltered", "Search without the episode filter"), "search", {
                class: "btn btn-ghost btn-small",
                onclick: function () { episodeMode = false; runSearch(opts.title, true); },
              })));
          }
          body.append(emptyBox);
          return;
        }

        body.append(h("p", { class: "muted small" }, episodeMode
          ? t("picker_hint_episode", "Filtered to this exact episode. Entries marked \u201cepisode inside a pack\u201d were found by opening season packs and pinning the episode\u2019s file inside \u2014 only that file downloads. The pipeline extracts every track and saves it to your Drive.") +
            (packs.length ? " " + t("picker_hint_packs", "Prefer the whole season? The packs sit right below the best pick \u2014 the entire season downloads in one go.") : "")
          : t("picker_hint", "Pick a release \u2014 the pipeline downloads it, extracts every track and saves it to your Drive.")));
        var best = releases[0];
        body.append(releasePickRow(best, true));
        // v19: the whole-season option sits ABOVE the other episode rows —
        // an alternative right next to the best pick, not buried at the
        // bottom of the page.
        if (packs.length) {
          body.append(h("div", { class: "shelf-head" }, h("h2", null, t("packs_instead_heading", "Get the whole season instead"))));
          packs.slice(0, 8).forEach(function (r) { body.append(releasePickRow(r, false)); });
        }
        var rest = releases.slice(1, 12);
        if (rest.length) {
          body.append(h("div", { class: "shelf-head" }, h("h2", null, t("other_releases", "Other releases"))));
          rest.forEach(function (r) { body.append(releasePickRow(r, false)); });
        }
      }).catch(function (err) {
        body.replaceChildren(errorBox(err));
      });
    }
    runSearch(opts.query || opts.title, false);
  }

  // ------------------------------------------------------------------ catalog details

  /** Netflix-style title page for ANY IMDb title — even one without a single
   *  torrent: backdrop, plot, cast, seasons + episode list (TVMaze), My list,
   *  and play-time torrent options. */
  // File/release name -> {series, season, episodes[]}, or null for a movie.
  function parseEpisodes(name) {
    var s = String(name || "").replace(/\.(mkv|mp4|m4v|webm)$/i, "").replace(/[._]+/g, " ");
    var m, season = 1, first, last;
    if ((m = /\bS(\d{1,2}) ?E(\d{1,4})((?: ?- ?E?\d{1,4}(?![\dp])| ?E\d{1,4})*)/i.exec(s))) {
      season = +m[1]; first = +m[2]; last = +((m[3].match(/\d+/g) || []).pop() || first);
    } else if ((m = /\b(\d{1,2})x(\d{2,3})\b/.exec(s))) {
      season = +m[1]; first = last = +m[2];
    } else if ((m = /(?:\b(?:S|Season )(\d{1,2})\b.*?)?(?: - (?=\d{2})|\b(?:Episode|EP|E) ?(?=\d))(\d{1,4})(?: ?[-~] ?(\d{1,4}))?(?![\dp])/i.exec(s))) {
      season = +(m[1] || (/\b(?:S|Season )(\d{1,2})\b/i.exec(s) || [])[1] || 1); first = +m[2]; last = +(m[3] || first);
    } else return null;
    var episodes = [];
    for (var e = first; e <= Math.max(first, Math.min(last, first + 99)); e++) episodes.push(e);
    var series = s.slice(0, m.index).replace(/\[[^\]]*\]|\((?:19|20)\d\d\)/g, " ")
      .replace(/\b(?:S\d{1,2}|Season \d{1,2}|(?:19|20)\d\d)\b.*$/i, "").replace(/[\s([-]+$/, "").replace(/\s+/g, " ").trim();
    return { series: series, season: season, episodes: episodes };
  }

  async function renderCatalogDetail(imdbId, seq) {
    if (!/^tt\d+$/.test(imdbId)) { renderLibrary(seq); return; }
    var content = h("div", null, h("p", { class: "muted" }, "Loading…"));
    shell(content, "home");
    var d;
    try {
      d = await rpc("GetCatalogTitle", { imdbId: imdbId });
    } catch (err) {
      if (seq !== state.routeSeq) return;
      content.replaceChildren(errorBox(err));
      return;
    }
    if (seq !== state.routeSeq) return;

    var wanted = !!state.wanted[d.imdbId];
    var local = d.local || null;
    var localFile = local && local.readyFile;

    // ---- hero ----
    var meta = h("div", { class: "fh-meta" });
    if (d.year) meta.append(chip(String(d.year)));
    meta.append(chip(d.kind === "series" ? t("kind_series", "Series") : d.kind === "movie" ? t("kind_movie", "Movie") : d.kind, "accent"));
    if (d.imdbRating) meta.append(chip("IMDb " + Number(d.imdbRating).toFixed(1), "ok"));
    if (d.runtimeMinutes) meta.append(chip(d.runtimeMinutes + " " + t("min_short", "min")));
    if (d.mpaa) meta.append(chip(d.mpaa));
    (d.genres || []).slice(0, 3).forEach(function (g) { meta.append(chip(g)); });
    if (d.rank) meta.append(chip("IMDb #" + d.rank, ""));
    if (d.status) meta.append(chip(d.status, ""));
    if (d.nextAirDate) meta.append(chip(t("next_episode", "Next") + " " + d.nextAirDate, "accent"));
    if (local && local.releaseCount) meta.append(chip(t("in_library", "In your library"), "ok", "check"));

    var heroArt = d.backdrop ? h("div", { class: "art art-backdrop art-wide" }, h("img", { src: d.backdrop, alt: "", loading: "eager", decoding: "async" })) : catalogArt(d, "art-backdrop art-wide");
    var hero = h("section", { class: "feature-hero", "aria-label": d.title },
      heroArt,
      h("div", { class: "hero-overlay" },
        h("h1", { class: "fh-title" }, d.title + (d.year ? "  (" + d.year + ")" : "")),
        meta,
        d.plot ? h("p", { class: "fh-plot" }, d.plot) : null,
        d.stars ? h("p", { class: "muted small", style: "margin:.4rem 0 0" }, d.stars) : null));

    // ---- actions ----
    var listBtn = btn(wanted ? "✓ " + t("my_list", "My list") : t("list_add", "My list"), "plus", {
      class: "btn" + (wanted ? " on" : ""),
      onclick: async function () {
        var next = !state.wanted[d.imdbId];
        try {
          var r = await rpc("SetWanted", { imdbId: d.imdbId, on: next, title: d.title, year: d.year || 0 });
          if (r.on) state.wanted[d.imdbId] = { imdbId: d.imdbId, title: d.title, year: d.year || 0 };
          else delete state.wanted[d.imdbId];
          listBtn.textContent = r.on ? "✓ " + t("my_list", "My list") : t("list_add", "My list");
          listBtn.classList.toggle("on", r.on);
          toast(r.on ? t("list_added", "Added to My list ✓") : t("list_removed", "Removed from My list"), "ok");
        } catch (err) { toast(err.message || "failed", "error"); }
      },
    });
    var actionBar = h("div", { class: "fh-actions", style: "margin-top:1rem" });
    if (localFile) {
      actionBar.append(btn(t("play"), "play", {
        class: "btn btn-primary btn-large",
        onclick: function () { location.hash = "#/watch/" + local.titleId + "?file=" + encodeURIComponent(localFile); },
      }));
    } else {
      actionBar.append(btn(d.kind === "series" ? t("get_s1e1", "Get S1E1") : t("get", "Get"), "download", {
        class: "btn btn-primary btn-large",
        title: t("picker_hint", "Pick a release — the pipeline downloads it, extracts every track and saves it to your Drive."),
        onclick: function () {
          torrentPicker({
            title: d.title,
            year: d.kind === "series" ? 0 : (d.year || 0),
            imdbId: d.imdbId,
            query: d.kind === "series" ? d.title + " s01e01" : d.title + (d.year ? " " + d.year : ""),
          });
        },
      }));
    }
    if (d.trailerId) {
      actionBar.append(btn(t("trailer", "Trailer"), "playCircle", {
        class: "btn btn-ghost",
        // v15: keyless YouTube resolution, D1-cached; "" hides the button.
        title: t("trailer_hint", "Watch the trailer right here"),
        onclick: function () { trailerModal(d.title, d.trailerId); },
      }));
    }
    if (d.kind !== "series") {
      actionBar.append(btn(t("find_torrents", "Find torrents"), "search", {
        class: "btn btn-ghost",
        onclick: function () {
          torrentPicker({ title: d.title, year: d.year || 0, imdbId: d.imdbId, query: d.title + (d.kind === "series" ? "" : d.year ? " " + d.year : "") });
        },
      }));
    }
    actionBar.append(listBtn);
    if (local) actionBar.append(btn("Save", "plus", { class: "btn btn-ghost", onclick: function () { saveMenu(local.titleId, d.title); } }));

    // ---- about card (v54): synopsis + a real facts grid ----
    function fact(label, value) { return h("div", { class: "fact" }, h("dt", null, label), h("dd", null, value)); }
    var facts = h("dl", { class: "fact-grid" },
      fact("Type", d.kind === "series" ? t("kind_series", "Series") : t("kind_movie", "Movie")),
      d.year ? fact("Year", String(d.year)) : null,
      d.runtimeMinutes ? fact("Runtime", d.runtimeMinutes + " " + t("min_short", "min")) : null,
      d.mpaa ? fact("Rated", d.mpaa) : null,
      d.imdbRating ? fact("IMDb", Number(d.imdbRating).toFixed(1) + "/10") : null,
      d.genres && d.genres.length ? fact("Genres", d.genres.join(", ")) : null,
      d.director ? fact(t("director", "Director"), d.director) : null,
      (d.cast || []).length ? fact(t("cast", "Cast"), d.cast.slice(0, 6).join(", ")) : null,
      fact("IMDb id", d.imdbId));
    var infoCard = h("section", { class: "card about-card", "aria-label": t("about", "About") },
      h("h2", { class: "about-h" }, t("about", "About")),
      d.plot ? h("p", { class: "about-plot" }, d.plot) : h("p", { class: "muted" }, t("no_plot", "Plot metadata is not configured (set OMDB_API_KEY for full plots).")),
      facts);

    // ---- seasons + episodes (Netflix-style) ----
    var seasonsCard = null;
    if (d.kind === "series") {
      seasonsCard = h("div", { class: "card", style: "margin-top:1rem" }, h("h2", null, t("episodes", "Episodes")));
      // Long-running shows have 20+ seasons: the tab strip scrolls sideways
      // instead of wrapping into a wall of pills (v15).
      var seasonTabs = h("div", { class: "tabs tabs-nowrap", role: "tablist", "aria-label": t("seasons", "Seasons") });
      var epList = h("div", { class: "row-list", style: "margin-top:.8rem" });
      seasonsCard.append(seasonTabs, epList);
      var seasons = (d.seasons || []);
      if (!seasons.length) {
        seasonsCard.append(h("p", { class: "muted" }, t("no_episode_data", "Episode data is unavailable right now. Try again later.")));
      } else {
        var currentSeason = seasons[0].season;
        var have = {};
        try {
          var lib = await rpc("ListTitles", { limit: 500 });
          (lib.titles || []).filter(function (x) { return x.imdbId === d.imdbId; }).forEach(function (x) {
            (x.releases || []).forEach(function (r) {
              var p = r.file && parseEpisodes(r.file);
              if (!p) p = r.file && parseEpisodes(r.releaseName);
              (p ? p.episodes : []).forEach(function (n) {
                // long anime runs number episodes across seasons
                var sn = p.season, num = n;
                if (sn === 1) for (var i = 0; i < seasons.length; i++) {
                  var len = (seasons[i].episodes || []).length;
                  if (!seasons[i].season) continue;
                  if (num <= len) { sn = seasons[i].season; break; }
                  num -= len;
                }
                have[sn + ":" + num] = { titleId: x.id, file: r.file };
              });
            });
          });
        } catch (e) { /* show the list without marks */ }
        seasons.forEach(function (sn) {
          seasonTabs.append(h("button", {
            class: "tab",
            role: "tab",
            dataset: { season: String(sn.season) },
            "aria-selected": String(sn.season === currentSeason),
            onclick: function () {
              currentSeason = sn.season;
              Array.prototype.forEach.call(seasonTabs.children, function (el) { el.setAttribute("aria-selected", String(Number(el.dataset.season) === currentSeason)); });
              drawEpisodes();
            },
          }, "S" + sn.season));
        });
        /** One episode row. v15: hi-DPI thumbnail choosing (medium 210px as
         *  src, TVMaze's original 680px still as the 2x srcset candidate),
         *  human dates, an Upcoming chip for unaired episodes, and the
         *  still itself opens the release picker. */
        function epRow(ep) {
          var mine = have[ep.season + ":" + ep.episode];
          function watch() { location.hash = "#/watch/" + mine.titleId + "?file=" + encodeURIComponent(mine.file); }
          var q = d.title + " s" + String(ep.season).padStart(2, "0") + "e" + String(ep.episode).padStart(2, "0");
          function openPicker() {
            if (mine) return watch();
            // v14: the clicked episode drives the smart filter — the
            // backend only returns releases that really contain it.
            var absolute = ep.episode;
            (d.seasons || []).forEach(function (sn) {
              if (sn.season != null && sn.season < ep.season) absolute += (sn.episodes || []).length;
            });
            torrentPicker({
              title: d.title, year: d.year || 0, imdbId: d.imdbId, query: q, label: "S" + ep.season + "E" + ep.episode,
              season: ep.season, episode: ep.episode, airDate: ep.airdate || "", absolute: absolute,
            });
          }
          var art = h("div", { class: "art art-thumb", dataset: { initials: "E" + ep.episode }, style: "cursor:pointer", role: "button", tabindex: "0", "aria-label": "E" + ep.episode + " — " + t("play") + " S" + ep.season + "E" + ep.episode });
          art.addEventListener("click", openPicker);
          art.addEventListener("keydown", function (ev) { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); openPicker(); } });
          if (ep.image) {
            var still = resilientImg(ep.image, art);
            // "Good thumbnail choosing": the compact still loads first; hi-DPI
            // screens swap to TVMaze's original (imageFull) via srcset.
            if (ep.imageFull) {
              still.setAttribute("srcset", ep.image + " 210w, " + ep.imageFull + " 680w");
              still.setAttribute("sizes", "(max-width: 640px) 108px, 150px");
            }
            art.append(still);
          } else {
            art.append(h("span", { class: "art-initial", "aria-hidden": "true" }, "E" + ep.episode));
          }
          var meta = h("div", { class: "tile-meta" });
          if (ep.airdate) {
            var air = new Date(ep.airdate + "T00:00:00");
            if (!isNaN(air.getTime())) {
              if (air.getTime() > Date.now()) meta.append(chip(t("upcoming_short", "Upcoming"), "warn"));
              else meta.append(chip(air.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })));
            } else meta.append(chip(ep.airdate));
          }
          if (ep.runtimeMinutes) meta.append(chip(ep.runtimeMinutes + " " + t("min_short", "min")));
          if (ep.rating) meta.append(chip("★ " + ep.rating, "ok"));
          return h("div", { class: "row-item ep-row" + (mine ? " ep-have" : "") },
            art,
            h("div", { class: "row-main" },
              h("div", { class: "row-title", style: "cursor:pointer", onclick: openPicker }, "S" + ep.season + "E" + ep.episode + " · " + ep.name),
              meta,
              ep.summary ? h("div", { class: "row-sub muted ep-summary" }, ep.summary) : null),
            btn(mine ? t("play") : "Find", mine ? "play" : "search", {
              class: "btn btn-small " + (mine ? "btn-primary" : "btn-ghost"),
              onclick: openPicker,
            }));
        }
        /** Progressive episode list: giant seasons (daytime soaps, long
         *  anime runs) render the first chunk and expand on demand — the
         *  Android webview never paints 300 rows at once. */
        function drawEpisodes() {
          var sn = seasons.filter(function (x) { return x.season === currentSeason; })[0];
          if (!sn) return;
          epList.replaceChildren();
          var CHUNK = 24;
          var eps = sn.episodes || [];
          eps.slice(0, CHUNK).forEach(function (ep) { epList.append(epRow(ep)); });
          if (eps.length > CHUNK) {
            var moreHost = h("div", { class: "ep-more" });
            var moreBtn = btn(t("show_all_episodes", "Show all") + " " + eps.length + " " + t("episodes", "Episodes"), "chevronDown", {
              class: "btn btn-ghost",
              "aria-expanded": "false",
              onclick: function () {
                moreHost.remove();
                eps.slice(CHUNK).forEach(function (ep) { epList.append(epRow(ep)); });
              },
            });
            moreHost.append(moreBtn);
            epList.append(moreHost);
          }
        }
        drawEpisodes();
      }
    }

    // ---- more like this (deterministic picks from the same catalog rows) --
    // Deep links skip the home page — load the catalog rows on demand.
    if (!state.catalog.length) {
      try {
        var catData = await rpc("BrowseCatalog", { profileId: state.activeProfile });
        state.catalog = ((catData.rows || [])).reduce(function (acc, rw) { return acc.concat(rw.items || []); }, []);
      } catch (e) { /* similar shelf is optional */ }
    }
    var similar = state.catalog.filter(function (x) {
      return x.imdbId !== d.imdbId && (x.kind === d.kind || (d.genres || []).length === 0);
    }).slice(0, 12);
    var similarShelf = similar.length ? shelf(t("more_like_this"), similar.map(function (x) { return catalogTile(x); })) : null;

    // Parents guide (v50 logic, v54 design): seven advisory categories with a
    // severity scale, Screenwise meters and the active profile's rule. Every
    // value comes from the backend — unknown data is shown as "No data".
    var PL = { nudity: "Nudity", sex: "Sexual content", violence: "Violence", gore: "Gore", language: "Language", drugs: "Drugs & alcohol", frightening: "Frightening scenes" };
    var guideCard = h("section", { class: "card guide-card", "aria-label": t("parents_guide", "Parents guide") },
      h("div", { class: "shelf-head" }, h("h2", null, t("parents_guide", "Parents guide")), h("span", { class: "muted small" }, "Advisory data from the source")));
    var guideBusy = h("p", { class: "muted small" }, "Loading advisories…");
    guideCard.append(guideBusy);
    if (/^tt\d+$/.test(d.imdbId)) {
      Promise.all([
        rest("/api/parents/" + encodeURIComponent(d.imdbId)).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }),
        rest("/api/screenwise/" + encodeURIComponent(d.imdbId)).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }),
      ]).then(function (res) {
        if (seq !== state.routeSeq) return;
        var g = res[0], s = res[1], cats = (g && g.categories) || {};
        var LEVELS = ["none", "mild", "moderate", "severe"];
        var list = h("ul", { class: "adv-list" });
        var anyKnown = false;
        Object.keys(PL).forEach(function (k) {
          var raw = String(cats[k] || (k === "nudity" && g ? g.nuditySeverity : "") || "unknown").toLowerCase();
          var sev = LEVELS.indexOf(raw) >= 0 ? raw : "unknown";
          if (sev !== "unknown") anyKnown = true;
          var rank = sev === "none" ? 0 : sev === "mild" ? 1 : sev === "moderate" ? 2 : sev === "severe" ? 3 : -1;
          var meter = h("span", { class: "adv-meter", "aria-hidden": "true" });
          for (var i = 0; i < 4; i++) meter.append(h("span", { class: "adv-seg" + (rank > i ? " on" : "") }));
          list.append(h("li", { class: "adv-row adv-" + sev },
            h("span", { class: "adv-cat" }, PL[k]),
            meter,
            h("span", { class: "adv-sev" }, sev === "unknown" ? "No data" : sev.charAt(0).toUpperCase() + sev.slice(1))));
        });
        if (g && g.goreAdvisory && !(cats.gore && cats.gore !== "unknown")) {
          list.append(h("li", { class: "adv-row adv-moderate" },
            h("span", { class: "adv-cat" }, "Gore / intense content"),
            h("span", { class: "adv-meter", "aria-hidden": "true" }, h("span", { class: "adv-seg on" }), h("span", { class: "adv-seg on" }), h("span", { class: "adv-seg" }), h("span", { class: "adv-seg" })),
            h("span", { class: "adv-sev" }, "Advisory")));
        }
        var side = h("div", { class: "adv-side" });
        var ratingBlock = h("div", { class: "adv-rating" },
          d.mpaa ? h("span", { class: "adv-rating-badge" }, d.mpaa) : null,
          h("span", { class: "muted small" }, d.mpaa ? "Official rating" : "No official rating"));
        side.append(ratingBlock);
        if (s && s.safe >= 0) {
          function meterRow(label, val, max) {
            var pct = Math.max(0, Math.min(100, Math.round((val / max) * 100)));
            return h("div", { class: "sw-row" }, h("span", { class: "muted small" }, label), h("span", { class: "progress sw-bar", "aria-hidden": "true" }, h("span", { style: "width:" + pct + "%" })), h("b", null, String(val)));
          }
          side.append(h("div", { class: "sw-group", "aria-label": "Screenwise" }, meterRow("Safety", s.safe, 100), meterRow("Wholesome", s.wholesome, 100), h("div", { class: "sw-row" }, h("span", { class: "muted small" }, "Recommended age"), h("b", null, s.recommendedAge + "+"))));
        }
        var prof = state.profiles.filter(function (p) { return p.id === state.activeProfile; })[0];
        var kind = prof ? (prof.kind || "adult") : "adult";
        var ruleText = kind === "kids" ? "Titles without advisory data are hidden on this profile (fail closed)."
          : kind === "moral" ? "The official rating still applies when advisory data is missing; custom category rules always apply."
          : "No content filters apply on an adult profile.";
        var rule = h("div", { class: "adv-profile adv-profile-" + kind },
          window.icon ? window.icon(kind === "adult" ? "user" : "shield") : null,
          h("div", null, h("b", null, "This profile: " + ((prof && prof.name) || "Main")), h("span", { class: "muted small" }, ruleText)));
        var foot = h("p", { class: "muted small adv-note" },
          anyKnown || (g && g.goreAdvisory) ? "Advisory levels come from the source and may be incomplete." : "No category advisories are available for this title — the source has no entry or did not respond.");
        var grid = h("div", { class: "adv-layout" }, list, side);
        guideCard.replaceChildren(h("div", { class: "shelf-head" }, h("h2", null, t("parents_guide", "Parents guide")), h("span", { class: "muted small" }, "Advisory data from the source")), grid, rule, foot);
      });
    } else {
      guideBusy.textContent = "No advisory lookup is possible without an IMDb id.";
    }

    content.replaceChildren(
      h("div", { class: "player-head" },
        h("a", { href: "#/home", class: "btn btn-ghost btn-small back-chip" }, "← " + t("nav_home"))),
      hero,
      actionBar,
      infoCard,
      guideCard,
      seasonsCard || h("span"),
      similarShelf || h("span"),
    );
  }

  // ------------------------------------------------------------------ library (UPDATE 2d rows + 2g progress bars)

  // ------------------------------------------------------------- home (v10)

  /** Netflix-style home: the catalog IS the library. Every shelf is driven by
   *  the IMDb catalog (vitrin / new / recommended / best …) so the home page
   *  is never empty — a title does not need a torrent or any source to exist.
   *  Local shelves (continue watching, downloaded, favorites) layer on top. */
  async function renderMyCinema(seq) {
    var content = loadingView("mycinema", "My Cinema");
    var data;
    try {
      data = await loadLibraryData(seq);
    } catch (err) {
      if (seq !== state.routeSeq) return;
      content.replaceChildren(h("h1", null, "My Cinema"), errorBox(err));
      return;
    }
    if (!data) return;
    var titles = data.titles;
    var rows = data.rows;
    var extra = data.extra;
    var parts = [];

    // ---- immersive hero from continue watching ----
    var heroSlides = [];
    (rows.continueWatching || []).slice(0, 3).forEach(function (card) {
      var tt = findTitle(titles, card.titleId);
      if (tt) heroSlides.push(localHeroSlide(tt, card));
    });
    if (heroSlides.length) parts.push(heroCarousel(heroSlides));

    var s;
    if ((rows.continueWatching || []).length) {
      if ((s = shelf("Continue Watching", (rows.continueWatching || []).map(function (c) { return shelfTile(findTitle(titles, c.titleId) || c, c); }), "#/library"))) parts.push(s);
    } else {
      parts.push(emptyState("play", "Nothing to resume", "Start watching a title to see it here.", btn("Browse Home", "home", { class: "btn btn-primary btn-small", onclick: function () { location.hash = "#/home"; } })));
    }
    var wantedItems = Object.keys(state.wanted).map(function (k) { return state.wanted[k]; });
    if (wantedItems.length && (s = shelf("My Watchlist", wantedItems.map(function (w) { return wantedTile(w); })))) parts.push(s);
    if ((s = shelf("Favorites", favoriteTiles(titles).map(function (tt) { return shelfTile(tt); })))) parts.push(s);
    if ((rows.recentlyWatched || []).length && (s = shelf("Recently Watched", (rows.recentlyWatched || []).map(function (c) { return shelfTile(findTitle(titles, c.titleId) || c, c); })))) parts.push(s);
    var recent = titles.slice().sort(function (a, b) { return b.createdAt - a.createdAt; }).slice(0, 14);
    if (recent.length && (s = shelf("Recently Added to Library", recent.map(function (tt) { return shelfTile(tt); })))) parts.push(s);
    if ((extra.family || []).length) {
      if ((s = shelf(extra.familyBadge || "Family", extra.family.map(function (c) { return shelfTile(findTitle(titles, c.titleId) || c); })))) parts.push(s);
    }
    // Acquisition activity from jobs (best-effort)
    try {
      var jobs = await rpc("ListJobs", {});
      if (jobs && jobs.jobs && jobs.jobs.length) {
        var jobShelf = h("section", { class: "card", style: "margin:1rem 0" },
          h("h2", { class: "section-title" }, "Acquisition Activity"),
          jobs.jobs.slice(0, 8).map(function (j) {
            return h("div", { class: "row-item" },
              h("div", { class: "row-main" },
                h("div", { class: "row-title" }, j.title || j.id || "Job"),
                h("div", { class: "row-sub" }, (j.status || "") + (j.progress != null ? " · " + Math.round(j.progress * 100) + "%" : ""))),
              j.status === "failed" ? btn("Retry", "refresh", { class: "btn btn-ghost btn-small", onclick: function () { location.hash = "#/jobs"; } }) : null);
          }));
        parts.push(jobShelf);
      }
    } catch (e) { /* optional */ }

    // Downloaded on this device
    try {
      var dl = (typeof downloadsStore === "function") ? downloadsStore() : [];
      if (dl && dl.length) {
        parts.push(shelf("Downloaded on This Device", dl.map(function (d) { return shelfTile(d.title || d, d); })));
      }
    } catch (e) { /* optional */ }

    if (!parts.length) {
      parts.push(emptyState("film", "Your cinema is empty", "Add titles to your Library, Watchlist or Downloads to build your personal hub.",
        h("div", { class: "empty-actions" },
          btn("Discover", "bolt", { class: "btn btn-primary btn-small", onclick: function () { location.hash = "#/discover"; } }),
          btn("Library", "film", { class: "btn btn-ghost btn-small", onclick: function () { location.hash = "#/library"; } }))));
    }

    content.replaceChildren.apply(content, [h("h1", { class: "visually-hidden" }, "My Cinema")].concat(parts));
  }

  async function renderHome(seq) {
    var content = loadingView("home", "nav_home");
    var data;
    try {
      data = await loadLibraryData(seq);
    } catch (err) {
      if (seq !== state.routeSeq) return;
      content.replaceChildren(h("h1", null, t("nav_home")), errorBox(err));
      return;
    }
    if (!data) return;
    var titles = data.titles;
    var rows = data.rows;
    var extra = data.extra;
    var rowsById = {};
    (data.catalogRows || []).forEach(function (r) { rowsById[r.id] = r; });

    var parts = [];

    // ---- cinematic hero carousel: continue watching first, then vitrin picks ----
    var heroSlides = [];
    (rows.continueWatching || []).slice(0, 3).forEach(function (card) {
      var tt = findTitle(titles, card.titleId);
      if (tt) heroSlides.push(localHeroSlide(tt, card));
    });
    ((rowsById.vitrin && rowsById.vitrin.items) || []).slice(0, 4).forEach(function (it) {
      if (heroSlides.length < 6) heroSlides.push(catalogHeroSlide(it));
    });
    if (!heroSlides.length) {
      ((rowsById.new && rowsById.new.items) || []).slice(0, 3).forEach(function (it) { heroSlides.push(catalogHeroSlide(it)); });
    }
    if (heroSlides.length) parts.push(heroCarousel(heroSlides));

    // ---- Continue Watching first: the most common reason to open Home ----
    var s;
    if ((s = shelf(t("continue_watching"), (rows.continueWatching || []).map(function (c) { return shelfTile(findTitle(titles, c.titleId) || c, c); }), "#/library"))) parts.push(s);

    // ---- IMDb catalog shelves (always populated) ----
    var best = rowsById.best_movies;
    if (best && best.items && (s = catalogShelf({ id: "top10", title: "Top 10 movies", items: best.items.slice(0, 10) }))) {
      s.classList.add("top10");
      parts.push(s);
    }
    if ((s = catalogShelf(rowsById.vitrin))) parts.push(s);
    if ((s = catalogShelf(rowsById.new))) parts.push(s);
    if ((s = catalogShelf(rowsById.recommended))) parts.push(s);
    if ((s = catalogShelf(rowsById.best_series))) parts.push(s);
    if ((s = catalogShelf(rowsById.best_animation))) parts.push(s);

    // ---- local shelves (downloaded / lists) ----
    if ((s = shelf(t("watch_next"), (rows.watchNext || []).map(function (c) { return shelfTile(findTitle(titles, c.titleId) || c, c); })))) parts.push(s);
    var wantedItems = Object.keys(state.wanted).map(function (k) { return state.wanted[k]; });
    if ((s = shelf(t("my_list", "My list"), wantedItems.map(function (w) { return wantedTile(w); })))) parts.push(s);
    var recent = titles.slice().sort(function (a, b) { return b.createdAt - a.createdAt; }).slice(0, 14);
    if ((s = shelf(t("recently_added", "Recently added"), recent.map(function (tt) { return shelfTile(tt); })))) parts.push(s);
    if ((s = shelf(t("recently_watched"), (rows.recentlyWatched || []).map(function (c) { return shelfTile(findTitle(titles, c.titleId) || c, c); })))) parts.push(s);
    if ((extra.family || []).length) {
      if ((s = shelf(extra.familyBadge || t("family_row"), extra.family.map(function (c) { return shelfTile(findTitle(titles, c.titleId) || c); })))) parts.push(s);
    }
    if ((s = shelf(t("favorites_shelf", "Favorites"), favoriteTiles(titles).map(function (tt) { return shelfTile(tt); })))) parts.push(s);
    if ((s = shelf(t("watchlist_shelf", "Watchlist"), watchlistTiles(titles).map(function (tt) { return shelfTile(tt); }), "#/library"))) parts.push(s);

    content.replaceChildren.apply(content, [h("h1", { class: "visually-hidden" }, t("nav_home"))].concat(parts));
    content.append(finishTonight(titles));
    addIncomingShelves(content, titles, seq);
    addPersonalizeBanner(content, seq);
  }

  /** v49 — a SLIM, dismissible personalization invite. Never blocks Home,
   *  never pretends anything is personalized: it only invites the user to
   *  run the optional taste wizard for the ACTIVE profile. */
  function addPersonalizeBanner(content, seq) {
    var dismissedKey = "niva.onboard.dismiss." + (state.activeProfile || "main");
    if (localStorage.getItem(dismissedKey) === "1") return;
    rpc("GetOnboardingState", { profileId: state.activeProfile })
      .then(function (st) {
        if (seq !== state.routeSeq) return;
        if (st && (st.completed || st.started)) return; // started = no nag
        var bar = h("div", { class: "card onb-invite", role: "region", "aria-label": t("personalize", "Recommendations") },
          h("span", null, window.icon ? window.icon("spark") : null, " ", t("onboard_invite", "Teach Niva what you love — get recommendations that are actually yours.")),
          btn(t("personalize_open", "Personalize my recommendations"), "spark", {
            class: "btn btn-primary btn-small",
            onclick: function () { location.hash = "#/onboarding"; },
          }),
          btn(t("dismiss", "Dismiss"), "close", {
            class: "icon-btn",
            "aria-label": t("dismiss", "Dismiss"),
            onclick: function () { localStorage.setItem(dismissedKey, "1"); bar.remove(); },
          }));
        content.append(bar);
      })
      .catch(function () { /* optional */ });
  }

  /** Pick a bedtime; list what can be finished before it. */
  function finishTonight(titles) {
    var out = h("div");
    var time = h("input", { type: "time", "aria-label": "Bedtime", value: localStorage.getItem("niva.bedtime") || "23:00" });
    function show() {
      if (!time.value) return;
      localStorage.setItem("niva.bedtime", time.value);
      var now = new Date(), end = new Date(now), p = time.value.split(":");
      end.setHours(Number(p[0]), Number(p[1]), 0, 0);
      if (end <= now) end.setDate(end.getDate() + 1);
      var left = (end - now) / 60000;
      var fits = titles.map(function (tt) {
        var done = (state.progress[tt.id] || {}).progressFraction || 0;
        return { tt: tt, need: (tt.runtimeMinutes || 0) * (done < 0.9 ? 1 - done : 1) };
      }).filter(function (x) { return x.need > 0 && x.need <= left && playableFile(x.tt); })
        .sort(function (x, y) { return y.need - x.need; }).slice(0, 14);
      out.replaceChildren(shelf("Fits before " + time.value, fits.map(function (x) { return shelfTile(x.tt); })) ||
        h("p", { class: "muted" }, "Nothing downloaded fits before " + time.value + "."));
    }
    return h("section", { class: "shelf finish-tonight" }, h("div", { class: "shelf-head" }, h("h2", null, "Finish tonight")),
      time, " ", btn("Show", "play", { class: "btn btn-ghost btn-small", onclick: show }), out);
  }

  function cleanupCard() {
    var card = h("div", { class: "card", style: "margin-bottom:1rem", hidden: "" });
    function gb(n) { return (n / 1073741824).toFixed(1) + " GB"; }
    function load() {
      restJson("/api/cleanup").then(function (data) {
        card.removeAttribute("hidden");
        var u = data.usage;
        card.replaceChildren(h("h2", null, "Smart cleanup"),
          h("p", { class: "muted small" }, (u && u.limit ? "Drive: " + gb(u.usage) + " of " + gb(u.limit) + " used. " : "") +
            "Not watched lately and not on any list. Nothing is removed until you confirm."));
        if (!data.items.length) card.append(h("p", null, "Nothing to suggest."));
        data.items.forEach(function (it) {
          card.append(h("div", { class: "field" },
            h("span", null, it.name + " · " + gb(it.size) + (it.watched ? " · watched a while ago" : " · never watched")), " ",
            btn("Delete", "close", { class: "btn btn-ghost btn-small", onclick: function () {
              if (!confirm("Permanently delete the files for " + it.name + "?")) return;
              restJson("/api/cleanup", { method: "POST", headers: { "content-type": "application/json" },
                body: JSON.stringify({ titleId: it.id }) }).then(load).catch(function (e) { toast(e.message, "error"); });
            } })));
        });
      }).catch(function () { /* not the admin, or Drive not connected */ });
    }
    load();
    return card;
  }

  /** "Coming Soon" and "New this week" for followed series. Optional: failures stay silent. */
  async function addIncomingShelves(content, titles, seq) {
    var data;
    try {
      data = await restJson("/api/incoming?profile_id=" + encodeURIComponent(state.activeProfile));
    } catch (e) { data = null; }
    if (seq !== state.routeSeq) return;

    // v16: WORLDWIDE COMING — /api/coming is keyless (TVMaze schedule +
    // optional Trakt premieres), so it works on every deployment and shows
    // what is coming for EVERYONE, not just this profile's followed series,
    // with a live dd hh:mm:ss countdown that ticks every second.
    var worldwide = null;
    try {
      var coming = await restJson("/api/coming?days=6");
      if (seq !== state.routeSeq) return;
      worldwide = comingWorldwideShelf(coming, seq);
    } catch (e) { /* keyless source hiccup — keep the personal shelves */ }
    if (seq !== state.routeSeq) return;

    var sections = [];
    if (worldwide) sections.push(worldwide);
    sections = sections.concat([["comingSoon", "coming_soon"], ["newThisWeek", "new_this_week"]].map(function (def) {
      return shelf(t(def[1]), (data && data[def[0]] || []).map(function (item) {
        var tt = findTitle(titles, item.titleId) ||
          { id: item.titleId, name: item.title, posterUrl: item.posterUrl, kind: "series", releases: [] };
        var tile = shelfTile(tt);
        tile.append(h("div", { class: "row-sub muted", style: "padding:.2rem .6rem .5rem" }, "S" + item.season + "E" + item.episode + " · " + item.airDateLocal));
        return tile;
      }), "#/calendar");
    }).filter(Boolean));
    var anchor = content.querySelector(".shelf");
    if (anchor) anchor.after.apply(anchor, sections);
    else content.append.apply(content, sections);
  }

  // ------------------------------------------------- worldwide coming (v16)

  /** dd hh:mm:ss — seconds INCLUDED, per user request. */
  function fmtCountdown(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return t("airing_now", "Airing now");
    var s = Math.floor(ms / 1000);
    var d = Math.floor(s / 86400); s %= 86400;
    var hh = Math.floor(s / 3600); s %= 3600;
    var mm = Math.floor(s / 60); s %= 60;
    var pad = function (n) { return String(n).padStart(2, "0"); };
    return d + "d " + pad(hh) + ":" + pad(mm) + ":" + pad(s);
  }

  var comingTicker = null;
  /** One interval per render: ticks every second, updates every countdown on
   *  the page, and clears itself as soon as the route changes. */
  function startComingTicker(seq) {
    if (comingTicker) { clearInterval(comingTicker); comingTicker = null; }
    comingTicker = setInterval(function () {
      if (seq !== state.routeSeq) { clearInterval(comingTicker); comingTicker = null; return; }
      var nodes = document.querySelectorAll("[data-countdown-to]");
      if (!nodes.length) return;
      var now = Date.now();
      nodes.forEach(function (el) {
        el.textContent = fmtCountdown(Number(el.dataset.countdownTo || 0) - now);
      });
    }, 1000);
  }

  function comingTile(item) {
    var name = item.title || "";
    var art = artBox({ name: name, posterUrl: item.posterUrl || "" }, "art-poster");
    var meta = h("div", { class: "tile-meta" });
    if (item.kind === "anime") {
      // v48: anime rows badge distinctly — simulcast episode, not S/E.
      meta.append(chip(t("anime_chip", "Anime"), "accent"));
      if (item.episode) meta.append(chip("EP " + item.episode));
    } else if (item.kind === "movie") {
      meta.append(chip(t("premiere", "Premiere"), "accent"));
    } else {
      meta.append(chip(item.season ? "S" + item.season + "E" + item.episode : "Special", item.episode ? "accent" : "warn"));
    }
    if (item.network) meta.append(chip(String(item.network) + (item.country ? " · " + item.country : "")));
    var sub = item.airDate ? new Date(item.airStamp).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
    // v52: no role here — shelves wrap the tile in role="listitem". A nested
    // listitem failed axe aria-required-parent on Discover/Home shelves.
    var tile = h("article", { class: "tile tile-slim" },
      art,
      h("div", { class: "tile-body" },
        h("div", { class: "tile-title" }, name),
        meta,
        h("div", { class: "row-sub countdown", style: "font-variant-numeric:tabular-nums;font-weight:600;color:var(--accent,#f5b942)", dataset: { countdownTo: String(item.airStamp || 0) } }, fmtCountdown((item.airStamp || 0) - Date.now())),
        h("div", { class: "row-sub muted" }, sub)),
      h("div", { class: "tile-actions" },
        btn(t("find_releases", "Find releases"), "search", {
          class: "btn btn-ghost btn-small",
          onclick: function () { location.hash = "#/search?q=" + encodeURIComponent(name); },
        })),
    );
    return tile;
  }

  function comingWorldwideShelf(data, seq) {
    var items = (data && data.items) || [];
    // Only things actually still in the future, capped for one shelf.
    var now = Date.now();
    items = items.filter(function (it) { return (it.airStamp || 0) > now; });
    // v48: anime gets its OWN shelf (users look for it by name), the rest of
    // the world keeps the mixed TV + premieres shelf.
    var animeItems = items.filter(function (it) { return it.kind === "anime"; }).slice(0, 20);
    items = items.filter(function (it) { return it.kind !== "anime"; }).slice(0, 20);
    if (!items.length && !animeItems.length) return null;
    var head = h("div", { class: "shelf-head" },
      h("h2", null, t("coming_worldwide", "Coming worldwide")),
      h("span", { class: "muted small" }, t("coming_worldwide_sub", "TV + anime + premieres · countdown to the second")));
    var frag = document.createDocumentFragment();
    if (items.length) {
      var row = h("div", { class: "row-scroll", role: "list", tabindex: "0" });
      items.forEach(function (it) { row.append(h("div", { role: "listitem" }, comingTile(it))); });
      frag.append(h("section", { class: "shelf", "aria-label": t("coming_worldwide", "Coming worldwide") }, head, row));
    }
    if (animeItems.length) {
      var aHead = h("div", { class: "shelf-head" },
        h("h2", null, t("anime_coming", "Anime coming")),
        h("span", { class: "muted small" }, t("anime_coming_sub", "Simulcast countdowns, straight from AniList")));
      var aRow = h("div", { class: "row-scroll", role: "list", tabindex: "0" });
      animeItems.forEach(function (it) { aRow.append(h("div", { role: "listitem" }, comingTile(it))); });
      frag.append(h("section", { class: "shelf", "aria-label": t("anime_coming", "Anime coming") }, aHead, aRow));
    }
    startComingTicker(seq); // live dd hh:mm:ss ticking
    return frag;
  }

  // ------------------------------------------------------------------ library (UPDATE 2d rows + 2g progress bars)

  /** Watch diary (v51): a month calendar built from the real watch_history rows. */
  async function loadDiary(host, seq) {
    host.append(h("div", { class: "shelf-head" }, h("h2", null, "Watch diary")));
    var body = h("div", { class: "diary-body" }, h("p", { class: "muted small" }, "Loading watch history…"));
    host.append(body);
    var items;
    try {
      var res = await rpc("ListHistory", { profileId: state.activeProfile, limit: 200 });
      items = (res && res.items) || [];
    } catch (err) {
      if (seq === state.routeSeq) body.replaceChildren(errorBox(err));
      return;
    }
    if (seq !== state.routeSeq) return;
    if (!items.length) {
      body.replaceChildren(h("div", { class: "empty" }, "No watch activity yet. Start a title and your diary fills in here."));
      return;
    }
    var now = new Date();
    var viewY = now.getFullYear(), viewM = now.getMonth();
    var monthLabel = h("strong", { "aria-live": "polite" });
    // v52: role="group" — these are buttons, not a grid with rows and cells.
    var grid = h("div", { class: "diary-grid", role: "group", "aria-label": "Watch days" });
    var summary = h("p", { class: "muted small" });
    var itemsHost = h("div", { class: "diary-items" });
    function watchedAt(it) {
      var ts = Number(it.completedAt || it.updatedAt || 0);
      if (!ts) return 0;
      // Seconds vs milliseconds: history rows may come from older clients.
      return ts < 1e11 ? ts * 1000 : ts;
    }
    function shownMonth() {
      grid.replaceChildren();
      var first = new Date(viewY, viewM, 1);
      var days = new Date(viewY, viewM + 1, 0).getDate();
      monthLabel.textContent = first.toLocaleDateString(undefined, { month: "long", year: "numeric" });
      ["S", "M", "T", "W", "T", "F", "S"].forEach(function (d) { grid.append(h("span", { class: "diary-dow", "aria-hidden": "true" }, d)); });
      for (var i = 0; i < first.getDay(); i++) grid.append(h("span", { class: "diary-blank", "aria-hidden": "true" }));
      var byDay = {};
      items.forEach(function (it) {
        var ts = watchedAt(it);
        if (!ts) return;
        var d = new Date(ts);
        if (d.getFullYear() === viewY && d.getMonth() === viewM) (byDay[d.getDate()] = byDay[d.getDate()] || []).push(it);
      });
      var monthSeconds = 0;
      Object.keys(byDay).forEach(function (k) {
        byDay[k].forEach(function (it) { monthSeconds += Number(it.positionSeconds || 0); });
      });
      summary.textContent = monthSeconds > 0
        ? fmtTime(monthSeconds) + " watched this month · " + Object.keys(byDay).length + " active day" + (Object.keys(byDay).length === 1 ? "" : "s")
        : "No watch time recorded this month.";
      for (var d = 1; d <= days; d++) {
        (function (day) {
          var list = byDay[day] || [];
          var isToday = viewY === now.getFullYear() && viewM === now.getMonth() && day === now.getDate();
          var cell = h("button", {
            class: "diary-day" + (list.length ? " has" : "") + (isToday ? " today" : ""),
            type: "button",
            "aria-label": day + (list.length ? ", " + list.length + " title" + (list.length === 1 ? "" : "s") + " watched" : ", no activity"),
            onclick: function () { showDay(day, list); },
          }, String(day));
          grid.append(cell);
        })(d);
      }
      var latest = Object.keys(byDay).map(Number).sort(function (a, b) { return b - a; })[0];
      if (latest) showDay(latest, byDay[latest]);
      else itemsHost.replaceChildren(h("p", { class: "muted small" }, "No activity in this month."));
    }
    function showDay(day, list) {
      Array.prototype.forEach.call(grid.querySelectorAll(".diary-day"), function (b) { b.classList.toggle("sel", b.textContent === String(day)); });
      itemsHost.replaceChildren();
      if (!list.length) { itemsHost.append(h("p", { class: "muted small" }, "Nothing watched on " + viewM + "/" + day + ".")); return; }
      itemsHost.append(h("div", { class: "muted small", style: "margin:.4rem 0" }, new Date(viewY, viewM, day).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })));
      list.forEach(function (it) {
        var done = it.completedAt || Number(it.progressFraction || 0) >= 0.9;
        var meta = h("div", { class: "tile-meta" }, chip(done ? "Completed" : fmtTime(Number(it.positionSeconds || 0)) + " watched", done ? "ok" : ""));
        if (it.season) meta.append(chip("S" + it.season + (it.episode ? "E" + it.episode : "")));
        itemsHost.append(h("a", { class: "row-item diary-row", href: "#/watch/" + encodeURIComponent(it.titleId) },
          h("div", { class: "row-main" },
            h("div", { class: "row-title" }, (it.name || "Unknown title") + (it.year ? " (" + it.year + ")" : "")),
            meta)));
      });
    }
    var prev = h("button", { class: "icon-btn", type: "button", "aria-label": "Previous month", onclick: function () { viewM--; if (viewM < 0) { viewM = 11; viewY--; } shownMonth(); } }, window.icon ? window.icon("chevronLeft") : "‹");
    var next = h("button", { class: "icon-btn", type: "button", "aria-label": "Next month", onclick: function () { viewM++; if (viewM > 11) { viewM = 0; viewY++; } shownMonth(); } }, window.icon ? window.icon("chevronRight") : "›");
    body.replaceChildren(
      h("div", { class: "diary-nav" }, prev, monthLabel, next),
      h("div", { class: "diary-layout" }, grid, itemsHost),
      summary);
    shownMonth();
  }

  async function renderLibrary(seq) {
    var content = loadingView("library", "nav_library");
    var data;
    try {
      data = await loadLibraryData(seq);
    } catch (err) {
      if (seq !== state.routeSeq) return;
      content.replaceChildren(h("h1", null, t("nav_library")), errorBox(err));
      return;
    }
    if (!data) return;
    var titles = data.titles;
    var rows = data.rows;

    // v52: keep the chosen filter and sort when the user opens a title or leaves.
    var filterTab = localStorage.getItem("niva.libfilter") || "all";
    if (["all", "movies", "series", "favorites", "watchlist", "watched"].indexOf(filterTab) < 0) filterTab = "all";
    var sortBy = localStorage.getItem("niva.libsort") || "recent";
    if (["recent", "name", "year"].indexOf(sortBy) < 0) sortBy = "recent";
    var viewMode = localStorage.getItem("niva.libview") || "grid";
    var libQuery = localStorage.getItem("niva.libq") || "";

    var parts = [h("h1", null, t("nav_library"))];

    // Continue Watching shelf stays on top of the full library too.
    if ((rows.continueWatching || []).length > 0) {
      var cwTiles = rows.continueWatching.map(function (c) { return shelfTile(findTitle(titles, c.titleId) || c, c); });
      var s = shelf(t("continue_watching"), cwTiles);
      if (s) parts.push(s);
    }

    // ---- toolbar: filter tabs + sort + view toggle ----
    var tabsEl = h("div", { class: "tabs", role: "tablist", "aria-label": t("filter", "Filter") });
    [
      ["all", t("filter_all", "All")],
      ["movies", t("kind_movies", "Movies")],
      ["series", t("kind_series", "Series")],
      ["favorites", t("favorite")],
      ["watchlist", t("watchlist_shelf", "Watchlist")],
      ["watched", t("watched")],
    ].forEach(function (pair) {
      tabsEl.append(h("button", {
        class: "tab", role: "tab", "data-f": pair[0],
        "aria-selected": String(filterTab === pair[0]),
        onclick: function (ev) {
          filterTab = pair[0];
          try { localStorage.setItem("niva.libfilter", filterTab); } catch (e) { /* private mode */ }
          Array.prototype.forEach.call(tabsEl.children, function (el) { el.setAttribute("aria-selected", String(el.dataset.f === filterTab)); });
          drawGrid();
        },
      }, pair[1]));
    });
    var sortSel = h("select", { "aria-label": t("sort", "Sort"), style: "width:auto" },
      h("option", { value: "recent", selected: sortBy === "recent" }, t("sort_recent", "Recently added")),
      h("option", { value: "name", selected: sortBy === "name" }, t("sort_name", "Name")),
      h("option", { value: "year", selected: sortBy === "year" }, t("sort_year", "Year")));
    sortSel.addEventListener("change", function () {
      sortBy = sortSel.value;
      try { localStorage.setItem("niva.libsort", sortBy); } catch (e) { /* private mode */ }
      drawGrid();
    });
    var gridBtn = h("button", {
      class: "icon-btn" + (viewMode === "grid" ? " on" : ""), "aria-label": t("view_grid", "Poster grid"), title: t("view_grid", "Poster grid"),
      onclick: function () { viewMode = "grid"; localStorage.setItem("niva.libview", "grid"); syncViewBtns(); drawGrid(); },
    }, window.icon ? window.icon("grid") : null);
    var listBtn = h("button", {
      class: "icon-btn" + (viewMode === "list" ? " on" : ""), "aria-label": t("view_list", "Compact list"), title: t("view_list", "Compact list"),
      onclick: function () { viewMode = "list"; localStorage.setItem("niva.libview", "list"); syncViewBtns(); drawGrid(); },
    }, window.icon ? window.icon("list") : null);
    var libSearch = h("input", {
      type: "search", class: "lib-search", value: libQuery,
      placeholder: "Filter library…", "aria-label": "Filter library by name",
    });
    var libCount = h("span", { class: "muted small lib-count", role: "status", "aria-live": "polite" });
    libSearch.addEventListener("input", function () {
      libQuery = libSearch.value;
      try { localStorage.setItem("niva.libq", libQuery); } catch (e) { /* private mode */ }
      drawGrid();
    });
    function syncViewBtns() {
      gridBtn.classList.toggle("on", viewMode === "grid");
      listBtn.classList.toggle("on", viewMode === "list");
    }
    parts.push(h("div", { class: "filters lib-toolbar" }, tabsEl,
      h("div", { class: "lib-tools" }, libSearch, sortSel, gridBtn, listBtn, libCount)));

    var gridHost = h("div");
    var diaryHost = h("section", { class: "diary card", "aria-label": "Watch diary" });
    parts.push(gridHost, diaryHost);
    content.replaceChildren.apply(content, parts);
    loadDiary(diaryHost, seq);

    function filtered() {
      var list = titles.slice();
      if (filterTab === "movies") list = list.filter(function (tt) { return tt.kind !== "series"; });
      else if (filterTab === "series") list = list.filter(function (tt) { return tt.kind === "series"; });
      else if (filterTab === "favorites") list = list.filter(function (tt) { return state.favorites[tt.id]; });
      else if (filterTab === "watchlist") list = list.filter(function (tt) { return state.watchlist[tt.id]; });
      else if (filterTab === "watched") list = list.filter(function (tt) {
        var p = state.progress[tt.id];
        return p && (p.progressFraction >= 0.9 || p.manual);
      });
      var lq = libQuery.trim().toLowerCase();
      if (lq) list = list.filter(function (tt) { return String(tt.name || "").toLowerCase().indexOf(lq) >= 0; });
      if (sortBy === "name") list.sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
      else if (sortBy === "year") list.sort(function (a, b) { return (b.year || 0) - (a.year || 0); });
      else list.sort(function (a, b) { return b.createdAt - a.createdAt; });
      return list;
    }

    function drawGrid() {
      var list = filtered();
      gridHost.replaceChildren();
      libCount.textContent = list.length + (list.length === 1 ? " title" : " titles");
      if (!list.length) {
        var clear = libQuery.trim() ? btn("Clear search", "close", {
          class: "btn btn-ghost btn-small",
          onclick: function () { libQuery = ""; libSearch.value = ""; try { localStorage.removeItem("niva.libq"); } catch (e) {} drawGrid(); libSearch.focus(); },
        }) : null;
        gridHost.append(h("div", { class: "empty" },
          h("div", { class: "empty-icon", "aria-hidden": "true" }, window.icon ? window.icon("film") : null),
          h("h3", null, t("library_empty_filter", "Nothing matches this filter yet.")),
          h("p", { class: "muted small" }, "Change a filter, or find a new title in Search."),
          h("div", { class: "empty-actions" }, clear,
            h("a", { class: "btn btn-primary btn-small", href: "#/search" }, t("empty_search_cta", "Search for something to acquire")))));
        return;
      }
      if (viewMode === "grid") {
        var grid = h("div", { class: "grid grid-posters" });
        list.forEach(function (tt) { grid.append(titleTile(tt)); });
        gridHost.append(grid);
      } else {
        var rowsEl = h("div", { class: "row-list" });
        list.forEach(function (tt) {
          var file = playableFile(tt);
          rowsEl.append(h("div", { class: "row-item" },
            h("div", { class: "art art-poster", style: "width:44px;border-radius:8px;flex:none;align-self:stretch", "aria-hidden": "true", dataset: { initials: initials(tt.name) } },
              tt.posterUrl ? resilientImg(tt.posterUrl) : h("span", { class: "art-initial", style: "font-size:1rem" }, initials(tt.name))),
            h("div", { class: "row-main" },
              h("div", { class: "row-title" }, tt.name),
              h("div", { class: "tile-meta" },
                tt.year ? chip(String(tt.year)) : null,
                chip(tt.kind === "series" ? t("kind_series", "Series") : t("kind_movie", "Movie")),
                progressBadge(tt.id))),
            h("span", { class: "tile-meta" },
              btn(t("play"), "play", { class: "btn btn-primary btn-small", disabled: !file, onclick: function () { location.hash = "#/watch/" + tt.id + (file ? "?file=" + encodeURIComponent(file) : ""); } }),
              btn(t("details", "Details"), "info", { class: "btn btn-ghost btn-small", onclick: function () { location.hash = "#/title/" + tt.id; } }))));
        });
        gridHost.append(rowsEl);
      }
    }
    drawGrid();
  }

  // ------------------------------------------------------------- title detail (v5)

  /** Premium title page: backdrop, metadata, actions, releases, chapters,
   *  episodes (grouped by shared IMDb id) and similar titles. */
  async function renderTitleDetail(titleId, seq) {
    var content = h("div", null, h("p", { class: "muted" }, "Loading…"));
    shell(content, "library");
    var title;
    try {
      title = await rpc("GetTitle", { id: titleId });
      titleCache = [title];
    } catch (err) {
      if (seq !== state.routeSeq) return;
      content.replaceChildren(errorBox(err));
      return;
    }
    if (seq !== state.routeSeq) return;
    if (title.kind === "series" && title.imdbId) { location.replace("#/catalog/" + title.imdbId); return; }

    var releases = title.releases || [];
    var ready = releases.filter(function (x) { return x.file; });
    var hasSub = releases.some(function (x) { return x.hasSubtitle; });
    var file = ready.length ? ready[0].file : null;

    // --- backdrop hero ---
    var fhMeta = h("div", { class: "fh-meta" });
    if (title.year) fhMeta.append(chip(String(title.year)));
    fhMeta.append(chip(title.kind === "series" ? t("kind_series", "Series") : t("kind_movie", "Movie")));
    if (title.runtimeMinutes) fhMeta.append(chip(title.runtimeMinutes + " " + t("min_short", "min")));
    if (title.mpaa) fhMeta.append(chip(title.mpaa));
    if (title.hdrFormat) fhMeta.append(chip(title.hdrFormat.toUpperCase(), "accent"));
    if (title.sourceHealth) fhMeta.append(chip(t("source_health", "source") + ": " + title.sourceHealth, title.sourceHealth === "green" ? "ok" : title.sourceHealth === "red" ? "danger" : "warn"));
    if (hasSub) fhMeta.append(chip(t("subtitles"), "accent", "cc"));
    var hero = h("section", { class: "feature-hero", "aria-label": title.name },
      artBox(title, "art-backdrop art-wide"),
      h("div", { class: "hero-overlay" },
        h("h1", { class: "fh-title" }, title.name),
        fhMeta));

    // --- action bar ---
    var fav = !!state.favorites[title.id];
    var onList = !!state.watchlist[title.id];
    var favBtn = btn(fav ? t("favorited") : t("favorite"), fav ? "heart" : "starOutline", {
      class: "btn btn-ghost",
      onclick: async function () {
        var next = !state.favorites[title.id];
        state.favorites[title.id] = next;
        favBtn.replaceChildren(window.icon(next ? "heart" : "starOutline"), document.createTextNode(next ? t("favorited") : t("favorite")));
        try { await rpc(next ? "AddFavorite" : "RemoveFavorite", { titleId: titleId, profileId: state.activeProfile }); }
        catch (err) { toast(err.message || "favorite failed", "error"); }
      },
    });
    var listBtn = btn(onList ? "✓ " + t("watchlist_add") : t("watchlist_add"), "plus", {
      class: "btn" + (onList ? " on" : ""),
      onclick: async function () {
        var next = !state.watchlist[title.id];
        try {
          var r = await rpc("SetWatchlist", { titleId: titleId, on: next, profileId: state.activeProfile });
          state.watchlist[titleId] = r.on;
          listBtn.textContent = (r.on ? "✓ " : "") + t("watchlist_add");
          listBtn.classList.toggle("on", r.on);
        } catch (err) { toast(err.message || "watchlist failed", "error"); }
      },
    });
    var downloadBtn = btn(t("download"), "download", {
      class: "btn btn-ghost",
      disabled: !ready.length,
      title: ready.length ? "" : t("not_downloaded", "No downloaded release yet"),
      onclick: function () { if (ready.length) C_startDownload(title, ready[0].file, ready[0]); },
    });
    var ratingBox = h("div", { class: "tile-meta", role: "group", "aria-label": t("rate_title") });
    [1, 2, 3, 4, 5].forEach(function (n) {
      ratingBox.append(h("button", {
        class: "icon-btn rate", "aria-label": n + " ★",
        onclick: function () {
          rpc("SetTitleRating", { titleId: titleId, rating: n, profileId: state.activeProfile })
            .then(function () {
              Array.prototype.forEach.call(ratingBox.children, function (c, i) { c.classList.toggle("rated", i < n); });
              toast(t("rated", "Rated") + " " + n + "★", "ok");
            })
            .catch(function (e) { toast(e.message, "error"); });
        },
      }, "★"));
    });
    var actionBar = h("div", { class: "fh-actions", style: "margin-top:1rem" },
      btn(file ? t("play") : t("not_downloaded", "Not downloaded yet"), "play", {
        class: "btn btn-primary btn-large", disabled: !file,
        onclick: function () { location.hash = "#/watch/" + titleId + (file ? "?file=" + encodeURIComponent(file) : ""); },
      }),
      listBtn, favBtn, downloadBtn);

    // --- info panel ---
    var infoCard = h("div", { class: "card", style: "margin-top:1rem" },
      h("h2", { class: "about-h" }, t("about", "About")),
      h("p", { class: "muted small" },
        (title.kind === "series" ? t("kind_series", "Series") : t("kind_movie", "Movie")) +
        (title.year ? " · " + title.year : "") +
        (title.runtimeMinutes ? " · " + title.runtimeMinutes + " " + t("min_short", "min") : "") +
        (title.mpaa ? " · " + title.mpaa : "") +
        (title.imdbId ? " · " + title.imdbId : "")),
      ratingBox);

    // --- episodes: series episode rows share an IMDb id — group from the library ---
    var episodesCard = null;
    if (title.kind === "series" && title.imdbId) {
      episodesCard = h("div", { class: "card", style: "margin-top:1rem" }, h("h2", null, t("episodes", "Episodes")));
      var epList = h("div", { class: "row-list" });
      episodesCard.append(epList);
      try {
        var lib = await rpc("ListTitles", { limit: 500 });
        if (seq !== state.routeSeq) return;
        var eps = (lib.titles || []).filter(function (tt) {
          return tt.imdbId === title.imdbId && (tt.parsedSeason || tt.parsedEpisode);
        }).sort(function (a, b) {
          return (a.parsedSeason - b.parsedSeason) || (a.parsedEpisode - b.parsedEpisode);
        });
        eps.forEach(function (ep) {
          var epFile = playableFile(ep);
          var p = state.progress[ep.id];
          epList.append(h("div", { class: "row-item" },
            h("div", { class: "art art-poster", style: "width:52px;border-radius:8px;flex:none", "aria-hidden": "true" },
              ep.posterUrl ? h("img", { src: ep.posterUrl, alt: "", loading: "lazy" }) : h("span", { class: "art-initial", style: "font-size:1.1rem" }, initials(ep.name))),
            h("div", { class: "row-main" },
              h("div", { class: "row-title" },
                "S" + ep.parsedSeason + "E" + ep.parsedEpisode + " · " + ep.name),
              h("div", { class: "tile-meta" },
                epFile ? chip(t("ready", "Ready"), "ok") : chip(t("not_downloaded", "Not downloaded")),
                p && p.progressFraction > 0.05 ? chip(Math.round(p.progressFraction * 100) + "%", "accent") : null,
                (ep.releases || []).some(function (r) { return r.hasSubtitle; }) ? chip(t("subtitles"), "accent", "cc") : null),
              p && p.progressFraction > 0.02 ? progressBar(ep.id) : null),
            btn(t("play"), "play", {
              class: "btn btn-primary btn-small", disabled: !epFile,
              onclick: function () { location.hash = "#/watch/" + ep.id + (epFile ? "?file=" + encodeURIComponent(epFile) : ""); },
            })));
        });
        if (!eps.length) epList.append(h("p", { class: "muted" }, t("no_episodes", "No episode entries found in your library for this series yet.")));
      } catch (e) {
        epList.append(h("p", { class: "muted" }, t("no_episodes", "No episode entries found in your library for this series yet.")));
      }
    }

    // --- releases ---
    var releasesCard = h("div", { class: "card", style: "margin-top:1rem" }, h("h2", null, "Files"));
    if (!releases.length) releasesCard.append(h("p", { class: "muted" }, t("no_releases", "No releases scanned yet — acquire one from Search.")));
    releases.forEach(function (r) {
      var scoreBar = h("span", { class: "score-bar", "aria-hidden": "true" });
      scoreBar.append(h("span", { style: "width:" + Math.round((r.score || 0) * 100) + "%" }));
      releasesCard.append(h("div", { class: "row-item" },
        h("div", { class: "row-main" },
          h("div", { class: "row-title", title: r.releaseName }, quality(r.releaseName) + " · " + fmtBytes(r.sizeBytes) + (r.hasSubtitle ? " · CC" : ""))),
        r.file && r.file !== file ? btn(t("play_this_cut"), "play", {
          class: "btn btn-ghost btn-small",
          onclick: function () { location.hash = "#/watch/" + titleId + "?file=" + encodeURIComponent(r.file); },
        }) : null,
        r.file && !r.hasSubtitle ? btn("Make subtitles", "cc", {
          class: "btn btn-ghost btn-small",
          onclick: async function () {
            try {
              await rpc("StartJob", { kind: "subtitle", titleId: titleId, releaseName: r.releaseName });
              location.hash = "#/jobs";
            } catch (err) {
              toast(err.message || "could not start the job", "error");
            }
          },
        }) : null));
    });

    releasesCard.append(btn("Save to playlist", "plus", { class: "btn btn-ghost btn-small", onclick: function () { saveMenu(titleId, title.name); } }));

    // --- chapters ---
    var chaptersCard = null;
    if ((title.chapters || []).length) {
      chaptersCard = h("div", { class: "card", style: "margin-top:1rem" }, h("h2", null, t("chapters")));
      var chRow = h("div", { class: "tile-meta" });
      (title.chapters || []).forEach(function (ch) {
        chRow.append(chip(ch.title || fmtTime((ch.start_ms || 0) / 1000)));
      });
      chaptersCard.append(chRow);
    }

    // --- similar titles ---
    var similarBox = h("div", { class: "row-list" });
    var similarCard = h("div", { class: "card", style: "margin-top:1rem" },
      h("h2", null, t("more_like_this")),
      similarBox,
      btn(t("recommend_more"), "bolt", {
        class: "btn btn-ghost btn-small",
        onclick: function () {
          rpc("RecommendMore", { titleId: titleId, profileId: state.activeProfile })
            .then(function (r) {
              similarBox.replaceChildren();
              (r.similar || []).forEach(function (sm) {
                similarBox.append(h("div", { class: "row-item" },
                  h("div", { class: "row-main" },
                    h("div", { class: "row-title" }, sm.name + (sm.year ? " (" + sm.year + ")" : "")),
                    h("div", { class: "row-sub muted" }, sm.reason || "")),
                  btn(t("play"), "play", { class: "btn btn-ghost btn-small", onclick: function () { location.hash = "#/watch/" + sm.titleId; } })));
              });
              if (!(r.similar || []).length) similarBox.append(h("p", { class: "muted" }, t("not_enough_meta", "Not enough metadata yet — rate a few titles first.")));
            })
            .catch(function (e) { toast(e.message, "error"); });
        },
      }));

    content.replaceChildren(
      h("div", { class: "player-head" },
        h("a", { href: "#/library", class: "btn btn-ghost btn-small back-chip" }, "← " + t("nav_library")),
        title.followed ? chip(t("following", "Following"), "accent") : null),
      hero,
      actionBar,
      infoCard,
      episodesCard || h("span"),
      releasesCard,
      chaptersCard || h("span"),
      similarCard,
    );

    function C_startDownload(titleObj, f, release) {
      if (window.NivaCore && window.NivaCore.startPwaDownload) window.NivaCore.startPwaDownload(titleObj, f, release);
    }
  }

  function findTitle(titles, id) {
    for (var i = 0; i < titles.length; i++) if (titles[i].id === id) return titles[i];
    return null;
  }

  function errorBox(err) {
    var box = h("div", { class: "empty" }, String(err && err.message ? err.message : err));
    if (err && err.errorId) {
      box.append(h("br"));
      var copyBtn = btn(t("copy"), "close", {
        class: "btn btn-ghost btn-small",
        onclick: function () {
          navigator.clipboard && navigator.clipboard.writeText(err.errorId);
          toast(t("error_id") + " " + err.errorId + " " + t("copy").toLowerCase() + " ✓", "ok");
        },
      });
      box.append(h("span", { class: "muted small" }, t("error_id") + ": " + err.errorId + " "), copyBtn);
    }
    return box;
  }

  /** Right-click context menu (UPDATE 1a). */
  function contextMenu(ev, title, file) {
    ev.preventDefault();
    var existing = document.querySelector(".ctx-menu");
    if (existing) existing.remove();
    var items = [
      [state.watchlist[title.id] ? t("watchlist_remove") : t("watchlist_add"), function () {
        return rpc("SetWatchlist", { titleId: title.id, on: !state.watchlist[title.id], profileId: state.activeProfile }).then(function (r) {
          state.watchlist[title.id] = r.on;
          toast((r.on ? t("watchlist_add") : t("watchlist_remove")) + " ✓", "ok");
        });
      }],
      [t("mark_watched"), function () {
        return rpc("MarkWatched", { titleId: title.id, watched: true, profileId: state.activeProfile }).then(function () {
          state.progress[title.id] = Object.assign({}, state.progress[title.id], { progressFraction: 1, manual: true });
          toast(t("mark_watched") + " ✓", "ok");
          route();
        });
      }],
    ];
    if (file) items.push([t("play_next"), function () { location.hash = "#/watch/" + title.id + "?file=" + encodeURIComponent(file); return Promise.resolve(); }]);
    var menu = h("div", { class: "ctx-menu card", role: "menu" });
    items.forEach(function (item) {
      menu.append(h("button", {
        class: "ctx-item",
        role: "menuitem",
        onclick: function () {
          menu.remove();
          item[1]().catch(function (e) { toast(e.message || "failed", "error"); });
        },
      }, item[0]));
    });
    menu.style.left = Math.min(ev.clientX, window.innerWidth - 200) + "px";
    menu.style.top = Math.min(ev.clientY, window.innerHeight - 140) + "px";
    document.body.append(menu);
    setTimeout(function () {
      document.addEventListener("click", function close() {
        menu.remove();
        document.removeEventListener("click", close);
      }, { once: true });
    }, 0);
  }

  function titleTile(tt, rowCard) {
    return withSave(titleTileRaw(tt, rowCard), tt);
  }
  function titleTileRaw(tt, rowCard) {
    var fav = !!state.favorites[tt.id];
    var onList = !!state.watchlist[tt.id];
    var file = playableFile(tt);
    var hasSub = (tt.releases || []).some(function (r) { return r.hasSubtitle; });

    var meta = h("div", { class: "tile-meta" });
    if (tt.year) meta.append(chip(String(tt.year)));
    meta.append(chip(tt.kind === "series" ? "series" : "movie"));
    if (tt.hdrFormat) meta.append(chip(tt.hdrFormat.toUpperCase(), "accent"));
    if (hasSub) meta.append(chip("subtitles", "accent", "cc"));
    if (rowCard && rowCard.season) meta.append(chip("S" + rowCard.season + (rowCard.episode ? "E" + rowCard.episode : ""), "accent"));
    var badge = progressBadge(tt.id);
    if (badge) meta.append(badge);

    var actions = h("div", { class: "tile-actions" });
    var play = btn(t("play"), "play", {
      class: "btn btn-primary btn-small",
      disabled: !file,
      onclick: function () { location.hash = "#/watch/" + tt.id + (file ? "?file=" + encodeURIComponent(file) : ""); },
    });
    if (!file) play.title = "Not downloaded yet";
    var favBtn = btn(fav ? t("favorited") : t("favorite"), fav ? "heart" : "starOutline", {
      class: "btn btn-ghost btn-small", "aria-label": fav ? t("favorited") : t("favorite"),
      onclick: async function () {
        var next = !state.favorites[tt.id];
        state.favorites[tt.id] = next;
        favBtn.replaceChildren(window.icon(next ? "heart" : "starOutline"));
        try {
          await rpc(next ? "AddFavorite" : "RemoveFavorite", { titleId: tt.id, profileId: state.activeProfile });
        } catch (err) {
          toast(err.message || "favorite failed", "error");
        }
      },
    });
    var listBtn = btn(onList ? "✓" : "+", "plus", {
      class: "btn btn-ghost btn-small", "aria-label": onList ? t("watchlist_remove") : t("watchlist_add"), title: onList ? t("watchlist_remove") : t("watchlist_add"),
      onclick: async function () {
        var next = !state.watchlist[tt.id];
        try {
          var r = await rpc("SetWatchlist", { titleId: tt.id, on: next, profileId: state.activeProfile });
          state.watchlist[tt.id] = r.on;
          listBtn.textContent = r.on ? "✓" : "+";
          listBtn.setAttribute("aria-label", r.on ? t("watchlist_remove") : t("watchlist_add"));
        } catch (err) { toast(err.message || "watchlist failed", "error"); }
      },
    });
    var moreBtn = btn("⋯", "more", {
      class: "btn btn-ghost btn-small", "aria-label": t("more_actions", "More actions"),
      onclick: function (ev) { contextMenu({ preventDefault: function () {}, clientX: ev.clientX, clientY: ev.clientY }, tt, file); },
    });
    actions.append(play, favBtn, listBtn, moreBtn);

    var tile = h(
      "article",
      { class: "tile", oncontextmenu: function (ev) { contextMenu(ev, tt, file); } },
      (function () {
        var art = artBox(tt, "art-poster");
        art.classList.add("tile-poster");
        // v54: one poster badge only — the time-left chip. The "In progress" /
        // "Watched" chips live in the metadata row below (no overlap on the art).
        var pr = state.progress[tt.id];
        if (pr && pr.progressFraction > 0.05 && pr.progressFraction < 0.9) {
          var rem = (pr.durationSeconds || 0) - (pr.positionSeconds || 0);
          if (rem > 0) art.append(h("span", { class: "resume-chip" }, fmtTime(rem) + " " + t("left", "left")));
        }
        return art;
      })(),
      h(
        "div",
        { class: "tile-body" },
        h("div", { class: "tile-title" }, tt.name),
        meta,
        progressBar(tt.id),
        h("div", { class: "tile-actions" },
          btn(t("details", "Details"), "info", { class: "btn btn-ghost btn-small", onclick: function () { location.hash = "#/title/" + tt.id; } }),
          play),
      ),
    );
    return tile;
  }

  // ------------------------------------------------------------------ search (UPDATE 1d + 10)

  function loadRecentSearches() {
    try {
      var a = JSON.parse(localStorage.getItem("niva.recent") || "[]");
      return Array.isArray(a) ? a.filter(function (x) { return typeof x === "string" && x; }).slice(0, 8) : [];
    } catch (e) { return []; }
  }
  function rememberSearch(q) {
    q = String(q || "").trim();
    if (!q) return;
    try {
      var a = loadRecentSearches().filter(function (x) { return x.toLowerCase() !== q.toLowerCase(); });
      a.unshift(q);
      localStorage.setItem("niva.recent", JSON.stringify(a.slice(0, 8)));
    } catch (e) { /* private mode */ }
  }

  function renderSearch(query) {
    var q0 = (query && query.get("q")) || "";
    var input = h("input", {
      type: "search",
      value: q0,
      placeholder: t("catalog_placeholder"),
      "aria-label": t("nav_search"),
    });
    var tabs = h("div", { class: "tabs", role: "tablist", "aria-label": t("nav_search") });
    var results = h("div", { class: "row-list", style: "margin-top:1.25rem" });
    var mode = "catalog"; // catalog | releases | inside
    var searchSeq = 0;

    function run() {
      var q = input.value.trim();
      if (!q) return;
      rememberSearch(q);
      if (mode === "catalog") searchCatalog(q);
      else if (mode === "releases") searchReleases(q);
      else searchInside(q);
    }

    function setMode(next) {
      mode = next;
      Array.prototype.forEach.call(tabs.children, function (el) { el.setAttribute("aria-selected", String(el.dataset.m === next)); });
      input.placeholder = next === "inside" ? t("search_inside") : next === "releases" ? t("search_releases_placeholder") : t("catalog_placeholder");
      run();
    }

    [["catalog", t("tab_catalog", "Catalog")], ["releases", t("tab_releases", "Releases")], ["inside", t("search_inside")]].forEach(function (pair) {
      tabs.append(h("button", {
        class: "tab",
        role: "tab",
        "data-m": pair[0],
        "aria-selected": String(mode === pair[0]),
        onclick: function () { setMode(pair[0]); },
      }, pair[1]));
    });

    // --- Catalog (default) — search what a title IS, Netflix-style: type
    // "breaking bad", see the show, hit "Find torrents", get the best
    // release, and the GitHub Actions pipeline does the rest.
    async function searchCatalog(q) {
      var my = ++searchSeq;
      results.replaceChildren(h("p", { class: "muted" }, t("searching_catalog", "Searching IMDb…")));
      try {
        var data = await rpc("SuggestTitles", { query: q });
        if (my !== searchSeq) return;
        results.replaceChildren();
        var local = data.local || [];
        var suggestions = data.suggestions || [];

        if (local.length) {
          results.append(h("div", { class: "shelf-head" }, h("h2", null, t("in_your_library", "In your library"))));
          local.forEach(function (l) {
            results.append(h("div", { class: "row-item" },
              h("div", { class: "row-main" },
                h("div", { class: "row-title" }, l.name + (l.year ? " (" + l.year + ")" : "")),
                h("div", { class: "row-sub" }, ((l.reasons || []).join(" · ") || t("nav_library")) + " · score " + l.score)),
              btn(t("play"), "play", {
                class: "btn btn-primary",
                onclick: function () { location.hash = "#/watch/" + l.titleId; },
              })));
          });
        }

        if (suggestions.length) {
          results.append(h("div", { class: "shelf-head" }, h("h2", null, t("from_imdb", "From IMDb"))));
          suggestions.forEach(function (s) { results.append(suggestionRow(s)); });
        }

        if (!local.length && !suggestions.length) {
          results.append(h("div", { class: "empty" }, t("no_catalog_matches", "Nothing matched — try another spelling or the Releases tab.")));
        }
      } catch (err) {
        results.replaceChildren(errorBox(err));
      }
    }

    function suggestionRow(s) {
      var kindChip = chip(s.kind === "series" ? t("kind_series", "Series") : s.kind === "movie" ? t("kind_movie", "Movie") : s.kind, "accent");
      var meta = h("div", { class: "tile-meta" }, kindChip);
      if (s.year) meta.append(chip(String(s.year)));
      if (s.rank) meta.append(chip("IMDb #" + s.rank));
      meta.append(chip(s.imdbId));
      var sub = h("div", { class: "row-sub" }, meta);
      if (s.stars) sub.append(h("div", { class: "row-sub muted" }, s.stars));
      else if ((s.aliases || []).length) sub.append(h("div", { class: "row-sub muted" }, "also: " + s.aliases.slice(0, 3).join(" · ")));
      var art = h("div", { class: "art art-poster", style: "width:52px;border-radius:8px;flex:none", "aria-hidden": "true", dataset: { initials: initials(s.title) } });
      if (s.image) art.append(resilientImg(s.image, art));
      else art.append(h("span", { class: "art-initial", style: "font-size:1.1rem" }, initials(s.title)));
      return h("div", { class: "row-item" },
        art,
        h("div", { class: "row-main",
          style: "cursor:pointer",
          onclick: function () { location.hash = "#/catalog/" + s.imdbId; },
        },
          h("div", { class: "row-title" }, s.title),
          sub),
        btn(t("find_torrents", "Find torrents"), "search", {
          class: "btn btn-primary",
          onclick: function () { torrentPicker({ title: s.title, year: s.year || 0, imdbId: s.imdbId, query: s.kind === "series" ? s.title : s.title + (s.year ? " " + s.year : "") }); },
        }));
    }

    async function searchReleases(q) {
      var my = ++searchSeq;
      results.replaceChildren(h("p", { class: "muted" }, "Searching indexers…"));
      try {
        var data = await rpc("SearchTitles", { query: q });
        if (my !== searchSeq) return;
        var releases = data.releases || [];
        results.replaceChildren();
        if (!releases.length) {
          results.append(h("div", { class: "empty" }, 'No releases within the 8 GiB limit matched "' + q + '".'));
          return;
        }
        releases.forEach(function (r) { results.append(releaseRow(r)); });
      } catch (err) {
        results.replaceChildren(errorBox(err));
      }
    }

    async function searchInside(q) {
      // Transcript search (UPDATE 10): the client appends "*" for prefix match.
      var my = ++searchSeq;
      results.replaceChildren(h("p", { class: "muted" }, "Searching transcripts…"));
      try {
        var data = await restJson("/api/transcript-search?q=" + encodeURIComponent(q.replace(/(\S+)$/, "$1*")) + "&profile_id=" + encodeURIComponent(state.activeProfile));
        if (my !== searchSeq) return;
        results.replaceChildren();
        if (!(data.hits || []).length) results.append(h("div", { class: "empty" }, "No transcript matches."));
        (data.hits || []).forEach(function (hit) {
          var mark = h("span");
          // Escape transcript text; only the <mark> tags from FTS5 snippet() stay live.
          mark.innerHTML = String(hit.snippet).replace(/&/g, "&amp;").replace(/</g, "&lt;")
            .replace(/&lt;(\/?)mark>/g, "<$1mark>");
          results.append(h("a", { class: "row-item", href: "#/watch/" + hit.titleId + "?t=" + Math.floor(hit.startMs / 1000) },
            h("div", { class: "row-main" },
              h("div", { class: "row-title" }, hit.name + (hit.season ? " S" + hit.season + "E" + (hit.episode || "?") : "")),
              h("div", { class: "row-sub" }, mark),
              h("div", { class: "row-sub muted" }, "@" + fmtTime(hit.startMs / 1000)))));
        });
      } catch (err) {
        results.replaceChildren(errorBox(err));
      }
    }

    var inputTimer = null;
    var recentHost = h("div", { class: "recent-searches", "aria-live": "polite" });
    function drawIdle() {
      if (input.value.trim()) return;
      results.replaceChildren(h("div", { class: "empty search-idle" },
        h("div", { class: "empty-icon", "aria-hidden": "true" }, window.icon ? window.icon("search") : null),
        h("h3", null, "Find something to watch"),
        h("p", { class: "muted small" }, "Search the IMDb catalog for any movie or series. Use Releases to find files, or Inside to search subtitle transcripts."),
        h("div", { class: "empty-actions" },
          h("a", { class: "btn btn-ghost btn-small", href: "#/discover" }, t("nav_discover")),
          h("a", { class: "btn btn-ghost btn-small", href: "#/library" }, t("nav_library")))));
    }
    function drawRecent() {
      recentHost.replaceChildren();
      var list = loadRecentSearches();
      if (!list.length || input.value.trim()) return;
      recentHost.append(h("span", { class: "muted small" }, "Recent searches"));
      list.forEach(function (term) {
        recentHost.append(h("button", { class: "pill", type: "button", onclick: function () { input.value = term; run(); input.focus(); } }, term));
      });
      recentHost.append(h("button", { class: "pill pill-clear", type: "button", onclick: function () {
        try { localStorage.removeItem("niva.recent"); } catch (e) { /* private mode */ }
        drawRecent();
      } }, t("clear", "Clear")));
    }
    input.addEventListener("input", function () {
      clearTimeout(inputTimer);
      if (!input.value.trim()) { searchSeq++; results.replaceChildren(); drawRecent(); drawIdle(); return; }
      if (mode !== "catalog") return;
      // Debounce: never send one request per keystroke.
      inputTimer = setTimeout(function () { if (document.body.contains(input)) run(); }, 400);
    });
    input.addEventListener("focus", drawRecent);

    var form = h("form", {
      class: "search-hero-form",
      onsubmit: function (ev) { ev.preventDefault(); clearTimeout(inputTimer); run(); },
    }, input, btn(t("nav_search"), "search", { class: "btn btn-primary", type: "submit" }));

    shell(h("div", null,
      h("div", { class: "search-hero" },
        h("h1", null, t("nav_search")),
        form,
        h("p", { class: "muted small", style: "margin:.6rem 0 0" }, "Type a title to search the IMDb catalog, find releases, or search inside your subtitle transcripts."),
        recentHost,
        h("div", { class: "filters" }, tabs)),
      results), "search");
    if (q0) run(); else { drawRecent(); drawIdle(); }
  }

  function fmtTime(sec) {
    sec = Math.max(0, Math.floor(sec));
    // v47: h:mm:ss — transcript hits and resume chips on long movies showed "90:23".
    var hh = Math.floor(sec / 3600), mm = Math.floor((sec % 3600) / 60), s = sec % 60;
    return (hh ? hh + ":" + String(mm).padStart(2, "0") : String(mm)) + ":" + (s < 10 ? "0" : "") + s;
  }

  function releaseRow(r) {
    var panel = null;
    var acquire = btn("Acquire", "download", {
      onclick: function () {
        if (panel) {
          panel.remove();
          panel = null;
          return;
        }
        panel = acquirePanel(r, function () {
          panel.remove();
          panel = null;
        });
        row.append(panel);
        var nameInput = panel.querySelector("input[data-role=name]");
        if (nameInput) nameInput.focus();
      },
    });

    var sub = h("div", { class: "tile-meta" },
      chip(r.source || "?"),
      chip(fmtBytes(r.sizeBytes)),
      chip(r.seeders + " " + t("seeders", "seeders"), r.seeders >= 50 ? "ok" : ""));

    var reasons = h("div", { class: "tile-meta" });
    (r.reasons || []).forEach(function (x) { reasons.append(chip(x, "accent")); });

    var scoreBar = h("span", { class: "score-bar", "aria-hidden": "true" });
    scoreBar.append(h("span", { style: "width:" + Math.round((r.score || 0) * 100) + "%" }));
    var scoreWrap = h("span", { class: "row-sub" }, "score ", String(r.score), " ");
    scoreWrap.append(scoreBar);

    var main = h("div", { class: "row-main" }, h("div", { class: "row-title" }, r.releaseName), sub, reasons, scoreWrap);
    var row = h("div", { class: "row-item" }, main, acquire);
    return row;
  }

  function acquirePanel(r, onClose) {
    var cleaned = String(r.releaseName || "")
      .replace(/[.\-_]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    var yearMatch = /\b(19|20)\d{2}\b/.exec(cleaned);
    var year = yearMatch ? Number(yearMatch[0]) : 0;
    var nameOnly = cleaned.replace(/\b(19|20)\d{2}\b.*$/, "").trim() || cleaned;

    var nameInput = h("input", { type: "text", value: nameOnly, "data-role": "name", "aria-label": "Title name" });
    var yearInput = h("input", { type: "number", value: year || "", min: "1900", max: "2100", "aria-label": "Year" });
    var subCheck = h("input", { type: "checkbox" });
    var status = h("span", { class: "muted small", role: "status" });

    var start = btn("Start job", "bolt", {
      class: "btn btn-primary",
      onclick: async function () {
        start.disabled = true;
        status.textContent = "Dispatching…";
        try {
          await rpc("StartJob", {
            kind: "acquire",
            magnet: r.magnet,
            releaseName: r.releaseName,
            titleName: nameInput.value.trim() || cleaned,
            year: Number(yearInput.value) || 0,
            makeSubtitle: subCheck.checked,
          });
          toast("Job queued — watch it on the Jobs page", "ok");
          location.hash = "#/jobs";
        } catch (err) {
          start.disabled = false;
          status.textContent = "";
          toast(err.message || "failed to start job", "error");
        }
      },
    });

    return h(
      "div",
      { class: "acquire-panel" },
      h("div", { class: "field" }, h("label", null, "Title name"), nameInput),
      h("div", { class: "field" }, h("label", null, "Year"), yearInput),
      h("label", { class: "checkline" }, subCheck, "Also generate subtitles (transcribe + translate)"),
      h("div", { style: "display:flex;gap:.6rem;align-items:center" }, start, status),
    );
  }

  // ------------------------------------------------------------------ discover (UPDATE 5e)

  var MOODS = [];
  // v52: Discover filters survive a trip to a title and back (per tab session).
  var DISCOVER_CTX_KEY = "niva.discover";
  function loadDiscoverCtx() {
    var d = { mood: "", type: "all", query: "" };
    try {
      var v = JSON.parse(sessionStorage.getItem(DISCOVER_CTX_KEY) || "{}") || {};
      if (typeof v.mood === "string") d.mood = v.mood;
      if (["all", "movie", "series", "anime"].indexOf(v.type) >= 0) d.type = v.type;
      if (typeof v.query === "string") d.query = v.query;
    } catch (e) { /* private mode */ }
    return d;
  }
  async function renderDiscover(seq) {
    var content = h("div", null, h("h1", null, t("nav_discover")), h("p", { class: "muted" }, "Loading moods…"));
    shell(content, "discover");
    try {
      if (!MOODS.length) {
        var flags = await restJson("/api/flags").catch(function () { return {}; });
        MOODS = flags.moods || [
          { id: "light", name: "Something Light" }, { id: "scare", name: "Scare Me" },
          { id: "family", name: "Family Movie Night" }, { id: "quick", name: "Quick Watches" },
          { id: "epic", name: "Epic Night" }, { id: "mind", name: "Mind Benders" }, { id: "comfort", name: "Comfort Rewatch" },
        ];
      }
    } catch (e) { /* defaults */ }

    var ctx = loadDiscoverCtx();
    var mood = ctx.mood;
    var type = ctx.type;
    var query = ctx.query;
    var discoverSeq = 0;
    function saveCtx() {
      try { sessionStorage.setItem(DISCOVER_CTX_KEY, JSON.stringify({ mood: mood, type: type, query: query })); } catch (e) { /* private mode */ }
    }
    var lastItems = [];

    function kindLabel(kind) {
      return kind === "anime" ? t("anime_chip", "Anime") : kind === "series" ? t("kind_series", "Series") : t("kind_movie", "Movie");
    }

    var chipsEl = h("div", { class: "pill-row", role: "group", "aria-label": "Mood" });
    var typeTabs = h("div", { class: "pill-row", role: "tablist", "aria-label": "Media type" });
    var runtime = h("select", { "aria-label": t("minutes") });
    [["0", t("any_length")], ["45", "45 " + t("minutes")], ["90", "90 " + t("minutes")], ["120", "120 " + t("minutes")]].forEach(function (pair) {
      runtime.append(h("option", { value: pair[0] }, pair[1]));
    });
    var resultStatus = h("p", { class: "muted small", role: "status", "aria-live": "polite" });
    var out = h("div", { class: "grid grid-posters discover-grid" });
    var searchInput = h("input", { type: "search", placeholder: "Filter results by name…", "aria-label": "Filter results by name", value: query });
    var heroHost = h("div");
    var comingHost = h("div");

    function draw() {
      out.replaceChildren();
      var q = query.trim().toLowerCase();
      var list = lastItems.filter(function (item) {
        if (type === "movie" && item.kind !== "movie") return false;
        if (type === "series" && item.kind !== "series") return false;
        if (type === "anime" && item.kind !== "anime") return false;
        if (q && String(item.name || "").toLowerCase().indexOf(q) < 0) return false;
        return true;
      });
      var moodName = mood ? ((MOODS.filter(function (m) { return m.id === mood; })[0] || {}).name || "") : "";
      resultStatus.textContent = list.length
        ? list.length + " title" + (list.length === 1 ? "" : "s") + (moodName ? " for \u201c" + moodName + "\u201d" : " in Discover")
        : "";
      if (!list.length) {
        var hasFilter = !!(lastItems.length && (query.trim() || type !== "all" || mood));
        out.className = "discover-empty-host";
        out.append(h("div", { class: "empty" },
          h("div", { class: "empty-icon", "aria-hidden": "true" }, window.icon ? window.icon("search") : null),
          h("h3", null, hasFilter ? "Nothing matches these filters." : "Nothing here for this mood yet."),
          h("p", { class: "muted small" }, hasFilter
            ? "Clear the search text or pick another media type to see more titles."
            : "Discover reads your library. Find a title in Search, acquire it, then come back."),
          h("div", { class: "empty-actions" }, hasFilter
            ? btn("Clear filters", "close", { class: "btn btn-primary btn-small", onclick: function () {
                query = ""; type = "all"; mood = ""; searchInput.value = "";
                Array.prototype.forEach.call(typeTabs.children, function (c, i) { var on = i === 0; c.classList.toggle("on", on); c.setAttribute("aria-selected", String(on)); });
                Array.prototype.forEach.call(chipsEl.children, function (c) { c.classList.remove("on"); c.setAttribute("aria-pressed", "false"); });
                saveCtx(); load();
              } })
            : null,
            h("a", { class: "btn btn-ghost btn-small", href: "#/search" }, t("empty_search_cta", "Find a title in Search")))));
        return;
      }
      out.className = "grid grid-posters discover-grid";
      list.forEach(function (item) {
        var localTitle = null;
        for (var ti = 0; ti < titleCache.length; ti++) if (titleCache[ti].id === item.titleId) { localTitle = titleCache[ti]; break; }
        function goPlay() { location.hash = "#/watch/" + item.titleId; }
        var art = artBox({ name: item.name, posterUrl: (localTitle && localTitle.posterUrl) || "" }, "art-poster");
        art.classList.add("tile-poster");
        art.removeAttribute("aria-hidden");
        Array.prototype.forEach.call(art.children, function (kid) { kid.setAttribute("aria-hidden", "true"); });
        art.style.cursor = "pointer";
        art.append(h("a", { class: "poster-open", href: localTitle ? "#/title/" + item.titleId : "#/watch/" + item.titleId, "aria-label": (localTitle ? "Open " : t("play") + " ") + item.name }));
        var meta = h("div", { class: "tile-meta" }, chip(kindLabel(item.kind), item.kind === "anime" ? "accent" : ""));
        if (item.year) meta.append(chip(String(item.year)));
        var card = h("article", { class: "tile discover-card" },
          art,
          h("div", { class: "tile-body" },
            h("div", { class: "tile-title" }, item.name),
            meta),
          h("div", { class: "tile-actions" },
            btn(t("play"), "play", { class: "btn btn-primary btn-small", onclick: goPlay }),
            localTitle ? btn(t("details", "Details"), "info", { class: "btn btn-ghost btn-small", onclick: function () { location.hash = "#/title/" + item.titleId; } }) : null));
        out.append(card);
      });
    }

    function load() {
      var my = ++discoverSeq;
      resultStatus.textContent = "Loading…";
      out.replaceChildren(h("p", { class: "muted" }, "…"));
      restJson("/api/discover?mood=" + encodeURIComponent(mood) + "&max_minutes=" + runtime.value + "&profile_id=" + encodeURIComponent(state.activeProfile))
        .then(function (data) {
          if (my !== discoverSeq || seq !== state.routeSeq) return;
          lastItems = data.items || [];
          draw();
        })
        .catch(function (err) {
          if (my !== discoverSeq) return;
          lastItems = [];
          resultStatus.textContent = "";
          out.replaceChildren(errorBox(err));
        });
    }

    MOODS.forEach(function (m) {
      var on0 = mood === m.id;
      var b = h("button", { class: "pill" + (on0 ? " on" : ""), type: "button", "aria-pressed": String(on0) }, m.name);
      b.addEventListener("click", function () {
        mood = mood === m.id ? "" : m.id;
        Array.prototype.forEach.call(chipsEl.children, function (c) {
          var on = c === b && mood === m.id;
          c.classList.toggle("on", on);
          c.setAttribute("aria-pressed", String(on));
        });
        saveCtx();
        load();
      });
      chipsEl.append(b);
    });
    runtime.addEventListener("change", load);
    searchInput.addEventListener("input", function () { query = searchInput.value; saveCtx(); draw(); });
    [["all", t("filter_all", "All")], ["movie", t("kind_movie", "Movies")], ["series", t("kind_series", "Series")], ["anime", "Anime"]].forEach(function (pair) {
      var b = h("button", { class: "pill" + (type === pair[0] ? " on" : ""), type: "button", role: "tab", "aria-selected": String(type === pair[0]) }, pair[1]);
      b.addEventListener("click", function () {
        type = pair[0];
        Array.prototype.forEach.call(typeTabs.children, function (c) {
          var on = c === b;
          c.classList.toggle("on", on);
          c.setAttribute("aria-selected", String(on));
        });
        saveCtx();
        draw();
      });
      typeTabs.append(b);
    });

    async function loadComing() {
      var data;
      try { data = await restJson("/api/coming?days=7"); }
      catch (e) { return; }
      if (seq !== state.routeSeq) return;
      var now = Date.now();
      var items = ((data && data.items) || []).filter(function (it) { return (it.airStamp || 0) > now; });
      if (!items.length) return;
      var featured = items.filter(function (it) { return it.posterUrl; })[0] || items[0];
      var meta = h("div", { class: "fh-meta" });
      meta.append(chip(kindLabel(featured.kind), "accent"));
      if (featured.network) meta.append(chip(String(featured.network) + (featured.country ? " · " + featured.country : "")));
      if (featured.season) meta.append(chip("S" + featured.season + "E" + featured.episode));
      else if (featured.episode) meta.append(chip("EP " + featured.episode));
      var countRow = h("div", { class: "fh-meta" },
        h("span", { class: "row-sub countdown", style: "font-variant-numeric:tabular-nums;font-weight:600;color:var(--accent)", dataset: { countdownTo: String(featured.airStamp || 0) } }, fmtCountdown((featured.airStamp || 0) - now)));
      if (featured.airDate) countRow.append(h("span", { class: "muted small" }, new Date(featured.airStamp).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })));
      heroHost.replaceChildren(h("section", { class: "feature-hero discover-hero", "aria-label": "Upcoming: " + featured.title },
        artBox({ name: featured.title, posterUrl: featured.posterUrl || "" }, "art-backdrop art-wide"),
        h("div", { class: "hero-overlay" },
          meta,
          h("h2", { class: "fh-title" }, featured.title),
          countRow,
          h("div", { class: "fh-actions" },
            btn(t("find_releases", "Find releases"), "search", { class: "btn btn-primary btn-large", onclick: function () { location.hash = "#/search?q=" + encodeURIComponent(featured.title); } }),
            btn(t("nav_calendar", "Calendar"), "calendar", { class: "btn btn-ghost", onclick: function () { location.hash = "#/calendar"; } })))));
      var animeRow = h("div", { class: "row-scroll", role: "list", tabindex: "0" });
      items.filter(function (it) { return it.kind === "anime"; }).slice(0, 16).forEach(function (it) { animeRow.append(h("div", { role: "listitem" }, comingTile(it))); });
      var seriesRow = h("div", { class: "row-scroll", role: "list", tabindex: "0" });
      items.filter(function (it) { return it.kind !== "anime"; }).slice(0, 16).forEach(function (it) { seriesRow.append(h("div", { role: "listitem" }, comingTile(it))); });
      var frag = document.createDocumentFragment();
      if (animeRow.children.length) {
        // Anime is a regular shelf here, not a separate section.
        frag.append(h("section", { class: "shelf", id: "discover-anime", "aria-label": t("anime_coming", "Anime coming") },
          h("div", { class: "shelf-head" }, h("h2", null, t("anime_coming", "Anime coming")), h("span", { class: "muted small" }, t("anime_coming_sub", "Simulcast countdowns, straight from AniList"))), animeRow));
      }
      if (seriesRow.children.length) {
        frag.append(h("section", { class: "shelf", "aria-label": t("coming_worldwide", "Coming worldwide") },
          h("div", { class: "shelf-head" }, h("h2", null, t("coming_worldwide", "Coming worldwide")), h("a", { class: "see-all", href: "#/calendar" }, t("see_all", "See all"))), seriesRow));
      }
      comingHost.replaceChildren(frag);
      startComingTicker(seq);
    }

    var decideBtn = btn(t("decide"), "bolt", {
      class: "btn btn-primary",
      onclick: async function () {
        decideBtn.disabled = true;
        try {
          var pick = await restJson("/api/decide", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ profileId: state.activeProfile }),
          });
          if (pick.titleId) {
            toast(pick.reason || t("decide"), "ok");
            location.hash = "#/watch/" + pick.titleId;
          } else {
            toast(pick.reason || "Not enough titles yet", "error");
          }
        } catch (err) { toast(err.message, "error"); }
        decideBtn.disabled = false;
      },
    });

    var animeJump = h("button", { class: "quick-link", type: "button", onclick: function () {
      var el = document.getElementById("discover-anime") || heroHost;
      if (el && el.scrollIntoView) el.scrollIntoView({ behavior: "smooth", block: "start" });
    } }, window.icon ? window.icon("tv") : null, h("span", null, "Anime coming"));
    var quick = h("aside", { class: "quick-filters card", "aria-label": "Quick filters" },
      h("h3", null, "Quick filters"),
      animeJump,
      h("a", { class: "quick-link", href: "#/library" }, window.icon ? window.icon("film") : null, h("span", null, "My library")),
      h("a", { class: "quick-link", href: "#/calendar" }, window.icon ? window.icon("calendar") : null, h("span", null, "Upcoming calendar")),
      h("a", { class: "quick-link", href: "#/downloads" }, window.icon ? window.icon("download") : null, h("span", null, "Local downloads")));

    content.replaceChildren(
      h("div", { class: "page-head" },
        h("div", null,
          h("h1", null, t("nav_discover")),
          h("p", { class: "muted" }, t("discover_mood"))),
        h("div", { class: "discover-actions" }, decideBtn)),
      heroHost,
      h("div", { class: "discover-controls" },
        typeTabs,
        h("label", { class: "field-inline" }, h("span", { class: "muted small" }, t("minutes")), runtime),
        h("div", { class: "field-inline", style: "flex:1;min-width:200px" }, searchInput)),
      chipsEl,
      h("div", { class: "discover-layout" }, h("div", null, resultStatus, out), quick),
      comingHost,
    );
    load();
    loadComing();
  }

  // ------------------------------------------------------------------ calendar (UPDATE 3i)

  async function renderCalendar(seq) {
    var content = h("div", null, h("h1", null, t("nav_calendar")), h("p", { class: "muted" }, "Loading…"));
    shell(content, "calendar");
    var now = new Date();
    var month = now.getUTCMonth() + 1;
    var year = now.getUTCFullYear();
    var grid = h("div", { class: "cal-grid", role: "grid" });

    async function load() {
      grid.replaceChildren();
      try {
        var data = await restJson("/api/calendar?month=" + year + "-" + String(month).padStart(2, "0") + "&profile_id=" + encodeURIComponent(state.activeProfile));
        if (seq !== state.routeSeq) return;
        var byDay = {};
        (data.items || []).forEach(function (item) {
          var day = new Date(item.airedAt).getUTCDate();
          (byDay[day] = byDay[day] || []).push(item);
        });
        var daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
        for (var d = 1; d <= daysInMonth; d++) {
          var cell = h("div", { class: "cal-cell" + (byDay[d] ? " has" : ""), role: "gridcell" },
            h("span", { class: "cal-day" }, String(d)));
          (byDay[d] || []).forEach(function (item) {
            cell.append(h("a", { class: "cal-chip" + (item.isNewWithin24h ? " new" : ""), href: "#/watch/" + item.titleId },
              item.title + " S" + item.season + "E" + item.episode));
          });
          grid.append(cell);
        }
      } catch (err) {
        grid.replaceChildren(errorBox(err));
      }
    }

    var prev = btn("←", null, { class: "btn btn-ghost", "aria-label": "Previous month", onclick: function () { month--; if (month < 1) { month = 12; year--; } load(); } });
    var next = btn("→", null, { class: "btn btn-ghost", "aria-label": "Next month", onclick: function () { month++; if (month > 12) { month = 1; year++; } load(); } });
    var title = h("span", { style: "font-weight:600;min-width:10rem;text-align:center" });
    var updateTitle = function () { title.textContent = new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" }); };
    [prev, next].forEach(function (b) { b.addEventListener("click", updateTitle); });
    updateTitle();

    var upcoming = h("div", { class: "cal-list" });
    var upcomingHead = h("h2", { class: "section-title" }, t("upcoming", "Upcoming episodes"));
    function loadUpcoming() {
      restJson("/api/calendar?month=" + year + "-" + String(month).padStart(2, "0") + "&profile_id=" + encodeURIComponent(state.activeProfile))
        .then(function (data) {
          upcoming.replaceChildren();
          var items = (data.items || []).slice().sort(function (a, b) { return a.airedAt - b.airedAt; });
          if (!items.length) {
            upcoming.append(h("p", { class: "muted" }, t("no_upcoming", "No upcoming episodes for your followed series this month.")));
            return;
          }
          items.forEach(function (item) {
            upcoming.append(h("a", { class: "row-item", href: "#/watch/" + item.titleId },
              h("div", { class: "row-main" },
                h("div", { class: "row-title" }, item.title + " · S" + item.season + "E" + item.episode),
                h("div", { class: "row-sub" }, new Date(item.airedAt).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }))),
              item.isNewWithin24h ? chip(t("new_this_week"), "accent") : null));
          });
        }).catch(function () { upcoming.replaceChildren(); });
    }
    [prev, next].forEach(function (b) { b.addEventListener("click", loadUpcoming); });

    // v16: WORLDWIDE coming — keyless /api/coming (TVMaze + premieres),
    // every show on air around the world, countdown ticking to the second.
    var worldHead = h("h2", { class: "section-title" }, t("coming_worldwide", "Coming worldwide"));
    var worldList = h("div");
    function loadWorldwide() {
      restJson("/api/coming?days=6").then(function (data) {
        var items = ((data && data.items) || []).filter(function (it) { return (it.airStamp || 0) > Date.now(); });
        worldList.replaceChildren();
        [["series", "Series and anime"], ["movie", "Movies"]].forEach(function (g) {
          var list = items.filter(function (it) { return it.kind === g[0]; }).slice(0, 24);
          if (list.length) worldList.append(h("h3", null, g[1]),
            h("div", { style: "display:grid;gap:1rem;grid-template-columns:repeat(auto-fill,minmax(130px,1fr))" }, list.map(comingTile)));
        });
        if (!items.length) worldList.append(h("p", { class: "muted" }, t("no_worldwide", "Nothing in the worldwide schedule right now.")));
        startComingTicker(seq);
      }).catch(function () { worldList.replaceChildren(); });
    }

    content.replaceChildren(
      h("h1", null, t("nav_calendar")),
      h("div", { class: "cal-toolbar" }, prev, title, next),
      grid,
      upcomingHead,
      upcoming,
      worldHead,
      worldList,
    );
    load();
    loadUpcoming();
    loadWorldwide();
  }

  // ------------------------------------------------------------------ playlists (UPDATE 2b/2f)

  async function renderPlaylists(seq) {
    var content = h("div", null, h("h1", null, t("nav_playlists")), h("p", { class: "muted" }, "Loading…"));
    shell(content, "playlists");
    try {
      var data = await rpc("ListPlaylists", { profileId: state.activeProfile });
      if (seq !== state.routeSeq) return;
      var list = h("div", { class: "row-list" });
      (data.playlists || []).forEach(function (p) { list.append(playlistCard(p)); });
      if (!(data.playlists || []).length) list.append(h("div", { class: "empty" }, "No playlists yet"));

      var nameInput = h("input", { type: "text", placeholder: t("new_playlist"), "aria-label": t("new_playlist") });
      var moodInput = h("input", { type: "text", placeholder: t("suggest_playlist") + " — e.g. cozy winter evening", "aria-label": t("suggest_playlist") });
      var suggestOut = h("div", { class: "tile-meta", style: "margin-top:.5rem" });

      content.replaceChildren(
        h("h1", null, t("nav_playlists")),
        list,
        h("div", { class: "card", style: "margin-top:1rem" },
          h("h3", null, t("new_playlist")),
          h("div", { class: "field" }, h("label", null, t("new_playlist")), nameInput),
          h("div", { style: "margin:.5rem 0" }, btn(t("new_playlist"), "list", {
            class: "btn btn-primary",
            onclick: function () {
              rpc("CreatePlaylist", { name: nameInput.value.trim(), profileId: state.activeProfile })
                .then(function () { toast("Playlist created ✓", "ok"); renderPlaylists(seq); })
                .catch(function (e) { toast(e.message, "error"); });
            },
          })),
          h("div", { class: "field" }, h("label", null, t("suggest_playlist")), moodInput),
          btn(t("decide"), "bolt", {
            class: "btn btn-ghost",
            onclick: function () {
              restJson("/api/playlists/suggest", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ prompt: moodInput.value.trim(), profileId: state.activeProfile }),
              }).then(function (sug) {
                suggestOut.replaceChildren();
                (sug.titles || []).slice(0, 20).forEach(function (tt) {
                  suggestOut.append(chip(tt.name + (tt.year ? " " + tt.year : ""), "accent"));
                });
                if (!(sug.titles || []).length) suggestOut.append(h("span", { class: "muted" }, "Nothing matched — acquire more titles first."));
              }).catch(function (e) { toast(e.message, "error"); });
            },
          }),
          suggestOut),
      );
    } catch (err) {
      content.replaceChildren(h("h1", null, t("nav_playlists")), errorBox(err));
    }
  }

  function playlistCard(p) {
    var items = p.items || [];
    var head = h("div", { class: "row-main" },
      h("div", { class: "row-title" }, p.name, " ", p.smart ? chip(t("smart_auto"), "accent") : ""),
      h("div", { class: "row-sub" }, items.length + " titles" + (p.shareToken ? " · shared" : "")));
    var actions = h("div", { class: "tile-meta" });
    if (!p.smart) {
      if (p.shareToken) {
        actions.append(btn(t("playlist_share"), "share", {
          class: "btn btn-ghost btn-small",
          onclick: function () {
            var url = location.origin + "/p/" + p.shareToken;
            navigator.clipboard && navigator.clipboard.writeText(url);
            toast("Share link copied: " + url, "ok");
          },
        }));
      } else {
        actions.append(btn(t("playlist_share"), "share", {
          class: "btn btn-ghost btn-small",
          onclick: function () {
            rpc("UpdatePlaylist", { id: p.id, visibility: "shared" })
              .then(function (r) { toast("Shared: " + location.origin + "/p/" + r.shareToken, "ok"); })
              .catch(function (e) { toast(e.message, "error"); });
          },
        }));
      }
      actions.append(btn("Delete", "close", {
        class: "btn btn-danger btn-small",
        onclick: function () {
          rpc("DeletePlaylist", { id: p.id })
            .then(function () { toast("Playlist deleted", "ok"); route(); })
            .catch(function (e) { toast(e.message, "error"); });
        },
      }));
    }
    var listEl = h("div", { class: "row-list" });
    items.forEach(function (item, idx) {
      var move = h("span", { class: "tile-meta" });
      if (!p.smart) {
        move.append(
          btn("↑", null, {
            class: "btn btn-ghost btn-small", "aria-label": "Move up",
            onclick: function () {
              rpc("ReorderPlaylistItem", { playlistId: p.id, titleId: item.titleId, direction: "up" })
                .then(function () { route(); }).catch(function (e) { toast(e.message, "error"); });
            },
          }),
          btn("↓", null, {
            class: "btn btn-ghost btn-small", "aria-label": "Move down",
            onclick: function () {
              rpc("ReorderPlaylistItem", { playlistId: p.id, titleId: item.titleId, direction: "down" })
                .then(function () { route(); }).catch(function (e) { toast(e.message, "error"); });
            },
          }));
      }
      listEl.append(h("div", { class: "row-item", style: "padding:.4rem .75rem" },
        h("div", { class: "row-main" },
          h("div", { class: "row-title" }, (idx + 1) + ". " + (item.name || item.titleId) + (item.year ? " (" + item.year + ")" : ""))),
        move,
        h("span", { class: "tile-meta" },
          btn(t("play"), "play", { class: "btn btn-ghost btn-small", onclick: function () { location.hash = "#/watch/" + item.titleId; } }),
          !p.smart ? btn("✕", "close", {
            class: "btn btn-ghost btn-small", "aria-label": "Remove",
            onclick: function () {
              rpc("RemoveFromPlaylist", { playlistId: p.id, titleId: item.titleId })
                .then(function () { route(); }).catch(function (e) { toast(e.message, "error"); });
            },
          }) : null)));
    });
    return h("div", { class: "card", style: "margin-bottom:1rem" },
      h("div", { class: "row-item" }, head, actions),
      listEl);
  }

  // ------------------------------------------------------------------ downloads (UPDATE 2a, PWA via Cache API)

  function downloadsStore() {
    try { return JSON.parse(localStorage.getItem("niva.downloads") || "[]"); } catch (e) { return []; }
  }
  function saveDownloadsStore(list) {
    localStorage.setItem("niva.downloads", JSON.stringify(list));
  }

  async function renderDownloads(seq) {
    var content = h("div", null, h("h1", null, t("nav_downloads")), h("p", { class: "muted" }, "Loading…"));
    shell(content, "downloads");

    var estimate = { usage: 0, quota: 0 };
    try { estimate = await navigator.storage.estimate(); } catch (e) { /* not supported */ }
    var quotaNote = estimate.quota ? fmtBytes(estimate.usage || 0) + " of " + fmtBytes(estimate.quota) + " used by this browser" : "Storage usage unknown in this browser";

    var sections = { active: [], completed: [], failed: [], expired: [] };
    var all = downloadsStore();
    all.forEach(function (d) {
      var expiredAt = d.expiresAt || 0;
      if (d.status === "done") sections[expiredAt && expiredAt < Date.now() ? "expired" : "completed"].push(d);
      else if (d.status === "failed") sections.failed.push(d);
      else if (d.status === "cancelled") sections.expired.push(d);
      else sections.active.push(d);
    });

    function statusOf(d) {
      if (d.status === "downloading") return { label: "Downloading", cls: "running", icon: "download" };
      if (d.status === "queued") return { label: t("queued", "Queued"), cls: "pending", icon: "clock" };
      if (d.status === "failed") return { label: "Failed", cls: "failed", icon: "warn" };
      if (d.status === "cancelled") return { label: "Cancelled", cls: "cancelled", icon: "close" };
      if (d.expiresAt && d.expiresAt < Date.now()) return { label: t("expired"), cls: "cancelled", icon: "clock" };
      return { label: t("completed"), cls: "done", icon: "check" };
    }

    function downloadCard(d) {
      // v54: an expired completed download is not the same as a live one —
      // the old code never set d.expired, so expired rows still showed Play.
      var isExpired = d.status === "done" && !!d.expiresAt && d.expiresAt < Date.now();
      var st = statusOf(d);
      var bar = null;
      if (d.status === "downloading") {
        // Desktop native downloads are indeterminate (the core command is one
        // blocking call) — show a state line instead of a fake percent.
        if (d.progress !== null && d.progress !== undefined) {
          var pct = Math.round((d.progress || 0) * 100);
          bar = h("span", { class: "progress", role: "progressbar", "aria-label": "Download progress", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(pct) },
            h("span", { style: "width:" + pct + "%" }));
        } else {
          bar = h("span", { class: "progress progress-indeterminate", "aria-hidden": "true" }, h("span", null));
        }
      }
      var isNative = !!(d.path && (HAS_TAURI || window.NivaMpv));
      var actions = h("span", { class: "tile-meta dl-actions" });
      if (d.status === "done" && !isExpired) {
        actions.append(btn(t("play"), "play", {
          class: "btn btn-primary btn-small",
          onclick: function () { location.hash = "#/watch/" + d.titleId + "?file=" + encodeURIComponent(d.file) + "&offline=1"; },
        }));
        if (!isNative) {
          actions.append(btn(t("extract"), "download", {
            class: "btn btn-ghost btn-small",
            title: "Save a copy to your device",
            onclick: function () { extractDownload(d); },
          }));
        }
        if (d.path && HAS_TAURI && !window.NivaMpv) {
          actions.append(btn("Show in folder", "folder", {
            class: "btn btn-ghost btn-small",
            onclick: function () {
              TAURI.invoke("reveal_offline", { path: d.path }).catch(function (e) { toast(String(e.message || e), "error"); });
            },
          }));
        }
      }
      if (d.status === "failed") {
        actions.append(btn("Retry", "refresh", {
          class: "btn btn-ghost btn-small",
          onclick: async function () {
            try {
              var ttl = await rpc("GetTitle", { id: d.titleId });
              var row = downloadsStore().filter(function (x) { return x.id === d.id; })[0];
              if (!ttl || !row) throw new Error("This download can no longer be found.");
              if (window.NivaCore && window.NivaCore.startPwaDownload) window.NivaCore.startPwaDownload(ttl, d.file, null, row);
              renderDownloads(seq);
            } catch (e) { toast(String(e.message || e), "error"); }
          },
        }));
      }
      actions.append(btn("Remove", "close", {
        class: "btn btn-danger btn-small",
        onclick: async function () {
          if (isNative && window.NivaMpv) {
            try { window.NivaMpv.removeFile(d.path); } catch (e) { /* already gone */ }
          } else if (isNative && HAS_TAURI) {
            try { await TAURI.invoke("delete_offline", { outDir: d.path.slice(0, d.path.lastIndexOf("/")), path: d.path }); }
            catch (e) { /* file may be gone */ }
          } else if (d.cacheUrl && "caches" in window) {
            try {
              var cache = await caches.open("niva-media-v1");
              await cache.delete(d.cacheUrl);
            } catch (e) { /* ignore */ }
          }
          saveDownloadsStore(downloadsStore().filter(function (x) { return x.id !== d.id; }));
          renderDownloads(seq);
        },
      }));
      var subline =
        (d.status === "downloading" ? (d.progress === null || d.progress === undefined ? "Downloading…" : "Downloading " + Math.round((d.progress || 0) * 100) + "%") :
          d.status === "queued" ? t("queued") :
          d.status === "failed" ? "The download did not finish." :
          d.status === "cancelled" ? "Cancelled before it finished." :
          isExpired ? t("expired") + " — " + fmtDate(d.expiresAt) : t("completed")) +
        (d.sizeBytes ? " · " + fmtBytes(d.sizeBytes) : "") +
        (d.file ? " · " + d.file : "");
      return h("div", { class: "row-item dl-row dl-" + st.cls },
        h("div", { class: "dl-status-icon", "aria-hidden": "true" }, window.icon ? window.icon(st.icon) : null),
        h("div", { class: "row-main" },
          h("div", { class: "dl-title-line" },
            h("div", { class: "row-title" }, d.name || d.titleId),
            h("span", { class: "dl-status status-" + st.cls }, h("span", { class: "dl-dot", "aria-hidden": "true" }), st.label)),
          h("div", { class: "row-sub" }, subline),
          d.error ? h("div", { class: "dl-error", role: "alert" }, window.icon ? window.icon("warn") : null, " ", d.error) : null,
          bar),
        actions);
    }

    function section(titleText, items) {
      if (!items.length) return h("section", { class: "dl-section dl-empty-section", hidden: "" });
      var wrap = h("section", { class: "dl-section" }, h("div", { class: "shelf-head" }, h("h2", null, titleText), h("span", { class: "muted small" }, String(items.length))));
      var list = h("div", { class: "row-list" });
      items.forEach(function (d) { list.append(downloadCard(d)); });
      wrap.append(list);
      return wrap;
    }

    var total = all.length;
    var summary = h("section", { class: "dl-summary card", "aria-label": "Download summary" },
      h("div", { class: "dl-stats" },
        h("div", { class: "dl-stat" }, h("b", null, String(sections.active.length)), h("span", null, "In progress")),
        h("div", { class: "dl-stat" }, h("b", null, String(sections.completed.length)), h("span", null, t("completed"))),
        h("div", { class: "dl-stat" + (sections.failed.length ? " dl-stat-warn" : "") }, h("b", null, String(sections.failed.length)), h("span", null, "Failed")),
        h("div", { class: "dl-stat" }, h("b", null, String(sections.expired.length)), h("span", null, t("expired")))),
      h("div", { class: "dl-storage" },
        h("span", { class: "muted small" }, quotaNote),
        (estimate.quota ? (function () {
          var pct = Math.min(100, Math.round(((estimate.usage || 0) / estimate.quota) * 100));
          return h("span", { class: "progress dl-storage-bar", role: "progressbar", "aria-label": "Browser storage used", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(pct) }, h("span", { style: "width:" + Math.max(pct, 1) + "%" }));
        })() : null)));

    var emptyAll = !total;
    if (emptyAll) {
      content.replaceChildren(
        h("div", { class: "page-head" }, h("div", null, h("h1", null, t("nav_downloads")), h("p", { class: "muted" }, "Keep titles on this device to watch offline."))),
        summary,
        h("div", { class: "empty dl-empty" },
          h("div", { class: "empty-icon", "aria-hidden": "true" }, window.icon ? window.icon("download") : null),
          h("h3", null, "No downloads yet"),
          h("p", { class: "muted small" }, "Open a title and choose Download. Offline files play without a connection. " + quotaNote + "."),
          h("div", { class: "empty-actions" },
            h("a", { class: "btn btn-primary", href: "#/discover" }, t("nav_discover")),
            h("a", { class: "btn btn-ghost", href: "#/library" }, t("nav_library")))));
      return;
    }

    content.replaceChildren(
      h("div", { class: "page-head" }, h("div", null, h("h1", null, t("nav_downloads")), h("p", { class: "muted" }, "Titles kept on this device for offline watching."))),
      summary,
      section(t("in_progress"), sections.active),
      section("Failed", sections.failed),
      section(t("completed"), sections.completed),
      section(sections.expired.some(function (d) { return d.status === "cancelled"; }) ? "Expired or cancelled" : t("expired"), sections.expired),
    );
  }

  /** PWA downloads run through the service worker: a full 200 read of the
   *  signed /stream/ URL with ?dl=1 gets cache-first treatment, so airplane
   *  mode plays it back from the Cache API.
   *  v47 — native downloads finally work (the commands existed since v6 but
   *  nothing ever called them):
   *    · Android  → NivaMpv.download(url, name, id): Java streams to the
   *      app-private dir with Range resume; progress rides the
   *      window.__nivaDlProgress bridge.
   *    · Desktop  → download_title (niva-core multi-connection downloader,
   *      resumable .part files) into the per-user offline dir.
   *    · Browser  → the SW Cache API flow below. */
  async function startPwaDownload(title, file, release, existing) {
    var isAndroidNative = !!window.NivaMpv;
    var isDesktopNative = !isAndroidNative && HAS_TAURI;
    if (isAndroidNative || isDesktopNative) {
      await startNativeDownload(title, file, release, existing);
      return;
    }
    var entry;
    var list = downloadsStore();
    if (existing) {
      // Queue handoff: adopt the queued row (it already has id/name/file) so
      // the store keeps exactly one entry per download.
      for (var i = 0; i < list.length; i++) {
        if (list[i].id === existing.id) { entry = list[i]; break; }
      }
      if (!entry) return; // user removed it while queued — nothing to run
      entry.status = "downloading";
      entry.progress = 0;
      entry.error = "";
    } else {
      entry = {
        id: "dl-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6),
        titleId: title.id,
        file: file,
        name: title.name + (title.year ? " (" + title.year + ")" : ""),
        sizeBytes: (release && release.sizeBytes) || 0,
        status: "downloading",
        progress: 0,
        createdAt: Date.now(),
        expiresAt: Date.now() + 90 * 86400_000, // titles.leaving_soon_at or 90 days
        cacheUrl: "",
        segments: [],
        watchedAtDownload: { progressFraction: (state.progress[title.id] || {}).progressFraction || 0 },
      };
      list.push(entry);
    }
    saveDownloadsStore(list);
    toast("Download started — see Downloads", "ok");

    // Persist session mutations: locate the entry by id inside a fresh store
    // (so Remove/edits from other views survive) and write the copy back.
    function persistEntry() {
      var fresh = downloadsStore();
      for (var i = 0; i < fresh.length; i++) {
        if (fresh[i].id === entry.id) {
          Object.keys(entry).forEach(function (k) { fresh[i][k] = entry[k]; });
          saveDownloadsStore(fresh);
          return;
        }
      }
    }

    // Re-resolve a stored titleId → title object: cache first, then GetTitle.
    // A queued entry must never reuse the completed item's title object.
    async function resolveDownloadTitle(titleId) {
      for (var i = 0; i < titleCache.length; i++) {
        if (titleCache[i].id === titleId) return titleCache[i];
      }
      try { return await rpc("GetTitle", { id: titleId }); } catch (e) { return null; }
    }

    try {
      // Serialize: one download at a time (polite to Drive's rate limits).
      for (var j = 0; j < list.length; j++) {
        if (list[j].status === "downloading" && list[j].id !== entry.id) {
          entry.status = "queued";
          persistEntry();
          return;
        }
      }
      var tok = await rpc("GetStreamToken", { titleId: title.id, file: file });
      var url = tok.url + "?t=" + encodeURIComponent(tok.token) + "&dl=1";
      entry.cacheUrl = new URL(url, location.origin).pathname + "?dl=1";
      persistEntry();

      // Hydrate skip segments now so plane-mode intro-skip works (2a).
      if (title.imdbId) {
        try {
          var skip = await restJson("/api/skip/" + title.imdbId + "?duration=5400" + (title.parsedSeason ? "&s=" + title.parsedSeason : "") + (title.parsedEpisode ? "&e=" + title.parsedEpisode : ""));
          entry.segments = (skip.segments || []).concat((skip.scenes || []) || []);
          persistEntry();
        } catch (e) { /* segments optional */ }
      }

      var res = await fetch(url);
      if (!res.ok) throw new Error("download failed (HTTP " + res.status + ")");
      var total = Number(res.headers.get("content-length")) || entry.sizeBytes;
      var received = 0;
      // Stream straight into the Cache API — the whole file must never sit in
      // RAM; progress rides on Content-Length + a reader over a tee'd clone.
      if ("caches" in window) {
        var cache = await caches.open("niva-media-v1");
        if (res.body && typeof res.body.getReader === "function") {
          var reader = res.clone().body.getReader();
          var put = cache.put(entry.cacheUrl, res);
          for (;;) {
            var step = await reader.read();
            if (step.done) break;
            received += step.value.length;
            entry.progress = total ? received / total : 0;
            persistEntry();
          }
          await put;
        } else {
          await cache.put(entry.cacheUrl, res); // no stream API: indeterminate progress
        }
      } else if (res.body && typeof res.body.getReader === "function") {
        // No Cache API: still stream (never buffer), progress where we can.
        var drain = res.body.getReader();
        for (;;) {
          var s = await drain.read();
          if (s.done) break;
          received += s.value.length;
          entry.progress = total ? received / total : 0;
          persistEntry();
        }
      }
      entry.status = "done";
      entry.progress = 1;
      if (received) entry.sizeBytes = received;
      persistEntry();
      toast("Downloaded: " + entry.name, "ok");
      // Kick the next queued download: re-resolve ITS title (the completed
      // item's title must not leak into the token request) and adopt its row.
      var fresh = downloadsStore();
      var next = null;
      for (var n = 0; n < fresh.length; n++) {
        if (fresh[n].status === "queued") { next = fresh[n]; break; }
      }
      if (next) {
        var nextTitle = await resolveDownloadTitle(next.titleId);
        if (nextTitle) {
          startPwaDownload(nextTitle, next.file, null, next);
        } else {
          next.status = "failed";
          next.error = "Title not found for queued download";
          saveDownloadsStore(fresh);
          toast("Download failed: " + next.error, "error");
        }
      }
    } catch (err) {
      entry.status = "failed";
      entry.error = err.message;
      persistEntry();
      toast("Download failed: " + err.message, "error");
    }
  }

  /** v47: the native offline-download pipeline (Android + desktop). One
   *  download at a time, queued rows kick off when the current one finishes. */
  async function startNativeDownload(title, file, release, existing) {
    var isAndroidNative = !!window.NivaMpv;
    var TAURI_CORE = isAndroidNative ? null : window.__TAURI__.core;

    // One entry per title+file: replace a stale row instead of stacking.
    var list = downloadsStore().filter(function (d) {
      return !(d.titleId === title.id && d.file === file && (d.status === "done" || d.status === "failed"));
    });
    var entry = null;
    for (var i = 0; i < list.length; i++) {
      if (list[i].titleId === title.id && list[i].file === file && list[i].status !== "done") { entry = list[i]; break; }
    }
    var wasQueued = entry && entry.status === "queued";
    if (!entry) {
      entry = {
        id: "dl-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6),
        titleId: title.id,
        file: file,
        name: title.name + (title.year ? " (" + title.year + ")" : ""),
        sizeBytes: (release && release.sizeBytes) || 0,
        status: "downloading",
        progress: 0,
        createdAt: Date.now(),
        expiresAt: Date.now() + 90 * 86400_000,
        cacheUrl: "",
        path: "",
        segments: [],
        watchedAtDownload: { progressFraction: (state.progress[title.id] || {}).progressFraction || 0 },
      };
      list.push(entry);
    }
    saveDownloadsStore(list);

    // Serialize: another ACTIVE download ⇒ park this one as queued.
    for (var j = 0; j < list.length; j++) {
      if (list[j].status === "downloading" && list[j].id !== entry.id) {
        if (!wasQueued) toast("Download queued — one file downloads at a time", "ok");
        entry.status = "queued";
        saveDownloadsStore(list);
        return;
      }
    }

    entry.status = "downloading";
    entry.progress = isAndroidNative ? 0 : null; // desktop: indeterminate
    entry.error = "";
    saveDownloadsStore(list);
    if (!wasQueued) toast("Download started — see Downloads", "ok");

    var segmentsJson = "[]";
    if (title.imdbId) {
      try {
        var skip = await restJson("/api/skip/" + title.imdbId + "?duration=5400" + (title.parsedSeason ? "&s=" + title.parsedSeason : "") + (title.parsedEpisode ? "&e=" + title.parsedEpisode : ""));
        entry.segments = (skip.segments || []).concat((skip.scenes || []) || []);
        saveDownloadsStore(downloadsStore());
        segmentsJson = JSON.stringify(entry.segments);
      } catch (e) { /* segments optional */ }
    }

    function persist() {
      var fresh = downloadsStore();
      for (var k = 0; k < fresh.length; k++) {
        if (fresh[k].id === entry.id) {
          Object.keys(entry).forEach(function (key) { fresh[k][key] = entry[key]; });
          saveDownloadsStore(fresh);
          return;
        }
      }
    }

    function kickNext() {
      var fresh = downloadsStore();
      for (var q = 0; q < fresh.length; q++) {
        if (fresh[q].status === "queued") {
          rpc("GetTitle", { id: fresh[q].titleId }).then(function (nextTitle) {
            startPwaDownload(nextTitle, fresh[q].file, null, fresh[q]);
          }).catch(function () {
            fresh[q].status = "failed";
            fresh[q].error = "Title not found for queued download";
            saveDownloadsStore(downloadsStore());
          });
          return;
        }
      }
    }

    try {
      var tok = await rpc("GetStreamToken", { titleId: title.id, file: file });
      var url = tok.url + "?t=" + encodeURIComponent(tok.token) + "&dl=1";
      entry.cacheUrl = new URL(url, location.origin).pathname + "?dl=1";
      persist();

      var fileName = decodeURIComponent(String(file).split("/").pop() || "media.bin");
      if (isAndroidNative) {
        // The Java side streams to its private dir and reports progress via
        // window.__nivaDlProgress(id, fraction, bytes, error?) — that callback
        // flips the row to done/failed and calls kickNext().
        entry.path = window.NivaMpv.downloadsDir() + "/" + fileName;
        persist();
        window.NivaMpv.download(url, fileName, entry.id);
        return;
      }

      var outDir = await TAURI_CORE.invoke("offline_dir");
      var out = await TAURI_CORE.invoke("download_title", {
        url: url,
        outDir: outDir,
        title: entry.name,
        imdbId: title.imdbId || "",
        durationSeconds: title.runtimeMinutes ? title.runtimeMinutes * 60 : 0,
        segmentsJson: segmentsJson,
        watchedAtDownload: entry.watchedAtDownload ? entry.watchedAtDownload.progressFraction || 0 : 0,
        season: title.parsedSeason || null,
        episode: title.parsedEpisode || null,
        connections: 6,
      });
      entry.status = "done";
      entry.progress = 1;
      entry.path = out.path;
      if (out.bytes) entry.sizeBytes = out.bytes;
      persist();
      toast("Downloaded: " + entry.name, "ok");
      kickNext();
    } catch (err) {
      entry.status = "failed";
      entry.error = String((err && err.message) || err);
      persist();
      toast("Download failed: " + entry.error, "error");
      kickNext();
    }
  }

  /** v47: Android download progress bridge — installed once at boot, alive
   *  even when the Downloads screen is closed. Flips the row to done/failed
   *  and starts the next queued download. */
  window.__nivaDlProgress = function (id, fraction, bytes, error) {
    var fresh = downloadsStore();
    for (var i = 0; i < fresh.length; i++) {
      if (fresh[i].id !== id) continue;
      if (error) {
        fresh[i].status = "failed";
        fresh[i].error = String(error);
      } else if (fraction >= 1) {
        fresh[i].status = "done";
        fresh[i].progress = 1;
        if (bytes) fresh[i].sizeBytes = bytes;
        toast("Downloaded: " + (fresh[i].name || fresh[i].file), "ok");
        kickNextQueuedNative();
      } else {
        fresh[i].status = "downloading";
        fresh[i].progress = Math.max(0, Math.min(0.99, fraction));
        if (bytes) fresh[i].sizeBytes = bytes;
      }
      saveDownloadsStore(fresh);
      break;
    }
    // Live re-render only when the Downloads screen is open.
    var grid = document.querySelector("#main .row-list");
    if (state.view === "downloads" && grid) route();
    return true;
  };
  function kickNextQueuedNative() {
    var fresh = downloadsStore();
    for (var q = 0; q < fresh.length; q++) {
      if (fresh[q].status === "queued") {
        var qid = fresh[q].id;
        rpc("GetTitle", { id: fresh[q].titleId }).then(function (nextTitle) {
          var row = downloadsStore().filter(function (d) { return d.id === qid; })[0];
          if (row) startPwaDownload(nextTitle, row.file, null, row);
        }).catch(function () { /* leave queued */ });
        return;
      }
    }
  }

  async function extractDownload(d) {
    try {
      var cache = await caches.open("niva-media-v1");
      var res = await cache.match(d.cacheUrl);
      if (!res) throw new Error("not cached");
      var blob = await res.blob();
      var a = h("a", { href: URL.createObjectURL(blob), download: d.file });
      document.body.append(a);
      a.click();
      a.remove();
      toast("Saved to your device: " + d.file, "ok");
    } catch (e) {
      toast("Extract failed: " + e.message, "error");
    }
  }

  // ------------------------------------------------------------------ jobs

  function renderJobs() {
    var content = h("div", null, h("h1", null, t("nav_jobs")), h("p", { class: "muted" }, "Connecting to the live job feed…"));
    shell(content, "jobs");
    var list = h("div", { class: "row-list" });
    content.replaceChildren(
      h("div", { class: "player-head" }, h("h1", null, t("nav_jobs")),
        btn("Refresh", "refresh", { class: "btn btn-ghost", onclick: function () { refreshJobs(); } })),
      list,
    );

    function refreshJobs() {
      rpc("ListJobs", { limit: 100 })
        .then(function (data) {
          state.jobs = data.jobs || [];
          renderJobRows();
        })
        .catch(function (err) { toast(err.message || "failed to list jobs", "error"); });
    }

    function renderJobRows() {
      list.replaceChildren();
      if (!state.jobs.length) {
        list.append(h("div", { class: "empty" }, "No jobs yet. Acquire something from Search."));
        return;
      }
      state.jobs.forEach(function (j) { list.append(jobRow(j, renderJobRows)); });
    }

    refreshJobs();
    connectJobsWs(renderJobRows);
  }

  var JOB_STAGE_FRIENDLY = {
    acquire: "Downloading", transcribe: "Transcribing audio", translate: "Translating subtitles",
    mirror: "Uploading to Drive", finalize: "Finishing up",
  };
  function jobStages(j) {
    if (j.kind === "subtitle") return ["transcribe", "finalize"];
    return j.makeSubtitle ? ["acquire", "transcribe", "mirror", "finalize"] : ["acquire", "mirror", "finalize"];
  }
  /** 7-stage pipeline strip: stages before the current one are done. */
  function pipelineStrip(j) {
    var cur = shortStage(j.stage);
    var stages = jobStages(j);
    var curIdx = stages.indexOf(cur);
    var failed = shortStatus(j.status) === "failed";
    var strip = h("div", { class: "pipeline", role: "list", "aria-label": "Pipeline stages" });
    stages.forEach(function (stg, i) {
      var cls = "stage";
      if (failed && i === curIdx) cls += " failed";
      else if (i < curIdx || (shortStatus(j.status) === "done")) cls += " done";
      else if (i === curIdx) cls += " cur";
      strip.append(h("span", { class: cls, role: "listitem" },
        (cls.indexOf("done") !== -1 ? "✓ " : "") + (JOB_STAGE_FRIENDLY[stg] || stg)));
    });
    return strip;
  }

  function jobRow(j, rerender) {
    var pct = Math.round((j.progress || 0) * 100);
    var bar = h("span", { class: "progress", "aria-hidden": "true" });
    bar.append(h("span", { style: "width:" + pct + "%" }));

    var status = statusChip(j.status);
    var stage = chip(JOB_STAGE_FRIENDLY[shortStage(j.stage)] || shortStage(j.stage), "accent");
    var sub = h("div", { class: "row-sub" }, j.detail || "—", " ", bar, " ", String(pct) + "%");
    var title = h("div", { class: "row-title" }, (j.kind === "subtitle" ? "Subtitles · " : "") + (niceName(j.releaseName) || j.titleId || j.id));
    var chips = h("div", { class: "tile-meta" }, status, stage, chip(new Date(j.updatedAt || Date.now()).toLocaleTimeString()));
    if (j.error) chips.append(chip(j.error, "danger", "warn"));

    var main0 = h("div", { class: "row-main" }, title, chips, pipelineStrip(j), sub);
    var actions = h("div", { class: "tile-meta" });
    var cancellable = j.status === "JOB_STATUS_QUEUED" || j.status === "JOB_STATUS_RUNNING";
    if (cancellable) {
      actions.append(btn("Cancel", "close", {
        class: "btn btn-danger",
        onclick: async function () {
          try {
            await rpc("CancelJob", { id: j.id });
            toast("Job cancelled", "ok");
            state.jobs = (await rpc("ListJobs", { limit: 100 })).jobs || [];
            if (rerender) rerender();
          } catch (err) {
            toast(err.message || "cancel failed", "error");
          }
        },
      }));
    }

    var st = shortStatus(j.status);
    if (st === "failed" || st === "cancelled") {
      actions.append(btn("Retry", "refresh", {
        class: "btn btn-ghost",
        onclick: async function () {
          try {
            await rpc("RetryJob", { id: j.id });
            toast("Job restarted", "ok");
            var data = await rpc("ListJobs", { limit: 100 });
            state.jobs = data.jobs || [];
            if (rerender) rerender();
          } catch (err) {
            toast(err.message || "retry failed", "error");
          }
        },
      }));
    }

    actions.append(btn("Delete", "close", {
      class: "btn btn-danger",
      onclick: async function () {
        if (!window.confirm("Delete this job and its logs? Files in Drive stay.")) return;
        try {
          await rpc("DeleteJob", { id: j.id });
          state.jobs = (await rpc("ListJobs", { limit: 100 })).jobs || [];
          if (rerender) rerender();
        } catch (err) {
          toast(err.message || "delete failed", "error");
        }
      },
    }));

    state.jobLogs = state.jobLogs || {};
    if (state.jobLogs[j.id] != null) {
      main0.append(h("pre", { class: "small", style: "white-space:pre-wrap;overflow-wrap:anywhere;max-height:16rem;overflow:auto" }, state.jobLogs[j.id]));
    }
    actions.append(btn(state.jobLogs[j.id] != null ? "Hide logs" : "Logs", "check", {
      class: "btn btn-ghost",
      onclick: async function () {
        try {
          if (state.jobLogs[j.id] != null) delete state.jobLogs[j.id];
          else {
            var res = await rpc("GetJobLogs", { id: j.id });
            state.jobLogs[j.id] = (res.logs || []).map(function (l) {
              return new Date(l.ts).toLocaleString() + "  " + l.message;
            }).join("\n") || "No log entries yet.";
          }
          if (rerender) rerender();
        } catch (err) {
          toast(err.message || "could not load logs", "error");
        }
      },
    }));

    return h("div", { class: "row-item" }, main0, actions);
  }

  function statusChip(s) {
    var v = shortStatus(s);
    var cls = v === "done" ? "ok" : v === "failed" ? "danger" : v === "running" ? "warn" : "";
    return chip(v || "unknown", cls);
  }

  // ------------------------------------------------------------------ year in review (UPDATE 13a)

  async function renderYear(seq) {
    var content = h("div", null, h("h1", null, t("year_in_review")), h("p", { class: "muted" }, "Counting…"));
    shell(content, "year");
    try {
      var year = new Date().getUTCFullYear() - (new Date().getUTCMonth() < 2 ? 1 : 0);
      var data = await restJson("/api/year-in-review?year=" + year + "&profile_id=" + encodeURIComponent(state.activeProfile));
      if (seq !== state.routeSeq) return;
      var s = data.stats;
      if (!s || !s.totalTitlesWatched) {
        content.replaceChildren(h("h1", null, t("year_in_review")), h("div", { class: "empty" }, "Nothing watched in " + year + " yet — check back soon."));
        return;
      }
      var cards = h("div", { class: "grid grid-features" });
      function stat(label, value) {
        return h("div", { class: "card feature" }, h("h3", null, String(value)), h("p", { class: "muted" }, label));
      }
      cards.append(
        stat(t("minutes_watched"), s.totalMinutesWatched.toLocaleString()),
        stat(t("titles_watched"), s.totalTitlesWatched),
        stat(t("top_genres"), (s.topGenres || []).map(function (g) { return g.genre; }).slice(0, 3).join(", ") || "—"),
        stat(t("busiest_day"), s.busiestDay ? s.busiestDay.date : "—"),
        stat(t("rewatched"), (s.rewatchedTitles || []).length),
        stat(t("new_vs_rewatch"), Math.round((s.newVsRewatchRatio || 1) * 100) + "% new"),
      );
      var months = h("div", { class: "row-list" });
      (s.monthBreakdown || []).forEach(function (m) {
        var bar = h("span", { class: "progress", style: "min-width:200px" });
        var maxMinutes = Math.max.apply(null, (s.monthBreakdown || []).map(function (x) { return x.minutes; }));
        bar.append(h("span", { style: "width:" + (maxMinutes ? Math.round(m.minutes / maxMinutes * 100) : 0) + "%" }));
        months.append(h("div", { class: "row-item", style: "padding:.4rem .75rem" },
          h("div", { class: "row-main" }, h("div", { class: "row-title" }, new Date(Date.UTC(year, m.month - 1, 1)).toLocaleDateString(undefined, { month: "long", timeZone: "UTC" }))),
          h("div", { class: "row-sub" }, m.minutes.toLocaleString() + " min · " + m.titles + " titles ", bar)));
      });
      content.replaceChildren(
        h("h1", null, t("year_in_review") + " " + year),
        cards,
        h("h2", { class: "section-title" }, t("minutes_watched")),
        months,
        h("div", { style: "margin-top:1rem;display:flex;gap:.6rem" },
          btn(t("share_yir"), "share", {
            class: "btn btn-primary",
            onclick: function () {
              restJson("/api/year-in-review/share", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ profileId: state.activeProfile, year: year }),
              }).then(function (r) {
                var url = location.origin + "/api/year-in-review/shared?token=" + r.token;
                navigator.clipboard && navigator.clipboard.writeText(url);
                toast("Share link copied", "ok");
              }).catch(function (e) { toast(e.message, "error"); });
            },
          }),
          btn("PNG", "download", {
            class: "btn btn-ghost",
            title: "Render a shareable image locally (no server-side generation)",
            onclick: function () { renderYearPng(year, s); },
          })),
      );
    } catch (err) {
      content.replaceChildren(h("h1", null, t("year_in_review")), errorBox(err));
    }
  }

  function renderYearPng(year, s) {
    var canvas = h("canvas", { width: 800, height: 450 });
    var ctx = canvas.getContext("2d");
    var grad = ctx.createLinearGradient(0, 0, 800, 450);
    grad.addColorStop(0, "#0a0e14");
    grad.addColorStop(1, "#1b2436");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 800, 450);
    ctx.fillStyle = "#5eead4";
    ctx.font = "700 42px system-ui";
    ctx.fillText("Niva — " + year, 40, 70);
    ctx.fillStyle = "#e8eef7";
    ctx.font = "500 26px system-ui";
    ctx.fillText(s.totalTitlesWatched + " titles · " + s.totalMinutesWatched.toLocaleString() + " minutes", 40, 120);
    ctx.font = "400 20px system-ui";
    ctx.fillStyle = "#8b98ab";
    ctx.fillText("Top genres: " + (s.topGenres || []).map(function (g) { return g.genre; }).join(", "), 40, 165);
    var x = 40;
    (s.monthBreakdown || []).forEach(function (m) {
      var maxMinutes = Math.max.apply(null, (s.monthBreakdown || []).map(function (mm) { return mm.minutes; }));
      var hpx = maxMinutes ? (m.minutes / maxMinutes) * 160 : 0;
      ctx.fillStyle = "#818cf8";
      ctx.fillRect(x, 400 - hpx, 44, hpx);
      ctx.fillStyle = "#8b98ab";
      ctx.font = "400 13px system-ui";
      ctx.fillText(String(m.month), x + 14, 425);
      x += 60;
    });
    canvas.toBlob(function (blob) {
      var a = h("a", { href: URL.createObjectURL(blob), download: "niva-" + year + ".png" });
      document.body.append(a);
      a.click();
      a.remove();
    });
  }

  // ------------------------------------------------------------------ public profile + shared playlist (UPDATE 13c / 2b)

  async function renderPublicProfile(username, seq) {
    var content = h("div", null, h("p", { class: "muted" }, "Loading…"));
    shell(content, "library");
    try {
      // Native: public profile through the core.
      var res = TAURI
        ? await rest("/u/" + encodeURIComponent(username))
        : await fetch("/u/" + encodeURIComponent(username));
      if (!res.ok) throw new Error("Profile not found");
      var p = await res.json();
      if (seq !== state.routeSeq) return;
      var favs = h("div", { class: "grid grid-cards" });
      (p.favorites || []).forEach(function (f) {
        favs.append(h("div", { class: "card feature" }, h("h3", null, f.name), h("p", { class: "muted" }, String(f.year || ""))));
      });
      var badges = h("div", { class: "tile-meta" });
      (p.badges || []).forEach(function (b) { badges.append(chip(b.id, "accent")); });
      var pl = h("div", { class: "row-list" });
      (p.playlists || []).forEach(function (item) {
        pl.append(h("a", { class: "row-item", href: "#/p/" + item.shareToken },
          h("div", { class: "row-main" }, h("div", { class: "row-title" }, item.name))));
      });
      content.replaceChildren(
        h("h1", null, p.displayName || username),
        h("p", { class: "muted" }, "@" + (p.username || username)),
        badges.length ? badges : h("span"),
        (p.favorites || []).length ? h("h2", { class: "section-title" }, t("favorite")) : h("span"),
        favs.children.length ? favs : h("span"),
        (p.playlists || []).length ? h("h2", { class: "section-title" }, t("nav_playlists")) : h("span"),
        pl.children.length ? pl : h("span"),
        state.user ? btn(t("report"), "warn", {
          class: "btn btn-danger",
          onclick: function () {
            rest("/api/report", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ targetType: "profile", targetId: username, profileId: state.activeProfile }),
            }).then(function () { toast("Reported — our moderators will review", "ok"); })
              .catch(function (e) { toast(e.message, "error"); });
          },
        }) : h("span"),
      );
    } catch (err) {
      content.replaceChildren(h("div", { class: "empty" }, err.message));
    }
  }

  async function renderSharedPlaylist(token, seq) {
    var content = h("div", null, h("p", { class: "muted" }, "Loading…"));
    shell(content, "playlists");
    try {
      var data = await rpc("GetSharedPlaylist", { shareToken: token });
      if (seq !== state.routeSeq) return;
      var list = h("div", { class: "row-list" });
      (data.items || []).forEach(function (item) {
        list.append(h("div", { class: "row-item" },
          h("div", { class: "row-main" }, h("div", { class: "row-title" }, item.name + (item.year ? " (" + item.year + ")" : "")))));
      });
      content.replaceChildren(h("h1", null, data.name), h("p", { class: "muted" }, data.description || ""), list);
    } catch (err) {
      content.replaceChildren(h("div", { class: "empty" }, err.message));
    }
  }

  // ------------------------------------------------------------------ admin dashboard (v11)

  function renderAdmin(seq) {
    var content = h("div", null, h("h1", null, t("nav_admin", "Admin")));
    shell(content, "admin");
    if (!isAdminUser()) {
      content.append(h("p", { class: "muted" }, "This page is for the library admin. If this is your server, make sure ADMIN_EMAIL is your username (or leave it empty so the first account is the admin), then sign in again."));
      return;
    }
    function gb(n) { return (Number(n || 0) / 1073741824).toFixed(1) + " GB"; }
    function when(ts) { return ts ? new Date(Number(ts)).toLocaleString() : "never"; }
    function tile(label, value) {
      return h("div", { class: "card", style: "flex:1 1 140px;min-width:140px;margin:0" },
        h("div", { class: "muted small" }, label), h("div", { style: "font-size:1.7rem;font-weight:700" }, String(value)));
    }
    var tiles = h("div", { style: "display:flex;flex-wrap:wrap;gap:.7rem;margin-bottom:1rem" }, h("p", { class: "muted" }, "Loading…"));
    var storage = h("div", { class: "card", style: "margin-bottom:1rem" });
    var jobsCard = h("div", { class: "card", style: "margin-bottom:1rem" });
    var reportsCard = h("div", { class: "card", style: "margin-bottom:1rem" });
    var settingsCard = h("div", { class: "card", style: "margin-bottom:1rem" });
    var createCard = h("div", { class: "card", style: "margin-bottom:1rem" });
    var usersCard = h("div", { class: "card", style: "margin-bottom:1rem" });
    content.append(tiles, settingsCard, createCard, usersCard, storage, jobsCard, reportsCard);

    function post(path, body) {
      return restRaw(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) });
    }

    function loadSettings() {
      return restRaw("/api/admin/settings").then(function (d) {
        var st = d.settings || {};
        var mode = h("select", { id: "adm-signup" },
          h("option", { value: "open" }, "Open — anyone can create an account"),
          h("option", { value: "approval" }, "Approval — new accounts wait for you"),
          h("option", { value: "closed" }, "Closed — only you create accounts"));
        mode.value = st.signupMode || "closed";
        var max = h("input", { type: "number", min: "0", id: "adm-max", value: String(st.maxUsers || 0), style: "max-width:8rem" });
        settingsCard.replaceChildren(h("h2", null, "Sign-up settings"),
          h("p", { class: "muted small" }, "Controls who can register themselves. The first account on a new server is always allowed."),
          h("div", { class: "field" }, h("label", { for: "adm-signup" }, "Who can sign up"), mode),
          h("div", { class: "field" }, h("label", { for: "adm-max" }, "Account limit (0 = unlimited)"), max),
          btn("Save settings", "check", { class: "btn btn-primary btn-small", onclick: function () {
            post("/api/admin/settings", { signupMode: mode.value, maxUsers: Number(max.value || 0) })
              .then(function () { toast("Settings saved", "ok"); })
              .catch(function (e) { toast(e.message, "error"); });
          } }));
      }).catch(function (e) { settingsCard.replaceChildren(h("h2", null, "Sign-up settings"), h("p", { class: "error" }, e.message)); });
    }

    function buildCreate() {
      var u = h("input", { type: "text", id: "adm-new-user", autocomplete: "off", placeholder: "username" });
      var pw = h("input", { type: "text", id: "adm-new-pass", autocomplete: "off", placeholder: "password (10+ characters)" });
      createCard.replaceChildren(h("h2", null, "Create an account"),
        h("p", { class: "muted small" }, "Make an account for someone yourself — works even when sign-up is closed. Send them the username and password."),
        h("div", { class: "field" }, h("label", { for: "adm-new-user" }, "Username"), u),
        h("div", { class: "field" }, h("label", { for: "adm-new-pass" }, "Password"), pw),
        btn("Create account", "plus", { class: "btn btn-primary btn-small", onclick: function () {
          post("/api/admin/users/create", { username: u.value, password: pw.value })
            .then(function () { toast("Account created", "ok"); u.value = ""; pw.value = ""; loadUsers(); loadOverview(); })
            .catch(function (e) { toast(e.message, "error"); });
        } }));
    }

    function loadOverview() {
      return restRaw("/api/admin/overview").then(function (d) {
        if (seq !== state.routeSeq) return;
        var c = d.counts || {};
        tiles.replaceChildren(tile("Users", c.users), tile("Titles", c.titles), tile("Files on Drive", c.files),
          tile("Active jobs", c.jobsActive), tile("Failed jobs (24h)", c.jobsFailed24h), tile("Open reports", c.reportsOpen));
        var m = d.metrics || {};
        storage.replaceChildren(h("h2", null, "Storage & health"),
          h("p", null, "Library files: " + gb(d.storageBytes) +
            (d.drive && d.drive.limit ? " · Drive " + gb(d.drive.usage) + " of " + gb(d.drive.limit) + " used" : " · Drive not connected")),
          h("p", { class: "muted small" }, "Last 24h — requests " + (m.requests_24h || 0) + ", error rate " + (((m.error_rate_24h || 0) * 100).toFixed(1)) +
            "%, playbacks " + (m.playback_starts_24h || 0) + ", cache hits " + (m.cache_hits_24h || 0)),
          (d.drive ? "" : btn("Connect Google Drive", "cloud", { class: "btn btn-small", onclick: function () { connectService("drive"); } })));
        jobsCard.replaceChildren(h("h2", null, "Recent jobs"));
        if (!(d.recentJobs || []).length) jobsCard.append(h("p", { class: "muted" }, "No jobs yet."));
        (d.recentJobs || []).forEach(function (j) {
          jobsCard.append(h("div", { class: "row-item" },
            h("span", { class: "status-" + (j.status === "queued" ? "pending" : j.status === "succeeded" || j.status === "done" ? "done" : j.status) }, j.status),
            h("span", { style: "flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" }, " " + (j.release_name || j.kind) + (j.error ? " — " + j.error : "")),
            h("span", { class: "muted small" }, Math.round((j.progress || 0) * (j.progress <= 1 ? 100 : 1)) + "% · " + when(j.updated_at))));
        });
      }).catch(function (e) { tiles.replaceChildren(h("p", { class: "error" }, e.message || "Could not load the dashboard")); });
    }

    function loadReports() {
      return restRaw("/api/admin/reports").then(function (d) {
        reportsCard.replaceChildren(h("h2", null, "Reports"));
        var open = (d.reports || []).filter(function (r) { return r.status === "open"; });
        if (!open.length) reportsCard.append(h("p", { class: "muted" }, "No open reports."));
        open.forEach(function (r) {
          function resolve(action) {
            restRaw("/api/admin/reports/" + encodeURIComponent(r.id) + "/resolve", { method: "POST",
              headers: { "content-type": "application/json" }, body: JSON.stringify({ action: action }) })
              .then(function () { toast("Report resolved", "ok"); loadReports(); loadOverview(); })
              .catch(function (e) { toast(e.message, "error"); });
          }
          reportsCard.append(h("div", { class: "row-item" },
            h("span", { style: "flex:1" }, r.target_type + " · " + (r.reason || "no reason given") + " · " + when(r.created_at)),
            btn("Hide", "close", { class: "btn btn-ghost btn-small", onclick: function () { resolve("hide"); } }),
            btn("Allow", "check", { class: "btn btn-ghost btn-small", onclick: function () { resolve("allow"); } })));
        });
      }).catch(function (e) { reportsCard.replaceChildren(h("h2", null, "Reports"), h("p", { class: "error" }, e.message)); });
    }

    function loadUsers() {
      return restRaw("/api/admin/users").then(function (d) {
        usersCard.replaceChildren(h("h2", null, "Accounts"));
        (d.users || []).forEach(function (u) {
          function act(action, body, msg) {
            post("/api/admin/users/" + encodeURIComponent(u.id) + "/" + action, body)
              .then(function () { toast(msg, "ok"); loadUsers(); })
              .catch(function (e) { toast(e.message, "error"); });
          }
          var actions = h("span", { style: "display:flex;gap:.4rem;flex-wrap:wrap" });
          if (u.status === "pending") actions.append(btn("Approve", "check", { class: "btn btn-primary btn-small", onclick: function () { act("approve", {}, "Approved"); } }));
          if (u.status === "disabled") actions.append(btn("Enable", "check", { class: "btn btn-ghost btn-small", onclick: function () { act("enable", {}, "Enabled"); } }));
          if (u.status === "active" && !u.you) actions.append(btn("Disable", "close", { class: "btn btn-ghost btn-small", onclick: function () {
            if (confirm("Disable " + (u.name || u.username) + "? They are signed out everywhere.")) act("disable", {}, "Disabled"); } }));
          actions.append(btn("Reset password", "refresh", { class: "btn btn-ghost btn-small", onclick: function () {
            var np = prompt("New password for " + (u.name || u.username) + " (10+ characters):");
            if (np) act("reset-password", { password: np }, "Password changed"); } }));
          usersCard.append(h("div", { class: "row-item", style: "flex-wrap:wrap" },
            h("span", { style: "flex:1;min-width:10rem" }, (u.name || u.username || u.id) + (u.you ? " (you)" : "") + (u.status !== "active" ? " · " + u.status : "")),
            h("span", { class: "muted small" }, "last sign-in " + when(u.last_login_at)), actions));
        });
      }).catch(function (e) { usersCard.replaceChildren(h("h2", null, "Accounts"), h("p", { class: "error" }, e.message)); });
    }

    buildCreate(); loadSettings();
    loadOverview(); loadReports(); loadUsers();
  }

  // ------------------------------------------------------------------ settings

  // ------------------------------------------------------------- onboarding (v49)

  /** First-time personalization — a 5-step, fully optional wizard.
   *  Every answer persists per PROFILE (SaveOnboardingStep), progress is
   *  resumable, every step is skippable, and existing ratings/history are
   *  never overwritten. Re-openable from Settings ("Personalize my
   *  recommendations") at any time. */
  function renderOnboarding(seq) {
    var content = h("div", null, h("h1", null, t("onboard_title", "Personalize Niva")));
    shell(content, "settings");

    var profileId = state.activeProfile;
    var answers = {
      genres: [], dislikedGenres: [], genreNames: {},
      watchType: "", experience: "", priorities: "",
      eras: "", languages: [], runtime: "",
      picks: { liked: [], disliked: [], notInterested: [] },
    };
    var stepNames = ["welcome", "genres", "questions", "titles", "review"];
    var STEPS = [
      t("ob_step_welcome", "Welcome"),
      t("ob_step_genres", "Genres"),
      t("ob_step_questions", "Taste"),
      t("ob_step_titles", "Quick picks"),
      t("ob_step_review", "Done"),
    ];
    var current = 0;

    var progress = h("div", { class: "onb-progress", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": String(STEPS.length), "aria-valuenow": "0" });
    var body = h("div", { class: "onb-body", "aria-live": "polite" });

    content.append(
      h("p", { class: "muted small" }, t("onboard_sub", "A few quick choices — skip anything. This tunes recommendations for THIS profile only.")),
      progress,
      body,
    );

    function focusMain() {
      var heading = body.querySelector("h2");
      if (heading) heading.setAttribute("tabindex", "-1");
      if (heading) heading.focus({ preventScroll: false });
    }

    function show(stepIndex) {
      current = Math.max(0, Math.min(stepIndex, STEPS.length - 1));
      progress.setAttribute("aria-valuenow", String(current + 1));
      progress.replaceChildren(STEPS.map(function (label, i) {
        return h("span", { class: "onb-step" + (i < current ? " done" : i === current ? " now" : "") }, label);
      }));
      [renderWelcome, renderGenres, renderQuestions, renderTitles, renderReview][current](body);
      focusMain();
    }

    function saveStep(step) {
      rpc("SaveOnboardingStep", { profileId: profileId, step: step, answers: answers })
        .catch(function () { /* resumable later; never block the flow */ });
    }

    function chipGrid(options, selected, onToggle, opts) {
      opts = opts || {};
      var wrap = h("div", { class: "onb-chipgrid", role: opts.multi ? "group" : "radiogroup", "aria-label": opts.label || "" });
      options.forEach(function (opt) {
        var on = selected.indexOf(opt.value) >= 0;
        var b = h("button", {
          type: "button",
          class: "chip onb-chip" + (on ? " on" : ""),
          role: opts.multi ? "checkbox" : "radio",
          "aria-checked": on ? "true" : "false",
        }, opt.label);
        b.addEventListener("click", function () {
          var idx = selected.indexOf(opt.value);
          if (opts.multi) {
            if (idx >= 0) selected.splice(idx, 1);
            else selected.push(opt.value);
          } else {
            if (idx >= 0) selected.splice(idx, 1);
            else { selected.length = 0; selected.push(opt.value); }
          }
          var nowOn = selected.indexOf(opt.value) >= 0;
          b.classList.toggle("on", nowOn);
          b.setAttribute("aria-checked", nowOn ? "true" : "false");
          if (onToggle) onToggle(opt.value, nowOn);
        });
        wrap.append(b);
      });
      return wrap;
    }

    // ---- step 1: welcome ------------------------------------------------
    function renderWelcome(host) {
      host.replaceChildren(
        h("div", { class: "card onb-hero" },
          h("h2", null, t("onboard_hero", "Let's discover what you love.")),
          h("p", null, t("onboard_intro", "Answer a few quick questions and pick a few posters — Niva builds a taste profile and recommends movies and series that match it. It takes about a minute, every step is skippable, and nothing here touches your ratings or history.")),
          h("div", { style: "display:flex;gap:.6rem;flex-wrap:wrap;margin-top:1rem" },
            btn(t("onboard_start", "Start personalizing"), "spark", { class: "btn btn-primary", onclick: function () { show(1); saveStep("genres"); } }),
            btn(t("onboard_skip", "Skip for now"), "close", { class: "btn btn-ghost", onclick: function () { location.hash = "#/home"; } }))),
      );
    }

    // ---- step 2: genres -------------------------------------------------
    function renderGenres(host) {
      var likedBox = h("div", { class: "onb-chipwrap", role: "group", "aria-label": t("ob_genres_like", "Genres you love") });
      var dislikedBox = h("div", { class: "onb-chipwrap", role: "group", "aria-label": t("ob_genres_dislike", "Not interested in") });
      var status = h("p", { class: "muted small" }, t("ob_loading_genres", "Loading genres…"));
      host.replaceChildren(
        h("div", { class: "card" },
          h("h2", null, t("ob_genres_title", "What do you love watching?")),
          h("p", { class: "muted small" }, t("ob_genres_help", "Pick as many as you like — the first row powers recommendations, the second mutes genres you never want pushed.")),
          status, likedBox,
          h("h3", { style: "margin-top:1.2rem" }, t("ob_genres_dislike", "Not interested in (optional)")),
          dislikedBox,
          h("div", { style: "display:flex;gap:.6rem;margin-top:1.2rem;flex-wrap:wrap" },
            btn(t("back", "Back"), "close", { class: "btn btn-ghost", onclick: function () { show(0); } }),
            btn(t("continue", "Continue"), "check", { class: "btn btn-primary", onclick: function () { saveStep("questions"); show(2); } }))),
      );
      rpc("ListGenres", {})
        .then(function (g) {
          var seen = {};
          var movieGenres = (g.movie || []).filter(function (x) { seen[x.id] = 1; return true; });
          (g.tv || []).forEach(function (x) { if (!seen[x.id]) movieGenres.push(x); });
          var names = {};
          movieGenres.forEach(function (x) { names[String(x.id)] = x.name; });
          answers.genreNames = names;
          var opts = movieGenres.map(function (x) { return { value: String(x.id), label: x.name }; });
          status.remove();
          likedBox.append(chipGrid(opts, answers.genres, null, { multi: true, label: t("ob_genres_like", "Genres you love") }));
          dislikedBox.append(chipGrid(opts, answers.dislikedGenres, null, { multi: true, label: t("ob_genres_dislike", "Not interested in") }));
        })
        .catch(function () {
          status.textContent = t("ob_genres_offline", "Genres unavailable right now — you can still continue.");
        });
    }

    // ---- step 3: taste questions ---------------------------------------
    function renderQuestions(host) {
      var languages = [
        ["en", "English"], ["ja", "Japanese"], ["ko", "Korean"], ["es", "Spanish"],
        ["fr", "French"], ["de", "German"], ["hi", "Hindi"], ["zh", "Chinese"],
        ["it", "Italian"], ["tr", "Turkish"], ["fa", "Persian"], ["ar", "Arabic"],
      ];
      var langSel = answers.languages;
      host.replaceChildren(
        h("div", { class: "card" },
          h("h2", null, t("ob_questions_title", "A few quick questions")),
          q(t("ob_q_watch", "What do you usually want to watch?"), chipGrid([
            { value: "movies", label: t("ob_movies", "Movies") },
            { value: "tv", label: t("ob_tv", "TV series") },
            { value: "animation", label: t("ob_animation", "Anime & animation") },
            { value: "mixed", label: t("ob_mixed", "A mixture of everything") },
          ], answers.watchType === "" ? [] : [answers.watchType], function (v, on) { answers.watchType = on ? v : ""; }, { label: t("ob_q_watch", "What do you usually want to watch?") })),
          q(t("ob_q_experience", "What kind of experience do you enjoy?"), chipGrid([
            { value: "exciting", label: t("ob_exp_exciting", "Exciting and action-packed") },
            { value: "thoughtful", label: t("ob_exp_thoughtful", "Deep and thought-provoking") },
            { value: "dark", label: t("ob_exp_dark", "Dark and mysterious") },
            { value: "emotional", label: t("ob_exp_emotional", "Emotional and dramatic") },
            { value: "relaxing", label: t("ob_exp_relaxing", "Relaxing and comforting") },
            { value: "funny", label: t("ob_exp_funny", "Funny and lighthearted") },
            { value: "epic", label: t("ob_exp_epic", "Epic and adventurous") },
          ], answers.experience === "" ? [] : [answers.experience], function (v, on) { answers.experience = on ? v : ""; }, { label: "Experience" })),
          q(t("ob_q_matters", "What matters most to you?"), chipGrid([
            { value: "story", label: t("ob_pr_story", "Story and writing") },
            { value: "characters", label: t("ob_pr_characters", "Characters") },
            { value: "visuals", label: t("ob_pr_visuals", "Visuals and cinematography") },
            { value: "world", label: t("ob_pr_world", "World-building") },
            { value: "action", label: t("ob_pr_action", "Action and excitement") },
            { value: "realism", label: t("ob_pr_realism", "Realism and historical accuracy") },
          ], answers.priorities === "" ? [] : [answers.priorities], function (v, on) { answers.priorities = on ? v : ""; }, { label: "What matters most" })),
          q(t("ob_q_eras", "How do you feel about older titles?"), chipGrid([
            { value: "new", label: t("ob_era_new", "Mostly new releases") },
            { value: "mix", label: t("ob_era_mix", "A mix of new and classic") },
            { value: "classic", label: t("ob_era_classic", "I love older classics") },
          ], answers.eras === "" ? [] : [answers.eras], function (v, on) { answers.eras = on ? v : ""; }, { label: "Era preference" })),
          q(t("ob_q_lang", "Languages you enjoy (optional)"), chipGrid(
            languages.map(function (l) { return { value: l[0], label: l[1] }; }),
            langSel, null, { multi: true, label: "Languages" })),
          q(t("ob_q_runtime", "How long should a movie usually be?"), chipGrid([
            { value: "short", label: t("ob_rt_short", "Short — under 80 minutes") },
            { value: "standard", label: t("ob_rt_standard", "Around 90–120 minutes") },
            { value: "long", label: t("ob_rt_long", "Long movies are fine") },
            { value: "", label: t("ob_rt_any", "No preference") },
          ], answers.runtime === "" ? [] : [answers.runtime], function (v, on) { answers.runtime = on ? v : ""; }, { label: "Runtime" })),
          h("p", { class: "muted small" }, t("ob_q_optional", "Every question is optional — skip anything that doesn't fit.")),
          h("div", { style: "display:flex;gap:.6rem;margin-top:1.2rem;flex-wrap:wrap" },
            btn(t("back", "Back"), "close", { class: "btn btn-ghost", onclick: function () { show(1); } }),
            btn(t("continue", "Continue"), "check", { class: "btn btn-primary", onclick: function () { saveStep("titles"); show(3); } }))),
      );
    }

    function q(titleText, control) {
      return h("div", { class: "onb-question" }, h("h3", null, titleText), control);
    }

    // ---- step 4: poster-card taste discovery ----------------------------
    function renderTitles(host) {
      var grid = h("div", { class: "row-scroll onb-posters", role: "list", tabindex: "0" });
      var status = h("p", { class: "muted small" }, t("ob_loading_titles", "Finding titles that match your picks…"));
      host.replaceChildren(
        h("div", { class: "card" },
          h("h2", null, t("ob_titles_title", "Tap what you like — skip what you don't")),
          h("p", { class: "muted small" }, t("ob_titles_help", "These are starting points across your genres, not just the obvious hits. Every tap is a strong signal; skipping is fine.")),
          status, grid,
          h("div", { style: "display:flex;gap:.6rem;margin-top:1.2rem;flex-wrap:wrap" },
            btn(t("back", "Back"), "close", { class: "btn btn-ghost", onclick: function () { show(2); } }),
            btn(t("continue", "Continue"), "check", { class: "btn btn-primary", onclick: function () { saveStep("review"); show(4); } }))),
      );
      rpc("ListOnboardingTitles", { profileId: profileId, genres: answers.genres })
        .then(function (r) {
          status.remove();
          (r.items || []).slice(0, 18).forEach(function (item, idx) {
            grid.append(onboardPoster(item, idx));
          });
          if (!(r.items || []).length) status.textContent = t("ob_titles_none", "No discovery titles available right now — you can continue, it's optional.");
        })
        .catch(function () {
          status.textContent = t("ob_titles_none", "No discovery titles available right now — you can continue, it's optional.");
        });
    }

    function onboardPoster(item, idx) {
      var feedback = "";
      var card = h("article", { class: "tile onb-poster", role: "listitem" });
      var art = h("div", { class: "onb-art", "aria-hidden": "true" });
      if (item.poster) {
        var img = h("img", { src: item.poster, alt: "", loading: idx < 4 ? "eager" : "lazy", decoding: "async", width: "185", height: "278" });
        img.addEventListener("error", function () { art.replaceChildren(h("div", { class: "onb-fallback" }, initialsOf(item.name))); });
        art.append(img);
      } else art.append(h("div", { class: "onb-fallback" }, initialsOf(item.name)));
      var title = h("div", { class: "tile-title" }, item.name + (item.year ? "  (" + item.year + ")" : ""));
      var kindChip = chip(item.kind === "tv" ? t("kind_series", "Series") : t("kind_movie", "Movie"), "accent");
      var actions = h("div", { class: "tile-actions onb-actions" });
      function mark(kind, label, cls, iconName) {
        return btn(label, iconName, {
          class: "btn btn-ghost btn-small" + (feedback === kind ? " onb-on" : ""),
          onclick: function () {
            feedback = feedback === kind ? "" : kind;
            Array.prototype.forEach.call(actions.querySelectorAll("button"), function (b) { b.classList.remove("onb-on"); });
            if (feedback) b.classList.add("onb-on");
            var listMap = { like: "liked", dislike: "disliked", notInterested: "notInterested", skip: "skip" };
            if (kind === "skip") {
              card.style.opacity = "0.35";
              return;
            }
            var list = (answers.picks || (answers.picks = { liked: [], disliked: [], notInterested: [] }));
            var arr = list[listMap[kind]] || (list[listMap[kind]] = []);
            if (feedback) {
              if (arr.indexOf(keyOf(item)) < 0) arr.push(keyOf(item));
              // One title = one verdict: picking a side clears the others.
              ["liked", "disliked", "notInterested"].forEach(function (k) {
                if (k !== listMap[kind]) list[k] = (list[k] || []).filter(function (x) { return x !== keyOf(item); });
              });
              rpc("RecordTasteFeedback", { profileId: profileId, titleId: keyOf(item), action: kind === "notInterested" ? "not_interested" : kind })
                .catch(function () { /* signal also stored in answers */ });
            } else {
              list[listMap[kind]] = (list[listMap[kind]] || []).filter(function (x) { return x !== keyOf(item); });
            }
          },
        });
      }
      actions.append(
        mark("like", t("ob_like", "Like"), "", "heart"),
        mark("dislike", t("ob_dislike", "Dislike"), "", "close"),
        mark("notInterested", t("ob_not_interested", "Not interested"), "", "eye"),
        mark("skip", t("ob_skip_card", "Skip"), "", "chevronRight"),
      );
      card.append(art, h("div", { class: "tile-body" }, title, h("div", { class: "tile-meta" }, kindChip)), actions);
      return card;
    }

    function keyOf(item) {
      // TMDB discovery cards key by tmdb:kind:id; seed fallbacks by IMDb id.
      return item.tmdbId ? "tmdb:" + item.kind + ":" + item.tmdbId : (item.imdbId || "tmdb:" + item.kind + ":" + item.name);
    }

    function initialsOf(name) {
      return String(name || "?").split(/\s+/).slice(0, 2).map(function (w) { return w.slice(0, 1).toUpperCase(); }).join("");
    }

    // ---- step 5: review + initial recommendations -----------------------
    function renderReview(host) {
      var summary = h("ul", { class: "muted small" });
      if (answers.genres.length) {
        summary.append(h("li", null, t("ob_sum_genres", "Loves") + ": " + answers.genres.map(function (g) { return answers.genreNames[g] || g; }).join(", ")));
      }
      if (answers.watchType) summary.append(h("li", null, t("ob_sum_type", "Watches") + ": " + answers.watchType));
      if (answers.experience) summary.append(h("li", null, t("ob_sum_experience", "Mood") + ": " + answers.experience));
      var picks = answers.picks || {};
      var nSignals = (picks.liked || []).length + (picks.disliked || []).length + (picks.notInterested || []).length;
      if (nSignals) summary.append(h("li", null, nSignals + " " + t("ob_sum_signals", "title picks recorded")));

      var resultShelf = h("div", { class: "row-scroll", role: "list", tabindex: "0" });
      var finishStatus = h("p", { class: "muted small" }, t("ob_generating", "Building your first recommendations…"));
      host.replaceChildren(
        h("div", { class: "card" },
          h("h2", null, t("ob_review_title", "Here's what Niva learned")),
          summary,
          btn(t("ob_adjust", "Adjust my answers"), "settings", { class: "btn btn-ghost btn-small", onclick: function () { show(1); } }),
          h("h3", { style: "margin-top:1.2rem" }, t("ob_first_recs", "First recommendations for you")),
          finishStatus, resultShelf,
          h("div", { style: "display:flex;gap:.6rem;margin-top:1.2rem;flex-wrap:wrap" },
            btn(t("ob_finish", "Finish"), "check", { class: "btn btn-primary", onclick: function () { location.hash = "#/home"; } })),
        ),
      );
      rpc("CompleteOnboarding", { profileId: profileId, answers: answers })
        .then(function (r) {
          finishStatus.textContent = t("ob_learned", "Niva saved this profile's taste. These picks improve automatically as you watch.");
          (r.items || []).slice(0, 12).forEach(function (item) {
            resultShelf.append(initialRecTile(item));
          });
          if (!(r.items || []).length) finishStatus.textContent = t("ob_learned_empty", "Preferences saved. Your home shelf personalizes as the library metadata enriches.");
        })
        .catch(function () {
          finishStatus.textContent = t("ob_learned", "Niva saved this profile's taste. These picks improve automatically as you watch.");
        });
    }

    function initialRecTile(item) {
      var localKnown = state.titles ? findTitle(state.titles, item.titleId) : null;
      var linkHash = localKnown ? "#/title/" + item.titleId : (item.imdbId ? "#/catalog/" + item.imdbId : null);
      var art = h("div", { class: "onb-art" });
      if (item.poster) {
        art.append(h("img", { src: item.poster, alt: "", loading: "lazy", decoding: "async" }));
      } else art.append(h("div", { class: "onb-fallback" }, initialsOf(item.name)));
      if (linkHash) {
        art.style.cursor = "pointer";
        art.addEventListener("click", function () { location.hash = linkHash; });
      }
      var reason = h("div", { class: "tile-meta" }, chip(item.reason || t("ob_picked", "Picked for you"), "accent"));
      return h("article", { class: "tile tile-slim" },
        art,
        h("div", { class: "tile-body" },
          h("div", { class: "tile-title", style: linkHash ? "cursor:pointer" : "", onclick: linkHash ? function () { location.hash = linkHash; } : null }, item.name + (item.year ? "  (" + item.year + ")" : "")),
          reason),
        item.imdbId ? h("div", { class: "tile-actions" }, btn(t("details", "Details"), "info", { class: "btn btn-ghost btn-small", onclick: function () { if (linkHash) location.hash = linkHash; } })) : null);
    }

    // Resume: load any saved progress, then open the matching step.
    rpc("GetOnboardingState", { profileId: profileId })
      .then(function (st) {
        if (st && st.answers && typeof st.answers === "object") {
          Object.keys(answers).forEach(function (k) {
            if (st.answers[k] !== undefined && st.answers[k] !== null) answers[k] = st.answers[k];
          });
        }
        var idx = 0;
        if (st && st.started && !st.completed) idx = Math.max(0, stepNames.indexOf(st.step));
        if (st && st.completed) idx = 0; // re-run allowed — start fresh visually
        show(idx);
      })
      .catch(function () { show(0); });
  }

  function renderSettings() {
    var content = h("div", null, h("h1", null, t("settings")), h("p", { class: "muted small" }, "Interface version 49"));
    shell(content, "settings");

    // Service-connect callbacks land on #/settings?connected=… / ?connect_error=…
    var rq = parseRoute().query;
    if (rq.get("connected") === "github") toast("GitHub connected ✓ — jobs will dispatch with your account", "ok");
    if (rq.get("connect_error")) {
      // v16: human sentences instead of raw snake_case codes.
      var why = {
        sign_in_first: "your session expired — sign in again, then retry",
        ticket_expired: "the connect link expired — press the button again",
        state_mismatch: "the provider returned an unexpected state — try once more",
        github_not_configured: "the server has no GITHUB_CLIENT_ID yet (add it to the deploy secrets)",
        exchange_failed: "the authorization code could not be exchanged",
        verify_failed: "GitHub rejected the new token — try again",
        redirect_uri_mismatch: "the OAuth app has the wrong callback URL registered",
      };
      var code = rq.get("connect_error");
      toast("Connect failed: " + (why[code] || code.replace(/_/g, " ")) + ".", "error");
    }
    if (rq.get("connected") || rq.get("connect_error")) {
      history.replaceState(null, "", location.pathname + "#/settings");
    }

    var profilesBox = h("div", { class: "row-list" });
    var profileSelect = h("select", { "aria-label": "Active profile" });

    function refreshProfileUI() {
      profilesBox.replaceChildren();
      profileSelect.replaceChildren();
      // v53: every account now has a real "Main" profile from signup. Only an
      // old account with an empty list shows the synthetic fallback row.
      if (!state.profiles.length) {
        profilesBox.append(profileRow("", "Main", "adult"));
        profileSelect.append(h("option", { value: "" }, "Main"));
      }
      state.profiles.forEach(function (p) {
        profilesBox.append(profileRow(p.id, p.name, p.kind || (p.isKid ? "kids" : "adult"), p.pinLocked));
      });
      state.profiles.forEach(function (p) {
        profileSelect.append(h("option", { value: p.id, selected: state.activeProfile === p.id }, p.name + (p.kind === "kids" ? " (kid)" : p.kind === "moral" ? " (moral)" : "")));
      });
      // A stale saved id (deleted profile, or "" from before v53) falls back to
      // the default profile.
      if (state.profiles.length && !state.profiles.some(function (p) { return p.id === state.activeProfile; })) {
        setActiveProfile(state.profiles[0].id);
        profileSelect.value = state.profiles[0].id;
      }
    }

    function profileRow(id, name, kind, pinLocked) {
      var actions = h("div", { class: "tile-meta" });
      if (id) {
        if (pinLocked) {
          actions.append(btn("Switch (PIN)", "user", {
            class: "btn btn-ghost btn-small",
            onclick: function () { switchWithPin(id, name); },
          }));
        }
        actions.append(btn("PIN", "shield", {
          class: "btn btn-ghost btn-small",
          onclick: function () { pinDialog(id, pinLocked); },
        }));
        actions.append(btn("Public", "user", {
          class: "btn btn-ghost btn-small",
          onclick: function () { visibilityDialog(id, name); },
        }));
        actions.append(btn("Delete", "close", {
          class: "btn btn-danger btn-small",
          onclick: async function () {
            try {
              await rpc("DeleteProfile", { id: id });
              state.profiles = state.profiles.filter(function (p) { return p.id !== id; });
              if (state.activeProfile === id) setActiveProfile("");
              toast("Profile deleted", "ok");
              refreshProfileUI();
            } catch (err) { toast(err.message || "delete failed", "error"); }
          },
        }));
      }
      return h(
        "div",
        { class: "row-item" },
        h("div", { class: "row-main" },
          h("div", { class: "row-title" }, name || "Main"),
          h("div", { class: "tile-meta" }, kind === "kids" ? chip("kid mode", "accent", "kid") : kind === "moral" ? chip("moral mode", "accent") : chip(id ? "profile" : "default"), pinLocked ? chip("PIN", "warn") : null)),
        actions,
      );
    }

    function switchWithPin(id, name) {
      var input = h("input", { type: "password", inputmode: "numeric", placeholder: "PIN", "aria-label": "PIN" });
      var dlg = h("div", { class: "card", style: "max-width:420px;margin:1rem auto" },
        h("h3", null, "Switch to " + name),
        h("div", { class: "field" }, h("label", null, "PIN"), input),
        btn("Switch", "user", {
          class: "btn btn-primary",
          onclick: function () {
            rpc("SwitchProfile", { id: id, pin: input.value })
              .then(function () {
                setActiveProfile(id);
                dlg.remove();
                toast("Switched to " + name, "ok");
                route();
              })
              .catch(function (e) { toast(e.message, "error"); });
          },
        }));
      content.prepend(dlg);
      input.focus();
    }

    function pinDialog(id, hasPin) {
      var current = hasPin ? h("input", { type: "password", inputmode: "numeric", placeholder: "Current PIN" }) : null;
      var next = h("input", { type: "password", inputmode: "numeric", placeholder: "New PIN (4-8 digits)" });
      var dlg = h("div", { class: "card", style: "max-width:420px;margin:1rem auto" },
        h("h3", null, hasPin ? "Change PIN" : "Set a PIN"),
        current ? h("div", { class: "field" }, h("label", null, "Current PIN"), current) : null,
        h("div", { class: "field" }, h("label", null, "New PIN"), next),
        h("div", { style: "display:flex;gap:.5rem" },
          btn("Save", "shield", {
            class: "btn btn-primary",
            onclick: function () {
              rpc("SetProfilePin", { id: id, pin: next.value, currentPin: current ? current.value : "" })
                .then(function () { dlg.remove(); toast("PIN saved ✓", "ok"); loadProfiles(); })
                .catch(function (e) { toast(e.message, "error"); });
            },
          }),
          hasPin ? btn("Remove PIN", "close", {
            class: "btn btn-ghost",
            onclick: function () {
              rpc("SetProfilePin", { id: id, pin: "", currentPin: current ? current.value : "" })
                .then(function () { dlg.remove(); toast("PIN removed", "ok"); loadProfiles(); })
                .catch(function (e) { toast(e.message, "error"); });
            },
          }) : null));
      content.prepend(dlg);
    }

    function visibilityDialog(id, name) {
      var handleInput = h("input", { type: "text", placeholder: "public-username", value: (state.profiles.find(function (p) { return p.id === id; }) || {}).publicUsername || "" });
      var dlg = h("div", { class: "card", style: "max-width:420px;margin:1rem auto" },
        h("h3", null, t("public_profile")),
        h("p", { class: "muted small" }, "Opt-in. Public visitors see your display name, public favorites, shared playlists and badges — never your watch history."),
        h("div", { class: "field" }, h("label", null, "Public username"), handleInput),
        h("div", { style: "display:flex;gap:.5rem" },
          btn(t("go_public"), "user", {
            class: "btn btn-primary",
            onclick: function () {
              rpc("SetProfileVisibility", { id: id, visibility: "public", publicUsername: handleInput.value })
                .then(function (r) { dlg.remove(); toast("Public at /u/" + r.publicUsername, "ok"); loadProfiles(); })
                .catch(function (e) { toast(e.message, "error"); });
            },
          }),
          btn(t("go_private"), "shield", {
            class: "btn btn-ghost",
            onclick: function () {
              rpc("SetProfileVisibility", { id: id, visibility: "private" })
                .then(function () { dlg.remove(); toast("Profile is private", "ok"); loadProfiles(); })
                .catch(function (e) { toast(e.message, "error"); });
            },
          })));
      content.prepend(dlg);
    }

    var nameInput = h("input", { type: "text", placeholder: "Profile name", "aria-label": "New profile name" });
    var kindSelect = h("select", { "aria-label": "Profile kind" },
      h("option", { value: "adult" }, "Adult"),
      h("option", { value: "kids" }, "Kid (gated)"),
      h("option", { value: "moral" }, "Moral (gated)"));
    var addBtn = btn("Create profile", "users", {
      onclick: async function () {
        var name = nameInput.value.trim();
        if (!name) { toast("Give the profile a name", "error"); return; }
        try {
          var p = await rpc("CreateProfile", { name: name, kind: kindSelect.value, isKid: kindSelect.value === "kids" });
          state.profiles.push(p);
          nameInput.value = "";
          toast("Profile created", "ok");
          refreshProfileUI();
          onboardPicks(p);
        } catch (err) { toast(err.message || "create failed", "error"); }
      },
    });

    function onboardPicks(profile) {
      var box = h("div", { class: "card", style: "margin:1rem 0" },
        h("h3", null, "Pick 5–10 titles " + profile.name + " loves"),
        h("p", { class: "muted small" }, "These seed day-one recommendations."),
        h("div", { class: "tile-meta", id: "onboard-picks" }),
        btn("Save picks", "star", {
          class: "btn btn-primary",
          onclick: function () {
            var picks = Array.prototype.map.call(box.querySelectorAll("[data-pick]"), function (el) { return el.dataset.pick; });
            rpc("SeedProfile", { profileId: profile.id, picks: picks })
              .then(function (r) { box.remove(); toast(r.seeded + " picks saved ✓", "ok"); })
              .catch(function (e) { toast(e.message, "error"); });
          },
        }));
      content.append(box);
      rpc("ListTitles", { limit: 40 }).then(function (data) {
        var holder = box.querySelector("#onboard-picks");
        (data.titles || []).forEach(function (tt) {
          var c = chip(tt.name, "");
          c.dataset.pick = tt.id;
          c.setAttribute("role", "button");
          c.tabIndex = 0;
          c.addEventListener("click", function () { c.classList.toggle("on"); });
          holder.append(c);
        });
      }).catch(function () { /* picks optional */ });
    }

    profileSelect.addEventListener("change", function () {
      var target = state.profiles.find(function (p) { return p.id === profileSelect.value; });
      if (target && target.pinLocked) {
        switchWithPin(target.id, target.name);
        return;
      }
      setActiveProfile(profileSelect.value);
      toast("Active profile: " + (profileSelect.value ? profileSelect.selectedOptions[0].textContent : "Main"), "ok");
    });

    async function loadProfiles() {
      try {
        var data = await loadSession();
        if (data) refreshProfileUI();
      } catch (e) { /* keep current */ }
    }

    var userCard = h("div", { class: "card", style: "margin-bottom:1rem" },
      h("h2", null, t("account")),
      h("p", null, state.user ? [state.user.name || state.user.username, state.user.email].filter(Boolean).join(" · ") : ""),
      h("div", { class: "field" }, h("label", null, "Active profile"), profileSelect),
    );

    // ---- v49: personalization (recommendations) ---------------------------
    var tasteSummary = h("p", { class: "muted small" }, "…");
    var personalizeCard = h("div", { class: "card", style: "margin-bottom:1rem" },
      h("h2", null, t("personalize", "Recommendations")),
      tasteSummary,
      h("div", { style: "display:flex;gap:.5rem;flex-wrap:wrap;margin-top:.6rem" },
        btn(t("personalize_open", "Personalize my recommendations"), "spark", {
          class: "btn btn-primary btn-small",
          onclick: function () { location.hash = "#/onboarding"; },
        }),
        btn(t("personalize_reset", "Reset personalization"), "refresh", {
          class: "btn btn-ghost btn-small",
          onclick: function () {
            if (!confirm(t("personalize_reset_help", "Re-run the taste wizard? Your ratings and watch history are NOT touched."))) return;
            rpc("ResetOnboarding", { profileId: state.activeProfile, keepAnswers: false })
              .then(function () { toast(t("personalize_reset_done", "Personalization reset — the wizard reopened"), "ok"); location.hash = "#/onboarding"; })
              .catch(function (e) { toast(e.message, "error"); });
          },
        })));
    rpc("GetTasteProfile", { profileId: state.activeProfile })
      .then(function (tp) {
        if (!tp || !tp.exists) {
          tasteSummary.textContent = tp && tp.onboardingCompleted
            ? t("taste_rebuilding", "Taste profile is rebuilding — check back in a minute.")
            : t("taste_none", "No taste profile yet. Personalize recommendations for this profile.");
          return;
        }
        var top = (tp.topGenres || []).slice(0, 4).map(function (g) { return g.name; }).join(", ");
        tasteSummary.textContent = (top
          ? t("taste_top", "Top genres") + ": " + top + " · "
          : "") +
          t("taste_confidence", "confidence") + " " + Math.round((tp.confidence || 0) * 100) + "%" +
          (tp.onboardingCompleted ? " · " + t("taste_onboarded", "onboarding complete") : "");
      })
      .catch(function () { tasteSummary.textContent = ""; });

    var adminCard = null;
    if (isAdminUser()) {
      adminCard = h("div", { class: "card", style: "margin-bottom:1rem" },
        h("h2", null, "Admin"),
        h("p", { class: "muted small" }, "You are the library admin: users, storage, jobs and reports live in the dashboard."),
        h("a", { class: "btn btn-primary btn-small", href: "#/admin" }, "Open admin dashboard"));
    }

    // ---- connected services (Connect to Google / Connect to GitHub) ------
    // Platform sign-in is username + password; Google and GitHub are services
    // the account authorizes on the provider's own page — one click, no
    // hand-made tokens. Drive = media storage; GitHub = job runners.
    var servicesCard = h("div", { class: "card", style: "margin-bottom:1rem" },
      h("h2", null, t("services", "Connected services")),
      null);
    var driveSvc = h("p", { class: "svc-status muted" }, "Checking Google Drive…");
    var ghSvc = h("p", { class: "svc-status muted" }, "Checking GitHub…");
    function ext(label, url) {
      return h("p", null, h("a", { href: url, target: "_blank", rel: "noopener", class: "btn btn-ghost btn-small",
        onclick: function (ev) { if (TAURI) { ev.preventDefault(); TAURI.invoke("open_in_browser", { url: url }); } } }, label));
    }
    var GAS_FILES = {
      "Code.gs": [
        "function doGet(e) {",
        "  var store = PropertiesService.getScriptProperties();",
        "  var key = (e && e.parameter.key) || '';",
        "  var saved = store.getProperty('key');",
        "  if (!saved && key.length >= 32) { store.setProperty('key', key); saved = key; }",
        "  var out = saved && key === saved ? { access_token: ScriptApp.getOAuthToken() } : { error: 'wrong key' };",
        "  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);",
        "}",
      ].join("\n"),
      "appsscript.json": JSON.stringify({
        runtimeVersion: "V8",
        oauthScopes: ["https://www.googleapis.com/auth/drive.file"],
        dependencies: { enabledAdvancedServices: [{ userSymbol: "Drive", serviceId: "drive", version: "v3" }] },
        webapp: { executeAs: "USER_DEPLOYING", access: "ANYONE_ANONYMOUS" },
      }, null, 2),
    };
    function copyFile(name) {
      return btn("Copy " + name, "check", { class: "btn btn-ghost btn-small", onclick: function () {
        navigator.clipboard.writeText(GAS_FILES[name]).then(function () { toast(name + " copied", "ok"); })
          .catch(function () { toast("Copy failed", "error"); });
      } });
    }
    var gasInstall = h("div", null,
      h("div", null, ext("Open a new script", "https://script.new")),
      h("p", null, "In Project Settings, tick “Show appsscript.json”. Replace the contents of both files:"),
      copyFile("appsscript.json"), " ", copyFile("Code.gs"));
    function tokenForm(title, steps, fields, path) {
      var inputs = fields.map(function (f) {
        return h("input", { type: f[2], autocomplete: "off", placeholder: f[1], "aria-label": f[1] });
      });
      return h("details", null, h("summary", null, title),
        h("ol", { style: "padding-left:1.2rem;overflow-wrap:anywhere" }, steps.map(function (st) {
          return h("li", { style: "margin:.6rem 0" }, st[0], st[1] ? h("div", null, ext(st[1], st[2])) : null);
        })),
        inputs.map(function (i) { return h("div", { class: "field" }, i); }),
        btn("Save", "check", { class: "btn btn-primary btn-small", onclick: function () {
          var body = {};
          fields.forEach(function (f, n) { body[f[0]] = inputs[n].value.trim(); });
          restJson(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
            .then(function () { toast("Saved and verified", "ok"); renderSettings(); })
            .catch(function (e) { toast(e.message, "error"); });
        } }));
    }
    function repoSetup() {
      var out = h("pre", { class: "small", style: "white-space:pre-wrap;overflow-wrap:anywhere" });
      return h("div", null, btn("Set up repository", "bolt", { class: "btn btn-primary btn-small", onclick: function () {
        out.textContent = "Setting up…";
        restJson("/api/connect/github/setup", { method: "POST" })
          .then(function (r) { out.textContent = r.log.join("\n"); })
          .catch(function (e) { out.textContent = e.message; });
      } }), out);
    }
    var serverGuide = isAdminUser() ? h("details", null, h("summary", null, "Admin: one-time server setup"),
      h("ol", { style: "padding-left:1.2rem;overflow-wrap:anywhere" },
        h("li", null, "In your GitHub repository: Settings → Actions → General → Allow all actions → Save."),
        h("li", null, "Settings → Secrets and variables → Actions: add NIVA_WORKER_URL (this site’s address) and INTERNAL_HMAC_SECRET (a long random password)."),
        h("li", null, "Actions tab → deploy workflow → Run workflow."),
        h("li", null, "Optional, for one-tap install: make the script once, share it as “Anyone with the link: Viewer”, and put its Script ID in gas_template_id in backend/wrangler.jsonc.", copyFile("appsscript.json"), " ", copyFile("Code.gs")))) : null;
    servicesCard.append(serverGuide || "", driveSvc,
      tokenForm("Connect Google Drive (Apps Script)",
        [[gasInstall],
         ["Tap Deploy → New deployment → type “Web app”. Execute as: Me. Who has access: Anyone. Tap Deploy."],
         ["Tap Authorize access and choose your Google account. If Google warns about the app, tap Advanced and continue: it is your own script."],
         ["Copy the Web app URL (it ends in /exec), paste it below and tap Save. On a phone, turn on “Desktop site” if buttons are missing."]],
        [["token", "Web app URL", "password"]], "/api/connect/drive/token"),
      ghSvc,
      repoSetup(),
      tokenForm("How to get your GitHub token",
        [["Open the token page. The name and permission are already filled in.", "Create GitHub token", "https://github.com/settings/personal-access-tokens/new?name=Niva&description=Niva+job+runner&expires_in=90&contents=write&workflows=write&secrets=write&actions=write"],
         ["Choose “Only select repositories” and pick your Niva repository. Contents, Workflows, Secrets and Actions must be “Read and write”."],
         ["Tap Generate token and copy it. It lasts 90 days."],
         ["Paste it below with owner/repository and tap Save."]],
        [["token", "GitHub token", "password"], ["repo", "owner/repository", "text"]], "/api/connect/github/token"));
    restJson("/api/connect").then(function (c) {
      // v17: PER-USER services - every account connects AND disconnects its own
      // Google Drive (storage) and GitHub (runners). Buttons go through
      // connectService(): on the native apps that fetches a one-time connect
      // ticket and opens the provider page in the system browser (the webview
      // holds no cookies). When the server lacks the OAuth client keys
      // (`configured` false - .env.deploy / `npm run go`), the button would
      // only bounce, so we explain instead of bouncing.
      var dConnected = !!(c.drive && c.drive.connected);
      var dConfigured = !c.drive || c.drive.configured !== false;
      driveSvc.replaceChildren(
        h("div", { class: "svc-row" },
          h("span", { class: "svc-name" }, window.icon ? window.icon("cloud") : null, " Google Drive - your media storage"),
          dConnected
            ? h("span", { class: "svc-linked" },
                chip(t("drive_connected", "Connected - your Drive"), "ok", "check"),
                btn(t("disconnect"), "close", {
                  class: "btn btn-danger btn-small",
                  onclick: function () {
                    restJson("/api/connect/drive/disconnect", { method: "POST" })
                      .then(function () { toast(t("drive_disconnected", "Google Drive disconnected - files stay in your Drive; reconnect to stream them again"), "ok"); renderSettings(); })
                      .catch(function (e) { toast(e.message, "error"); });
                  },
                }))
            : h("span", { class: "muted small" }, "Not connected")));
      if (c.drive && c.drive.templateId) gasInstall.replaceChildren(ext("Copy the Niva script", "https://script.google.com/d/" + encodeURIComponent(c.drive.templateId) + "/copy"));
      var gConfigured = !c.github || c.github.configured !== false;
      ghSvc.replaceChildren(
        h("div", { class: "svc-row" },
          h("span", { class: "svc-name" }, window.icon ? window.icon("github") : null, " GitHub - download & subtitle runners"),
          c.github && c.github.connected
            ? h("span", { class: "svc-linked" },
                chip("Connected @" + (c.github.repo || c.github.login || "github") + " ..." + (c.github.last4 || ""), "ok", "check"),
                btn(t("disconnect"), "close", {
                  class: "btn btn-danger btn-small",
                  onclick: function () {
                    restJson("/api/connect/github/disconnect", { method: "POST" })
                      .then(function () { toast("GitHub disconnected", "ok"); renderSettings(); })
                      .catch(function (e) { toast(e.message, "error"); });
                  },
                }))
            : h("span", { class: "muted small" }, "Not connected")));
    }).catch(function () {
      driveSvc.textContent = "Could not load service status (offline?).";
      ghSvc.textContent = "";
    });

    // ---- appearance studio (v50) ------------------------------------------
    var THEMES = [
      ["midnight", "Midnight", "Deep navy · indigo & violet"],
      ["aurora", "Aurora", "Violet night · cyan & lavender"],
      ["sunset", "Sunset", "Warm plum · coral & amber"],
      ["forest", "Forest", "Deep pine · emerald & mint"],
      ["noir", "Noir", "Charcoal · teal & coral"],
      ["daylight", "Daylight", "Light · blue & orange"],
      ["matcha", "Matcha", "Deep green · lime & rose"],
    ];
    var appearanceCard = h("div", { class: "card appearance-card", style: "margin-bottom:1rem" },
      h("h2", null, "Appearance Studio"),
      h("p", { class: "muted small" }, "Theme, accent, density, poster size, shape, text size and motion. Every control applies to all screens and persists on this device."));
    var swatches = h("div", { class: "swatch-row theme-cards", role: "radiogroup", "aria-label": t("appearance", "Appearance") });
    THEMES.forEach(function (th) {
      var on = (localStorage.getItem("niva.theme") || "midnight") === th[0];
      var b = h("button", {
        class: "swatch" + (on ? " on" : ""),
        type: "button",
        role: "radio",
        "aria-checked": on ? "true" : "false",
        title: th[2],
        dataset: { theme: th[0] },
      }, h("span", { class: "theme-preview theme-dot-" + th[0] }, h("span", { class: "theme-preview-bar" })), h("span", { class: "theme-name" }, th[1]), h("span", { class: "muted small" }, th[2]));
      b.addEventListener("click", function () {
        applyTheme(th[0]);
        swatches.querySelectorAll(".swatch").forEach(function (s) {
          var active = s.dataset.theme === th[0];
          s.classList.toggle("on", active);
          s.setAttribute("aria-checked", active ? "true" : "false");
        });
      });
      swatches.append(b);
    });

    var prefs = loadAppearance();
    var accentMsg = h("span", { class: "muted small", role: "status", "aria-live": "polite" });
    function commit(patch) {
      prefs = Object.assign({}, prefs, patch);
      var ok = applyAppearance(prefs);
      try { localStorage.setItem(APPEARANCE_KEY, JSON.stringify(ok ? prefs : Object.assign({}, prefs, { accent: "" }))); } catch (e) {}
      accentMsg.textContent = ok ? "" : "That accent needs 3:1 contrast with the background — the theme accent is used instead.";
    }
    var accentInput = h("input", { type: "color", class: "accent-pick", "aria-label": "Custom accent color", value: validHexColor(prefs.accent) ? prefs.accent : "#8b8cff" });
    accentInput.addEventListener("input", function () { commit({ accent: accentInput.value }); });
    var presetRow = h("div", { class: "accent-presets", role: "group", "aria-label": "Accent presets" });
    [["#8b8cff", "Violet"], ["#22d3ee", "Cyan"], ["#c084fc", "Orchid"], ["#fb7185", "Rose"], ["#f5b13d", "Amber"], ["#34d399", "Emerald"]].forEach(function (pair) {
      var pb = h("button", { class: "accent-preset", type: "button", title: pair[1], "aria-label": pair[1] + " accent", style: "background:" + pair[0], onclick: function () { accentInput.value = pair[0]; commit({ accent: pair[0] }); } });
      presetRow.append(pb);
    });
    var accentRow = h("div", { class: "accent-row" }, accentInput, h("div", null, h("div", { class: "muted small", style: "margin-bottom:.35rem" }, "Presets"), presetRow),
      btn("Use theme accent", "spark", { class: "btn btn-ghost btn-small", onclick: function () { commit({ accent: "" }); } }), accentMsg);
    function selectField(label, value, options, key) {
      var sel = h("select");
      options.forEach(function (o) { sel.append(h("option", { value: o[0], selected: value === o[0] }, o[1])); });
      sel.addEventListener("change", function () { var p = {}; p[key] = sel.value; commit(p); });
      return h("label", { class: "appearance-field" }, h("span", null, label), sel);
    }
    var scaleVal = h("span", null, String(prefs.scale || 100) + "%");
    var scaleInput = h("input", { type: "range", min: "85", max: "130", step: "5", value: String(prefs.scale || 100), "aria-label": "Text size" });
    scaleInput.addEventListener("input", function () { scaleVal.textContent = scaleInput.value + "%"; commit({ scale: Number(scaleInput.value) }); });
    var studio = h("div", { class: "appearance-grid" },
      h("div", { class: "appearance-field" }, h("span", null, "Accent color"), accentRow),
      selectField("Density", prefs.density, [["comfortable", "Comfortable"], ["compact", "Compact"]], "density"),
      selectField("Poster size", prefs.poster, [["small", "Small"], ["medium", "Medium"], ["large", "Large"]], "poster"),
      selectField("Corner shape", prefs.radius, [["sharp", "Sharp"], ["soft", "Soft"], ["round", "Round"]], "radius"),
      h("label", { class: "appearance-field" }, h("span", null, "Text size"), h("div", { class: "accent-row" }, scaleInput, scaleVal)),
      selectField("Motion", prefs.motion, [["auto", "Follow system"], ["reduced", "Reduced motion"]], "motion"));
    var resetBtn = btn("Reset appearance", "close", {
      class: "btn btn-ghost btn-small",
      onclick: function () {
        try { localStorage.removeItem(APPEARANCE_KEY); } catch (e) {}
        applyAppearance(APPEARANCE_DEFAULTS);
        toast("Appearance reset to defaults", "ok");
        renderSettings();
      },
    });
    // v54: live preview — built from the real theme tokens, so theme, accent,
    // shape, text size and density changes show up here immediately.
    function spTile(letter) {
      return h("span", { class: "sp-tile" }, h("span", { class: "sp-art" }, letter), h("span", { class: "sp-line" }), h("span", { class: "sp-line short" }));
    }
    var preview = h("div", { class: "studio-preview-wrap" },
      h("div", { class: "studio-preview", "aria-hidden": "true" },
        h("div", { class: "sp-top" }, h("span", { class: "sp-mark" }, window.icon ? window.icon("spark") : null), h("b", null, "Niva"), h("span", { class: "sp-nav" }, h("span", { class: "on" }, "Home"), h("span", null, "Discover"), h("span", null, "Library"))),
        h("div", { class: "sp-hero" },
          h("span", { class: "sp-kicker" }, "Featured"),
          h("strong", { class: "sp-title" }, "Dune: Part Two"),
          h("span", { class: "sp-meta" }, "2024 · Movie · 166 min"),
          h("span", { class: "sp-btns" }, h("span", { class: "sp-btn primary" }, window.icon ? window.icon("play") : null, "Play"), h("span", { class: "sp-btn" }, "Details"))),
        h("div", { class: "sp-row" }, spTile("D"), spTile("S"), spTile("B"), spTile("O")),
        h("span", { class: "sp-progress" }, h("span", null))),
      h("p", { class: "muted small", style: "margin:.4rem 0 0" }, "Live preview — theme, accent, shape, text size and density update it immediately."));
    appearanceCard.append(preview, swatches, studio, h("div", { style: "display:flex;gap:.5rem;flex-wrap:wrap;margin-top:.4rem" }, resetBtn));

    // ---- integrations + data ----
    var integrationCard = h("div", { class: "card", style: "margin-bottom:1rem" }, h("h2", null, t("import") + " & sync"));
    var traktStatus = h("p", { class: "muted small" }, "Checking Trakt…");
    integrationCard.append(traktStatus);
    integrationCard.append(
      btn(t("connect_trakt"), "user", {
        class: "btn btn-ghost btn-small",
        onclick: function () { traktConnectFlow(); },
      }),
      " ",
      btn(t("export_vocab", "Export saved words (CSV)"), "download", {
        class: "btn btn-ghost btn-small",
        onclick: function () {
          rest("/api/vocab/export?language=en&profile_id=" + encodeURIComponent(state.activeProfile))
            .then(function (res) { return res.blob(); })
            .then(function (blob) {
              var url = URL.createObjectURL(blob);
              h("a", { href: url, download: "niva-vocab-en.csv" }).click();
              setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
            })
            .catch(function (e) { toast(e.message, "error"); });
        },
      }),
      " ",
      btn(t("import_letterboxd"), "download", {
        class: "btn btn-ghost btn-small",
        onclick: function () {
          var fileInput = h("input", { type: "file", accept: ".csv,text/csv" });
          fileInput.addEventListener("change", function () {
            var file = fileInput.files[0];
            if (!file) return;
            file.text().then(function (csv) {
              return rest("/api/import/letterboxd?profile_id=" + encodeURIComponent(state.activeProfile), {
                method: "POST",
                headers: { "content-type": "text/csv" },
                body: csv,
              });
            }).then(function (r) { return r.json(); })
              .then(function (r) { toast("Imported " + r.imported + " · rated " + r.rated + " · wanted " + r.wanted, "ok"); })
              .catch(function (e) { toast(e.message, "error"); });
          });
          fileInput.click();
        },
      }),
      " ",
      btn(t("export_data"), "download", {
        class: "btn btn-ghost btn-small",
        onclick: function () {
          rest("/api/export?profile_id=" + encodeURIComponent(state.activeProfile))
            .then(function (r) { return r.blob(); })
            .then(function (blob) {
              var a = h("a", { href: URL.createObjectURL(blob), download: "niva-export.json" });
              document.body.append(a);
              a.click();
              a.remove();
            })
            .catch(function (e) { toast(e.message, "error"); });
        },
      }),
    );

    function traktConnectFlow() {
      restJson("/api/trakt/connect", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
        .then(function (code) {
          var dlg = h("div", { class: "card", style: "max-width:420px;margin:1rem auto" },
            h("h3", null, t("connect_trakt")),
            h("p", null, "Enter this code at ", h("a", { href: code.verificationUrl, target: "_blank", rel: "noreferrer" }, code.verificationUrl)),
            h("p", { style: "font-size:1.6rem;font-weight:700;letter-spacing:.2em" }, code.userCode),
            btn("I entered the code", "check", {
              class: "btn btn-primary",
              onclick: function () {
                restJson("/api/trakt/connect/confirm", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
                  .then(function (r) {
                    if (r.connected) { dlg.remove(); toast("Trakt connected ✓", "ok"); refreshTrakt(); }
                    else toast("Not connected yet — try again in a few seconds", "error");
                  })
                  .catch(function (e) { toast(e.message, "error"); });
              },
            }));
          content.prepend(dlg);
        })
        .catch(function (e) { toast(e.message, "error"); });
    }

    function refreshTrakt() {
      restJson("/api/trakt/status?profile_id=" + encodeURIComponent(state.activeProfile))
        .then(function (s) {
          traktStatus.textContent = s.connected
            ? "Trakt connected · last synced " + (s.lastSyncAt ? new Date(s.lastSyncAt).toLocaleString() : "never")
            : "Trakt not connected. One-time import + ongoing two-way sync.";
          if (s.connected) {
            integrationCard.append(" ",
              btn(t("sync_now"), "refresh", {
                class: "btn btn-ghost btn-small",
                onclick: function () {
                  restJson("/api/trakt/sync?profile_id=" + encodeURIComponent(state.activeProfile), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
                    .then(function (r) { toast("Trakt: pushed " + r.pushed + " · pulled " + r.pulled, "ok"); })
                    .catch(function (e) { toast(e.message, "error"); });
                },
              }),
              " ",
              btn(t("disconnect_trakt"), "close", {
                class: "btn btn-danger btn-small",
                onclick: function () {
                  restJson("/api/trakt/disconnect", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
                    .then(function () { toast("Trakt disconnected", "ok"); refreshTrakt(); })
                    .catch(function (e) { toast(e.message, "error"); });
                },
              }));
          }
        })
        .catch(function () { traktStatus.textContent = "Trakt not configured."; });
    }
    refreshTrakt();

    // ---- encrypted backup (UPDATE 7f) ----
    var backupCard = h("div", { class: "card", style: "margin-bottom:1rem" },
      h("h2", null, t("encrypted_backup")),
      h("p", { class: "muted small" },
        "Client-side encryption: the passphrase never leaves this device. The web client derives the key with PBKDF2-SHA256 (600k iterations) via WebCrypto; native apps use Argon2id."),
      h("div", { class: "field" }, h("label", { for: "bk-pass" }, "Passphrase (min 12 chars)"), h("input", { type: "password", id: "bk-pass", minlength: "12" })),
      h("div", { style: "display:flex;gap:.5rem;flex-wrap:wrap" },
        btn(t("backup_now"), "cloud", {
          class: "btn btn-primary btn-small",
          onclick: function () { runEncryptedBackup(); },
        }),
        btn(t("restore_backup"), "download", {
          class: "btn btn-ghost btn-small",
          onclick: function () { restoreEncryptedBackup(); },
        })));
    var backupStatus = h("p", { class: "muted small" });
    backupCard.append(backupStatus);

    async function deriveKey(passphrase, salt, iterations) {
      var base = await crypto.subtle.importKey("raw", new TextEncoder().encode(passphrase), "PBKDF2", false, ["deriveKey"]);
      return crypto.subtle.deriveKey(
        { name: "PBKDF2", hash: "SHA-256", salt: salt, iterations: iterations },
        base,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
      );
    }

    async function runEncryptedBackup() {
      var passEl = document.getElementById("bk-pass");
      var passphrase = passEl ? passEl.value : "";
      if (passphrase.length < 12) { toast("Passphrase needs at least 12 characters", "error"); return; }
      backupStatus.textContent = "Encrypting…";
      try {
        var bundle = await rpc("ExportProfile", { profileId: state.activeProfile });
        var salt = crypto.getRandomValues(new Uint8Array(16));
        var iv = crypto.getRandomValues(new Uint8Array(12));
        var key = await deriveKey(passphrase, salt, 600000);
        var plaintext = new TextEncoder().encode(JSON.stringify(bundle));
        var ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv }, key, plaintext));
        var blob = {
          kdf: "pbkdf2",
          kdfParams: { hash: "SHA-256", iterations: 600000, salt: b64(salt) },
          cipher: "aes-256-gcm",
          iv: b64(iv),
          data: b64(ct),
          schema: "niva-backup-v1",
          createdAt: Date.now(),
        };
        var r = await restJson("/api/backup/encrypted", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ profileId: state.activeProfile, blob: JSON.stringify(blob), kdf: "pbkdf2" }),
        });
        backupStatus.textContent = "Backed up at " + new Date(r.backedUpAt).toLocaleString();
        toast("Encrypted backup uploaded (ciphertext only) ✓", "ok");
      } catch (e) {
        backupStatus.textContent = "";
        toast(e.message, "error");
      }
    }

    async function restoreEncryptedBackup() {
      var fileInput = h("input", { type: "file", accept: ".json" });
      fileInput.addEventListener("change", function () {
        var file = fileInput.files[0];
        if (!file) return;
        var passEl = document.getElementById("bk-pass");
        var passphrase = (passEl ? passEl.value : "") || prompt("Backup passphrase") || "";
        file.text().then(async function (text) {
          var blob = JSON.parse(text);
          if (blob.kdf !== "pbkdf2") throw new Error("This backup was made with " + blob.kdf + " — restore it in the native app");
          var key = await deriveKey(passphrase, unb64(blob.kdfParams.salt), blob.kdfParams.iterations || 600000);
          var pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(blob.iv) }, key, unb64(blob.data));
          var bundle = JSON.parse(new TextDecoder().decode(pt));
          backupStatus.textContent = "Decrypted: " + (bundle.watchHistory || []).length + " history rows. Re-import happens per row in Settings → Import.";
          toast("Backup decrypted locally — nothing was sent to the server", "ok");
        }).catch(function (e) { toast("Restore failed: " + e.message, "error"); });
      });
      fileInput.click();
    }

    function b64(u8) {
      return btoa(String.fromCharCode.apply(null, u8)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    }
    function unb64(s) {
      s = s.replace(/-/g, "+").replace(/_/g, "/");
      while (s.length % 4) s += "=";
      var bin = atob(s);
      var out = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }

    // ---- sessions (UPDATE 7c) ----
    var sessionsCard = h("div", { class: "card", style: "margin-bottom:1rem" }, h("h2", null, t("sessions")));
    var sessionsList = h("div", { class: "row-list" });
    sessionsCard.append(sessionsList, btn(t("revoke_all"), "logout", {
      class: "btn btn-danger btn-small",
      onclick: function () {
        if (!confirm("Sign out all other devices?")) return;
        var current = localStorage.getItem("niva.session_id") || "";
        restJson("/api/sessions/revoke-all?current=" + encodeURIComponent(current), { method: "POST" })
          .then(function () { toast("Other devices signed out", "ok"); loadSessions(); })
          .catch(function (e) { toast(e.message, "error"); });
      },
    }));
    async function loadSessions() {
      try {
        var data = await restJson("/api/sessions");
        sessionsList.replaceChildren();
        (data.sessions || []).forEach(function (s) {
          sessionsList.append(h("div", { class: "row-item" },
            h("div", { class: "row-main" },
              h("div", { class: "row-title" }, (s.ua || "Unknown device").slice(0, 60)),
              h("div", { class: "row-sub" }, (s.revoked ? "revoked" : "active") + " · last seen " + new Date(s.lastSeenAt).toLocaleString())),
            s.revoked ? null : btn(t("revoke"), "close", {
              class: "btn btn-danger btn-small",
              onclick: function () {
                restJson("/api/sessions/" + s.id + "/revoke", { method: "POST" })
                  .then(function () { toast("Session revoked", "ok"); loadSessions(); })
                  .catch(function (e) { toast(e.message, "error"); });
              },
            })));
        });
        if (!(data.sessions || []).length) sessionsList.append(h("p", { class: "muted" }, "No sessions recorded yet."));
      } catch (e) { /* optional */ }
    }
    loadSessions();

    // ---- drive usage (DRIVE REALITY: the owner IS the budget) ----
    var driveCard = h("div", { class: "card", style: "margin-bottom:1rem" }, h("h2", null, t("drive_usage")), h("p", { class: "muted small", id: "drive-usage" }, "Checking…"));
    rest("/api/drive")
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        var el = document.getElementById("drive-usage");
        if (!el) return;
        if (d && d.usage) el.textContent = fmtBytes(d.usage.usage) + " of " + (d.usage.limit ? fmtBytes(d.usage.limit) : "your plan") + " used";
        else el.textContent = d && d.connected ? "Connected — usage unavailable" : "Google Drive not connected yet";
      })
      .catch(function () { /* offline */ });

    // ---- player settings (UPDATE 6) ----
    var playerCard = h("div", { class: "card", style: "margin-bottom:1rem" }, h("h2", null, t("player_settings")));
    var toggles = [
      ["auto_skip_intro", "Auto-skip intros"],
      ["skip_silence", t("skip_silence")],
      ["smart_speed_rewatch", "Rewatches start at 1.5×"],
      ["skip_watched_scenes", "Skip scenes I already watched"],
      ["dim_known_words", "Dim known words (dual subtitles)"],
    ];
    var settingsRows = h("div", { class: "row-list" });
    playerCard.append(settingsRows);
    toggles.forEach(function (pair) {
      var cb = h("input", { type: "checkbox", id: "ps-" + pair[0], checked: !!state.playerSettings[pair[0]] });
      cb.addEventListener("change", function () {
        var patch = {};
        patch[pair[0]] = cb.checked;
        rpc("SetPlayerSettings", { profileId: state.activeProfile, settings: patch })
          .then(function (s) { state.playerSettings = s; })
          .catch(function (e) { toast(e.message, "error"); });
      });
      settingsRows.append(h("label", { class: "row-item checkline", for: "ps-" + pair[0] }, cb, " " + pair[1]));
    });
    var styleSelect = h("select", { id: "ps-style", "aria-label": t("subtitle_style") },
      h("option", { value: "" }, "Default"),
      h("option", { value: "minimal" }, "Minimal"),
      h("option", { value: "cinema" }, "Cinema"),
      h("option", { value: "accessible" }, "Accessible (high contrast)"),
      h("option", { value: "custom" }, "Custom"));
    styleSelect.value = state.playerSettings.subtitle_style || "";
    styleSelect.addEventListener("change", function () {
      rpc("SetPlayerSettings", { profileId: state.activeProfile, settings: { subtitle_style: styleSelect.value || null } })
        .then(function (s) { state.playerSettings = s; applySubtitleStyle(styleSelect.value); })
        .catch(function (e) { toast(e.message, "error"); });
    });
    settingsRows.append(h("div", { class: "row-item" }, h("div", { class: "field" }, h("label", null, t("subtitle_style")), styleSelect)));
    settingsRows.append(h("p", { class: "muted small" }, t("bandwidth_native_only") + " " + t("loudness_native_only")));

    rpc("GetPlayerSettings", { profileId: state.activeProfile })
      .then(function (s) {
        state.playerSettings = s || {};
        toggles.forEach(function (pair) {
          var cb = document.getElementById("ps-" + pair[0]);
          if (cb) cb.checked = !!state.playerSettings[pair[0]];
        });
        styleSelect.value = state.playerSettings.subtitle_style || "";
        applySubtitleStyle(state.playerSettings.subtitle_style);
      })
      .catch(function () { /* defaults */ });

    // ---- advanced (TV mode) ----
    var tvOn = !!(window.NivaTV && window.NivaTV.isOn());
    var advancedCard = h("div", { class: "card", style: "margin-bottom:1rem" },
      h("h2", null, t("advanced", "Advanced")),
      h("label", { class: "row-item checkline" },
        (function () {
          var cb = h("input", { type: "checkbox", id: "tv-mode" });
          cb.checked = tvOn;
          cb.addEventListener("change", function () {
            if (!window.NivaTV) return;
            var on = window.NivaTV.toggle(cb.checked);
            toast(on ? t("tv_mode") + " ✓" : t("tv_mode") + " off", "ok");
          });
          return cb;
        })(),
        " " + t("tv_mode")),
      h("p", { class: "muted small" }, t("tv_mode_help")));

    // ---- v48: storage management (first-class, not admin-only) ----------
    // Spec Part 4: separate categories, separate scopes. Clearing the
    // streaming cache NEVER touches downloads; deleting a download NEVER
    // touches the Library; cloud usage is reported separately.
    var VR_CACHE = "niva-vrange-v1", IMG_CACHE = "niva-img-v1", MEDIA_CACHE = "niva-media-v1";
    function cacheUsage(name) {
      if (!("caches" in window)) return Promise.resolve({ items: 0, bytes: 0 });
      return caches.open(name).then(function (c) {
        return c.keys().then(function (keys) {
          var bytes = 0, sampled = 0;
          // Sampling: read the first 25 bodies for a size estimate — a full
          // walk over 400 posters would burn more battery than it informs.
          var probe = keys.slice(0, 25);
          return Promise.all(probe.map(function (k) {
            return c.match(k).then(function (r) {
              if (!r) return;
              var len = Number(r.headers.get("content-length"));
              if (Number.isFinite(len) && len > 0) { bytes += len; sampled++; return; }
              return r.clone().arrayBuffer().then(function (b) { bytes += b.byteLength; sampled++; }).catch(function () {});
            });
          })).then(function () {
            if (sampled && keys.length > probe.length) bytes = Math.round(bytes * (keys.length / sampled));
            return { items: keys.length, bytes: bytes };
          });
        });
      }).catch(function () { return { items: 0, bytes: 0 }; });
    }
    function clearCacheNamed(name, label) {
      if (!("caches" in window)) { toast("Cache API unavailable here", "error"); return; }
      caches.delete(name).then(function () {
        toast(label + " cleared — nothing else was touched", "ok");
        renderSettings();
      }).catch(function () { toast("Could not clear " + label, "error"); });
    }
    var streamcacheOn = localStorage.getItem("niva.streamcache") !== "0";
    var scToggle = h("input", { type: "checkbox", checked: streamcacheOn, id: "sc-toggle", "aria-label": "Cache while streaming" });
    scToggle.addEventListener("change", function () {
      var on = scToggle.checked;
      localStorage.setItem("niva.streamcache", on ? "1" : "0");
      syncStreamCacheSetting();
      toast(on
        ? "Cache while streaming ON — watched ranges are reused on replay"
        : "Cache while streaming OFF — existing cached ranges were wiped too", "ok");
      if (!on) { /* the SW deletes niva-vrange-v1 on the disable message */ }
    });
    var sizeSelect = h("select", { "aria-label": "Maximum streaming cache" },
      [512, 1024, 2048, 4096].map(function (mb) {
        return h("option", { value: String(mb) }, mb >= 1024 ? (mb / 1024) + " GB" : mb + " MB");
      }));
    sizeSelect.value = String(Number(localStorage.getItem("niva.streamcache.max")) || 512);
    sizeSelect.addEventListener("change", function () {
      localStorage.setItem("niva.streamcache.max", sizeSelect.value);
      syncStreamCacheSetting();
    });
    var dlSizes = downloadsStore().reduce(function (n, d) { return n + (Number(d.size) || 0); }, 0);
    var storageRows = h("div", { class: "row-list" });
    var storageCard = h("div", { class: "card", style: "margin-bottom:1rem" },
      h("h2", null, t("storage_title", "Storage")),
      h("p", { class: "muted small" }, t("storage_note", "Every category is separate: clearing one cache never deletes your downloads or cloud files.")),
      storageRows);
    storageRows.append(
      h("div", { class: "row-item" },
        h("div", { class: "row-main" },
          h("div", { class: "row-title" }, t("cache_while_streaming", "Cache while streaming")),
          h("div", { class: "tile-meta" }, t("cws_help", "Reuses byte ranges you already watched. Never counts as a download."))),
        h("label", { class: "checkline", for: "sc-toggle", style: "display:flex;align-items:center;gap:.5rem" }, scToggle)),
      h("div", { class: "row-item" },
        h("div", { class: "row-main" }, h("div", { class: "row-title" }, t("max_stream_cache", "Maximum streaming cache"))),
        h("div", { class: "field" }, sizeSelect)),
    );
    var estimateEl = h("p", { class: "muted small" }, "Checking device storage…");
    storageCard.append(estimateEl);
    if ("storage" in navigator && navigator.storage.estimate) {
      navigator.storage.estimate().then(function (e) {
        var quota = e && e.quota ? fmtBytes(e.quota) : null;
        var usage = e && e.usage ? fmtBytes(e.usage) : null;
        estimateEl.textContent = usage
          ? "This app uses about " + usage + (quota ? " of the " + quota + " this browser may grant it" : "") +
            " — downloads: " + fmtBytes(dlSizes) + " across " + downloadsStore().length + " item(s)"
          : "Storage usage unknown in this browser";
      }).catch(function () { estimateEl.textContent = "Storage usage unknown in this browser"; });
    } else estimateEl.textContent = "Storage usage unknown in this browser";
    var catRow = function (title, name, clearLabel, dangerNote) {
      var info = h("div", { class: "tile-meta" }, "…");
      cacheUsage(name).then(function (u) {
        info.textContent = u.items + " item(s) ≈ " + fmtBytes(u.bytes);
      });
      var row = h("div", { class: "row-item" },
        h("div", { class: "row-main" },
          h("div", { class: "row-title" }, title),
          info),
        h("span", { class: "tile-meta" },
          btn("Clear", "trash", {
            class: "btn btn-ghost btn-small",
            onclick: function () {
              if (dangerNote && !confirm(dangerNote)) return;
              clearCacheNamed(name, clearLabel);
            },
          })));
      return row;
    };
    storageRows.append(
      catRow(t("cat_stream", "Streaming cache (partial video ranges)"), VR_CACHE, "Streaming cache"),
      catRow(t("cat_art", "Artwork cache (posters, stills)"), IMG_CACHE, "Artwork cache"),
      catRow(t("cat_media", "Downloaded media copies (browser)"), MEDIA_CACHE, "Downloaded-media cache",
        "This removes browser copies of finished downloads — they will re-download from the Library when played. Continue?"),
    );
    if (HAS_TAURI || window.NivaMpv) {
      storageRows.append(h("p", { class: "muted small" },
        t("native_storage_note", "Native downloads live in the app's offline folder; playback buffers are managed by the player engine.")));
    }

    // ---- v48: performance profile ----------------------------------------
    var perfSelect = h("select", { "aria-label": t("perf_profile", "Performance profile") },
      h("option", { value: "battery" }, t("perf_battery", "Battery Saver — no blur, minimal animation")),
      h("option", { value: "balanced" }, t("perf_balanced", "Balanced (default)")),
      h("option", { value: "quality" }, t("perf_quality", "Quality — full effects")));
    perfSelect.value = localStorage.getItem("niva.perf") || "balanced";
    perfSelect.addEventListener("change", function () {
      localStorage.setItem("niva.perf", perfSelect.value);
      document.documentElement.dataset.perf = perfSelect.value;
      toast(t("perf_applied", "Performance profile applied"), "ok");
    });
    var perfCard = h("div", { class: "card", style: "margin-bottom:1rem" },
      h("h2", null, t("perf_title", "Performance")),
      h("div", { class: "field" }, h("label", null, t("perf_profile", "Performance profile")), perfSelect),
      h("p", { class: "muted small" }, t("perf_help", "Battery Saver disables blur and expensive animation; playback quality is never reduced.")));

    // ---- v48: network (native only — the web cannot configure proxies) ---
    var networkCard = null;
    if (HAS_TAURI && TAURI && TAURI.invoke) {
      var proxyInput = h("input", { type: "text", placeholder: "http://user:pass@proxy:8080 or socks5://…", "aria-label": "Proxy URL" });
      var tlsToggle = h("input", { type: "checkbox", id: "tls-toggle" });
      var netStatus = h("p", { class: "muted small" }, "…");
      var saveNet = btn("Save", "check", {
        class: "btn btn-primary btn-small",
        onclick: function () {
          TAURI.invoke("niva_set_network", { proxy: proxyInput.value, allowInsecureTls: tlsToggle.checked })
            .then(function () { toast("Network settings saved", "ok"); })
            .catch(function (e) { toast(String(e.message || e), "error"); });
        },
      });
      networkCard = h("div", { class: "card", style: "margin-bottom:1rem" },
        h("h2", null, t("net_title", "Network")),
        h("div", { class: "field" }, h("label", null, t("net_proxy", "Proxy (empty = system environment)")), proxyInput),
        h("label", { class: "row-item checkline", for: "tls-toggle", style: "display:flex;align-items:center;gap:.5rem" }, tlsToggle, " ",
          h("span", null, t("net_insecure", "Enable insecure connections"))),
        h("p", { class: "muted small warn" }, t("net_insecure_help", "Off by default. On: this app will accept invalid/self-signed TLS certificates. Never enables plain HTTP; browsers can never bypass this check.")),
        h("div", { style: "display:flex;gap:.5rem;align-items:center" }, saveNet),
        netStatus);
      TAURI.invoke("niva_network").then(function (n) {
        proxyInput.value = n && n.proxy || "";
        tlsToggle.checked = !!(n && n.allowInsecureTls);
        netStatus.textContent = (n && n.proxy)
          ? t("net_active_proxy", "Proxy configured — used by RPC, refresh, streaming fetches and downloads.")
          : t("net_env_proxy", "No manual proxy — environment (ALL_PROXY / HTTPS_PROXY / HTTP_PROXY) is honored.");
      }).catch(function () { netStatus.textContent = "Network settings unavailable"; });
    }


    // ---- v49: metadata providers + attribution ---------------------------
    var creditsCard = h("div", { class: "card", style: "margin-bottom:1rem" },
      h("h2", null, t("credits_title", "Credits & attribution")),
      h("p", { class: "muted small" }, t("credits_tmdb", "Movie and series metadata is powered by TMDB (themoviedb.org) when a TMDB token is configured, with IMDb suggestion data and TVMaze episode data as secondary sources.")),
      h("p", { class: "muted small" }, "This product uses the TMDB API but is not endorsed or certified by TMDB."),
      h("p", { class: "muted small" }, t("credits_omdb", "Optional OMDb fallback (MPAA ratings, legacy fingerprints) stays available for deployments without a TMDB token.")),
      h("p", { class: "muted small" }, h("a", { href: "https://www.themoviedb.org/documentation/api", target: "_blank", rel: "noopener" }, "TMDB API terms"), " · ", h("a", { href: "https://www.themoviedb.org/terms-of-use", target: "_blank", rel: "noopener" }, "TMDB terms of use")));

    content.replaceChildren(
      h("h1", null, t("settings")),
      h("section", { class: "settings-grid" }, userCard, personalizeCard),
      driveCard,
      adminCard || "",
      h("h2", { class: "section-title" }, t("storage_title", "Storage & performance")),
      h("section", { class: "settings-grid" }, storageCard, perfCard),
      networkCard || "",
      aiCard(),
      keysCard(),
      cleanupCard(),
      h("h2", { class: "section-title" }, "Services"),
      servicesCard,
      h("h2", { class: "section-title" }, t("profiles")),
      profilesBox,
      h("div", { class: "card", style: "margin-top:1rem" },
        h("h3", null, "New profile"),
        h("div", { class: "field" }, h("label", null, "Name"), nameInput),
        h("div", { class: "field" }, h("label", null, "Kind"), kindSelect),
        h("div", { style: "margin-top:.75rem" }, addBtn)),
      h("section", { class: "settings-grid", style: "margin-top:1.5rem" }, integrationCard, playerCard),
      h("section", { class: "settings-grid", style: "margin-top:1rem" }, backupCard, sessionsCard),
      h("section", { class: "settings-grid", style: "margin-top:1rem" }, appearanceCard, advancedCard),
      h("h2", { class: "section-title" }, t("credits_title", "Credits & attribution")),
      creditsCard,
    );

    refreshProfileUI();
  }

  /** Subtitle style presets (UPDATE 6p) — WebVTT ::cue on web. */
  function applySubtitleStyle(preset) {
    var styleEl = document.getElementById("niva-cue-style") || document.head.appendChild(h("style", { id: "niva-cue-style" }));
    var css = "";
    if (preset === "minimal") css = "video::cue { background: rgba(0,0,0,.55); color:#fff; font-family: system-ui; }";
    else if (preset === "cinema") css = "video::cue { background: transparent; color:#ffe9a8; text-shadow: 0 1px 3px #000, 0 0 8px rgba(0,0,0,.9); font-family: Georgia, serif; }";
    else if (preset === "accessible") css = "video::cue { background: #000; color: #ffe600; font-size: 1.35em; font-weight: 700; font-family: system-ui; }";
    else if (preset === "custom") css = "video::cue { background: rgba(0,0,0,.7); color:#fff; }";
    styleEl.textContent = css;
  }

  // ------------------------------------------------------------------ router

  var views = {}; // extra routes registered by player.js

  function parseRoute() {
    var raw = location.hash.slice(1) || "/";
    var qIdx = raw.indexOf("?");
    var path = qIdx === -1 ? raw : raw.slice(0, qIdx);
    var query = new URLSearchParams(qIdx === -1 ? "" : raw.slice(qIdx + 1));
    return { parts: path.split("/").filter(Boolean), query: query };
  }

  // ------------------------------------------------------------------ profiles (v51)

  function switchProfileFromList(p) {
    function finish() {
      setActiveProfile(p.id || "");
      toast("Active profile: " + (p.name || "Main"), "ok");
      route();
    }
    if (!p.pinLocked) { finish(); return; }
    var input = h("input", { type: "password", inputmode: "numeric", placeholder: "PIN", "aria-label": "Profile PIN", autocomplete: "off" });
    var dlg = h("div", { class: "pin-dialog", role: "dialog", "aria-modal": "true", "aria-label": "Enter profile PIN" },
      h("div", { class: "card" },
        h("h3", null, "Enter PIN for " + (p.name || "profile")),
        h("div", { class: "field" }, h("label", null, "PIN"), input),
        h("div", { class: "row-actions" },
          btn("Cancel", "close", { class: "btn btn-ghost", onclick: function () { dlg.remove(); } }),
          btn("Unlock", "shield", {
            class: "btn btn-primary",
            onclick: function () {
              rpc("SwitchProfile", { id: p.id || "", pin: input.value })
                .then(function () { dlg.remove(); finish(); })
                .catch(function (e) { toast(e.message || "Could not switch profile", "error"); input.select(); });
            },
          }))));
    input.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape") { ev.preventDefault(); dlg.remove(); }
      else if (ev.key === "Enter") { ev.preventDefault(); dlg.querySelector(".btn-primary").click(); }
    });
    document.body.append(dlg);
    input.focus();
  }

  async function renderProfiles(seq) {
    var content = loadingView("profiles", "nav_profiles");
    try {
      await loadSession(); // refreshes state.profiles
    } catch (e) { /* keep cached list */ }
    if (seq !== state.routeSeq) return;
    var list = state.profiles || [];
    if (list.length && !list.some(function (p) { return p.id === state.activeProfile; })) setActiveProfile(list[0].id);
    var grid = h("div", { class: "profile-grid", role: "list" });
    function labelFor(p) {
      var label = (p.id || "") ? (p.name || "Profile") : "Main";
      return label;
    }
    list.forEach(function (p) {
      var isActive = (p.id || "") === (state.activeProfile || "");
      var metaRow = h("div", { class: "tile-meta" });
      metaRow.append(p.kind === "kids" ? chip("Kids", "accent", "kid") : p.kind === "moral" ? chip("Moral mode", "accent") : chip("Profile"));
      if (p.pinLocked) metaRow.append(chip("PIN", "warn"));
      var actions = h("div", { class: "profile-actions" });
      if (isActive) actions.append(chip("Active", "ok", "check"));
      else actions.append(btn("Switch", "user", { class: "btn btn-primary btn-small", onclick: function () { switchProfileFromList(p); } }));
      grid.append(h("article", { class: "profile-card" + (isActive ? " on" : ""), role: "listitem", "aria-current": isActive ? "true" : null },
        h("span", { class: "avatar avatar-lg", "aria-hidden": "true" }, initials(labelFor(p))),
        h("h3", null, labelFor(p)),
        metaRow,
        actions));
    });
    if (!list.length) grid.append(h("div", { class: "empty" }, "No profiles found. Create one in Settings."));
    content.replaceChildren(
      h("div", { class: "page-head" },
        h("div", null,
          h("h1", null, t("nav_profiles", "Profiles")),
          h("p", { class: "muted" }, "Each profile keeps its own progress, lists, recommendations and parental limits.")),
        h("a", { class: "btn btn-ghost btn-small", href: "#/settings" }, window.icon ? window.icon("settings") : null, "Manage in Settings")),
      grid);
  }

  function route() {
    var seq = ++state.routeSeq;
    closeJobsWs();
    var r = parseRoute();
    var authed = !!state.user;
    var first = r.parts[0] || "";

    if (!first) {
      if (authed) { location.hash = "#/home"; return; }
      renderLanding();
      return;
    }

    if (first === "auth") { renderAuth(r.query); return; }
    if (!authed) { renderLanding(); return; }

    if (views[first]) { views[first](r, seq); return; }

    switch (first) {
      case "home": renderHome(seq); break;
      case "mycinema": renderMyCinema(seq); break;
      case "catalog": renderCatalogDetail(r.parts[1] || "", seq); break;
      case "library": renderLibrary(seq); break;
      case "title": renderTitleDetail(r.parts[1], seq); break;
      case "search": renderSearch(r.query); break;
      case "discover": renderDiscover(seq); break;
      // v52: anime is a shelf inside Home and Discover, not its own section.
      case "anime": location.replace("#/discover"); break;
      case "profiles": renderProfiles(seq); break;
      case "calendar": renderCalendar(seq); break;
      case "playlists": renderPlaylists(seq); break;
      case "downloads": renderDownloads(seq); break;
      case "jobs": renderJobs(); break;
      case "settings": renderSettings(); break;
      case "onboarding": renderOnboarding(seq); break;
      case "admin": renderAdmin(seq); break;
      case "year": renderYear(seq); break;
      case "u": renderPublicProfile(r.parts[1] || "", seq); break;
      case "p": renderSharedPlaylist(r.parts[1] || "", seq); break;
      default: renderLibrary(seq);
    }
  }

  window.addEventListener("hashchange", function () {
    if (location.hash === "#main") {
      var main = document.getElementById("main");
      if (main) main.focus();
      return;
    }
    if (state.booted) route();
  });

  // v51: Ctrl/Cmd+K (or "/" outside a text field) focuses the topbar search.
  document.addEventListener("keydown", function (ev) {
    var el = ev.target;
    var tag = (el && el.tagName || "").toLowerCase();
    var typing = tag === "input" || tag === "textarea" || tag === "select" || !!(el && el.isContentEditable);
    if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && (ev.key === "k" || ev.key === "K")) {
      var s = document.querySelector(".nav-search");
      if (s) { ev.preventDefault(); s.focus(); s.select(); }
    } else if (ev.key === "/" && !typing && !ev.ctrlKey && !ev.metaKey && state.user && !document.querySelector(".pin-dialog")) {
      var s2 = document.querySelector(".nav-search");
      if (s2) { ev.preventDefault(); s2.focus(); }
    }
  });

  // ----------------------------------------------------------- service connect

  /** One-click OAuth connect that works in BOTH shells (v16).
   *  Web/PWA: same-origin navigation — cookies carry the session.
   *  Native (Tauri): the system browser has NO cookies, so we ask the Worker
   *  for a one-time 10-minute connect ticket (POST /api/connect/ticket,
   *  Bearer-authenticated through the core) and open the ticketed URL with
   *  the opener plugin. Falls back to a same-origin link on any failure. */
  function connectService() {
    if (location.hash === "#/settings") return;
    location.hash = "#/settings";
  }

  // ------------------------------------------------------------------ drive

  async function checkDrive() {
    try {
      // v16: goes through rest() so it also works on native (the old raw
      // fetch() hit the webview's own origin and silently did nothing).
      var res = await rest("/api/drive");
      if (!res.ok) return;
      var d = await res.json();
      // v17: Drive is per-user - suggest the connect to ANY account that has
      // not connected its own Drive yet, and only when the server has the
      // OAuth keys configured.
      if (state.user && !d.connected && d.configured !== false) {
        var link = h("a", { role: "button", tabindex: "0", style: "color:inherit;font-weight:600", onclick: function () { connectService("drive"); } }, "Connect Google Drive storage →");
        toast(link, "ok");
      }
    } catch (e) { /* offline: ignore */ }
  }

  // ------------------------------------------------------------------ boot

  // v48: keep the service worker's streaming-cache view of the setting in
  // sync (boot + every change). The ?sc=0 URL flag on stream sources stays
  // the authoritative per-request opt-out; this message additionally lets
  // the worker wipe the range cache when the user turns the feature off.
  function streamCacheMaxBytes() {
    var mb = Number(localStorage.getItem("niva.streamcache.max")) || 512;
    return Math.max(64, mb) * 1024 * 1024;
  }
  function syncStreamCacheSetting(swReg) {
    try {
      var enabled = localStorage.getItem("niva.streamcache") !== "0";
      var target = (swReg && (swReg.active || swReg.waiting || swReg.installing)) ||
        (navigator.serviceWorker && navigator.serviceWorker.controller);
      if (target && target.postMessage) {
        target.postMessage({ type: "niva:streamcache", enabled: enabled, maxBytes: streamCacheMaxBytes() });
      }
    } catch (e) { /* SW optional */ }
  }

  async function boot() {
    applyTheme(localStorage.getItem(THEME_KEY) || "midnight");
    applyAppearance(loadAppearance());
    // v48: performance profile applies from the first paint.
    document.documentElement.dataset.perf = localStorage.getItem("niva.perf") || "balanced";
    app.replaceChildren(h("div", { class: "splash" }, "Loading Niva…"));
    // Native shell: without a backend address there is nothing to load —
    // connect.html (kept next to index.html in the mobile bundle) collects
    // it and comes right back.
    if (TAURI && !state.server) {
      location.href = "./connect.html";
      return;
    }
    await loadI18n();
    var session = await loadSession();
    if (session && session.session_id) localStorage.setItem("niva.session_id", session.session_id);
    if (session && session.access_token) {
      try {
        // v16: NATIVE NO LONGER ROTATES ON BOOT. loadSession() already returns
        // a fresh access token; the old eager tryRefresh() revoked + rotated
        // the stored refresh token on EVERY launch — when the app died between
        // the server rotation and the persist, the saved token was dead and
        // the user was silently signed out on the next 401 (the native
        // "logout, login again, broken" bug). The core still refreshes on
        // demand whenever a 401 actually arrives.
        if (!TAURI) {
          var refresh = await fetch("/api/refresh", { method: "POST" });
          if (refresh.ok) {
            var r = await refresh.json();
            if (r.session_id) localStorage.setItem("niva.session_id", r.session_id);
          }
        }
      } catch (e) { /* offline */ }
    }
    state.booted = true;
    route();
    flushWatchQueue();
    if (session) checkDrive();
    maybeShowInstallChip();
    // Service workers do not exist inside the Tauri webview — skip.
    if (!HAS_TAURI && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").then(function (reg) {
        syncStreamCacheSetting(reg);
        if (navigator.serviceWorker.addEventListener) {
          navigator.serviceWorker.addEventListener("controllerchange", function () {
            syncStreamCacheSetting(reg);
          });
        }
      }).catch(function () { /* SW optional */ });
    }
  }

  // Core exposure for player.js (loaded after this file).
  window.NivaCore = {
    state: state,
    h: h,
    btn: btn,
    chip: chip,
    toast: toast,
    t: t,
    rpc: rpc,
    rest: rest,
    restJson: restJson,
    rpcCall: rpcCall,
    signOutLocal: signOutLocal,
    setActiveProfile: setActiveProfile,
    shell: shell,
    errorBox: errorBox,
    fmtBytes: fmtBytes,
    fmtDate: fmtDate,
    fmtTime: fmtTime,
    titleCache: function (titles) { titleCache = titles || []; },
    playableFile: playableFile,
    statusChip: statusChip,
    queueWatchEvent: queueWatchEvent,
    flushWatchQueue: flushWatchQueue,
    connectJobsWs: connectJobsWs,
    closeJobsWs: closeJobsWs,
    startPwaDownload: startPwaDownload,
    savePositionKeepalive: savePositionKeepalive,
    downloadsStore: downloadsStore,
    registerView: function (name, fn) { views[name] = fn; },
    applySubtitleStyle: applySubtitleStyle,
    progressBadge: progressBadge,
    progressBar: progressBar,
  };

  boot();
})();
