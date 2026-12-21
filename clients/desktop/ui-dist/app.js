// Niva desktop UI — vanilla JS, no build step.
//
// An independent native client (NOT a PWA mirror): it talks to the user's
// backend over the same Connect-JSON API/RPC as every other client, and uses
// Tauri commands for what the webview cannot do — mpv playback with its own
// controls, resumable multi-connection downloads and long job watches.
//
// Connect flow (fixes "I can't add my backend"):
//   1. paste the backend URL  -> Test hits GET /healthz
//   2. sign in with username + password (x-niva-client: native) -> token pair
//   3. done — advanced token paste survives for TV/headless setups.
"use strict";

const $ = (id) => document.getElementById(id);
const THE_METRICS = {
  midnight: "Midnight — indigo night, amber accent",
  noir: "Noir — charcoal, teal & coral",
  daylight: "Daylight — light, blue & orange",
  matcha: "Matcha — deep green, lime & rose",
};

const state = {
  server: localStorage.getItem("niva_server") || "",
  access: localStorage.getItem("niva_at") || "",
  refresh: localStorage.getItem("niva_rt") || "",
  user: null,
  titles: [],
  history: [],
  current: null,
  lastSearch: null,
};
const isTauri = typeof window.__TAURI__ !== "undefined";
const native = isTauri ? window.__TAURI__.core : null;

function toast(msg, isError = false) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.toggle("error", isError);
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (el.hidden = true), 3600);
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function fmtGB(bytes) {
  if (!bytes || bytes <= 0) return "?";
  const gb = bytes / 1024 ** 3;
  return gb >= 1 ? gb.toFixed(2) + " GB" : (bytes / 1024 ** 2).toFixed(0) + " MB";
}

// ---------------------------------------------------------------- transport

async function rpc(method, body = {}) {
  const res = await fetch(`${state.server.replace(/\/$/, "")}/niva.v1.Api/${method}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "connect-protocol-version": "1",
      ...(state.access ? { authorization: `Bearer ${state.access}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 || data.code === "unauthenticated") {
    if (await tryRefresh()) return rpc(method, body);
  }
  if (!res.ok || data.code) {
    throw new Error(data.message || `${method} failed (HTTP ${res.status})`);
  }
  return data;
}

async function rest(path) {
  const res = await fetch(`${state.server.replace(/\/$/, "")}${path}`, {
    headers: state.access ? { authorization: `Bearer ${state.access}` } : {},
  });
  if (res.status === 401) {
    if (await tryRefresh()) return rest(path);
  }
  if (!res.ok) throw new Error(`GET ${path} failed (HTTP ${res.status})`);
  return res.json().catch(() => ({}));
}

