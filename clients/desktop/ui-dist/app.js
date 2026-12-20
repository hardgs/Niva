// Nova desktop UI — vanilla JS, no build step.
//
// Runs inside the Tauri webview (window.__TAURI__ present) where native
// commands are used for token refresh, mpv playback, resumable downloads
// and job watching. Falls back to plain fetch calls when opened in a
// regular browser.
"use strict";

const $ = (id) => document.getElementById(id);
const state = {
  server: localStorage.getItem("nova_server") || "",
  access: localStorage.getItem("nova_at") || "",
  refresh: localStorage.getItem("nova_rt") || "",
  titles: [],
  current: null,
};
const isTauri = typeof window.__TAURI__ !== "undefined";
const native = isTauri ? window.__TAURI__.core : null;

function toast(msg, isError = false) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.toggle("error", isError);
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (el.hidden = true), 3200);
}

// ---------------------------------------------------------------- transport

async function rpc(method, body = {}) {
  const res = await fetch(`${state.server.replace(/\/$/, "")}/nova.v1.Api/${method}`, {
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
      const out = await native.invoke("nova_refresh", { server: state.server, refresh: state.refresh });
      state.access = out.accessToken;
      if (out.refreshToken) {
        state.refresh = out.refreshToken;
        localStorage.setItem("nova_rt", state.refresh);
      }
      localStorage.setItem("nova_at", state.access);
      return true;
    }
    const res = await fetch(`${state.server.replace(/\/$/, "")}/api/refresh`, {
      method: "POST",
      headers: { "x-nova-refresh": state.refresh },
    });
    if (!res.ok) return false;
    const data = await res.json();
    state.access = data.access_token || "";
    if (data.refresh_token) {
      state.refresh = data.refresh_token;
      localStorage.setItem("nova_rt", state.refresh);
    }
    localStorage.setItem("nova_at", state.access);
    return Boolean(state.access);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- settings

function openSettings() {
  $("in-server").value = state.server;
  $("in-at").value = state.access;
  $("in-rt").value = state.refresh;
  $("login-link").textContent = `${state.server || "https://…"}/auth/google?flow=device`;
  $("dlg-settings").showModal();
}

async function saveSettings() {
  state.server = $("in-server").value.trim().replace(/\/$/, "");
  state.access = $("in-at").value.trim();
  state.refresh = $("in-rt").value.trim();
  if (!state.server) return toast("server URL required", true);
  localStorage.setItem("nova_server", state.server);
  localStorage.setItem("nova_at", state.access);
  localStorage.setItem("nova_rt", state.refresh);
  $("dlg-settings").close();
  await bootstrap();
}

function logout() {
  state.access = "";
  state.refresh = "";
  localStorage.removeItem("nova_at");
  localStorage.removeItem("nova_rt");
  $("dlg-settings").close();
  $("user-chip").hidden = true;
  $("grid").innerHTML = "";
  toast("logged out");
}

async function copyLoginUrl() {
  const url = `${state.server}/auth/google?flow=device`;
  try {
    await navigator.clipboard.writeText(url);
    toast("login URL copied — open it in your browser");
  } catch {
    toast(url, true);
  }
}

// ---------------------------------------------------------------- library

async function bootstrap() {
  if (!state.server) return openSettings();
  try {
    const me = await rpc("GetMe", {});
    const chip = $("user-chip");
    chip.textContent = me.name || me.email || "connected";
    chip.hidden = false;
    await loadLibrary();
  } catch (e) {
    openSettings();
    toast(e.message, true);
  }
}

async function loadLibrary() {
  const data = await rpc("ListTitles", { limit: 200 });
  state.titles = data.titles || [];
  renderGrid(state.titles);
}

function renderGrid(titles) {
  $("empty").hidden = titles.length > 0;
  $("grid").innerHTML = titles
    .map(
      (t) => `
      <div class="card" data-id="${t.id}">
        <div class="poster">${escapeHtml((t.name || "?")[0].toUpperCase())}</div>
        <div class="meta">
          <div class="name">${escapeHtml(t.name)}</div>
          <div class="sub">${t.year ? t.year + " · " : ""}${t.releases?.length || 0} release(s)</div>
        </div>
      </div>`,
    )
    .join("");
  for (const card of $("grid").children) {
    card.addEventListener("click", () => openTitle(card.dataset.id));
  }
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// ---------------------------------------------------------------- title detail

async function openTitle(id) {
  const title = state.titles.find((t) => t.id === id);
  if (!title) return;
  state.current = title;
  $("t-name").textContent = `${title.name}${title.year ? " (" + title.year + ")" : ""}`;
  $("player").hidden = true;
  $("player").removeAttribute("src");
  const releases = title.releases || [];
  const ready = releases.filter((r) => r.file);
  $("t-meta").textContent = `${releases.length} release(s) · ${ready.length} ready to stream`;
  $("releases").innerHTML = releases
    .map((r, i) => {
      const sizeGB = (r.sizeBytes / 1024 ** 3).toFixed(2);
      return `
      <div class="release">
        <span class="rname">${escapeHtml(r.releaseName)}</span>
        <span class="rmeta">${r.source} · ${sizeGB} GB · S:${r.seeders} · score ${(r.score).toFixed(2)}</span>
        ${r.file ? `<button data-i="${i}" data-act="play">Play</button>` : ""}
        ${r.file && r.hasSubtitle ? `<button data-i="${i}" data-act="dl">Download</button>` : ""}
      </div>`;
    })
    .join("");
  for (const btn of $("releases").querySelectorAll("button")) {
    btn.addEventListener("click", () => onReleaseAction(title, releases[Number(btn.dataset.i)], btn.dataset.act));
  }
  $("dlg-title").showModal();
}

async function onReleaseAction(title, release, act) {
  try {
    if (act === "play") {
      if (native) {
        await ensureAccess();
        const url = await native.invoke("get_stream_url", {
          server: state.server,
          titleId: title.id,
          file: release.file,
          access: state.access || null,
          refresh: state.refresh || null,
        });
        const ok = await native.invoke("play_with_mpv", { url, title: title.name }).catch(() => false);
        if (!ok) playInline(url);
      } else {
        const data = await rpc("GetStreamToken", { titleId: title.id, file: release.file });
        playInline(`${state.server}${data.url}?t=${data.token}`);
      }
    } else if (act === "dl") {
      const data = await rpc("GetStreamToken", { titleId: title.id, file: release.file });
      const url = `${state.server}${data.url}?t=${data.token}`;
      if (native) {
        $("dl-progress").textContent = "downloading…";
        const out = await native.invoke("download_release", {
          url,
          outDir: (await defaultOutDir()) || ".",
          connections: 6,
        });
        $("dl-progress").textContent = `saved → ${out.path}`;
      } else {
        window.open(url, "_blank");
      }
    }
  } catch (e) {
    toast(e.message, true);
  }
}

function playInline(url) {
  const player = $("player");
  player.src = url;
  player.hidden = false;
  player.play().catch(() => toast("webview cannot decode this codec — install mpv", true));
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

// ---------------------------------------------------------------- add media

function openAdd() {
  $("add-error").textContent = "";
  $("dlg-add").showModal();
}

async function startJob() {
  const name = $("in-name").value.trim();
  const magnet = $("in-magnet").value.trim();
  const year = Number($("in-year").value) || 0;
  if (!name || !magnet) {
    $("add-error").textContent = "title name and magnet are required";
    return;
  }
  try {
    const job = await rpc("StartJob", {
      kind: "acquire",
      magnet,
      titleName: name,
      year,
      makeSubtitle: $("in-sub").checked,
      releaseName: "",
    });
    $("dlg-add").close();
    watchJob(job.id);
  } catch (e) {
    $("add-error").textContent = e.message;
  }
}

async function watchJob(jobId) {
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

// ---------------------------------------------------------------- wiring

$("btn-settings").addEventListener("click", openSettings);
$("btn-save").addEventListener("click", saveSettings);
$("btn-logout").addEventListener("click", logout);
$("btn-copy-login").addEventListener("click", copyLoginUrl);
$("btn-add").addEventListener("click", openAdd);
$("btn-add-start").addEventListener("click", startJob);
$("btn-add-cancel").addEventListener("click", () => $("dlg-add").close());
$("btn-close-title").addEventListener("click", () => $("dlg-title").close());
$("btn-job-close").addEventListener("click", () => $("dlg-job").close());
$("search").addEventListener("input", (e) => {
  const q = e.target.value.toLowerCase();
  renderGrid(state.titles.filter((t) => (t.name || "").toLowerCase().includes(q)));
});

bootstrap();
