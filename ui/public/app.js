/* Nova web client — vanilla JS, zero dependencies, no build step.
   Routes: #/ (landing), #/auth, #/library, #/search, #/jobs, #/settings,
           #/watch/<titleId>?file=<file>                               */
(function () {
  "use strict";

  var AT_KEY = "nova.at";
  var PROFILE_KEY = "nova.profile";

  var state = {
    user: null,
    token: localStorage.getItem(AT_KEY) || "",
    profiles: [],
    activeProfile: localStorage.getItem(PROFILE_KEY) || "",
    favorites: {},
    jobs: [],
    ws: null,
    wsWanted: false,
    booted: false,
    view: "",
    routeSeq: 0,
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
      document.body.append(toastHost);
    }
    var t = h("div", { class: "toast" + (kind ? " toast-" + kind : "") }, msg);
    toastHost.append(t);
    setTimeout(function () { t.remove(); }, 4200);
  }

  function fmtBytes(n) {
    if (!n || n <= 0) return "?";
    var units = ["B", "KB", "MB", "GB", "TB"];
    var i = 0;
    var v = n;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return (i === 0 ? v : v.toFixed(1)) + " " + units[i];
  }

  function shortStatus(s) { return String(s || "").replace("JOB_STATUS_", "").toLowerCase(); }
  function shortStage(s) { return String(s || "").replace("JOB_STAGE_", "").toLowerCase(); }

  // SRT -> WebVTT (the browser <track> element only accepts VTT).
  function srtToVtt(srt) {
    return "WEBVTT\n\n" + String(srt).replace(/\r/g, "").replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2");
  }

  // Fetch the auto-generated SRT for this file through a signed stream token
  // and attach it as a WebVTT subtitle track.
  function attachSubtitles(video, titleId, file, hasSubtitle, note) {
    if (!hasSubtitle) return;
    var base = String(file).replace(/\.[^.]+$/, "");
    rpc("GetStreamToken", { titleId: titleId, file: base + ".srt" })
      .then(function (st) {
        return fetch(st.url + "?t=" + encodeURIComponent(st.token));
      })
      .then(function (res) {
        if (!res.ok) throw new Error("subtitles HTTP " + res.status);
        return res.text();
      })
      .then(function (srt) {
        var track = h("track", { kind: "subtitles", label: "Nova subtitles", srclang: "en", default: true });
        video.append(track);
        track.src = URL.createObjectURL(new Blob([srtToVtt(srt)], { type: "text/vtt" }));
        if (note) note.textContent = "Auto-generated subtitles attached.";
      })
      .catch(function () { /* subtitles are optional — never break playback */ });
  }
  function statusChip(s) {
    var v = shortStatus(s);
    var cls = v === "done" ? "ok" : v === "failed" ? "danger" : v === "running" ? "warn" : "";
    return chip(v || "unknown", cls);
  }

  // ------------------------------------------------------------------ api

  function authHeaders() {
    var headers = { "content-type": "application/json", "connect-protocol-version": "1" };
    if (state.token) headers.authorization = "Bearer " + state.token;
    return headers;
  }

  function rpcCall(method, body) {
    return fetch("/nova.v1.Api/" + method, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(body || {}),
    });
  }

  async function rpc(method, body) {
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
      throw new Error(err.message || err.code || "request failed (" + res.status + ")");
    }
    return res.json();
  }

  async function tryRefresh() {
    try {
      var res = await fetch("/api/refresh", { method: "POST" });
      if (!res.ok) return false;
      var data = await res.json();
      state.token = data.access_token;
      localStorage.setItem(AT_KEY, data.access_token);
      if (data.user) state.user = data.user;
      return true;
    } catch (e) {
      return false;
    }
  }

  async function loadSession() {
    try {
      var res = await fetch("/api/session");
      if (!res.ok) return null;
      var data = await res.json();
      state.user = data.user;
      state.token = data.access_token;
      state.profiles = data.profiles || [];
      localStorage.setItem(AT_KEY, data.access_token);
      return data;
    } catch (e) {
      return null;
    }
  }

  function signOutLocal() {
    state.user = null;
    state.token = "";
    state.profiles = [];
    closeJobsWs();
    localStorage.removeItem(AT_KEY);
  }

  async function signOut() {
    closeJobsWs();
    try { await fetch("/api/logout", { method: "POST" }); } catch (e) { /* offline ok */ }
    signOutLocal();
    location.hash = "#/";
    route();
  }

  function setActiveProfile(id) {
    state.activeProfile = id;
    localStorage.setItem(PROFILE_KEY, id);
  }

  // ------------------------------------------------------------------ ws

  function connectJobsWs(onSnapshot) {
    state.wsWanted = true;
    if (state.ws) return;
    if (!state.token) return;
    var proto = location.protocol === "https:" ? "wss" : "ws";
    var ws;
    try {
      ws = new WebSocket(proto + "://" + location.host + "/ws/jobs?token=" + encodeURIComponent(state.token));
    } catch (e) {
      return;
    }
    state.ws = ws;
    ws.onmessage = function (ev) {
      try {
        var msg = JSON.parse(ev.data);
        if (msg.type === "jobs" && Array.isArray(msg.jobs)) {
          state.jobs = msg.jobs;
          if (typeof onSnapshot === "function") onSnapshot(msg.jobs);
        }
      } catch (e) { /* ignore bad frames */ }
    };
    ws.onclose = function () {
      state.ws = null;
      if (state.wsWanted) {
        setTimeout(function () {
          if (state.wsWanted && state.token) connectJobsWs(onSnapshot);
        }, 3000);
      }
    };
  }

  function closeJobsWs() {
    state.wsWanted = false;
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
    a.append(mark, document.createTextNode("Nova"));
    return a;
  }

  function shell(content, active) {
    app.replaceChildren();

    var skip = h("a", { class: "skip-link", href: "#main" }, "Skip to content");

    var nav = h("nav", { class: "nav", "aria-label": "Primary" });
    [
      ["library", "Library", "film"],
      ["search", "Search", "search"],
      ["jobs", "Jobs", "download"],
      ["settings", "Settings", "settings"],
    ].forEach(function (item) {
      var a = h("a", { href: "#/" + item[0] }, item[1]);
      if (active === item[0]) a.setAttribute("aria-current", "page");
      nav.append(a);
    });

    var actions = h("div", { class: "topbar-actions" });
    if (state.user) {
      var avatar = h("span", { class: "avatar", title: state.user.email || "" });
      if (state.user.avatar_url) avatar.append(h("img", { src: state.user.avatar_url, alt: "" }));
      else if (window.icon) avatar.append(window.icon("user"));
      actions.append(avatar, btn("Sign out", "logout", { class: "btn btn-ghost", onclick: signOut }));
    }

    var header = h(
      "header",
      { class: "topbar" },
      h(
        "div",
        { class: "wrap topbar-inner" },
        brandLink(),
        state.user ? nav : h("span"),
        actions,
      ),
    );

    var main = h("main", { id: "main", tabindex: "-1" }, h("div", { class: "wrap" }, content));
    var footer = h(
      "footer",
      null,
      h(
        "div",
        { class: "wrap footer-inner" },
        h("span", null, "Nova — your media, one click away."),
        h("span", null, "Runs entirely on Cloudflare Workers + R2 + D1."),
      ),
    );

    app.append(skip, header, main, footer);
    state.view = active || "landing";
  }

  // ------------------------------------------------------------------ landing

  function renderLanding() {
    var feature = function (iconName, title, body) {
      var box = h("span", { class: "f-icon" });
      if (window.icon) box.append(window.icon(iconName));
      return h("div", { class: "card feature" }, box, h("h3", null, title), h("p", null, body));
    };

    var hero = h(
      "section",
      { class: "hero" },
      h("span", { class: "hero-kicker" }, window.icon ? window.icon("bolt") : null, "One-click sign-in"),
      h("h1", null, "Your media. ", h("span", { class: "grad" }, "One click away.")),
      h(
        "p",
        { class: "lede" },
        "Nova acquires releases, generates subtitles automatically, and streams your library " +
          "to every screen you own — no third-party credentials, no manual setup.",
      ),
      h(
        "div",
        { class: "hero-actions" },
        (function () {
          var g = h("a", { class: "btn btn-primary btn-auth", href: "/auth/google" });
          if (window.icon) g.append(window.icon("google"));
          g.append(document.createTextNode("Continue with Google"));
          return g;
        })(),
        (function () {
          var gh = h("a", { class: "btn btn-auth", href: "/auth/github" });
          if (window.icon) gh.append(window.icon("github"));
          gh.append(document.createTextNode("Continue with GitHub"));
          return gh;
        })(),
      ),
    );

    var features = h(
      "div",
      { class: "grid grid-features" },
      feature("cc", "Automatic subtitles", "Speech-to-text, agentic translation and cue sync run automatically for every title."),
      feature("cloud", "Cloud streaming", "Instant playback with seeking, backed by R2. Your archive stays safe in cold storage."),
      feature("download", "Smart acquire", "Nova scores releases (HEVC, 1080p, seeders, size) and picks the best one for you."),
      feature("kid", "Kid mode", "Separate kid profiles keep the youngest viewers in a safe, simple library."),
    );

    var trust = h(
      "div",
      { class: "grid grid-features", style: "margin-top:1rem" },
      feature("shield", "Privacy by design", "Clients never see provider credentials. Stream URLs are short-lived and signed."),
      feature("bolt", "Built for speed", "A static-first PWA under 120 KB gzipped, served from the edge."),
    );

    shell(h("div", null, hero, h("h2", { class: "section-title" }, "What Nova does for you"), features, trust), "landing");
  }

  // ------------------------------------------------------------------ auth callback

  function renderAuth(query) {
    var error = query && query.get("error");
    var card = h("div", { class: "card", style: "max-width:520px;margin:3rem auto;text-align:center" });

    if (error) {
      card.append(
        h("h1", null, "Sign-in failed"),
        h("p", { class: "muted" }, "The provider reported: " + error),
        h("p", null, btn("Try again", "refresh", { class: "btn btn-primary", onclick: function () { location.hash = "#/"; route(); } })),
        h("p", null, h("a", { href: "/auth/google" }, "Google"), "  ·  ", h("a", { href: "/auth/github" }, "GitHub")),
      );
      shell(card, "auth");
      return;
    }

    var spin = h("span", { class: "spin", style: "display:inline-block" });
    if (window.icon) spin.append(window.icon("refresh"));
    card.append(spin, h("h1", null, "Finishing sign-in…"), h("p", { class: "muted" }, "Connecting your session."));
    shell(card, "auth");

    loadSession().then(function (data) {
      if (data && data.user) {
        location.hash = "#/library";
        route();
      } else {
        card.replaceChildren(
          h("h1", null, "Sign-in incomplete"),
          h("p", { class: "muted" }, "We could not read your session. This usually means the OAuth cookies were blocked."),
          h("p", null, btn("Try again", "refresh", { class: "btn btn-primary", onclick: function () { location.hash = "#/auth"; route(); } })),
        );
      }
    });
  }

  // ------------------------------------------------------------------ library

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

  async function renderLibrary(seq) {
    var content = h("div", null, h("h1", null, "Library"), h("p", { class: "muted" }, "Loading your titles…"));
    shell(content, "library");

    var titles = [];
    var favs = {};
    try {
      var results = await Promise.all([
        rpc("ListTitles", { limit: 200 }),
        rpc("ListFavorites", { profileId: state.activeProfile }),
      ]);
      titles = results[0].titles || [];
      (results[1].favorites || []).forEach(function (f) { favs[f.titleId] = true; });
      state.favorites = favs;
    } catch (err) {
      if (seq !== state.routeSeq) return;
      content.replaceChildren(h("h1", null, "Library"), h("div", { class: "empty" }, String(err.message || err)));
      return;
    }
    if (seq !== state.routeSeq) return;

    var grid = h("div", { class: "grid grid-cards" });
    if (!titles.length) {
      grid.append(h("div", { class: "empty" },
        "Your library is empty.", h("br"), h("a", { href: "#/search" }, "Search for a title to acquire")));
    }
    titles.forEach(function (t) { grid.append(titleTile(t)); });

    content.replaceChildren(h("h1", null, "Library"), grid);
  }

  function titleTile(t) {
    var fav = !!state.favorites[t.id];
    var file = playableFile(t);
    var hasSub = (t.releases || []).some(function (r) { return r.hasSubtitle; });

    var meta = h("div", { class: "tile-meta" });
    if (t.year) meta.append(chip(String(t.year)));
    meta.append(chip(t.kind === "series" ? "series" : "movie"));
    meta.append(chip((t.releases || []).length + " rel"));
    if (hasSub) meta.append(chip("subtitles", "accent", "cc"));

    var actions = h("div", { class: "tile-actions" });
    var play = btn("Play", "play", {
      class: "btn btn-primary",
      disabled: !file,
      onclick: function () { location.hash = "#/watch/" + t.id + (file ? "?file=" + encodeURIComponent(file) : ""); },
    });
    if (!file) play.title = "Not downloaded yet";
    var favBtn = btn(fav ? "Favorited" : "Favorite", fav ? "star" : "starOutline", {
      class: "btn btn-ghost",
      onclick: async function () {
        var next = !state.favorites[t.id];
        state.favorites[t.id] = next;
        favBtn.replaceChildren(window.icon(next ? "star" : "starOutline"), document.createTextNode(next ? "Favorited" : "Favorite"));
        try {
          await rpc(next ? "AddFavorite" : "RemoveFavorite", { titleId: t.id, profileId: state.activeProfile });
        } catch (err) {
          toast(err.message || "favorite failed", "error");
        }
      },
    });
    actions.append(play, favBtn);

    return h(
      "article",
      { class: "tile" },
      h("div", { class: "tile-poster", "aria-hidden": "true" }, initials(t.name)),
      h(
        "div",
        { class: "tile-body" },
        h("div", { class: "tile-title" }, t.name),
        meta,
        actions,
      ),
    );
  }

  // ------------------------------------------------------------------ search

  function renderSearch() {
    var input = h("input", {
      type: "search",
      placeholder: "Search releases — e.g. dune 2021",
      "aria-label": "Search releases",
    });
    var go = btn("Search", "search", { class: "btn btn-primary", type: "submit" });
    var results = h("div", { class: "row-list", style: "margin-top:1.25rem" });

    var form = h("form", {
      class: "row-item",
      onsubmit: async function (ev) {
        ev.preventDefault();
        var q = input.value.trim();
        if (!q) return;
        results.replaceChildren(h("p", { class: "muted" }, "Searching Knaben…"));
        try {
          var data = await rpc("SearchTitles", { query: q });
          var releases = data.releases || [];
          results.replaceChildren();
          if (!releases.length) {
            results.append(h("div", { class: "empty" }, "No releases within the 8 GiB limit matched \"", q, "\"."));
            return;
          }
          releases.forEach(function (r) { results.append(releaseRow(r)); });
        } catch (err) {
          results.replaceChildren(h("div", { class: "empty" }, String(err.message || err)));
        }
      },
    }, input, go);

    shell(h("div", null, h("h1", null, "Search"), form, results), "search");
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

    var sub = h("div", { class: "row-sub" },
      r.source + " · " + fmtBytes(r.sizeBytes) + " · " + r.seeders + " seeders");

    var reasons = h("div", { class: "tile-meta" });
    (r.reasons || []).forEach(function (x) { reasons.append(chip(x)); });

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
    var subCheck = h("input", { type: "checkbox", checked: true });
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

  // ------------------------------------------------------------------ jobs

  function renderJobs() {
    var content = h("div", null, h("h1", null, "Jobs"), h("p", { class: "muted" }, "Connecting to the live job feed…"));
    shell(content, "jobs");
    var list = h("div", { class: "row-list" });
    content.replaceChildren(
      h("div", { class: "player-head" }, h("h1", null, "Jobs"),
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

  function jobRow(j, rerender) {
    var pct = Math.round((j.progress || 0) * 100);
    var bar = h("span", { class: "progress", "aria-hidden": "true" });
    bar.append(h("span", { style: "width:" + pct + "%" }));

    var status = statusChip(j.status);
    var stage = chip(shortStage(j.stage), "accent");
    var sub = h("div", { class: "row-sub" }, j.detail || "—", " ", bar, " ", String(pct) + "%");
    var title = h("div", { class: "row-title" }, (j.kind === "subtitle" ? "Subtitles" : "Acquire") + " · " + (j.releaseName || j.titleId || j.id));
    var chips = h("div", { class: "tile-meta" }, status, stage, chip(new Date(j.updatedAt || Date.now()).toLocaleTimeString()));
    if (j.error) chips.append(chip(j.error, "danger", "warn"));

    var actions = h("div", { class: "tile-meta" });
    var cancellable = j.status === "JOB_STATUS_QUEUED" || j.status === "JOB_STATUS_RUNNING";
    if (cancellable) {
      actions.append(btn("Cancel", "close", {
        class: "btn btn-danger",
        onclick: async function () {
          try {
            await rpc("CancelJob", { id: j.id });
            toast("Job cancelled", "ok");
            if (rerender) rerender();
          } catch (err) {
            toast(err.message || "cancel failed", "error");
          }
        },
      }));
    }

    var main = h("div", { class: "row-main" }, title, chips, sub);
    return h("div", { class: "row-item" }, main, actions);
  }

  // ------------------------------------------------------------------ settings

  function renderSettings() {
    var content = h("div", null, h("h1", null, "Settings"));
    shell(content, "settings");

    var profilesBox = h("div", { class: "row-list" });
    var profileSelect = h("select", { "aria-label": "Active profile" });

    function refreshProfileUI() {
      profilesBox.replaceChildren();
      profilesBox.append(profileRow("", "Main", false));
      state.profiles.forEach(function (p) {
        profilesBox.append(profileRow(p.id, p.name, !!p.isKid));
      });
      profileSelect.replaceChildren(h("option", { value: "" }, "Main"));
      state.profiles.forEach(function (p) {
        profileSelect.append(h("option", { value: p.id, selected: state.activeProfile === p.id }, p.name + (p.isKid ? " (kid)" : "")));
      });
    }

    function profileRow(id, name, isKid) {
      var actions = h("div", { class: "tile-meta" });
      if (id) {
        actions.append(
          btn("Delete", "close", {
            class: "btn btn-danger",
            onclick: async function () {
              try {
                await rpc("DeleteProfile", { id: id });
                state.profiles = state.profiles.filter(function (p) { return p.id !== id; });
                if (state.activeProfile === id) setActiveProfile("");
                toast("Profile deleted", "ok");
                refreshProfileUI();
              } catch (err) { toast(err.message || "delete failed", "error"); }
            },
          }),
        );
      }
      return h(
        "div",
        { class: "row-item" },
        h("div", { class: "row-main" },
          h("div", { class: "row-title" }, name || "Main"),
          h("div", { class: "tile-meta" }, isKid ? chip("kid mode", "accent", "kid") : chip(id ? "profile" : "default"))),
        actions,
      );
    }

    var nameInput = h("input", { type: "text", placeholder: "Profile name", "aria-label": "New profile name" });
    var kidCheck = h("input", { type: "checkbox", id: "kid-check" });
    var addBtn = btn("Create profile", "users", {
      onclick: async function () {
        var name = nameInput.value.trim();
        if (!name) { toast("Give the profile a name", "error"); return; }
        try {
          var p = await rpc("CreateProfile", { name: name, isKid: kidCheck.checked });
          state.profiles.push(p);
          nameInput.value = "";
          kidCheck.checked = false;
          toast("Profile created", "ok");
          refreshProfileUI();
        } catch (err) { toast(err.message || "create failed", "error"); }
      },
    });

    profileSelect.addEventListener("change", function () {
      setActiveProfile(profileSelect.value);
      toast("Active profile: " + (profileSelect.value ? profileSelect.selectedOptions[0].textContent : "Main"), "ok");
    });

    var userCard = h("div", { class: "card", style: "margin-bottom:1rem" },
      h("h2", null, "Account"),
      h("p", null, state.user ? state.user.name + " · " + state.user.email : ""),
      h("p", { class: "muted small" }, "Signed in via " + (state.user ? state.user.provider : "") + ". Access tokens refresh automatically for 15-minute sessions; refresh tokens last 30 days."),
      h("div", { class: "field" }, h("label", null, "Active profile"), profileSelect),
    );

    content.replaceChildren(
      userCard,
      h("h2", null, "Profiles"),
      profilesBox,
      h("div", { class: "card", style: "margin-top:1rem" },
        h("h3", null, "New profile"),
        h("div", { class: "field" }, h("label", null, "Name"), nameInput),
        h("label", { class: "checkline", for: "kid-check" }, kidCheck, " Kid mode"),
        h("div", { style: "margin-top:.75rem" }, addBtn),
      ),
    );

    refreshProfileUI();
  }

  // ------------------------------------------------------------------ watch

  async function renderWatch(titleId, query, seq) {
    var content = h("div", null, h("p", { class: "muted" }, "Loading player…"));
    shell(content, "library");
    if (!titleId) { location.hash = "#/library"; return; }

    var title;
    try {
      title = await rpc("GetTitle", { id: titleId });
    } catch (err) {
      if (seq !== state.routeSeq) return;
      content.replaceChildren(h("div", { class: "empty" }, String(err.message || err)));
      return;
    }
    if (seq !== state.routeSeq) return;

    var releases = title.releases || [];
    var ready = releases.filter(function (r) { return r.file; });
    var wantedFile = query && query.get("file");
    var file = wantedFile || (ready.length ? ready[0].file : null);

    if (!file) {
      content.replaceChildren(
        h("div", { class: "player-head" }, h("h1", null, title.name), h("a", { href: "#/library" }, "Back to library")),
        h("div", { class: "empty" }, "This title has not finished downloading yet. Check the Jobs page."),
      );
      return;
    }

    var video = h("video", { controls: true, playsinline: true, preload: "metadata" });
    var subNote = h("p", { class: "muted small" });

    try {
      var tok = await rpc("GetStreamToken", { titleId: titleId, file: file });
      video.src = tok.url + "?t=" + encodeURIComponent(tok.token);
      video.addEventListener("loadedmetadata", function () {
        rpc("ListHistory", { profileId: state.activeProfile, limit: 100 })
          .then(function (data) {
            var hit = (data.items || []).filter(function (x) { return x.titleId === titleId && x.file === file; })[0];
            if (hit && hit.positionSeconds > 5 && hit.positionSeconds < (hit.durationSeconds || 1e9) - 10) {
              video.currentTime = hit.positionSeconds;
            }
          })
          .catch(function () { /* resume is best-effort */ });
      });
      var lastSave = 0;
      video.addEventListener("timeupdate", function () {
        var now = Date.now();
        if (now - lastSave < 5000 || !video.duration) return;
        lastSave = now;
        rpc("UpsertHistory", {
          titleId: titleId,
          file: file,
          positionSeconds: video.currentTime,
          durationSeconds: video.duration,
          profileId: state.activeProfile,
        }).catch(function () { /* best effort */ });
      });
      video.addEventListener("error", function () {
        subNote.textContent = "This browser cannot play this container (MKV is common). The desktop app will handle it.";
      });
      var current = releases.filter(function (r) { return r.file === file; })[0];
      attachSubtitles(video, titleId, file, !!(current && current.hasSubtitle), subNote);
    } catch (err) {
      content.replaceChildren(h("div", { class: "empty" }, String(err.message || err)));
      return;
    }

    var back = h("a", { href: "#/library" }, "Back to library");
    content.replaceChildren(
      h("div", { class: "player-shell" },
        h("div", { class: "player-head" },
          h("h1", null, title.name + (title.year ? " (" + title.year + ")" : "")), back),
        video,
        subNote,
        (function () {
          var box = h("div", { class: "card" }, h("h3", null, "Downloads & subtitles"));
          releases.forEach(function (r) {
            var line = h("div", { class: "row-item", style: "padding:.5rem .75rem" });
            var left = h("div", { class: "row-main" },
              h("div", { class: "row-title" }, r.releaseName),
              h("div", { class: "row-sub" }, fmtBytes(r.sizeBytes) + " · score " + r.score +
                (r.file ? " · downloaded" : " · not downloaded") + (r.hasSubtitle ? " · subtitles" : "")));
            line.append(left);
            if (r.file && r.file !== file) {
              line.append(btn("Play", "play", {
                class: "btn btn-ghost",
                onclick: function () { location.hash = "#/watch/" + titleId + "?file=" + encodeURIComponent(r.file); },
              }));
            }
            box.append(line);
          });
          return box;
        })(),
      ),
    );
  }

  // ------------------------------------------------------------------ router

  function parseRoute() {
    var raw = location.hash.slice(1) || "/";
    var qIdx = raw.indexOf("?");
    var path = qIdx === -1 ? raw : raw.slice(0, qIdx);
    var query = new URLSearchParams(qIdx === -1 ? "" : raw.slice(qIdx + 1));
    return { parts: path.split("/").filter(Boolean), query: query };
  }

  function gotoLanding() { location.hash = "#/"; }

  function route() {
    var seq = ++state.routeSeq;
    closeJobsWs();
    var r = parseRoute();
    var authed = !!state.user;
    var first = r.parts[0] || "";

    if (!first) {
      if (authed) { location.hash = "#/library"; return; }
      renderLanding();
      return;
    }

    if (first === "auth") { renderAuth(r.query); return; }
    if (!authed) { renderLanding(); return; }

    switch (first) {
      case "library": renderLibrary(seq); break;
      case "search": renderSearch(); break;
      case "jobs": renderJobs(); break;
      case "settings": renderSettings(); break;
      case "watch": renderWatch(r.parts[1], r.query, seq); break;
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

  // ------------------------------------------------------------------ boot

  async function boot() {
    app.replaceChildren(h("div", { class: "splash" }, "Loading Nova…"));
    await loadSession();
    state.booted = true;
    route();
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(function () { /* SW optional */ });
    }
  }

  boot();
})();