const DEVICE_ID = (() => {
  let id = localStorage.getItem("niva_device");
  if (!id) {
    id = `desktop-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem("niva_device", id);
  }
  return id;
})();

// Native commands don't auto-refresh (refresh tokens rotate), so make sure the
// access JWT is valid for at least another minute before invoking them.
async function ensureAccess() {
  try {
    const exp = JSON.parse(atob(state.access.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).exp;
    if (exp * 1000 - Date.now() > 60_000) return;
  } catch {
    /* unparsable / missing token — try refreshing */
  }
  await tryRefresh();
}

async function tryRefresh() {
  if (!state.refresh) return false;
  try {
    if (native) {
      const out = await native.invoke("niva_refresh", { server: state.server, refresh: state.refresh });
      state.access = out.accessToken;
      if (out.refreshToken) {
        state.refresh = out.refreshToken;
        localStorage.setItem("niva_rt", state.refresh);
      }
      localStorage.setItem("niva_at", state.access);
      return true;
    }
    const res = await fetch(`${state.server.replace(/\/$/, "")}/api/refresh`, {
      method: "POST",
      headers: { "x-niva-refresh": state.refresh },
    });
    if (!res.ok) return false;
    const data = await res.json();
    state.access = data.access_token || "";
    if (data.refresh_token) {
      state.refresh = data.refresh_token;
      localStorage.setItem("niva_rt", state.refresh);
    }
    localStorage.setItem("niva_at", state.access);
    return Boolean(state.access);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- themes

function applyTheme(id) {
  const name = ["midnight", "noir", "daylight", "matcha"].includes(id) ? id : "midnight";
  document.documentElement.dataset.theme = name;
  localStorage.setItem("niva_theme", name);
  renderThemeRow();
}

function currentTheme() {
  return localStorage.getItem("niva_theme") || "midnight";
}

function renderThemeRow() {
  const row = $("theme-row");
  if (!row) return;
  row.innerHTML = "";
  for (const id of Object.keys(THE_METRICS)) {
    const b = document.createElement("button");
    b.className = "swatch" + (currentTheme() === id ? " on" : "");
    b.title = THE_METRICS[id];
    b.innerHTML = `<span class="swatch-dot dot-${id}"></span>${id[0].toUpperCase() + id.slice(1)}`;
    b.addEventListener("click", () => applyTheme(id));
    row.append(b);
  }
}

// ---------------------------------------------------------------- connect flow

// Accept "niva.name.workers.dev" as typed: add https:// and drop any path.
function serverUrl() {
  let v = $("in-server").value.trim();
  if (v && !/^https?:\/\//i.test(v)) v = "https://" + v;
  try { v = new URL(v).origin; } catch { return ""; }
  $("in-server").value = v;
  return v;
}

// Returns true when the backend answered /healthz. Never throws; paints the result.
async function testServer() {
  const url = serverUrl();
  const out = $("test-result");
  if (!/^https?:\/\/.+/.test(url)) {
    out.textContent = "Enter a http(s) URL";
    out.className = "error";
    return false;
  }
  out.textContent = "Testing…";
  out.className = "hint";
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 12000);
  try {
    const res = await fetch(`${url}/healthz`, { method: "GET", signal: ctl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json().catch(() => ({}));
    const ok = data.status === "ok";
    out.textContent = ok ? "Backend reachable ✓" : `Unexpected response: ${JSON.stringify(data).slice(0, 60)}`;
    out.className = ok ? "hint" : "error";
    return ok;
  } catch (e) {
    out.textContent = e.name === "AbortError" ? "Timed out — check the URL and your network" : `Not reachable: ${e.message}`;
    out.className = "error";
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// Continue is ALWAYS clickable: it tests first and moves on when the backend
// answers. (It used to stay disabled until a test passed, which looked like a
// dead button whenever the test could not run.)
async function continueToLogin() {
  const btn = $("btn-next-login");
  btn.disabled = true;
  try {
    if (await testServer()) {
      $("step-server").hidden = true;
      $("step-login").hidden = false;
      $("in-user").focus();
    }
  } finally {
    btn.disabled = false;
  }
}

async function login() {
  const server = serverUrl();
  const username = $("in-user").value.trim();
  const password = $("in-pass").value;
  const err = $("login-error");
  err.textContent = "";
  try {
    const res = await fetch(`${server}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-niva-client": "native" },
      body: JSON.stringify({ username, password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) throw new Error(data.message || `HTTP ${res.status}`);
    state.server = server;
    state.access = data.access_token;
    state.refresh = data.refresh_token || "";
    persistSession();
    state.user = await rpc("GetMe", {}).catch(() => null);
    await enterApp();
  } catch (e) {
    err.textContent = e.name === "TypeError" ? `Could not reach ${server} — check the URL` : e.message;
  }
}

function persistSession() {
  localStorage.setItem("niva_server", state.server);
  localStorage.setItem("niva_at", state.access);
  localStorage.setItem("niva_rt", state.refresh);
}

function showConnect(loginStep) {
  $("view-app").hidden = true;
  $("view-connect").hidden = false;
  $("in-server").value = state.server;
  $("step-server").hidden = false;
  $("step-login").hidden = !loginStep;
  if (loginStep) $("in-user").focus();
}

function logout() {
  state.access = "";
  state.refresh = "";
  state.user = null;
  localStorage.removeItem("niva_at");
  localStorage.removeItem("niva_rt");
  $("dlg-settings").close();
  showConnect(false);
  toast("logged out");
}

// ---------------------------------------------------------------- app bootstrap

async function bootstrap() {
  applyTheme(currentTheme());
  if (!state.server) return showConnect(false);
  if (!state.access && !state.refresh) return showConnect(false);
  try {
    const me = await rpc("GetMe", {});
    state.user = me;
    await enterApp();
  } catch (e) {
    if (state.refresh || state.access) {
      showConnect(false);
      toast(e.message, true);
    } else {
      showConnect(false);
    }
  }
}

async function enterApp() {
  $("view-connect").hidden = true;
  $("view-app").hidden = false;
  document.body.classList.remove("fade-in");
  void document.body.offsetWidth; // restart the entry animation
  document.body.classList.add("fade-in");
  const chip = $("user-chip");
  chip.textContent = state.user?.name || state.user?.email || "connected";
  chip.hidden = false;
  $("btn-admin").hidden = !state.user?.isAdmin;
  await loadLibrary();
}

async function loadLibrary() {
  try {
    const [lib, hist] = await Promise.all([
      rpc("ListTitles", { limit: 200 }),
      rpc("ListHistory", { limit: 60 }).catch(() => ({ items: [] })),
    ]);
    state.titles = lib.titles || [];
    state.history = hist.items || [];
    renderShelves();
  } catch (e) {
    toast(e.message, true);
  }
}

function readyReleases(t) {
  return (t.releases || []).filter((r) => r.file);
}

function cardHtml(t) {
  const hist = state.history.find((h) => h.titleId === t.id);
  const pct = hist && hist.progressFraction > 0.05 && hist.progressFraction < 0.9
    ? `<div class="progress"><span style="width:${Math.round(hist.progressFraction * 100)}%"></span></div>`
    : "";
  const ready = readyReleases(t).length;
  return `
    <div class="card" data-id="${escapeHtml(t.id)}" tabindex="0" role="button" aria-label="${escapeHtml(t.name)}">
      <div class="poster">${escapeHtml((t.name || "?")[0].toUpperCase())}</div>
      <div class="meta">
        <div class="name">${escapeHtml(t.name)}</div>
        <div class="sub">${t.year ? t.year + " · " : ""}${ready} ready</div>
      </div>
      ${pct}
    </div>`;
}

function renderShelves() {
  const shelves = [];
  const continuing = state.titles.filter((t) => {
    const h = state.history.find((x) => x.titleId === t.id);
    return h && h.progressFraction > 0.05 && h.progressFraction < 0.9;
  });
  if (continuing.length) {
    shelves.push(["Continue watching", continuing]);
  }
  const ready = state.titles.filter((t) => readyReleases(t).length > 0);
  if (ready.length) shelves.push(["Ready to watch", ready]);
  const acquiring = state.titles.filter((t) => readyReleases(t).length === 0);
  if (acquiring.length) shelves.push(["Acquiring", acquiring]);
  if (!state.titles.length) shelves.push(["Library", state.titles]);

  const host = $("shelves");
  host.innerHTML = shelves
    .map(([name, list]) => `<section class="shelf"><h2>${escapeHtml(name)}</h2><div class="shelf-row">${list.map(cardHtml).join("")}</div></section>`)
    .join("");
  $("empty").hidden = state.titles.length > 0;
  for (const card of host.querySelectorAll(".card")) {
    const open = () => openTitle(card.dataset.id);
    card.addEventListener("click", open);
    card.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); open(); } });
  }
}

