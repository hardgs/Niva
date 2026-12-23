#!/usr/bin/env node
// Real-backend smoke test (v53). Runs against a LIVE Worker + D1 — local
// `wrangler dev` or a deployed server — not the stub.
//
//   node scripts/smoke-backend.mjs [baseUrl]
//   NIVA_SMOKE_URL=http://127.0.0.1:8787 node scripts/smoke-backend.mjs
//
// It creates two throw-away users per run (`smoke_<ts>_a`, `smoke_<ts>_b`) and
// checks: health, signup/login (native tokens), session, Connect-JSON RPC
// auth, profiles + PIN enforcement, favorites, watch history, watch sync
// (incl. per-event batch isolation), watchlist, player settings, delete
// profile, admin authorization, export, year-in-review, time machine, stream
// token errors, validation errors and public REST endpoints.
// Exit code 1 on any failed check.

const BASE = (process.argv[2] || process.env.NIVA_SMOKE_URL || "http://127.0.0.1:8787").replace(/\/+$/, "");
const RUN = Date.now().toString(36);
const PASS = "smoke-password-" + RUN;

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok, detail: String(detail).slice(0, 180) });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? "  — " + String(detail).slice(0, 180) : ""}`);
}

async function req(method, path, { token, body, headers = {}, raw = false, timeout = 30000 } = {}) {
  const h = { ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  let payload;
  if (body !== undefined) {
    h["content-type"] = h["content-type"] || "application/json";
    payload = raw ? body : JSON.stringify(body);
  }
  const res = await fetch(BASE + path, { method, headers: h, body: payload, signal: AbortSignal.timeout(timeout) });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
  return { status: res.status, json, text, headers: res.headers };
}

async function rpc(method, body, token, extra = {}) {
  return req("POST", `/niva.v1.Api/${method}`, {
    token,
    body,
    raw: !!extra.raw,
    headers: { "connect-protocol-version": "1", ...(extra.headers || {}) },
  });
}

async function signup(username) {
  return req("POST", "/api/auth/signup", {
    body: { username, password: PASS },
    headers: { "x-niva-client": "native" },
  });
}

async function main() {
  console.log(`Niva backend smoke → ${BASE}\n`);
  // 1. Health
  const health = await req("GET", "/healthz");
  check("healthz returns 200 ok", health.status === 200 && health.json?.status === "ok", `${health.status} ${health.text.slice(0, 80)}`);

  // 2. Signup (first account becomes admin on a fresh DB; later runs are normal users)
  const userA = `smoke_${RUN}_a`;
  const userB = `smoke_${RUN}_b`;
  const su = await signup(userA);
  check("signup native returns tokens", su.status === 200 && !!(su.json?.access_token || su.json?.accessToken) && !!(su.json?.refresh_token || su.json?.refreshToken), `${su.status} ${su.text.slice(0, 120)}`);
  let token = su.json?.access_token || su.json?.accessToken;
  const refresh = su.json?.refresh_token || su.json?.refreshToken;

  const suB = await signup(userB);
  const tokenB = suB.json?.access_token || suB.json?.accessToken;
  check("second signup returns tokens or approval rule", suB.status === 200 || suB.status === 202, `${suB.status} ${suB.text.slice(0, 120)}`);

  // 3. Login (native) + wrong password + bad username validation
  const login = await req("POST", "/api/auth/login", {
    body: { username: userA, password: PASS },
    headers: { "x-niva-client": "native" },
  });
  check("login native returns tokens", login.status === 200 && !!(login.json?.access_token || login.json?.accessToken), `${login.status} ${login.text.slice(0, 100)}`);
  if (login.json?.access_token || login.json?.accessToken) token = login.json.access_token || login.json.accessToken;
  const wrong = await req("POST", "/api/auth/login", {
    body: { username: userA, password: PASS + "x" },
    headers: { "x-niva-client": "native" },
  });
  check("login with wrong password is 401", wrong.status === 401, `${wrong.status}`);
  const badName = await req("POST", "/api/auth/signup", { body: { username: "x", password: "long-enough-pass" } });
  // The password-auth limiter may already have counted this run's attempts.
  check("signup with short username is 400 (or rate-limited 429)", badName.status === 400 || badName.status === 429, `${badName.status}`);

  // 4. Session REST (bearer) + no-token rejection
  const session = await req("GET", "/api/session", { token });
  check("GET /api/session with bearer is 200", session.status === 200, `${session.status} ${session.text.slice(0, 100)}`);
  const noSession = await req("GET", "/api/session");
  check("GET /api/session without token is 401", noSession.status === 401, `${noSession.status}`);

  // 5. Refresh rotation
  if (refresh) {
    const ref = await req("POST", "/api/refresh", { headers: { "x-niva-refresh": refresh } });
    const newTok = ref.json?.accessToken || ref.json?.access_token;
    check("POST /api/refresh returns a new access token", ref.status === 200 && !!newTok, `${ref.status} ${ref.text.slice(0, 120)}`);
    if (newTok) token = newTok;
  }

  // 6. Connect-JSON RPC: auth required, unknown method
  const me = await rpc("GetMe", {}, token);
  check("RPC GetMe returns the signed-in user", me.status === 200 && (me.json?.name === userA || me.json?.username === userA), `${me.status} ${me.text.slice(0, 120)}`);
  const isAdmin = !!me.json?.isAdmin;
  const rpcNoAuth = await rpc("GetMe", {});
  check("RPC without token is 401", rpcNoAuth.status === 401, `${rpcNoAuth.status}`);
  const unknown = await rpc("NoSuchMethod", {}, token);
  check("unknown RPC method is rejected (unimplemented)", unknown.status === 404 || unknown.status === 501, `${unknown.status} ${unknown.text.slice(0, 100)}`);

  // 7. Profiles
  const profs = await rpc("ListProfiles", {}, token);
  const list = profs.json?.profiles || [];
  // v53: a brand-new account gets a real "Main" profile at signup.
  check("new account has a default Main profile", profs.status === 200 && list.length >= 1 && list[0]?.name === "Main", `${profs.status} n=${list.length} ${JSON.stringify(list[0] || {}).slice(0, 100)}`);
  const mainProfile = list[0]?.id || "";
  const created = await rpc("CreateProfile", { name: "Smoke Kids " + RUN, kind: "kids" }, token);
  const kidId = created.json?.id;
  check("CreateProfile (kids) returns an id", created.status === 200 && !!kidId && created.json?.kind === "kids", `${created.status} ${created.text.slice(0, 120)}`);
  const profs2 = await rpc("ListProfiles", {}, token);
  check("new profile appears in ListProfiles", (profs2.json?.profiles || []).some((p) => p.id === kidId), `${profs2.status}`);

  // 8. PIN is enforced server-side
  if (mainProfile) {
    const setPin = await rpc("SetProfilePin", { id: mainProfile, pin: "2468" }, token);
    check("SetProfilePin succeeds", setPin.status === 200 && setPin.json?.ok === true, `${setPin.status} ${setPin.text.slice(0, 100)}`);
    const swNoPin = await rpc("SwitchProfile", { id: mainProfile }, token);
    check("SwitchProfile without PIN is 401", swNoPin.status === 401, `${swNoPin.status}`);
    const swBadPin = await rpc("SwitchProfile", { id: mainProfile, pin: "0000" }, token);
    check("SwitchProfile with wrong PIN is 401", swBadPin.status === 401, `${swBadPin.status}`);
    const swOk = await rpc("SwitchProfile", { id: mainProfile, pin: "2468" }, token);
    check("SwitchProfile with right PIN is 200", swOk.status === 200 && swOk.json?.id === mainProfile, `${swOk.status} ${swOk.text.slice(0, 100)}`);
    const clearPin = await rpc("SetProfilePin", { id: mainProfile, pin: "", currentPin: "2468" }, token);
    check("clear PIN with current PIN succeeds", clearPin.status === 200, `${clearPin.status} ${clearPin.text.slice(0, 100)}`);
  }
  if (kidId) {
    const swKid = await rpc("SwitchProfile", { id: kidId }, token);
    check("SwitchProfile to kids profile returns kind kids", swKid.status === 200 && swKid.json?.kind === "kids", `${swKid.status} ${swKid.text.slice(0, 100)}`);
  }

  // 9. Favorites (scoped to a profile)
  const TID = "tt0000001";
  // Omit profileId on purpose: the server must route it to the default profile.
  const favAdd = await rpc("AddFavorite", { titleId: TID }, token);
  check("AddFavorite without profileId succeeds", favAdd.status === 200, `${favAdd.status} ${favAdd.text.slice(0, 100)}`);
  const favList = await rpc("ListFavorites", { profileId: mainProfile }, token);
  check("omitted profileId lands in the default profile's favorites", (favList.json?.favorites || []).some((f) => f.titleId === TID), `${favList.status} ${favList.text.slice(0, 120)}`);
  const favOther = await rpc("ListFavorites", { profileId: kidId }, token);
  check("favorites do not leak across profiles", !(favOther.json?.favorites || []).some((f) => f.titleId === TID), `${favOther.status}`);
  await rpc("RemoveFavorite", { titleId: TID, profileId: mainProfile }, token);
  const favGone = await rpc("ListFavorites", { profileId: mainProfile }, token);
  check("RemoveFavorite removes the title", !(favGone.json?.favorites || []).some((f) => f.titleId === TID), `${favGone.status}`);

  // 10. History + progress
  const hist = await rpc("UpsertHistory", { titleId: TID, file: "smoke.mp4", positionSeconds: 120, durationSeconds: 600, profileId: mainProfile }, token);
  check("UpsertHistory succeeds", hist.status === 200, `${hist.status} ${hist.text.slice(0, 100)}`);
  const histList = await rpc("ListHistory", { profileId: mainProfile }, token);
  const h = (histList.json?.items || []).find((i) => i.titleId === TID);
  check("ListHistory shows the saved position and fraction", !!h && h.positionSeconds === 120 && Math.abs(h.progressFraction - 0.2) < 1e-6, JSON.stringify(h || {}).slice(0, 140));

  // 11. Watch sync: event dedupe + per-event batch isolation
  const evt = { profileId: mainProfile, titleId: TID, positionSeconds: 240, durationSeconds: 600, eventId: "smoke-" + RUN + "-1", deviceId: "smoke-dev", eventAt: Date.now() };
  const sync1 = await rpc("UpdateWatchPosition", evt, token);
  check("UpdateWatchPosition returns a watch row", sync1.status === 200 && !!sync1.json?.row, `${sync1.status} ${sync1.text.slice(0, 140)}`);
  const dedupe = await rpc("UpdateWatchPosition", evt, token);
  check("duplicate watch event is deduplicated", dedupe.status === 200 && dedupe.json?.deduplicated === true, `${dedupe.status} ${dedupe.text.slice(0, 140)}`);
  const batch = await rpc("UpdateWatchPosition", { batch: [{ titleId: "" }, { ...evt, eventId: "smoke-" + RUN + "-2", positionSeconds: 300 }] }, token);
  const bres = batch.json?.batch;
  check("bad batch event does not fail the whole batch", batch.status === 200 && Array.isArray(bres) && !!bres[0]?.error && !!bres[1]?.row, `${batch.status} ${batch.text.slice(0, 180)}`);

  // 12. Watchlist
  const wlOn = await rpc("SetWatchlist", { titleId: TID, on: true, profileId: mainProfile }, token);
  const wlList = await rpc("ListWatchlist", { profileId: mainProfile }, token);
  check("watchlist add then list works", wlOn.status === 200 && (wlList.json?.items || []).some((i) => i.titleId === TID), `${wlOn.status}/${wlList.status}`);
  await rpc("SetWatchlist", { titleId: TID, on: false, profileId: mainProfile }, token);
  const wlList2 = await rpc("ListWatchlist", { profileId: mainProfile }, token);
  check("watchlist remove works", !(wlList2.json?.items || []).some((i) => i.titleId === TID), `${wlList2.status}`);

  // 13. Player settings round-trip
  const psSet = await rpc("SetPlayerSettings", { profileId: mainProfile, settings: { default_speed: 1.25, skip_silence: true } }, token);
  const psGet = await rpc("GetPlayerSettings", { profileId: mainProfile }, token);
  const ps = psGet.json?.settings || psGet.json || {};
  check("player settings persist", psGet.status === 200 && Number(ps.default_speed) === 1.25 && ps.skip_silence === true, `${psSet.status}/${psGet.status} ${JSON.stringify(ps).slice(0, 140)}`);

  // 14. Validation on profile ownership
  const badFav = await rpc("AddFavorite", { titleId: TID, profileId: "not-a-profile-" + RUN }, token);
  check("unknown profileId is rejected (400)", badFav.status === 400, `${badFav.status} ${badFav.text.slice(0, 120)}`);

  // 15. Export + year in review + time machine (authenticated REST)
  const exp = await req("GET", "/api/export", { token });
  check("GET /api/export is 200 JSON", exp.status === 200 && exp.json !== null, `${exp.status} ${exp.text.slice(0, 100)}`);
  const yir = await req("GET", "/api/year-in-review", { token });
  check("GET /api/year-in-review is 200", yir.status === 200, `${yir.status} ${yir.text.slice(0, 100)}`);
  const tm = await req("GET", "/api/time-machine?title_id=" + TID, { token });
  check("GET /api/time-machine?title_id=… is 200", tm.status === 200, `${tm.status} ${tm.text.slice(0, 100)}`);

  // 16. Key privacy: export must not contain the password or a raw token
  const expText = exp.text || "";
  check("export does not leak the password", !expText.includes(PASS), "found password in export");

  // 17. Stream token: auth + unknown title
  const stNo = await rpc("GetStreamToken", { titleId: TID, file: "smoke.mp4" }, token);
  check("GetStreamToken for unknown title is 404", stNo.status === 404, `${stNo.status} ${stNo.text.slice(0, 100)}`);
  const stBad = await req("GET", "/stream/" + encodeURIComponent(TID) + "/smoke.mp4?t=bad-token");
  check("stream URL with bad token is rejected", stBad.status === 401 || stBad.status === 403, `${stBad.status}`);

  // 18. Admin authorization: non-admin is 403, admin is 200
  if (tokenB) {
    const admB = await req("GET", "/api/admin/overview", { token: tokenB });
    check("non-admin cannot read /api/admin/overview (403)", admB.status === 403, `${admB.status} ${admB.text.slice(0, 100)}`);
  }
  const admA = await req("GET", "/api/admin/overview", { token });
  check(isAdmin ? "admin reads /api/admin/overview (200)" : "non-admin admin check is 403 (A not admin on this DB)", isAdmin ? admA.status === 200 : admA.status === 403, `${admA.status}`);

  // 19. Public REST endpoints
  const cfg = await req("GET", "/api/auth/config");
  check("GET /api/auth/config is 200", cfg.status === 200 && cfg.json !== null, `${cfg.status} ${cfg.text.slice(0, 100)}`);
  const flags = await req("GET", "/api/flags", { token });
  check("GET /api/flags with token is 200", flags.status === 200 && flags.json !== null, `${flags.status} ${flags.text.slice(0, 100)}`);
  const flagsNo = await req("GET", "/api/flags");
  check("GET /api/flags works without a token (public, cacheable)", flagsNo.status === 200, `${flagsNo.status}`);
  const disc = await req("GET", "/api/discover", { token });
  check("GET /api/discover with token is 200 (empty/fallback ok on fresh DB)", disc.status === 200, `${disc.status} ${disc.text.slice(0, 120)}`);
  const nf = await req("GET", "/api/does-not-exist-" + RUN);
  // The asset layer serves index.html for unknown GET paths (SPA fallback), so
  // 200 HTML is also a correct answer; a JSON 5xx would be a real failure.
  check("unknown /api path is 404 or SPA fallback", nf.status === 404 || (nf.status === 200 && /<html/i.test(nf.text)), `${nf.status} ${nf.text.slice(0, 80)}`);
  const badJson = await rpc("GetMe", "{not json", token, { raw: true, headers: { "content-type": "application/json" } });
  check("malformed JSON body on RPC is 400", badJson.status === 400, `${badJson.status} ${badJson.text.slice(0, 100)}`);

  // 20. Delete kid profile cleans up
  if (kidId) {
    const del = await rpc("DeleteProfile", { id: kidId }, token);
    const profs3 = await rpc("ListProfiles", {}, token);
    check("DeleteProfile removes the profile", del.status === 200 && !(profs3.json?.profiles || []).some((p) => p.id === kidId), `${del.status}`);
  }
  if (mainProfile) {
    // v53: the last profile is protected so the account keeps a real profile.
    const delLast = await rpc("DeleteProfile", { id: mainProfile }, token);
    const still = await rpc("ListProfiles", {}, token);
    check("DeleteProfile refuses to remove the last profile (400)", delLast.status === 400 && (still.json?.profiles || []).some((p) => p.id === mainProfile), `${delLast.status} ${delLast.text.slice(0, 120)}`);
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  if (failed.length) {
    console.log("Failed:");
    for (const f of failed) console.log(`  - ${f.name}: ${f.detail}`);
    process.exit(1);
  }
}

main().catch((e) => {
  console.error("SMOKE RUN ERROR:", e?.stack || e);
  process.exit(2);
});
