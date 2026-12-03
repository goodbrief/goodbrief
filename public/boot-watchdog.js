// Boot watchdog (adversarially reviewed 2026-07-07): self-heal for the
// white-screen classes — stale cached shell referencing deploy-removed
// asset hashes, wedged/poisoned SW cache, half-evicted CacheStorage.
//
// Design notes from the review:
// - Evidence-based primary trigger: a capture-phase error listener on
//   the entry <script>/<link> fires within ~1s of a 404'd bundle. The
//   blind timer is only a 25s backstop, so slow-LTE first loads are
//   NOT nuked mid-download (an 8s timer false-positived there).
// - sessionStorage PERSISTS across iOS standalone relaunches (it does
//   not behave like tab sessionStorage), so the loop guard is a
//   TIMESTAMP with a 90s expiry — tight loops are blocked, but every
//   distinct launch attempt gets one self-heal.
// - The recovery unregisters SWs; protection must not depend on a
//   successful boot, so this external script ALSO (re)registers the SW —
//   idempotent when main.tsx registers again later.
(function () {
  // Launch breadcrumbs (localStorage) — posted to /api/auth/pwa-log on
  // the next successful boot. 'parse' proves this HTML executed during a
  // white launch; its ABSENCE means the navigation never completed.
  function wdLog(e, extra) {
    try {
      var arr = JSON.parse(localStorage.getItem("gb-wd") || "[]");
      var rec = { t: Date.now(), e: e };
      if (extra) for (var k in extra) rec[k] = extra[k];
      arr.push(rec);
      while (arr.length > 50) arr.shift();
      localStorage.setItem("gb-wd", JSON.stringify(arr));
    } catch (err) {}
  }
  // Record parameter names only: deep links may carry authorization capabilities.
  wdLog("parse", { ctl: !!(navigator.serviceWorker && navigator.serviceWorker.controller), q: Array.from(new URLSearchParams(location.search).keys()).join(",") });
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible") wdLog("resume", { booted: !!window.__gbBooted });
  });
  var recovered = false;
  function recover(why) {
    if (recovered || window.__gbBooted) return;
    recovered = true;
    wdLog("recover", { why: why || "timeout" });
    try {
      var last = Number(sessionStorage.getItem("gb-boot-retry") || 0);
      if (Date.now() - last < 90000) return; // one self-heal per 90s
      sessionStorage.setItem("gb-boot-retry", String(Date.now()));
    } catch (e) {}
    var reload = function () { location.replace("/?_r=" + Date.now()); };
    var tasks = [];
    try {
      if (window.caches) tasks.push(caches.keys().then(function (ks) { return Promise.all(ks.map(function (k) { return caches.delete(k); })); }));
      if (navigator.serviceWorker) tasks.push(navigator.serviceWorker.getRegistrations().then(function (rs) { return Promise.all(rs.map(function (r) { return r.unregister(); })); }));
    } catch (e) {}
    Promise.all(tasks).then(reload, reload);
    setTimeout(reload, 3000); // belt-and-braces if the promises hang
  }
  // Primary: entry bundle failed to load (404 after deploy, SW 504) —
  // recover immediately.
  window.addEventListener("error", function (e) {
    var t = e.target;
    if (!t || !t.tagName) return;
    if (t.tagName !== "SCRIPT" && t.tagName !== "LINK") return;
    var src = String(t.src || t.href || "");
    if (src.indexOf("/assets/") !== -1 || src.indexOf("main.tsx") !== -1) recover("script-error:" + src.slice(-40));
  }, true);
  // Backstop: genuinely wedged boot.
  setTimeout(function () { recover("timeout-25s"); }, 25000);
  // Keep SW protection alive even when the bundle never boots.
  try { if (navigator.serviceWorker) navigator.serviceWorker.register("/sw.js").catch(function () {}); } catch (e) {}
})();