// ---------------------------------------------------------------- smart search

async function runSmartSearch() {
  const q = $("in-query").value.trim();
  const err = $("search-error");
  err.textContent = "";
  if (!q) return;
  const host = $("search-results");
  host.innerHTML = `<p class="hint">Scanning indexers…</p>`;
  try {
    const data = await rpc("SearchTitles", { query: q });
    const releases = (data.releases || []).slice(0, 25);
    state.lastSearch = { query: q, releases };
    if (!releases.length) {
      host.innerHTML = `<p class="hint">No releases found. Try adding the year.</p>`;
      return;
    }
    host.innerHTML = releases
      .map((r, i) => {
        const score = Math.max(0, Math.min(1, Number(r.score) || 0));
        const reasons = (r.reasons || []).map((x) => escapeHtml(String(x))).join(" · ");
        return `
        <div class="release">
          <span class="rname" title="${escapeHtml(r.releaseName)}">${escapeHtml(r.releaseName)}</span>
          <span class="scorebar" title="score ${score.toFixed(2)}"><span style="width:${Math.round(score * 100)}%"></span></span>
          <span class="rsize" title="file size — the ranking weights size ≤ 8 GiB">${fmtGB(r.sizeBytes)}</span>
          <span class="rmeta">${escapeHtml(r.source)} · S:${r.seeders ?? "?"}${reasons ? " · " + reasons : ""}</span>
          <button data-i="${i}" data-act="get">Get</button>
        </div>`;
      })
      .join("");
    for (const btn of host.querySelectorAll("button")) {
      btn.addEventListener("click", () => acquireRelease(releases[Number(btn.dataset.i)]));
    }
  } catch (e) {
    host.innerHTML = "";
    err.textContent = e.message;
  }
}

