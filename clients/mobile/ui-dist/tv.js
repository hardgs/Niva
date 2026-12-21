/* Niva TV mode — 10-foot interface enhancement (v5 redesign).
   Isolated on purpose: the future native TV client can reuse this file as-is.

   Activation (any one):
     - URL contains ?tv=1            (deep link / explicit)
     - localStorage niva.tv = "1"    (toggled in Settings → Advanced)
     - TV-ish user agent             (Tizen / WebOS / Android TV / GoogleTV / "Smart TV")

   What it does:
     - adds body.tv (styles.css scales type, focus ring and controls)
     - spatial navigation: arrows move focus geometrically, Enter activates,
       Backspace/Escape goes back in history — focus is never lost
     - keeps hover-independent UI visible (all tile actions are focusable)
   It never touches business logic: no RPC calls, no routing changes. */
(function () {
  "use strict";

  var tvOn = false;

  function detect() {
    var q = new URLSearchParams(location.search);
    if (q.get("tv") === "1") return true;
    if (q.get("tv") === "0") return false;
    try { if (localStorage.getItem("niva.tv") === "1") return true; } catch (e) { /* private mode */ }
    var ua = navigator.userAgent || "";
    return /Tizen|WebOS|Web0S|SmartTV|Smart_TV|GoogleTV|Android TV|CrKey|AppleTV|BDP|HbbTV/i.test(ua);
  }

  function focusables() {
    var candidates = document.querySelectorAll(
      "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), " +
      "textarea:not([disabled]), [tabindex]:not([tabindex='-1']), video[controls]"
    );
    return Array.prototype.filter.call(candidates, function (el) {
      if (!(el instanceof HTMLElement)) return false;
      var style = window.getComputedStyle(el);
      if (style.visibility === "hidden" || style.display === "none") return false;
      var r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
  }

  function center(el) {
    var r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, top: r.top, left: r.left };
  }

  /** Pick the best neighbor in a direction with geometric scoring. */
  function pickNext(current, dir) {
    var c = center(current);
    var best = null;
    var bestScore = -Infinity;
    focusables().forEach(function (el) {
      if (el === current) return;
      var o = center(el);
      var dx = o.x - c.x;
      var dy = o.y - c.y;
      var primary, cross;
      if (dir === "left") { primary = -dx; cross = Math.abs(dy); }
      else if (dir === "right") { primary = dx; cross = Math.abs(dy); }
      else if (dir === "up") { primary = -dy; cross = Math.abs(dx); }
      else { primary = dy; cross = Math.abs(dx); }
      if (primary <= 4) return; // must move in the requested direction
      // prefer near-aligned items; heavier weight on the travel axis
      var score = primary - cross * 2.4 - (primary > 900 ? 120 : 0);
      if (score > bestScore) { bestScore = score; best = el; }
    });
    return best;
  }

  function focusWithScroll(el) {
    if (!el) return;
    try { el.focus({ preventScroll: false }); } catch (e) { el.focus(); }
    // keep horizontal shelves happy: nudge the focused card into view
    if (el.scrollIntoViewIfNeeded) { try { el.scrollIntoViewIfNeeded(false); } catch (e) { /* noop */ } }
  }

  function onKey(ev) {
    if (!tvOn) return;
    var tag = document.activeElement && document.activeElement.tagName;
    var typing = tag === "INPUT" || tag === "TEXTAREA" || (document.activeElement && document.activeElement.isContentEditable);
    if (ev.key === "Enter" && document.activeElement && !typing) {
      // activate links/buttons natively — nothing to do
      return;
    }
    if ((ev.key === "Escape" || ev.key === "Backspace") && !typing) {
      // Back navigation (remote BACK button maps to Escape/Backspace in TV browsers)
      if (location.hash && location.hash !== "#/" && location.hash !== "#/home") {
        ev.preventDefault();
        history.back();
      }
      return;
    }
    if (typing) return;
    var dirs = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };
    var dir = dirs[ev.key];
    if (!dir) return;
    var cur = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
    if (!cur) {
      var first = focusables()[0];
      if (first) { focusWithScroll(first); ev.preventDefault(); }
      return;
    }
    var next = pickNext(cur, dir);
    if (next) { ev.preventDefault(); focusWithScroll(next); }
    // if there is no neighbor we let the browser try (native scroll) — focus never disappears
  }

  function enable() {
    if (tvOn) return;
    tvOn = true;
    document.body.classList.add("tv");
    document.addEventListener("keydown", onKey, true);
    // focus the brand or first nav link so the entry point is obvious
    setTimeout(function () {
      if (!document.activeElement || document.activeElement === document.body) {
        var first = document.querySelector(".side-link, .bottom-nav a, .btn");
        if (first) focusWithScroll(first);
      }
    }, 600);
  }

  function disable() {
    if (!tvOn) return;
    tvOn = false;
    document.body.classList.remove("tv");
    document.removeEventListener("keydown", onKey, true);
    try { localStorage.removeItem("niva.tv"); } catch (e) { /* noop */ }
  }

  function toggle(force) {
    var target = typeof force === "boolean" ? force : !tvOn;
    if (target) {
      try { localStorage.setItem("niva.tv", "1"); } catch (e) { /* noop */ }
      enable();
    } else {
      disable();
    }
    return tvOn;
  }

  window.NivaTV = { enable: enable, disable: disable, toggle: toggle, isOn: function () { return tvOn; } };

  if (detect()) enable();
})();
