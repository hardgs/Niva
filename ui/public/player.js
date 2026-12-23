/* Niva player — the #/watch view and every player extra (UPDATEs 3, 6, 11, 12).
   Loaded after app.js; registers itself on window.NivaCore. */
(function () {
  "use strict";
  var C = window.NivaCore;
  if (!C) return; // app.js missing — nothing to do

  var h = C.h, btn = C.btn, chip = C.chip, toast = C.toast, t = C.t, rpc = C.rpc, rest = C.rest, restJson = C.restJson;
  var state = C.state;

  /** Player controls drawn by the app over libmpv. */
  async function nativePlayer(url, sub, start, name, save) {
    var android = window.NivaMpv;
    var invoke = !android && window.__TAURI__.core.invoke;
    var send = function () {
      var args = Array.prototype.slice.call(arguments);
      return android ? android.cmd(JSON.stringify(args)) : invoke("mpv_cmd", { args: args });
    };
    var embedded = true;
    try {
      if (android) android.open(url, sub, start || 0);
      else embedded = await invoke("mpv_open", { url: url, sub: sub, start: start || 0 });
    } catch (e) { toast("Could not start the player: " + e, "error"); return; }
    var last = [0, 0, false], ticks = 0;
    var time = h("span", null, "0:00");
    var seek = h("input", { type: "range", min: "0", max: "0", step: "1", "aria-label": "Seek", style: "flex:1" });
    // v47: h:mm:ss — a 90-minute movie used to render "90:23", unreadable.
    var clock = function (s) {
      s = Math.max(0, Math.floor(s));
      var hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
      return (hh ? hh + ":" + String(mm).padStart(2, "0") : String(mm)) + ":" + String(ss).padStart(2, "0");
    };
    seek.addEventListener("change", function () { send("seek", seek.value, "absolute"); });
    var b = function (label, fn) { return h("button", { class: "btn btn-ghost btn-small", onclick: fn }, label); };
    var play = b("Pause", function () { send("cycle", "pause"); });
    // v47: the overlay had NO volume and NO fullscreen control at all.
    var vol = h("input", { type: "range", min: "0", max: "100", step: "5", value: "100", "aria-label": "Volume", style: "width:90px" });
    vol.addEventListener("change", function () { send("set", "volume", Number(vol.value)); });
    var fsBtn = android ? null : b("Fullscreen", function () {
      // Windows embeds mpv inside the app window — element-fullscreen in the
      // webview cannot resize the OS window, so toggle it natively.
      invoke("mpv_window_fullscreen").catch(function () {});
    });
    var row = "display:flex;gap:.6rem;align-items:center;justify-content:center;flex-wrap:wrap;padding:12px;background:rgba(0,0,0,.6);color:#fff";
    var goBack = function () {
      // A direct deep link (app cold-started on #/watch) has no history —
      // history.back() did nothing and left the overlay stuck on screen.
      if (history.length > 1) history.back();
      else location.hash = "#/library";
    };
    var ui = h("div", { style: "position:fixed;inset:0;z-index:999;display:flex;flex-direction:column;justify-content:space-between;background:" + (embedded ? "transparent" : "#000") },
      h("div", { style: row }, b("Back", goBack), h("strong", null, name), fsBtn),
      h("div", null,
        h("div", { style: row }, time, seek),
        h("div", { style: row }, b("-10 s", function () { send("seek", "-10"); }), play, b("+10 s", function () { send("seek", "10"); }),
          b("Audio", function () { send("cycle", "aid"); }), b("Subtitles", function () { send("cycle", "sid"); }),
          h("span", null, "Vol "), vol)));
    document.body.append(ui);
    if (embedded) document.documentElement.classList.add("mpv-on");
    var timer = setInterval(async function () {
      try { last = android ? JSON.parse(android.state()) : await invoke("mpv_state"); } catch (e) { return; }
      seek.max = String(Math.floor(last[1]));
      if (document.activeElement !== seek) seek.value = String(Math.floor(last[0]));
      time.textContent = clock(last[0]) + " / " + clock(last[1]);
      play.textContent = last[2] ? "Play" : "Pause";
      if (++ticks % 20 === 0 && last[1]) save(last[0], last[1]);
    }, 500);
    window.addEventListener("hashchange", function () {
      clearInterval(timer);
      if (last[1]) save(last[0], last[1]);
      if (android) android.stop(); else invoke("mpv_stop");
      document.documentElement.classList.remove("mpv-on");
      ui.remove();
    }, { once: true });
  }

  var videoSingleton = null; // keep one element alive for the mini-player
  var currentPlayback = null; // { titleId, file, title, stop() }
  var playbackAC = null; // aborts the previous playback session's listeners
  var positionTimer = null; // 60 s savePosition interval of the current session

  // ------------------------------------------------------------------ utils

  /** One Web Audio graph per <video>: a media element can only be connected once. */
  function audioGraph(video) {
    if (!video._audio) {
      var ctx = new (window.AudioContext || window.webkitAudioContext)();
      var source = ctx.createMediaElementSource(video);
      var analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      var comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -35;
      comp.ratio.value = 6;
      var gain = ctx.createGain();
      gain.gain.value = 1.6;
      source.connect(analyser);
      analyser.connect(ctx.destination);
      comp.connect(gain);
      video._audio = { ctx: ctx, analyser: analyser, comp: comp, gain: gain };
    }
    if (video._audio.ctx.state === "suspended") video._audio.ctx.resume();
    return video._audio;
  }

  function setNight(video, on) {
    try {
      var g = audioGraph(video);
      g.analyser.disconnect();
      g.gain.disconnect();
      if (on) { g.analyser.connect(g.comp); g.gain.connect(g.ctx.destination); }
      else g.analyser.connect(g.ctx.destination);
    } catch (e) { /* Web Audio unavailable: normal sound */ }
  }

  function fmtTime(sec) {
    sec = Math.max(0, Math.floor(sec));
    // v47: h:mm:ss — long movies rendered as "90:23".
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return (h ? h + ":" + String(m).padStart(2, "0") : String(m)) + ":" + (s < 10 ? "0" : "") + s;
  }

  function typingInInput() {
    var el = document.activeElement;
    return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
  }

  function b64uFromU8(u8) {
    return btoa(String.fromCharCode.apply(null, u8)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  // ------------------------------------------------------------------ render

  C.registerView("watch", renderWatch);

  // YouTube-style overlay: seek bar, buttons, settings sheet, auto-hide.
  function mountControls(wrap, video, gestures, panel, signal) {
    var I = { play: "M8 5v14l11-7z", pause: "M6 5h4v14H6zm8 0h4v14h-4z", back: "M11 6 2.5 12l8.5 6zm10 0-8.5 6 8.5 6z", fwd: "M13 6l8.5 6-8.5 6zM3 6l8.5 6L3 18z",
      vol: "M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4z", mute: "M3 9v6h4l5 5V4L7 9H3zm12 0 2 2 2-2 1.4 1.4-2 2 2 2L19 15.8l-2-2-2 2-1.4-1.4 2-2-2-2z",
      cc: "M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm2 6v4h5v-2H8v0h3v-2zm7 0v4h5v-2h-3v0h3v-2z",
      gear: "M4 6h10v2H4zm12-2h2v6h-2zM4 16h4v2H4zm6-2h2v6h-2zm4 2h6v2h-6zM18 6h2v2h-2z", pip: "M3 5h18v14H3zm2 2v10h14V7zm7 5h6v4h-6z", full: "M4 4h6v2H6v4H4zm10 0h6v6h-2V6h-4zM4 14h2v4h4v2H4zm14 0h2v6h-6v-2h4z",
      // v51: these two buttons existed but had no icon path (empty SVG).
      grid: "M19 5H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zm0 12H5V7h14v10z",
      info: "M11 7h2v2h-2V7zm0 4h2v6h-2v-6zm1-9a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16z" };
    function icon(n) { return '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="' + I[n] + '"/></svg>'; }
    function b(n, label, fn) { var el = h("button", { class: "yt-btn", type: "button", "aria-label": label, title: label }); el.innerHTML = icon(n); el.addEventListener("click", function () { fn(); wake(); }); return el; }
    function on(target, ev, fn) { target.addEventListener(ev, fn, { signal: signal }); }
    function toggle() { if (video.paused) video.play().catch(function () {}); else video.pause(); }
    function seek(d) { video.currentTime = Math.max(0, Math.min(video.duration || 1e9, video.currentTime + d)); }
    var hideTimer;
    function wake() {
      wrap.classList.add("yt-show");
      clearTimeout(hideTimer);
      hideTimer = setTimeout(function () {
        // v51: never hide the controls while a menu is open or a control has keyboard focus.
        var ae = document.activeElement;
        var focusInControls = !!(ae && ae !== video && ae !== document.body && wrap.contains(ae));
        if (!video.paused && !sheet.classList.contains("on") && !focusInControls) wrap.classList.remove("yt-show");
      }, 2800);
    }
    function releaseOrient() {
      // v47: the landscape lock survived exiting fullscreen — the whole
      // browser stayed landscape-locked after one video.
      try { if (screen.orientation && screen.orientation.unlock) screen.orientation.unlock(); } catch (e) { /* desktop */ }
    }
    function full() {
      if (document.fullscreenElement) { document.exitFullscreen(); return; }
      if (wrap.classList.contains("yt-full")) { wrap.classList.remove("yt-full"); releaseOrient(); return; }
      var css = function () { wrap.classList.add("yt-full"); };
      // iPhone and some webviews have no element fullscreen on DIVs — but
      // the <video> itself does (native controls). Use it before the CSS
      // fallback so iOS gets a real player, not a stretched page.
      if (!wrap.requestFullscreen) {
        if (video.webkitEnterFullscreen) {
          try { video.webkitEnterFullscreen(); } catch (e) { css(); }
          return;
        }
        return css();
      }
      wrap.requestFullscreen()
        .then(function () {
          try { if (screen.orientation && screen.orientation.lock) screen.orientation.lock("landscape").catch(function () {}); } catch (e) { /* desktop */ }
        })
        .catch(css);
    }
    // v47: track OS fullscreen state — exiting via Esc / browser UI must
    // release the orientation lock and repaint the controls too.
    on(document, "fullscreenchange", function () {
      if (!document.fullscreenElement) releaseOrient();
      wake();
    });
    var bar = h("input", { type: "range", class: "yt-seek", min: "0", max: "1000", value: "0", "aria-label": "Seek" });
    var time = h("span", { class: "yt-time" }, "0:00 / 0:00");
    var playBtn = b("play", "Play (k)", toggle);
    var big = b("play", "Play", toggle); big.classList.add("yt-big");
    var muteBtn = b("vol", "Mute (m)", function () { video.muted = !video.muted; });
    var vol = h("input", { type: "range", class: "yt-vol", min: "0", max: "1", step: "0.05", value: String(video.volume), "aria-label": "Volume" });
    on(vol, "input", function () { video.volume = +vol.value; video.muted = false; });
    function captions() {
      var tt = video.textTracks[0];
      if (tt) tt.mode = tt.mode === "showing" ? "hidden" : "showing";
    }
    var sheet = h("div", { class: "yt-sheet" }, panel);

    // --- v48: aspect/scaling cycle (contain → cover → fill) ---------------
    var ASPECTS = ["contain", "cover", "fill"];
    var aspectIdx = 0;
    function cycleAspect() {
      aspectIdx = (aspectIdx + 1) % ASPECTS.length;
      video.style.objectFit = ASPECTS[aspectIdx];
      toastless(ASPECTS[aspectIdx]);
    }
    // Tiny transient label — same feel as the skip button, no toast machinery.
    var aspectFlash = h("span", { class: "yt-flash", role: "status" });
    function toastless(text) {
      aspectFlash.textContent = text;
      aspectFlash.classList.add("on");
      setTimeout(function () { aspectFlash.classList.remove("on"); }, 900);
    }

    // --- v48: stats overlay (buffer health, dropped frames, resolution) ---
    var stats = h("pre", { class: "yt-stats", "aria-hidden": "true" });
    var statsOn = false;
    function paintStats() {
      if (!statsOn) return;
      var d = video.duration || 0;
      var ahead = 0;
      for (var i = 0; i < video.buffered.length; i++) {
        if (video.buffered.start(i) <= video.currentTime && video.currentTime <= video.buffered.end(i)) {
          ahead = video.buffered.end(i) - video.currentTime;
        }
      }
      var q = null;
      try { q = video.getVideoPlaybackQuality ? video.getVideoPlaybackQuality() : null; } catch (e) { /* older engines */ }
      stats.textContent =
        video.videoWidth + "×" + video.videoHeight + " @ " + video.playbackRate.toFixed(2) + "×\n" +
        "buffer ahead " + ahead.toFixed(1) + "s" + (d ? " of " + fmtTime(d) : "") + "\n" +
        (q ? "dropped " + q.droppedVideoFrames + " / " + q.totalVideoFrames + " frames\n" : "") +
        "object-fit " + (video.style.objectFit || "contain") + "\n" +
        "src " + (offline ? "offline copy" : "cloud stream" + (localStorage.getItem("niva.streamcache") === "0" ? " (cache off)" : ""));
    }
    function toggleStats() {
      statsOn = !statsOn;
      stats.classList.toggle("on", statsOn);
      paintStats();
    }
    ["timeupdate", "progress", "ratechange", "resize"].forEach(function (e) { on(video, e, paintStats); });

    var row = h("div", { class: "yt-row" }, playBtn, b("back", "Back 10s (j)", function () { seek(-10); }), b("fwd", "Forward 10s (l)", function () { seek(10); }), muteBtn, vol, time,
      h("span", { class: "yt-gap" }), b("cc", "Subtitles (c)", captions),
      b("grid", "Scaling (a)", cycleAspect),
      b("info", "Playback stats", toggleStats),
      b("gear", "Settings", function () { sheet.classList.toggle("on"); }),
      document.pictureInPictureEnabled ? b("pip", "Picture in picture", function () { video.requestPictureInPicture().catch(function () {}); }) : null,
      b("full", "Fullscreen (f)", full));
    wrap.append(big, h("div", { class: "yt-bar" }, bar, row), sheet, aspectFlash, stats);
    var dragging = false;
    function paint() {
      var d = video.duration || 0, at = dragging ? (+bar.value / 1000) * d : video.currentTime;
      if (!dragging) bar.value = d ? String((at / d) * 1000) : "0";
      var buf = d && video.buffered.length ? (video.buffered.end(video.buffered.length - 1) / d) * 100 : 0;
      var pos = d ? (at / d) * 100 : 0;
      // v54: the 4px track is painted with a centered background layer inside a
      // 24px-tall input, so the seek control meets the 24px target-size rule.
      bar.style.backgroundImage = "linear-gradient(to right, var(--accent) 0 " + pos + "%, rgba(255,255,255,.5) " + pos + "% " + Math.max(pos, buf) + "%, rgba(255,255,255,.2) " + Math.max(pos, buf) + "% 100%)";
      bar.style.backgroundSize = "100% 4px";
      bar.style.backgroundPosition = "center";
      bar.style.backgroundRepeat = "no-repeat";
      bar.style.backgroundColor = "transparent";
      time.textContent = fmtTime(at) + " / " + fmtTime(d);
    }
    function state_() {
      playBtn.innerHTML = big.innerHTML = icon(video.paused ? "play" : "pause");
      muteBtn.innerHTML = icon(video.muted || !video.volume ? "mute" : "vol");
      wrap.classList.toggle("yt-paused", video.paused);
      wake();
    }
    on(bar, "input", function () { dragging = true; paint(); wake(); });
    on(bar, "change", function () { video.currentTime = (+bar.value / 1000) * (video.duration || 0); dragging = false; });
    ["timeupdate", "progress", "durationchange"].forEach(function (e) { on(video, e, paint); });
    ["play", "pause", "volumechange"].forEach(function (e) { on(video, e, state_); });
    on(video, "waiting", function () { wrap.classList.add("yt-wait"); });
    ["playing", "canplay", "pause"].forEach(function (e) { on(video, e, function () { wrap.classList.remove("yt-wait"); }); });
    var kind = "mouse";
    on(gestures, "pointerdown", function (ev) { kind = ev.pointerType; });
    on(gestures, "click", function () {
      if (sheet.classList.contains("on")) return sheet.classList.remove("on");
      if (kind === "mouse") toggle(); else if (wrap.classList.contains("yt-show") && !video.paused) wrap.classList.remove("yt-show"); else wake();
    });
    on(gestures, "dblclick", function () { if (kind === "mouse") full(); });
    on(wrap, "pointermove", function (ev) { if (ev.pointerType === "mouse") wake(); });
    on(wrap, "focusin", function () { wake(); });
    on(wrap, "focusout", function () { wake(); });
    on(document, "keydown", function (ev) {
      if (typingInInput() || !wrap.isConnected || ev.ctrlKey || ev.metaKey) return;
      var k = ev.key;
      if (k === "Escape") {
        // v51: Escape closes the topmost overlay first, then leaves fullscreen.
        if (sheet.classList.contains("on")) { sheet.classList.remove("on"); wake(); return; }
        if (document.fullscreenElement) { document.exitFullscreen().catch(function () {}); return; }
        if (wrap.classList.contains("yt-full")) wrap.classList.remove("yt-full");
        wake();
        return;
      }
      if (k === "f") full(); else if (k === "m") video.muted = !video.muted; else if (k === "c") captions();
      else if (k === "a") cycleAspect(); else if (k === "i") toggleStats();
      else if (k === "ArrowUp" || k === "ArrowDown") { ev.preventDefault(); video.volume = Math.max(0, Math.min(1, video.volume + (k === "ArrowUp" ? 0.05 : -0.05))); vol.value = String(video.volume); }
      wake();
    });
    paint(); state_();
  }

  async function renderWatch(r, seq) {
    var titleId = r.parts[1];
    var query = r.query;
    if (!titleId) { location.hash = "#/library"; return; }

    var content = h("div", null, h("p", { class: "muted" }, "Loading player…"));
    C.shell(content, "library");

    var title;
    try {
      title = await rpc("GetTitle", { id: titleId });
      C.titleCache([title]);
    } catch (err) {
      if (seq !== state.routeSeq) return;
      content.replaceChildren(C.errorBox(err));
      return;
    }
    if (seq !== state.routeSeq) return;

    var releases = title.releases || [];
    var ready = releases.filter(function (x) { return x.file; });
    var wantedFile = query.get("file");
    // ?release=<idx> selects a specific cut; only when the param is present —
    // Number(null) is 0 and would silently override ?file=.
    var releaseParam = query.get("release");
    var releaseIdx = releaseParam === null ? NaN : Number(releaseParam);
    var file;
    if (Number.isFinite(releaseIdx) && ready[releaseIdx]) file = ready[releaseIdx].file;
    else file = wantedFile || (ready.length ? ready[0].file : null);

    if (!file) {
      content.replaceChildren(
        h("div", { class: "player-head" }, h("h1", null, title.name), h("a", { href: "#/library" }, "Back to library")),
        h("div", { class: "empty" }, "This title has not finished downloading yet. Check the Jobs page."),
      );
      return;
    }

    var current = releases.filter(function (x) { return x.file === file; })[0] || {};
    var offline = query.get("offline") === "1";

    // --- deep links (UPDATE 6c/6d/6q) ---
    var deepT = Number(query.get("t")) || 0;
    var deepSkip = query.get("skip") || "";
    var deepMute = query.get("mute") === "1";

    // v15: the desktop client hands playback to local mpv (HEVC 10-bit,
    // loudness, dual subs) — the same device id keeps the watch position.
    var deviceId = localStorage.getItem("niva.device") || (function () {
      var id = "web-" + Math.random().toString(36).slice(2, 10);
      localStorage.setItem("niva.device", id);
      return id;
    })();
    var isDesktopTauri = false;
    try {
      isDesktopTauri = !!(window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke && !window.NivaMpv);
    } catch (e) { /* PWA */ }
    var forcedWebviewPlayback = sessionStorage.getItem("niva.mpv.webview") === "1";

    // --- video ---
    var video = videoSingleton || h("video", { controls: true, playsinline: true, preload: "metadata" });
    videoSingleton = video;
    video.controls = false;
    var subNote = h("p", { class: "muted small" });
    var hdrNote = h("p", { class: "muted small" });

    var playback = {
      titleId: titleId,
      file: file,
      title: title,
      stop: function () {
        savePosition(true);
        video.pause();
      },
    };
    currentPlayback = playback;

    async function resolveSource() {
      if (offline) {
        var dl = C.downloadsStore().find(function (d) { return d.titleId === titleId && d.file === file && d.status === "done"; });
        // v47: native clients store a REAL file (desktop offline dir / Android
        // app-private dir) — mpv plays the path directly, no Cache API needed.
        if (dl && dl.path) return { src: dl.path, note: "Playing from your offline download." };
        if (dl && "caches" in window) {
          var cache = await caches.open("niva-media-v1");
          var hit = await cache.match(dl.cacheUrl);
          if (hit) return { src: dl.cacheUrl, note: "Playing from your offline download." };
        }
        throw new Error("Offline copy not found — connect once to download it");
      }
      var tok = await rpc("GetStreamToken", { titleId: titleId, file: file });
      var src = tok.url + "?t=" + encodeURIComponent(tok.token);
      // v48: the "cache while streaming" setting is also carried in the URL
      // (?sc=0) so the service worker honors it even before it receives a
      // settings message — the disabled mode is never approximate.
      if (localStorage.getItem("niva.streamcache") === "0") src += "&sc=0";
      return { src: src, note: "" };
    }

    try {
      var src = await resolveSource();
      // Native apps: libmpv is the video engine, this page is the interface.
      // v47: offline playback is ALSO native now — resolveSource() returned a
      // local file path (mpv loads it like any media file).
      var offlineNativeSrc = offline && !/^(https?:|blob:|niva-)/.test(String(src.src || ""));
      if ((isDesktopTauri || window.NivaMpv) && (!offline || offlineNativeSrc)) {
        var subUrl = "";
        try {
          var st = await rpc("GetStreamToken", { titleId: titleId, file: file.replace(/\.[^.]+$/, ".srt") });
          subUrl = st.url + "?t=" + encodeURIComponent(st.token);
        } catch (e) { /* no sidecar */ }
        var resume = deepT;
        try {
          var hist = await rpc("ListHistory", { profileId: state.activeProfile, limit: 100 });
          var hit = (hist.items || []).filter(function (x) { return x.titleId === titleId; })[0];
          if (!resume && hit && hit.positionSeconds > 5 && hit.positionSeconds < (hit.durationSeconds || 1e9) - 10) resume = hit.positionSeconds;
        } catch (e) { /* resume is best effort */ }
        await nativePlayer(src.src, subUrl, resume, title.name || "Niva", function (pos, dur) {
          var evt = { profileId: state.activeProfile, titleId: titleId, season: current.season || title.parsedSeason || null,
            episode: current.episode || title.parsedEpisode || null, positionSeconds: pos, durationSeconds: dur, eventAt: Date.now(), deviceId: deviceId };
          rpc("UpdateWatchPosition", evt).catch(function () { C.queueWatchEvent(evt); });
        });
        return;
      }
      // New playback session on the reused <video> singleton: drop the
      // previous session's listeners + save interval before this one attaches,
      // else N stale savePosition closures fire per event and corrupt the
      // watch history across titles.
      if (playbackAC) playbackAC.abort();
      playbackAC = new AbortController();
      if (positionTimer !== null) clearInterval(positionTimer);
      positionTimer = null;
      video.src = src.src;
      if (src.note) subNote.textContent = src.note;
    } catch (err) {
      content.replaceChildren(C.errorBox(err));
      return;
    }

    // HDR badge + device decode check (UPDATE 6o) — non-blocking banner.
    if (title.hdrFormat) {
      var can = false;
      try { can = MediaSource.isTypeSupported("video/mp4; codecs=" + (title.hdrFormat === "dolby_vision" ? '"dvh1.05.06"' : '"hvc1.2.4.L153.B0"')); } catch (e) { can = false; }
      if (!can) {
        hdrNote.textContent = t("hdr_notice", "This title is {format} but your device may not decode it correctly.").replace("{format}", title.hdrFormat.toUpperCase());
        try {
          fetch("/healthz", { method: "HEAD" }); // no-op keepalive; log lives in structured logs
        } catch (e) { /* ignore */ }
      }
    }

    // --- skip segments (UPDATE 3c/3d) ---
    var segments = [];
    var scenes = [];
    if (title.imdbId && !offline) {
      try {
        var durGuess = 5400;
        var skip = await restJson("/api/skip/" + title.imdbId +
          "?duration=" + (title.runtimeMinutes ? title.runtimeMinutes * 60 : durGuess) +
          (title.parsedSeason ? "&s=" + title.parsedSeason : "") +
          (title.parsedEpisode ? "&e=" + title.parsedEpisode : "") +
          "&numbering=" + (title.episodeNumbering || "seasonal"));
        segments = skip.segments || [];
      } catch (e) { /* graceful miss: no button */ }
      try {
        var sc = await restJson("/api/scenes/" + title.imdbId);
        scenes = sc.scenes || [];
      } catch (e) { /* none */ }
    }

    // --- watch position + events (UPDATE 3a) ---
    var lastSave = 0;

    function savePosition(final) {
      if (!video.duration || !video.currentTime) return;
      var evt = {
        profileId: state.activeProfile,
        titleId: titleId,
        season: current.season || title.parsedSeason || null,
        episode: current.episode || title.parsedEpisode || null,
        positionSeconds: video.currentTime,
        durationSeconds: video.duration,
        eventAt: Date.now(),
        deviceId: deviceId,
      };
      var fraction = video.duration ? video.currentTime / video.duration : 0;
      if (!navigator.onLine) {
        C.queueWatchEvent(evt);
        return;
      }
      rpc("UpdateWatchPosition", evt).catch(function () { C.queueWatchEvent(evt); });
      if (final && fraction >= 0.9) {
        // Watchlist auto-removal on watch start (>90 s or manual) — 2c.
        if (state.watchlist[titleId]) {
          rpc("SetWatchlist", { titleId: titleId, on: false, profileId: state.activeProfile }).catch(function () { /* best effort */ });
          delete state.watchlist[titleId];
        }
      }
    }

    video.addEventListener("loadedmetadata", function () {
      // Deep link ?t= — clamp to runtime - 5 (UPDATE 6c).
      if (deepT > 0) video.currentTime = Math.min(deepT, Math.max(0, video.duration - 5));
      // Resume position from history.
      if (deepT <= 0) {
        rpc("ListHistory", { profileId: state.activeProfile, limit: 100 })
          .then(function (data) {
            var hit = (data.items || []).filter(function (x) { return x.titleId === titleId; })[0];
            if (hit && hit.positionSeconds > 5 && hit.positionSeconds < (hit.durationSeconds || 1e9) - 10) {
              video.currentTime = hit.positionSeconds;
            }
            // Smart speed rewatch (UPDATE 6l): watch_count >= 1 → 1.5× when enabled.
            if (state.playerSettings.smart_speed_rewatch && hit && (hit.watchCount || 0) >= 1) {
              setSpeed(1.5);
              toast("Rewatch — starting at 1.5×", "ok");
            }
          })
          .catch(function () { /* resume is best-effort */ });
      }
      if (deepMute) video.muted = true;
      if (deepSkip) autoSkipCategory(deepSkip, true);
    }, { signal: playbackAC.signal });
    video.addEventListener("timeupdate", function () {
      var now = Date.now();
      if (now - lastSave < 15000) return;
      lastSave = now;
      savePosition(false);
      updateSkipButton();
      updateRewatchMarkers();
    }, { signal: playbackAC.signal });
    video.addEventListener("pause", function () { savePosition(false); }, { signal: playbackAC.signal });
    positionTimer = setInterval(function () {
      if (!video.paused && !video.ended) savePosition(false);
    }, 60000);
    window.addEventListener("beforeunload", function () {
      // v47: an async rpc fetch is dropped by the browser on unload — the
      // last 15 s of position were lost on every tab close. A keepalive
      // fetch survives; native goes through the core as before.
      if (!video.duration || !video.currentTime) return;
      var evt = {
        profileId: state.activeProfile,
        titleId: titleId,
        season: current.season || title.parsedSeason || null,
        episode: current.episode || title.parsedEpisode || null,
        positionSeconds: video.currentTime,
        durationSeconds: video.duration,
        eventAt: Date.now(),
        deviceId: deviceId,
      };
      if (window.NivaCore && window.NivaCore.savePositionKeepalive) {
        window.NivaCore.savePositionKeepalive(evt);
      } else {
        savePosition(true);
      }
    }, { signal: playbackAC.signal });

    // Dropped connection or expired stream link: get a new one and resume.
    var played = false, retries = 0, lastTime = 0, retryTimer = null;
    video.addEventListener("playing", function () { played = true; retries = 0; }, { signal: playbackAC.signal });
    video.addEventListener("timeupdate", function () { if (video.currentTime > 0) lastTime = video.currentTime; }, { signal: playbackAC.signal });
    function recover() {
      if (!video.isConnected) return;
      if (retries >= 6) { subNote.textContent = "Connection lost. Reload the page to try again."; return; }
      subNote.textContent = "Reconnecting…";
      clearTimeout(retryTimer);
      retryTimer = setTimeout(async function () {
        try {
          var next = await resolveSource();
          var at = lastTime;
          video.addEventListener("loadedmetadata", function () {
            video.currentTime = at;
            video.play().catch(function () { /* user can press play */ });
            subNote.textContent = "";
          }, { once: true, signal: playbackAC.signal });
          video.src = next.src;
        } catch (e) { recover(); }
      }, Math.min(1000 * Math.pow(2, retries++), 15000));
    }
    video.addEventListener("error", function () {
      var code = video.error && video.error.code;
      if (played || code === 2) recover();
      else subNote.textContent = "Could not load this video. Check your connection; some MKV files also don't play in browsers.";
    }, { signal: playbackAC.signal });

    // --- subtitles (translated + original + dual mode UPDATE 12a) ---
    var subtitleOffset = 0; // seconds
    var dualMode = false;
    var pairs = [];
    var activeCues = []; // current pair/cue for word lookup + replay
    var dualOverlay = h("div", { class: "dual-subs", "aria-live": "off" });
    var knownWords = {};

    function loadKnownWords() {
      try { knownWords = JSON.parse(localStorage.getItem("niva.vocab") || "{}"); } catch (e) { knownWords = {}; }
    }
    loadKnownWords();

    function wordCard(word, cuePair) {
      var cardEl = h("div", { class: "word-card card", role: "dialog" });
      var close = btn("✕", null, { class: "btn btn-ghost btn-small", "aria-label": "Close", onclick: function () { cardEl.remove(); } });
      cardEl.append(h("div", { class: "player-head" }, h("strong", null, word), close));
      var defEl = h("div", { class: "muted small" }, "Looking up…");
      cardEl.append(defEl);
      var lemma = "";
      restJson("/api/dict/lookup?word=" + encodeURIComponent(word) + "&lang=" + (cuePair && cuePair.lang || "en"))
        .then(function (d) {
          lemma = d.lemma || word;
          defEl.replaceChildren(
            h("div", null, d.partOfSpeech ? "(" + d.partOfSpeech + ")" : ""),
            h("div", null, d.definition || "No definition found."),
            h("div", { class: "muted small" }, "via " + d.source));
        })
        .catch(function (e) { defEl.textContent = e.message; });
      var stateBtn = h("div", { class: "tile-meta" },
        btn("Known", "check", {
          class: "btn btn-ghost btn-small",
          onclick: function () { setVocab(word, lemma, "known"); cardEl.remove(); renderDualCue(); },
        }),
        btn("Learning", "refresh", {
          class: "btn btn-ghost btn-small",
          onclick: function () { setVocab(word, lemma, "learning"); cardEl.remove(); renderDualCue(); },
        }));
      cardEl.append(stateBtn);
      document.body.append(cardEl);
      setTimeout(function () { cardEl.remove(); }, 12000);
    }

    function setVocab(word, lemma, wordState) {
      knownWords[word.toLowerCase()] = wordState;
      if (lemma && lemma !== word.toLowerCase()) knownWords[lemma] = wordState;
      localStorage.setItem("niva.vocab", JSON.stringify(knownWords));
      rest("/api/vocab", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ profileId: state.activeProfile, lemma: lemma || word.toLowerCase(), state: wordState }),
      }).catch(function () { /* offline — localStorage is the fallback */ });
    }

    function wordify(text, lang) {
      var wrap = h("span", null);
      String(text).split(/(\s+)/).forEach(function (piece) {
        if (/^[A-Za-zÀ-ÿ'-]+$/.test(piece)) {
          var known = knownWords[piece.toLowerCase()];
          var cls = known === "known" ? " w-known" : known === "learning" ? " w-learning" : "";
          var w = h("span", { class: "w" + cls, role: "button", tabindex: "0" }, piece);
          var open = function () { wordCard(piece, { lang: lang }); };
          w.addEventListener("click", open);
          w.addEventListener("keydown", function (ev) { if (ev.key === "Enter") open(); });
          wrap.append(w);
        } else {
          wrap.append(document.createTextNode(piece));
        }
      });
      return wrap;
    }

    function renderDualCue() {
      if (!dualMode) return;
      var nowMs = video.currentTime * 1000 - subtitleOffset * 1000;
      var pair = null;
      for (var i = 0; i < pairs.length; i++) {
        if (nowMs >= pairs[i].startMs && nowMs <= pairs[i].endMs) { pair = pairs[i]; break; }
      }
      dualOverlay.replaceChildren();
      if (!pair) return;
      activeCues = [pair];
      var dim = state.playerSettings.dim_known_words;
      dualOverlay.append(
        h("div", { class: "dual-src" }, wordify(pair.srcText, "en")),
        h("div", { class: "dual-dst" }, pair.dstText),
      );
      if (!dim) dualOverlay.classList.remove("dim");
      else dualOverlay.classList.add("dim");
    }

    function attachSubtitles() {
      var base = String(file).replace(/\.[^.]+$/, "");
      var hasSub = !!(current && current.hasSubtitle);
      if (!hasSub || offline) return;
      rpc("GetStreamToken", { titleId: titleId, file: base + ".srt" })
        .then(function (st) { return fetch(st.url + "?t=" + encodeURIComponent(st.token)); })
        .then(function (res) {
          if (!res.ok) throw new Error("subtitles HTTP " + res.status);
          return res.text();
        })
        .then(function (srt) {
          var track = video.querySelector("track");
          if (track) track.remove();
          var el = h("track", { kind: "subtitles", label: "Niva subtitles", srclang: "en", default: true });
          video.append(el);
          el.src = URL.createObjectURL(new Blob([srtToVtt(srt, subtitleOffset)], { type: "text/vtt" }));
          if (subNote && !subNote.textContent) subNote.textContent = "Auto-generated subtitles attached.";
        })
        .catch(function () { /* subtitles are optional — never break playback */ });

      // Dual subtitles (UPDATE 12a): fetch pairs; disable the toggle when absent.
      restJson("/api/subtitle-pairs?title_id=" + encodeURIComponent(titleId) + "&file=" + encodeURIComponent(file))
        .then(function (p) {
          pairs = p.pairs || [];
          dualBtn.disabled = pairs.length === 0;
          dualBtn.title = pairs.length ? "Dual subtitles" : "Dual subtitles not available for this title";
        })
        .catch(function () { dualBtn.disabled = true; });
    }
    attachSubtitles();

    function refreshSubtitles() {
      var track = video.querySelector("track");
      var src = chosenSubSource();
      if (track && src) {
        rpc("GetStreamToken", { titleId: titleId, file: src })
          .then(function (st) { return fetch(st.url + "?t=" + encodeURIComponent(st.token)); })
          .then(function (res) { return res.text(); })
          .then(function (srt) {
            track.src = URL.createObjectURL(new Blob([srtToVtt(srt, subtitleOffset)], { type: "text/vtt" }));
            video.textTracks[0].mode = "showing";
          })
          .catch(function () { /* keep old */ });
      }
    }

    function srtToVtt(srt, offset) {
      function shift(matched) {
        var h = Number(matched.slice(0, 2)), m = Number(matched.slice(3, 5)), s = Number(matched.slice(6, 8)), ms = Number(matched.slice(9, 12));
        var total = h * 3600 + m * 60 + s + ms / 1000 + (offset || 0);
        if (total < 0) total = 0;
        var hh = Math.floor(total / 3600), mm = Math.floor((total % 3600) / 60), ss = Math.floor(total % 60), mmm = Math.round((total % 1) * 1000);
        return String(hh).padStart(2, "0") + ":" + String(mm).padStart(2, "0") + ":" + String(ss).padStart(2, "0") + "." + String(mmm).padStart(3, "0");
      }
      var shifted = String(srt).replace(/\r/g, "").replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, function (m) { return shift(m.replace(",", ".")); });
      return "WEBVTT\n\n" + shifted;
    }

    // --- UPDATE 13: per-track exports — every track is its own Drive file.
    // Audio switch = video muted + a synced <audio> with the chosen track
    // (a <video> tag cannot play a separate audio-only track natively — this
    // drift-corrected pair is the standard workaround). Sub switch re-sources
    // the <track> element from the chosen srt/vtt export. --------------------
    var trackList = current.tracks || [];
    var audioTracks = trackList.filter(function (x) { return x.kind === "audio" && x.file; });
    var subTracks = trackList.filter(function (x) { return x.kind === "subtitle" && x.file; });
    var extAudio = null;
    var chosenSub = "auto"; // "auto" (Niva AI sidecar) | "off" | "t<i>" (track file)

    function trackName(tr) {
      return (tr.title || tr.language || tr.codec || tr.kind) + (tr.codec ? " · " + tr.codec : "");
    }

    function chosenSubSource() {
      if (chosenSub === "off") return null;
      if (chosenSub === "auto") return String(file).replace(/\.[^.]+$/, "") + ".srt";
      var i = Number(String(chosenSub).slice(1));
      return (subTracks[i] && subTracks[i].file) || null;
    }

    function teardownExtAudio() {
      if (extAudio) { extAudio.pause(); extAudio.removeAttribute("src"); extAudio.remove(); extAudio = null; }
      video.muted = false;
    }

    function setAudioTrack(tr) {
      if (!tr) { teardownExtAudio(); return Promise.resolve(); }
      return rpc("GetStreamToken", { titleId: titleId, file: tr.file }).then(function (st) {
        teardownExtAudio();
        extAudio = h("audio", { src: st.url + "?t=" + encodeURIComponent(st.token), preload: "auto" });
        extAudio.style.display = "none";
        document.body.append(extAudio);
        video.muted = true; // the muxed audio steps aside for the chosen track
        extAudio.currentTime = video.currentTime;
        if (!video.paused) extAudio.play().catch(function () { /* tap to play */ });
        extAudio.addEventListener("error", function () {
          toast("This browser can't decode that audio track — back to original", "error");
          if (audioSelect) audioSelect.value = "original";
          teardownExtAudio();
        });
      });
    }

    // keep <audio> glued to the <video> (drift > 300 ms → resync)
    video.addEventListener("play", function () { if (extAudio) extAudio.play().catch(function () {}); }, { signal: playbackAC.signal });
    video.addEventListener("pause", function () { if (extAudio) extAudio.pause(); }, { signal: playbackAC.signal });
    video.addEventListener("seeking", function () { if (extAudio) { try { extAudio.currentTime = video.currentTime; } catch (e) { /* not loaded yet */ } } }, { signal: playbackAC.signal });
    video.addEventListener("ratechange", function () { if (extAudio) extAudio.playbackRate = video.playbackRate; }, { signal: playbackAC.signal });
    video.addEventListener("timeupdate", function () {
      if (!extAudio) return;
      if (Math.abs(extAudio.currentTime - video.currentTime) > 0.3) {
        try { extAudio.currentTime = video.currentTime; } catch (e) { /* pending */ }
      }
    }, { signal: playbackAC.signal });
    video.addEventListener("ended", function () { if (extAudio) extAudio.pause(); }, { signal: playbackAC.signal });

    var audioSelect = h("select", { class: "input", "aria-label": t("audio_track", "Audio track"), style: "max-width:180px" });
    audioSelect.append(h("option", { value: "original" }, "Original"));
    audioTracks.forEach(function (tr, i) {
      var o = h("option", { value: String(i) }, trackName(tr) + (tr.web ? "" : " · native only"));
      if (!tr.web) o.disabled = true; // mka/ac3/dts: ExoPlayer + desktop only
      audioSelect.append(o);
    });
    audioSelect.addEventListener("change", function () {
      var tr = audioSelect.value === "original" ? null : audioTracks[Number(audioSelect.value)];
      setAudioTrack(tr).catch(function (e) { toast(e.message, "error"); audioSelect.value = "original"; });
    });

    var subSelect = h("select", { class: "input", "aria-label": t("subtitle_track", "Subtitle track"), style: "max-width:200px" });
    subSelect.append(h("option", { value: "auto" }, current.hasSubtitle ? "Niva AI (English)" : "Off"));
    subTracks.forEach(function (tr, i) {
      var f = String(tr.file).toLowerCase();
      var ok = f.endsWith(".srt") || f.endsWith(".vtt");
      var o = h("option", { value: "t" + i }, trackName(tr) + (ok ? "" : " · native only"));
      if (!ok) o.disabled = true; // ass/ssa: no <track> renderer in browsers
      subSelect.append(o);
    });
    subSelect.addEventListener("change", function () {
      chosenSub = subSelect.value;
      var src = chosenSubSource();
      var tr = video.querySelector("track");
      if (!src) { if (tr) tr.remove(); return; }
      rpc("GetStreamToken", { titleId: titleId, file: src })
        .then(function (st) { return fetch(st.url + "?t=" + encodeURIComponent(st.token)); })
        .then(function (res) { if (!res.ok) throw new Error("subtitles HTTP " + res.status); return res.text(); })
        .then(function (text) {
          var isVtt = /\.vtt$/i.test(src);
          if (tr) tr.remove();
          var el = h("track", { kind: "subtitles", label: "Niva", srclang: "en", default: true });
          video.append(el);
          el.src = URL.createObjectURL(new Blob([isVtt ? text : srtToVtt(text, subtitleOffset)], { type: "text/vtt" }));
          if (video.textTracks[0]) video.textTracks[0].mode = "showing";
        })
        .catch(function (e) { toast("Subtitles failed: " + e.message, "error"); });
    });

    // stop the external audio together with the playback it belongs to
    (function () {
      var prevStop = playback.stop;
      playback.stop = function () { teardownExtAudio(); prevStop(); };
    })();

    var trackGroup = h("div", { class: "ctl-group", role: "group", "aria-label": t("tracks", "Tracks") },
      h("span", { class: "ctl-label" }, t("tracks", "Tracks")));
    if (audioTracks.length) trackGroup.append(audioSelect);
    if (subTracks.length || current.hasSubtitle) trackGroup.append(subSelect);
    if (audioTracks.length === 0 && subTracks.length === 0) trackGroup.style.display = "none";

    var dualBtn = btn(t("dual_subtitles"), "cc", {
      class: "btn btn-ghost btn-small",
      disabled: true,
      onclick: function () {
        dualMode = !dualMode;
        dualOverlay.classList.toggle("on", dualMode);
        dualBtn.classList.toggle("on", dualMode);
        if (dualMode) {
          var track = video.querySelector("track");
          if (track) video.textTracks[0].mode = "hidden";
          renderDualCue();
        } else {
          var tr = video.querySelector("track");
          if (tr) video.textTracks[0].mode = "showing";
        }
      },
    });

    // --- skip buttons + auto-skip (UPDATE 3c) ---
    var skipBtn = h("button", { class: "skip-btn", "aria-live": "polite" });
    skipBtn.addEventListener("click", function () {
      var seg = skipBtn._seg;
      if (seg) {
        video.currentTime = seg.endSeconds;
        toast("Skipped " + seg.label, "ok");
      }
    });

    var autoSkipOn = !!state.playerSettings.auto_skip_intro;
    function updateSkipButton() {
      var now = video.currentTime;
      var seg = null;
      for (var i = 0; i < segments.length; i++) {
        if (now >= segments[i].startSeconds && now < segments[i].endSeconds) { seg = segments[i]; break; }
      }
      if (seg) {
        seg.label = seg.type === "intro" ? t("skip_intro") : seg.type === "recap" ? t("skip_recap") : seg.type === "outro" ? t("skip_outro") : t("skip_preview");
        skipBtn.textContent = seg.label + " ⏭";
        skipBtn._seg = seg;
        skipBtn.classList.add("on");
        if (autoSkipOn && seg.source !== "skipdb_estimate") {
          video.currentTime = seg.endSeconds;
          toast("Auto-skipped " + seg.label, "ok");
        }
      } else {
        skipBtn.classList.remove("on");
        skipBtn._seg = null;
      }
    }

    function autoSkipCategory(category, immediate) {
      var seg = segments.filter(function (s) { return s.type === category; })[0];
      if (seg && (!immediate || video.currentTime < seg.startSeconds + 30)) {
        video.currentTime = seg.endSeconds;
        toast("Skipped " + category, "ok");
      }
    }

    // --- chapters drawer (UPDATE 3g + 6g) ---
    var chapterDrawer = h("div", { class: "chapters card", "aria-label": t("chapters") });
    var allChapters = (title.chapters || []).map(function (c) {
      return { startSeconds: (c.start_ms || 0) / 1000, endSeconds: (c.end_ms || 0) / 1000, label: c.title || "Chapter", source: "file" };
    });
    segments.forEach(function (s) {
      var label = s.type === "intro" ? "Intro" : s.type === "recap" ? "Recap" : s.type === "outro" ? "Outro" : "Preview";
      allChapters.push({ startSeconds: s.startSeconds, endSeconds: s.endSeconds, label: label + " " + fmtTime(s.startSeconds) + " → " + fmtTime(s.endSeconds), source: "skipdb" });
    });
    allChapters.sort(function (a, b) { return a.startSeconds - b.startSeconds; });
    allChapters.forEach(function (c) {
      chapterDrawer.append(h("button", {
        class: "ctx-item",
        onclick: function () { video.currentTime = Math.max(0, c.startSeconds + 0.01); video.play(); },
      }, (c.source === "skipdb" ? "⏭ " : "◉ ") + c.label));
    });

    // --- rewatch markers (UPDATE 6k) ---
    var timelineMarkers = h("div", { class: "timeline-markers", "aria-hidden": "true" });
    var priorRanges = [];
    function updateRewatchMarkers() {
      var hist = state.progress[titleId];
      timelineMarkers.replaceChildren();
      if (!hist || !hist.positionSeconds || !video.duration) return;
      if ((hist.watchCount || 0) >= 1 || hist.progressFraction >= 0.9) {
        // Mark the range watched in the previous sitting.
        var el = h("span", { class: "marker" });
        el.style.left = "0%";
        el.style.width = Math.min(100, (hist.positionSeconds / video.duration) * 100) + "%";
        timelineMarkers.append(el);
      }
    }

    // --- speed (UPDATE 6h) with pitch preservation ---
    function setSpeed(rate) {
      video.playbackRate = rate;
      try {
        video.preservesPitch = true;
        video.mozPreservesPitch = true;
        video.webkitPreservesPitch = true;
      } catch (e) { /* older browsers */ }
      speedLabel.textContent = rate + "×";
    }
    var speedLabel = h("span", { class: "muted small" }, "1×");
    var speedCtl = h("div", { class: "tile-meta" },
      btn("−", null, { class: "btn btn-ghost btn-small", "aria-label": "Slower", onclick: function () { setSpeed(Math.max(0.5, Math.round((video.playbackRate - 0.25) * 100) / 100)); } }),
      speedLabel,
      btn("+", null, { class: "btn btn-ghost btn-small", "aria-label": "Faster", onclick: function () { setSpeed(Math.min(3, Math.round((video.playbackRate + 0.25) * 100) / 100)); } }));

    // --- skip silence (UPDATE 6a) — AudioContext + AnalyserNode RMS ---
    var silenceOn = false;
    var silenceCtx = null;
    var silenceRaf = null;
    var silenceSince = 0;
    function toggleSilence() {
      silenceOn = !silenceOn;
      silenceBtn.classList.toggle("on", silenceOn);
      if (silenceOn) {
        try {
          var graph = audioGraph(video);
          silenceCtx = graph.ctx;
          var analyser = graph.analyser;
          var buf = new Uint8Array(analyser.fftSize);
          var loop = function () {
            analyser.getByteTimeDomainData(buf);
            var sum = 0;
            for (var i = 0; i < buf.length; i++) { var v = (buf[i] - 128) / 128; sum += v * v; }
            var rms = Math.sqrt(sum / buf.length);
            var now = performance.now();
            if (rms < 0.0035) { // ≈ -50 dB
              if (silenceSince && now - silenceSince > 500) video.currentTime += 0.1; // nudge forward
              if (!silenceSince) silenceSince = now;
            } else {
              silenceSince = 0;
            }
            silenceRaf = requestAnimationFrame(loop);
          };
          loop();
          toast("Skip silence on — mutes are nudged past", "ok");
        } catch (e) {
          toast("Skip silence needs direct audio access", "error");
          silenceOn = false;
        }
      } else {
        if (silenceRaf) cancelAnimationFrame(silenceRaf);
        silenceCtx = null;
      }
    }
    var silenceBtn = btn(t("skip_silence"), "close", { class: "btn btn-ghost btn-small", onclick: toggleSilence });

    // --- subtitle sync ±0.5s (UPDATE 6b) ---
    function nudgeSubs(delta) {
      subtitleOffset = Math.max(-30, Math.min(30, subtitleOffset + delta));
      syncLabel.textContent = (subtitleOffset > 0 ? "+" : "") + subtitleOffset.toFixed(1) + "s";
      refreshSubtitles();
      rpc("SetPlayerSettings", { profileId: state.activeProfile, settings: { subtitle_offset: subtitleOffset } }).catch(function () { });
    }
    var syncLabel = h("span", { class: "muted small" }, "0.0s");
    var syncCtl = h("div", { class: "tile-meta", title: t("subtitle_sync") + " — [ and ] keys" },
      btn("−0.5s", null, { class: "btn btn-ghost btn-small", onclick: function () { nudgeSubs(-0.5); } }),
      syncLabel,
      btn("+0.5s", null, { class: "btn btn-ghost btn-small", onclick: function () { nudgeSubs(0.5); } }),
      btn("reset", null, { class: "btn btn-ghost btn-small", onclick: function () { subtitleOffset = 0; syncLabel.textContent = "0.0s"; refreshSubtitles(); } }));

    // --- sentence replay (UPDATE 12c) ---
    function replayCue(previous) {
      var list = pairs.length ? pairs : [];
      var nowMs = video.currentTime * 1000;
      var idx = -1;
      for (var i = 0; i < list.length; i++) {
        if (nowMs >= list[i].startMs && nowMs <= list[i].endMs) { idx = i; break; }
        if (nowMs > list[i].endMs) idx = i; // last passed cue
      }
      if (previous) idx = Math.max(0, idx - 1);
      var cue = list[idx];
      if (!cue) return;
      var behavior = state.playerSettings.replay_behavior || "seek_and_pause";
      var prevRate = video.playbackRate;
      video.currentTime = cue.startMs / 1000 + (subtitleOffset || 0) * -1;
      video.play();
      if (behavior === "slow_replay") setSpeed(0.75);
      var end = cue.endMs / 1000;
      var watch = function () {
        if (video.currentTime >= end) {
          if (behavior === "seek_and_pause") video.pause();
          if (behavior === "slow_replay") setSpeed(prevRate || 1);
          video.removeEventListener("timeupdate", watch);
        }
      };
      video.addEventListener("timeupdate", watch, { signal: playbackAC.signal });
    }

    // --- gestures (UPDATE 1a) ---
    var gestureHost = h("div", { class: "gesture-host" });
    var lastTap = 0;
    var lastTapX = 0;
    var longPressTimer = null;
    var preLongPressRate = 1;
    var seekFlash = null;
    function flashSeek(text) {
      if (seekFlash) seekFlash.remove();
      seekFlash = h("div", { class: "seek-flash" }, text);
      gestureHost.append(seekFlash);
      setTimeout(function () { if (seekFlash) seekFlash.remove(); }, 700);
    }
    gestureHost.addEventListener("touchstart", function (ev) {
      if (ev.touches.length !== 1) return;
      var x = ev.touches[0].clientX;
      longPressTimer = setTimeout(function () {
        preLongPressRate = video.playbackRate;
        setSpeed(2);
        flashSeek("2×");
      }, 600);
      lastTapX = x;
    }, { passive: true });
    gestureHost.addEventListener("touchend", function (ev) {
      clearTimeout(longPressTimer);
      if (video.playbackRate === 2 && preLongPressRate !== 2) {
        setSpeed(preLongPressRate || 1);
        flashSeek("1×");
        return;
      }
      var now = Date.now();
      var x = ev.changedTouches[0].clientX;
      var w = window.innerWidth;
      if (now - lastTap < 320 && Math.abs(x - lastTapX) < 60) {
        // double tap: left/right zones ±10 s, center play/pause
        if (x < w * 0.35) { video.currentTime = Math.max(0, video.currentTime - 10); flashSeek("« 10s"); }
        else if (x > w * 0.65) { video.currentTime = video.currentTime + 10; flashSeek("10s »"); }
        else { video.paused ? video.play() : video.pause(); }
        lastTap = 0;
      } else {
        lastTap = now;
      }
      lastTapX = x;
    }, { passive: true });

    // --- keyboard (UPDATE 1a) ---
    function keyHandler(ev) {
      if (typingInInput()) return; // shortcuts disabled while sidebar/search focused
      if (state.view !== "library" || !document.body.contains(video)) return;
      // v51: Escape closes the shortcuts help overlay first.
      if (ev.key === "Escape" && helpOverlay.classList.contains("on")) {
        ev.preventDefault();
        helpOverlay.classList.remove("on");
        return;
      }
      switch (ev.key) {
        case " ":
        case "k": ev.preventDefault(); video.paused ? video.play() : video.pause(); break;
        case "j": video.currentTime = Math.max(0, video.currentTime - 10); break;
        case "l": video.currentTime = video.currentTime + 10; break;
        case "ArrowLeft": video.currentTime = Math.max(0, video.currentTime - 5); break;
        case "ArrowRight": video.currentTime = video.currentTime + 5; break;
        case "[": nudgeSubs(-0.5); break;
        case "]": nudgeSubs(0.5); break;
        case "r": replayCue(false); break;
        case "R": replayCue(true); break;
        case "?": toggleHelp(); break;
        default: return;
      }
    }
    document.addEventListener("keydown", keyHandler, { signal: playbackAC.signal });

    var helpOverlay = h("div", { class: "help-overlay card", role: "dialog", "aria-label": t("help_shortcuts") },
      h("h3", null, t("help_shortcuts")),
      h("div", { class: "small" },
        "Space / K — play/pause", h("br"),
        "J / L — ±10 s · ← / → — ±5 s", h("br"),
        "↑ / ↓ — volume · M — mute", h("br"),
        "F — fullscreen · C — subtitles · A — aspect ratio", h("br"),
        "I — playback stats", h("br"),
        "[ / ] — subtitle sync ±0.5 s", h("br"),
        "R — replay sentence · Shift+R — previous", h("br"),
        "Esc — close menu, then exit fullscreen", h("br"),
        "? — this help"),
      h("div", { style: "margin-top:.75rem" }, btn("Close", "close", { class: "btn btn-ghost btn-small", onclick: toggleHelp })));
    function toggleHelp() {
      helpOverlay.classList.toggle("on");
    }

    // --- share + handoff (UPDATE 6c / 11) ---
    var shareBtn = btn(t("share"), "share", {
      class: "btn btn-ghost btn-small",
      onclick: function () {
        var url = location.origin + "/#/watch/" + titleId + "?file=" + encodeURIComponent(file) + "&t=" + Math.floor(video.currentTime);
        navigator.clipboard && navigator.clipboard.writeText(url);
        toast("Link copied (no tracking parameters)", "ok");
      },
    });

    var handoffBtn = btn(t("continue_elsewhere"), "user", {
      class: "btn btn-ghost btn-small",
      onclick: async function () {
        try {
          var r = await restJson("/api/handoff/create", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              titleId: titleId,
              profileId: state.activeProfile,
              deviceId: deviceId,
              state: {
                position_seconds: video.currentTime,
                audio_track: "",
                subtitle_track: dualMode ? "dual" : "en",
                speed: video.playbackRate,
                quality_ceiling: "1080p",
                chapters_visible: chapterDrawer.classList.contains("on"),
              },
            }),
          });
          toast("Handoff code " + r.code + " — valid 90 s. Target device: Settings → " + t("claim_handoff"), "ok");
        } catch (e) { toast(e.message, "error"); }
      },
    });

    // --- cinematic mode ---
    var cinemaBtn = btn(t("cinematic"), "film", {
      class: "btn btn-ghost btn-small",
      onclick: function () {
        document.body.classList.toggle("cinema");
      },
    });

    // --- time machine (UPDATE 13b) ---
    var timeBtn = btn(t("time_machine"), "refresh", {
      class: "btn btn-ghost btn-small",
      onclick: function () {
        restJson("/api/time-machine?profile_id=" + encodeURIComponent(state.activeProfile) + "&title_id=" + encodeURIComponent(titleId) + "&days=30")
          .then(function (data) {
            var dlg = h("div", { class: "card", style: "max-width:520px;margin:1rem auto" },
              h("h3", null, t("time_machine")),
              h("p", { class: "muted small" }, "Position changes over the last 30 days."));
            (data.events || []).slice().reverse().forEach(function (ev) {
              dlg.append(h("div", { class: "row-item", style: "padding:.4rem .6rem" },
                h("div", { class: "row-main" },
                  h("div", { class: "row-title" }, fmtTime(ev.position_seconds) + " · " + (ev.progress_fraction * 100).toFixed(0) + "%"),
                  h("div", { class: "row-sub" }, new Date(ev.event_at).toLocaleString() + " · " + (ev.device_id || "?"))),
                btn(t("restore"), "refresh", {
                  class: "btn btn-ghost btn-small",
                  onclick: function () {
                    restJson("/api/time-machine/restore", {
                      method: "POST",
                      headers: { "content-type": "application/json" },
                      body: JSON.stringify({ profileId: state.activeProfile, eventId: ev.event_id }),
                    }).then(function () {
                      dlg.remove();
                      video.currentTime = ev.position_seconds;
                      toast("Restored ✓", "ok");
                    }).catch(function (e) { toast(e.message, "error"); });
                  },
                })));
            });
            if (!(data.events || []).length) dlg.append(h("p", { class: "muted" }, "No events yet."));
            dlg.append(btn("Close", "close", { class: "btn btn-ghost btn-small", onclick: function () { dlg.remove(); } }));
            content.prepend(dlg);
          })
          .catch(function (e) { toast(e.message, "error"); });
      },
    });

    // --- ratings + more like this (UPDATE 2d / 5b) ---
    var ratingBox = h("div", { class: "tile-meta" });
    [1, 2, 3, 4, 5].forEach(function (n) {
      // v47 design fix: btn(label, icon) rendered the star TWICE (icon + text
      // label) — every button showed "★★". One star, icon-button style.
      ratingBox.append(h("button", {
        class: "icon-btn rate", type: "button", "aria-label": n + " stars", title: n + " ★",
        onclick: function () {
          rpc("SetTitleRating", { titleId: titleId, rating: n, profileId: state.activeProfile })
            .then(function () {
              Array.prototype.forEach.call(ratingBox.children, function (c, i) { c.classList.toggle("rated", i < n); });
              toast("Rated " + n + "★", "ok");
            })
            .catch(function (e) { toast(e.message, "error"); });
        },
      }, "★"));
    });
    ratingBox.append(
      btn(t("recommend_more"), "star", {
        class: "btn btn-ghost btn-small",
        onclick: function () {
          rpc("RecommendMore", { titleId: titleId, profileId: state.activeProfile })
            .then(function (r) { showSimilar(r.similar || []); })
            .catch(function (e) { toast(e.message, "error"); });
        },
      }),
      btn(t("never_show"), "close", {
        class: "btn btn-danger btn-small",
        onclick: function () {
          rpc("NeverShowAgain", { titleId: titleId, profileId: state.activeProfile })
            .then(function () { toast("Hidden from your recommendations", "ok"); })
            .catch(function (e) { toast(e.message, "error"); });
        },
      }));

    var similarBox = h("div", { class: "row-list" });
    function showSimilar(items) {
      similarBox.replaceChildren();
      if (!items.length) { similarBox.append(h("p", { class: "muted" }, "Not enough metadata yet — rate a few titles first.")); return; }
      items.forEach(function (s) {
        similarBox.append(h("div", { class: "row-item" },
          h("div", { class: "row-main" },
            h("div", { class: "row-title" }, s.name + (s.year ? " (" + s.year + ")" : "")),
            h("div", { class: "row-sub muted" }, s.reason)),
          btn(t("play"), "play", { class: "btn btn-ghost btn-small", onclick: function () { location.hash = "#/watch/" + s.titleId; } })));
      });
    }

    // --- notifications chip (UPDATE 6n): better subtitles available ---
    if (!offline) {
      rpc("ListNotifications", { profileId: state.activeProfile })
        .then(function (data) {
          var note = (data.notifications || []).find(function (n) { return n.kind === "subtitle_update_available" && n.titleId === titleId && !n.read; });
          if (!note) return;
          var chipEl = chip("Better subtitles available · Update", "accent", "cc");
          chipEl.setAttribute("role", "button");
          chipEl.addEventListener("click", function () {
            attachSubtitles();
            refreshSubtitles();
            rest("/api/notifications/read", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ profileId: state.activeProfile }) }).catch(function () { });
            chipEl.remove();
            toast("Subtitles updated ✓", "ok");
          });
          subNote.append(" ", chipEl);
        })
        .catch(function () { /* optional */ });
    }

    // --- multi-cut chooser (UPDATE 6q) ---
    var runtimes = ready.map(function (x) { return x.runtimeMinutes || 0; }).filter(Boolean);
    var uniqueRuntimes = Array.from(new Set(runtimes));
    var cutsPill = null;
    if (uniqueRuntimes.length >= 2) {
      cutsPill = h("div", { class: "card", style: "margin:.75rem 0;padding:.75rem" },
        chip(t("multi_cuts"), "accent"),
        h("div", { class: "row-list", style: "margin-top:.5rem" }));
      ready.forEach(function (x, i) {
        if (!x.runtimeMinutes) return;
        cutsPill.lastChild.append(h("div", { class: "row-item", style: "padding:.4rem .6rem" },
          h("div", { class: "row-main" },
            h("div", { class: "row-title" }, x.releaseName),
            h("div", { class: "row-sub" }, x.runtimeMinutes + " min")),
          x.file === file ? chip("playing", "ok") : btn(t("play_this_cut"), "play", {
            class: "btn btn-ghost btn-small",
            onclick: function () { location.hash = "#/watch/" + titleId + "?release=" + i; },
          })));
      });
    }

    // --- download (UPDATE 2a) ---
    var downloadBtn = btn(t("download"), "download", {
      class: "btn btn-primary btn-small",
      onclick: function () { C.startPwaDownload(title, file, current); },
    });

    // --- subtitle style quick picker (UPDATE 6p, now in-player too) ---
    var styleSel = h("select", { "aria-label": t("subtitle_style"), style: "width:auto;padding:.34rem .6rem" },
      h("option", { value: "" }, t("style_default", "Default style")),
      h("option", { value: "minimal" }, "Minimal"),
      h("option", { value: "cinema" }, "Cinema"),
      h("option", { value: "accessible" }, "Accessible"),
      h("option", { value: "custom" }, "Custom"));
    styleSel.value = state.playerSettings.subtitle_style || "";
    styleSel.addEventListener("change", function () {
      rpc("SetPlayerSettings", { profileId: state.activeProfile, settings: { subtitle_style: styleSel.value || null } })
        .then(function (s) {
          state.playerSettings = s;
          if (C.applySubtitleStyle) C.applySubtitleStyle(styleSel.value);
          toast(t("subtitle_style") + ": " + (styleSel.value || "default"), "ok");
        })
        .catch(function (e) { toast(e.message, "error"); });
    });

    var chaptersBtn = h("button", {
      class: "btn btn-ghost btn-small",
      onclick: function () { chapterDrawer.classList.toggle("on"); },
    }, t("chapters"));
    if (!allChapters.length) chaptersBtn.style.display = "none"; // no dead button

    // --- night mode: lift quiet dialogue, tame loud effects ---
    var nightOn = localStorage.getItem("niva.night") === "1";
    var nightBtn = btn("Night audio", null, {
      class: "btn btn-ghost btn-small", "aria-pressed": String(nightOn),
      onclick: function () {
        nightOn = !nightOn;
        localStorage.setItem("niva.night", nightOn ? "1" : "0");
        nightBtn.setAttribute("aria-pressed", String(nightOn));
        setNight(video, nightOn);
      },
    });
    // The player element is reused, so apply the saved choice once playback starts.
    video.addEventListener("playing", function () { if (nightOn || video._audio) setNight(video, nightOn); }, { once: true, signal: playbackAC.signal });

    // --- assemble: grouped control clusters ---
    var controls = h("div", { class: "player-controls" },
      h("div", { class: "ctl-group", role: "group", "aria-label": t("speed") },
        h("span", { class: "ctl-label" }, t("speed")), speedCtl, silenceBtn, cinemaBtn),
      h("div", { class: "ctl-group", role: "group", "aria-label": t("subtitles") },
        h("span", { class: "ctl-label" }, t("subtitles")), syncCtl, dualBtn, styleSel, chaptersBtn),
      (audioTracks.length || subTracks.length) ? trackGroup : h("span"),
      h("div", { class: "ctl-group", role: "group", "aria-label": t("extras", "Extras") },
        h("span", { class: "ctl-label" }, t("extras", "Extras")), nightBtn, handoffBtn, timeBtn));

    var headMeta = h("div", { class: "tile-meta" });
    if (title.runtimeMinutes) headMeta.append(chip(title.runtimeMinutes + " " + (C.t("min_short", "min")), ""));
    if (title.mpaa) headMeta.append(chip(title.mpaa, ""));
    if (title.hdrFormat) headMeta.append(chip(title.hdrFormat.toUpperCase(), "accent"));

    var videoWrap = h("div", { class: "video-wrap" }, video, gestureHost, skipBtn, dualOverlay, timelineMarkers, chapterDrawer, helpOverlay);
    mountControls(videoWrap, video, gestureHost, controls, playbackAC.signal);
    content.replaceChildren(
      h("div", { class: "player-shell" },
        videoWrap,
        h("div", { class: "player-head" },
          h("a", { href: "#/library", class: "btn btn-ghost btn-small back-chip" }, "← " + t("nav_library")),
          h("h1", null, title.name + (title.year ? " (" + title.year + ")" : "")),
          headMeta),
        h("div", { class: "yt-actions" }, shareBtn, downloadBtn),
        hdrNote,
        subNote,
        ratingBox,
        cutsPill || h("span"),
        h("h2", { class: "section-title" }, t("more_like_this")),
        similarBox,
        (function () {
          var box = h("div", { class: "card" }, h("h3", null, "Downloads & subtitles"));
          releases.forEach(function (x) {
            var line = h("div", { class: "row-item", style: "padding:.5rem .75rem" });
            var left = h("div", { class: "row-main" },
              h("div", { class: "row-title" }, x.releaseName),
              h("div", { class: "row-sub" }, C.fmtBytes(x.sizeBytes) + " · score " + x.score +
                (x.file ? " · downloaded" : " · not downloaded") + (x.hasSubtitle ? " · subtitles" : "") +
                (title.sourceHealth ? " · source: " + title.sourceHealth : "")));
            line.append(left);
            if (x.file && x.file !== file) {
              line.append(btn(t("play"), "play", {
                class: "btn btn-ghost",
                onclick: function () { location.hash = "#/watch/" + titleId + "?file=" + encodeURIComponent(x.file); },
              }));
            }
            // UPDATE 13 — one link per extracted track (stream token signed
            // on demand; opens the raw file from Drive).
            (x.tracks || []).forEach(function (tr) {
              if (!tr.file) return;
              left.append(h("a", {
                href: "#", class: "chip", style: "margin:.15rem .35rem 0 0;cursor:pointer",
                title: tr.file,
                onclick: function (ev) {
                  ev.preventDefault();
                  rpc("GetStreamToken", { titleId: titleId, file: tr.file })
                    .then(function (st) { window.open(st.url + "?t=" + encodeURIComponent(st.token), "_blank"); })
                    .catch(function (e) { toast(e.message, "error"); });
                },
              }, (tr.kind === "audio" ? "♪ " : tr.kind === "subtitle" ? "cc " : "▶ ") +
                trackName(tr) + " · " + C.fmtBytes(tr.size || 0)));
            });
            box.append(line);
          });
          return box;
        })(),
      ),
    );

    if (allChapters.length === 0) chapterDrawer.classList.remove("on");

    // Rating stars reflect existing rating.
    rpc("ListHistory", { profileId: state.activeProfile, limit: 1 }).catch(function () { });
  }

  // ------------------------------------------------------------------ mini-player (UPDATE 1a)

  /** When the user navigates away while playing, dock the video into a
   *  floating mini-player with snap-to-corner physics. */
  function dock(activeView) {
    if (!videoSingleton || !currentPlayback) return;
    var playing = !videoSingleton.paused && !videoSingleton.ended;
    var inWatch = activeView === "library" && document.querySelector(".video-wrap") && document.body.contains(videoSingleton);
    if (inWatch || !playing) {
      var existing = document.getElementById("mini-player");
      if (existing && !inWatch) existing.remove();
      return;
    }
    videoSingleton.controls = true;
    var mini = document.getElementById("mini-player");
    if (!mini) {
      mini = h("div", { id: "mini-player", class: "mini-player", role: "complementary", "aria-label": "Mini player" },
        videoSingleton,
        h("div", { class: "mini-bar" },
          h("span", { class: "mini-title" }, currentPlayback.title ? currentPlayback.title.name : ""),
          h("button", {
            class: "btn btn-ghost btn-small", "aria-label": "Back to player",
            onclick: function () { location.hash = "#/watch/" + currentPlayback.titleId + "?file=" + encodeURIComponent(currentPlayback.file); },
          }, "⤢"),
          h("button", {
            class: "btn btn-ghost btn-small", "aria-label": "Close",
            onclick: function () {
              currentPlayback.stop();
              mini.remove();
            },
          }, "✕")));
      document.body.append(mini);
      // Drag with snap-to-corner spring physics (simplified spring: ease-out).
      var drag = null;
      mini.addEventListener("pointerdown", function (ev) {
        if (ev.target === videoSingleton) return;
        drag = { x: ev.clientX, y: ev.clientY, left: mini.offsetLeft, top: mini.offsetTop };
        mini.setPointerCapture(ev.pointerId);
      });
      mini.addEventListener("pointermove", function (ev) {
        if (!drag) return;
        mini.style.left = Math.max(8, Math.min(window.innerWidth - 120, drag.left + ev.clientX - drag.x)) + "px";
        mini.style.top = Math.max(8, Math.min(window.innerHeight - 90, drag.top + ev.clientY - drag.y)) + "px";
        mini.style.right = "auto";
        mini.style.bottom = "auto";
      });
      mini.addEventListener("pointerup", function () {
        if (!drag) return;
        drag = null;
        // Snap to the nearest corner with a spring-ish transition.
        mini.style.transition = "left .25s cubic-bezier(.2,1.4,.4,1), top .25s cubic-bezier(.2,1.4,.4,1)";
        var left = mini.offsetLeft, top = mini.offsetTop;
        var goLeft = left < window.innerWidth / 2;
        var goTop = top < window.innerHeight / 2;
        mini.style.left = goLeft ? "16px" : "auto";
        mini.style.right = goLeft ? "auto" : "16px";
        mini.style.top = goTop ? "16px" : "auto";
        mini.style.bottom = goTop ? "auto" : "16px";
        setTimeout(function () { mini.style.transition = ""; }, 300);
      });
    }
  }

  // Handoff claim dialog reachable everywhere (UPDATE 11).
  document.addEventListener("click", function (ev) {
    var el = ev.target.closest && ev.target.closest("[data-handoff-claim]");
    if (!el) return;
    var input = h("input", { type: "text", inputmode: "numeric", maxlength: "6", placeholder: "123456", "aria-label": t("handoff_code") });
    var dlg = h("div", { class: "card", style: "max-width:420px;margin:1rem auto" },
      h("h3", null, t("claim_handoff")),
      h("div", { class: "field" }, h("label", null, t("handoff_code")), input),
      btn("Continue", "user", {
        class: "btn btn-primary",
        onclick: function () {
          restJson("/api/handoff/claim", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ code: input.value.trim() }),
          }).then(function (r) {
            dlg.remove();
            toast("Continued from another device ✓", "ok");
            location.hash = "#/watch/" + r.titleId + (r.state && r.state.position_seconds ? "?t=" + Math.floor(r.state.position_seconds) : "");
          }).catch(function (e) { toast(e.message, "error"); });
        },
      }));
    document.querySelector("#main .wrap").prepend(dlg);
    input.focus();
  });

  window.NivaPlayer = { renderWatch: renderWatch, dock: dock };
})();