async function acquireRelease(rel) {
  if (!rel) return;
  const err = $("search-error");
  err.textContent = "";
  const makeSubtitle = $("in-sub").checked;
  const after = $("in-after").value;
  // Derive a clean title name + year from the query ("Movie 2019" / "Movie (2019)").
  const m = state.lastSearch.query.match(/^(.*?)[\s(]+(\d{4})\)?$/);
  const titleName = (m ? m[1] : state.lastSearch.query).trim() || rel.releaseName;
  const year = m ? Number(m[2]) : 0;
  try {
    const job = await rpc("StartJob", {
      kind: "acquire",
      magnet: rel.magnet || "",
      source: rel.source && rel.source.toLowerCase().includes("newznab") ? "newznab" : "torrent",
      titleName,
      year,
      releaseName: rel.releaseName || "",
      makeSubtitle,
    });
    $("dlg-smart").close();
    $("in-query").value = "";
    $("search-results").innerHTML = "";
    watchJob(job.id, { after, titleName, year, releaseName: rel.releaseName || "" });
  } catch (e) {
    err.textContent = e.message;
  }
}

async function watchJob(jobId, opts = {}) {
  $("dlg-job").showModal();
  $("job-detail").textContent = "waiting for runner…";
  $("job-bar").style.width = "0%";
  try {
    await ensureAccess();
    const last = native
      ? await native.invoke("watch_job", { server: state.server, jobId, timeoutSecs: 3600, access: state.access || null, refresh: state.refresh || null })
      : await pollUntilDone(jobId);
    $("job-bar").style.width = `${Math.round((last.progress || 0) * 100)}%`;
    $("job-detail").textContent = `${last.stage || ""} — ${last.detail || last.error || "done"}`;
    await loadLibrary();
    if (last.status === "JOB_STATUS_DONE" && opts.after && opts.after !== "prepare") {
      await afterReady(opts, last);
    }
  } catch (e) {
    $("job-detail").textContent = e.message;
  }
}

async function pollUntilDone(jobId) {
  for (;;) {
    const job = await rpc("GetJob", { id: jobId });
    $("job-bar").style.width = `${Math.round((job.progress || 0) * 100)}%`;
    $("job-detail").textContent = `${job.stage} — ${job.detail || ""}`;
    if (["JOB_STATUS_DONE", "JOB_STATUS_FAILED", "JOB_STATUS_CANCELLED"].includes(job.status)) return job;
    await new Promise((r) => setTimeout(r, 2000));
  }
}

/** After a job completes: "watch" -> play in mpv; "download" -> pull the file
 *  with the download.json sidecar; "prepare" -> nothing (already on Drive). */
async function afterReady(opts, last) {
  try {
    const title = await rpc("GetTitle", { id: last.titleId || "" });
    const rel = (title.releases || []).find((r) => r.file && (!opts.releaseName || r.releaseName === opts.releaseName)) || (title.releases || []).find((r) => r.file);
    if (!rel) return toast("Job finished but no playable file was reported", true);
    if (opts.after === "watch") {
      await playRelease(title, rel);
    } else if (opts.after === "download") {
      await downloadRelease(title, rel);
    }
  } catch (e) {
    toast(e.message, true);
  }
}

// ---------------------------------------------------------------- title detail

async function openTitle(id) {
  let title = state.titles.find((t) => t.id === id);
  if (!title) {
    try { title = await rpc("GetTitle", { id }); } catch (e) { return toast(e.message, true); }
  }
  if (!title) return;
  state.current = title;
  $("t-name").textContent = `${title.name}${title.year ? " (" + title.year + ")" : ""}`;
  $("player").hidden = true;
  $("player").removeAttribute("src");
  $("dl-progress").textContent = "";
  const releases = title.releases || [];
  const ready = releases.filter((r) => r.file);
  $("t-meta").textContent = `${releases.length} release(s) · ${ready.length} ready to stream${title.imdbId ? " · " + title.imdbId : ""}`;
  $("releases").innerHTML = releases
    .map((r, i) => {
      const sizeGB = r.sizeBytes ? fmtGB(r.sizeBytes) : "?";
      return `
      <div class="release">
        <span class="rname">${escapeHtml(r.releaseName || r.file || "release")}</span>
        <span class="rsize">${r.file ? fmtGB(r.sizeBytes) : sizeGB}</span>
        <span class="rmeta">${escapeHtml(r.source || "")}${r.hasSubtitle ? " · subs ✓" : ""}</span>
        ${r.file ? `<button data-i="${i}" data-act="play">Play</button>` : ""}
        ${r.file ? `<button data-i="${i}" data-act="dl" class="dl">Download</button>` : ""}
      </div>`;
    })
    .join("");
  for (const btn of $("releases").querySelectorAll("button")) {
    btn.addEventListener("click", () => {
      const rel = releases[Number(btn.dataset.i)];
      if (btn.dataset.act === "play") playRelease(title, rel).catch((e) => toast(e.message, true));
      else downloadRelease(title, rel).catch((e) => toast(e.message, true));
    });
  }
  $("dlg-title").showModal();
}

/** SkipDB/IntroDB segments for the title (graceful miss → []). */
async function fetchSegments(title) {
  if (!title.imdbId) return [];
  try {
    const duration = (title.runtimeMinutes || 90) * 60;
    const skip = await rest(`/api/skip/${title.imdbId}?duration=${duration}`);
    return skip.segments || [];
  } catch {
    return [];
  }
}

/** Last watch position (ListHistory) for resume. */
async function resumePosition(title) {
  try {
    const data = await rpc("ListHistory", { limit: 100 });
    return (data.items || []).find((x) => x.titleId === title.id) || null;
  } catch {
    return null;
  }
}

async function playRelease(title, release) {
  if (!release || !release.file) return toast("This release is not on Drive yet", true);
  const segments = await fetchSegments(title);
  const history = await resumePosition(title);
  const startAt =
    history && history.positionSeconds > 5 && history.positionSeconds < (history.durationSeconds || 1e9) - 10
      ? history.positionSeconds
      : 0;
  const settings = await rpc("GetPlayerSettings", {}).catch(() => ({}));
  if (native) {
    await ensureAccess();
    const url = await native.invoke("get_stream_url", {
      server: state.server,
      titleId: title.id,
      file: release.file,
      access: state.access || null,
      refresh: state.refresh || null,
    });
    // Native path: mpv with its own controls — resume, player options, and a
    // background watcher that keeps the server-side position in sync.
    const ok = await native
      .invoke("play_with_options", {
        url,
        title: title.name,
        options: {
          skipSilence: settings.skip_silence === true,
          loudnessNormalize: settings.loudness_normalize === true,
          speed: settings.default_speed || null,
          subOffset: null,
          secondarySub: null,
          maxBandwidthKbps: settings.max_bandwidth_kbps || null,
          resumeSeconds: startAt > 0 ? startAt : null,
          track: {
            server: state.server,
            titleId: title.id,
            access: state.access || null,
            deviceId: DEVICE_ID,
          },
        },
      })
      .catch((e) => {
        toast(String(e), true);
        return false;
      });
    if (!ok) playInline(`${state.server}${await streamPath(title.id, release.file)}`, title, startAt, segments);
    else if (startAt > 0) toast(`resuming at ${Math.floor(startAt / 60)}:${String(Math.floor(startAt % 60)).padStart(2, "0")}`);
  } else {
    const data = await rpc("GetStreamToken", { titleId: title.id, file: release.file });
    playInline(`${state.server}${data.url}?t=${data.token}`, title, startAt, segments);
  }
}

async function streamPath(titleId, file) {
  const data = await rpc("GetStreamToken", { titleId, file });
  return `${data.url}?t=${data.token}`;
}

async function downloadRelease(title, release) {
  if (!release || !release.file) return toast("This release is not on Drive yet", true);
  const data = await rpc("GetStreamToken", { titleId: title.id, file: release.file });
  const url = `${state.server}${data.url}?t=${data.token}`;
  const segments = await fetchSegments(title);
  const history = await resumePosition(title);
  if (native) {
    $("dl-progress").textContent = "downloading…";
    const out = await native.invoke("download_title", {
      url,
      outDir: (await defaultOutDir()) || ".",
      title: title.name,
      imdbId: title.imdbId || "",
      durationSeconds: (title.runtimeMinutes || 0) * 60,
      segmentsJson: JSON.stringify(segments),
      watchedAtDownload: history ? history.progressFraction || 0 : 0,
      connections: 6,
    });
    $("dl-progress").textContent = `saved → ${out.path} (+ download.json sidecar)`;
    toast("Download complete — plays offline");
  } else {
    window.open(url, "_blank");
  }
}

/** Inline playback with a Skip Intro button + watch-position events. */
function playInline(url, title, startAt, segments) {
  const player = $("player");
  let skipBtn = document.getElementById("skip-btn");
  if (!skipBtn) {
    skipBtn = document.createElement("button");
    skipBtn.id = "skip-btn";
    skipBtn.textContent = "Skip Intro ⏭";
    skipBtn.style.cssText =
      "position:absolute;left:1rem;bottom:4.5rem;display:none;padding:.6rem 1.1rem;border-radius:999px;border:1px solid var(--line);background:rgba(0,0,0,.8);color:#fff;cursor:pointer";
    skipBtn.addEventListener("click", () => {
      const seg = skipBtn._seg;
      if (seg) player.currentTime = seg.endSeconds;
    });
    player.parentElement.appendChild(skipBtn);
  }
  player.hidden = false;
  player.src = url;
  player.play().catch(() => toast("webview cannot decode this codec — mpv was unavailable", true));
  player.onloadedmetadata = () => {
    if (startAt > 0) player.currentTime = Math.min(startAt, Math.max(0, player.duration - 5));
  };
  let lastSave = 0;
  player.ontimeupdate = () => {
    const now = Date.now();
    if (now - lastSave > 15000 && player.duration) {
      lastSave = now;
      rpc("UpdateWatchPosition", {
        titleId: title.id,
        positionSeconds: player.currentTime,
        durationSeconds: player.duration,
        eventAt: Date.now(),
        deviceId: DEVICE_ID,
      }).catch(() => {});
    }
    const seg = (segments || []).find((s) => player.currentTime >= s.startSeconds && player.currentTime < s.endSeconds);
    skipBtn._seg = seg || null;
    skipBtn.style.display = seg ? "block" : "none";
    if (seg && seg.type !== "intro") skipBtn.textContent = `Skip ${seg.type.replace("_", " ")} ⏭`;
    else skipBtn.textContent = "Skip Intro ⏭";
  };
}

async function defaultOutDir() {
  try {
    if (native) {
      const home = await native.invoke("plugin:path|resolve_directory", { directory: "Download" }).catch(() => null);
      return home || ".";
    }
  } catch {}
  return ".";
}

// ---------------------------------------------------------------- settings

async function openSettings() {
  $("set-server-label").textContent = `Connected to ${state.server}${state.user ? " as " + (state.user.name || state.user.email) : ""}`;
  renderThemeRow();
  refreshServices();
  $("dlg-settings").showModal();
}

async function refreshServices() {
  const d = $("svc-drive");
  const g = $("svc-github");
  d.textContent = "checking…";
  g.textContent = "checking…";
  try {
    const c = await rest("/api/connect");
    d.textContent = c.drive?.connected ? "Connected ✓" : "Not connected";
    d.style.color = c.drive?.connected ? "var(--ok)" : "var(--muted)";
    g.textContent = c.github?.connected ? `Connected ✓ (@${c.github.login || "github"})` : "Not connected";
    g.style.color = c.github?.connected ? "var(--ok)" : "var(--muted)";
  } catch (e) {
    d.textContent = "status unavailable";
    g.textContent = "";
  }
}

async function openService(urlPath) {
  const url = `${state.server.replace(/\/$/, "")}${urlPath}`;
  if (native) {
    try {
      await native.invoke("open_in_browser", { url });
      toast("Opening your browser — approve access on the provider's page");
      return;
    } catch (e) {
      toast(String(e), true);
    }
  }
  window.open(url, "_blank");
}

// ---------------------------------------------------------------- wiring

$("btn-test").addEventListener("click", testServer);
$("in-server").addEventListener("keydown", (e) => { if (e.key === "Enter") continueToLogin(); });
$("btn-next-login").addEventListener("click", continueToLogin);
$("btn-login").addEventListener("click", login);
$("in-pass").addEventListener("keydown", (e) => { if (e.key === "Enter") login(); });
$("btn-save-tokens").addEventListener("click", () => {
  state.server = serverUrl();
  state.access = $("in-at").value.trim();
  state.refresh = $("in-rt").value.trim();
  if (!state.server) return toast("server URL required", true);
  persistSession();
  
// ---------------------------------------------------------------- admin dashboard

async function restSend(path, method, body) {
  const res = await fetch(`${state.server.replace(/\/$/, "")}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(state.access ? { authorization: `Bearer ${state.access}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && (await tryRefresh())) return restSend(path, method, body);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || `${method} ${path} failed (HTTP ${res.status})`);
  return data;
}

function fmtWhen(ts) { return ts ? new Date(Number(ts)).toLocaleString() : "never"; }

async function openAdmin() {
  $("dlg-admin").showModal();
  await renderAdmin();
}

async function renderAdmin() {
  const body = $("admin-body");
  body.innerHTML = '<p class="hint">Loading…</p>';
  try {
    const [ov, rep, usr] = await Promise.all([
      restSend("/api/admin/overview", "GET"),
      restSend("/api/admin/reports", "GET").catch(() => ({ reports: [] })),
      restSend("/api/admin/users", "GET").catch(() => ({ users: [] })),
    ]);
    const c = ov.counts || {};
    const m = ov.metrics || {};
    const drive = ov.drive && ov.drive.limit ? `Drive ${fmtGB(ov.drive.usage)} of ${fmtGB(ov.drive.limit)}` : "Drive not connected";
    const open = (rep.reports || []).filter((r) => r.status === "open");
    const stat = (label, n) => `<div class="stat"><div class="hint">${label}</div><div class="n">${escapeHtml(n ?? 0)}</div></div>`;
    body.innerHTML = `
      <div class="stat-row">
        ${stat("Users", c.users)}${stat("Titles", c.titles)}${stat("Files", c.files)}
        ${stat("Active jobs", c.jobsActive)}${stat("Failed (24h)", c.jobsFailed24h)}${stat("Open reports", c.reportsOpen)}
      </div>
      <p class="hint">Library ${fmtGB(ov.storageBytes)} · ${escapeHtml(drive)} · 24h: ${m.requests_24h ?? 0} requests, ${((m.error_rate_24h || 0) * 100).toFixed(1)}% errors, ${m.playback_starts_24h ?? 0} plays</p>
      <div class="admin-sec"><h3>Recent jobs</h3>${(ov.recentJobs || []).map((j) =>
        `<div class="admin-row"><span>${escapeHtml(j.status)}</span><span class="grow">${escapeHtml(j.release_name || j.kind)}${j.error ? " — " + escapeHtml(j.error) : ""}</span><span class="hint">${fmtWhen(j.updated_at)}</span></div>`).join("") || '<p class="hint">No jobs yet.</p>'}</div>
      <div class="admin-sec"><h3>Open reports</h3>${open.map((r) =>
        `<div class="admin-row"><span class="grow">${escapeHtml(r.target_type)} · ${escapeHtml(r.reason || "no reason")}</span>
          <button class="btn ghost small" data-report="${escapeHtml(r.id)}" data-action="hide" type="button">Hide</button>
          <button class="btn ghost small" data-report="${escapeHtml(r.id)}" data-action="allow" type="button">Allow</button></div>`).join("") || '<p class="hint">No open reports.</p>'}</div>
      <div class="admin-sec"><h3>Accounts</h3>${(usr.users || []).map((u) =>
        `<div class="admin-row"><span class="grow">${escapeHtml(u.name || u.username || u.id)}</span><span class="hint">last sign-in ${fmtWhen(u.last_login_at)}</span></div>`).join("")}</div>`;
    for (const b of body.querySelectorAll("button[data-report]")) {
      b.addEventListener("click", async () => {
        try {
          await restSend(`/api/admin/reports/${encodeURIComponent(b.dataset.report)}/resolve`, "POST", { action: b.dataset.action });
          toast("Report resolved");
          renderAdmin();
        } catch (e) { toast(e.message, true); }
      });
    }
  } catch (e) {
    body.innerHTML = `<p class="error">${escapeHtml(e.message)}</p>`;
  }
}

$("btn-admin").addEventListener("click", openAdmin);
$("btn-admin-refresh").addEventListener("click", renderAdmin);
$("btn-admin-close").addEventListener("click", () => $("dlg-admin").close());

bootstrap();
});

$("btn-settings").addEventListener("click", openSettings);
$("btn-settings-close").addEventListener("click", () => $("dlg-settings").close());
$("btn-change-backend").addEventListener("click", () => {
  $("dlg-settings").close();
  showConnect(false);
});
$("btn-logout").addEventListener("click", logout);
$("btn-connect-drive").addEventListener("click", () => openService("/auth/drive"));
$("btn-connect-github").addEventListener("click", () => openService("/auth/github/connect"));
$("btn-connect-refresh").addEventListener("click", refreshServices);

$("btn-smart").addEventListener("click", () => {
  $("search-error").textContent = "";
  $("dlg-smart").showModal();
  $("in-query").focus();
});
$("btn-run-search").addEventListener("click", runSmartSearch);
$("in-query").addEventListener("keydown", (e) => { if (e.key === "Enter") runSmartSearch(); });
$("btn-smart-close").addEventListener("click", () => $("dlg-smart").close());
$("btn-add") && $("btn-add").addEventListener("click", () => $("dlg-smart").showModal());

$("btn-offline").addEventListener("click", () => {
  $("offline-note").hidden = false;
  toast("Offline downloads live in your Downloads folder with a download.json sidecar");
});
$("btn-close-title").addEventListener("click", () => $("dlg-title").close());
$("btn-job-close").addEventListener("click", () => $("dlg-job").close());
$("search").addEventListener("input", (e) => {
  const q = e.target.value.toLowerCase();
  const filtered = state.titles.filter((t) => (t.name || "").toLowerCase().includes(q));
  const host = $("shelves");
  host.innerHTML = `<section class="shelf"><h2>Matches</h2><div class="shelf-row">${filtered.map(cardHtml).join("")}</div></section>`;
  for (const card of host.querySelectorAll(".card")) {
    card.addEventListener("click", () => openTitle(card.dataset.id));
  }
});


// ---------------------------------------------------------------- admin dashboard

async function restSend(path, method, body) {
  const res = await fetch(`${state.server.replace(/\/$/, "")}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(state.access ? { authorization: `Bearer ${state.access}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && (await tryRefresh())) return restSend(path, method, body);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || `${method} ${path} failed (HTTP ${res.status})`);
  return data;
}

function fmtWhen(ts) { return ts ? new Date(Number(ts)).toLocaleString() : "never"; }

async function openAdmin() {
  $("dlg-admin").showModal();
  await renderAdmin();
}

async function renderAdmin() {
  const body = $("admin-body");
  body.innerHTML = '<p class="hint">Loading…</p>';
  try {
    const [ov, rep, usr] = await Promise.all([
      restSend("/api/admin/overview", "GET"),
      restSend("/api/admin/reports", "GET").catch(() => ({ reports: [] })),
      restSend("/api/admin/users", "GET").catch(() => ({ users: [] })),
    ]);
    const c = ov.counts || {};
    const m = ov.metrics || {};
    const drive = ov.drive && ov.drive.limit ? `Drive ${fmtGB(ov.drive.usage)} of ${fmtGB(ov.drive.limit)}` : "Drive not connected";
    const open = (rep.reports || []).filter((r) => r.status === "open");
    const stat = (label, n) => `<div class="stat"><div class="hint">${label}</div><div class="n">${escapeHtml(n ?? 0)}</div></div>`;
    body.innerHTML = `
      <div class="stat-row">
        ${stat("Users", c.users)}${stat("Titles", c.titles)}${stat("Files", c.files)}
        ${stat("Active jobs", c.jobsActive)}${stat("Failed (24h)", c.jobsFailed24h)}${stat("Open reports", c.reportsOpen)}
      </div>
      <p class="hint">Library ${fmtGB(ov.storageBytes)} · ${escapeHtml(drive)} · 24h: ${m.requests_24h ?? 0} requests, ${((m.error_rate_24h || 0) * 100).toFixed(1)}% errors, ${m.playback_starts_24h ?? 0} plays</p>
      <div class="admin-sec"><h3>Recent jobs</h3>${(ov.recentJobs || []).map((j) =>
        `<div class="admin-row"><span>${escapeHtml(j.status)}</span><span class="grow">${escapeHtml(j.release_name || j.kind)}${j.error ? " — " + escapeHtml(j.error) : ""}</span><span class="hint">${fmtWhen(j.updated_at)}</span></div>`).join("") || '<p class="hint">No jobs yet.</p>'}</div>
      <div class="admin-sec"><h3>Open reports</h3>${open.map((r) =>
        `<div class="admin-row"><span class="grow">${escapeHtml(r.target_type)} · ${escapeHtml(r.reason || "no reason")}</span>
          <button class="btn ghost small" data-report="${escapeHtml(r.id)}" data-action="hide" type="button">Hide</button>
          <button class="btn ghost small" data-report="${escapeHtml(r.id)}" data-action="allow" type="button">Allow</button></div>`).join("") || '<p class="hint">No open reports.</p>'}</div>
      <div class="admin-sec"><h3>Accounts</h3>${(usr.users || []).map((u) =>
        `<div class="admin-row"><span class="grow">${escapeHtml(u.name || u.username || u.id)}</span><span class="hint">last sign-in ${fmtWhen(u.last_login_at)}</span></div>`).join("")}</div>`;
    for (const b of body.querySelectorAll("button[data-report]")) {
      b.addEventListener("click", async () => {
        try {
          await restSend(`/api/admin/reports/${encodeURIComponent(b.dataset.report)}/resolve`, "POST", { action: b.dataset.action });
          toast("Report resolved");
          renderAdmin();
        } catch (e) { toast(e.message, true); }
      });
    }
  } catch (e) {
    body.innerHTML = `<p class="error">${escapeHtml(e.message)}</p>`;
  }
}

$("btn-admin").addEventListener("click", openAdmin);
$("btn-admin-refresh").addEventListener("click", renderAdmin);
$("btn-admin-close").addEventListener("click", () => $("dlg-admin").close());

bootstrap();
