// Service worker — works around the iOS PWA "blank on launch/resume" bugs.
//
// Root cause of the reported symptom (PWA only loads when Safari is opened in
// parallel): on relaunch, the suspended standalone process reuses a pooled
// connection the server already closed; Safari 18+ does NOT retry such
// requests — the first navigation just stalls, sometimes for minutes
// (apple discussions 256112607; Cloudflare HTTP/3 zones make it likelier).
// Opening Safari creates a fresh connection in another process, which is why
// it "fixes" it. The SW can't repair the socket, but it CAN stop the stall
// from blanking the app.
//
// Failure modes covered (v3, 2026-07-07 — adversarially reviewed):
//  1. Cold-launch navigation STALL → 3.5s timeout race; cached shell serves
//     immediately; the stalled request stays alive (waitUntil registered
//     synchronously) and refreshes the cached shell whenever it lands.
//  2. Cold-launch 0-BYTE 200 (HAR-confirmed) → body-length gate + fallback.
//  3. HEADER POISONING (v2 bug): rebuilt/cached Responses carried the
//     compressed body's content-encoding/content-length on a DECODED body —
//     and the poisoned copy was cached, breaking every later fallback. Now
//     only the encoding/length headers are dropped; everything else (CSP,
//     X-Frame-Options, … from public/_headers) is preserved.
//  4. Poisoned PRECACHE (v2 bug): install used bare cache.add, storing even a
//     0-byte shell verbatim. Now the install fetch goes through the same
//     validation gate as runtime writes.
//  5. SHELL/ASSET VERSION SKEW after deploys: whenever the shell cache is
//     refreshed, the entry assets it references are precached in the same
//     background step, so a cached shell never points at asset hashes that
//     are neither cached nor on the server. A wedged asset fetch times out
//     (5s → 504) so the boot watchdog in index.html can react instead of
//     hanging past its deadline.
//  6. CacheStorage itself can REJECT on iOS (evicted/corrupt backing store):
//     every cache read is defensive, and the respondWith chain has a terminal
//     catch — a navigation can never be failed by a cache exception.
//  7. Empty cache + dead network → synthesizeReloader retries with backoff,
//     capped at 3 attempts (carried via the _n query param), then renders a
//     manual-retry offline page instead of looping forever.
//
// skipWaiting + clients.claim: a new SW takes over on the next launch so a
// broken cohort recovers immediately after one good navigation.

const CACHE = "gb-shell-v3";
const SHELL_PATH = "/";
const NAV_TIMEOUT_MS = 3500;
const ASSET_TIMEOUT_MS = 5000;
const LATE_RESPONSE_CAP_MS = 25000; // stop extending the SW's life after this
const MAX_AUTO_RELOADS = 3;

self.addEventListener("install", (event) => {
  // Same validation gate as runtime shell writes — a bare cache.add() would
  // store a 0-byte 200 verbatim (failure mode 4).
  event.waitUntil(
    fetch(new Request(SHELL_PATH, { cache: "reload" }))
      .then((resp) => cacheShellIfValid(resp))
      .catch((err) => console.warn("[sw] install precache failed", err)),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    Promise.all([
      // Drop v2 caches — their shell entries may carry poisoned headers.
      caches.keys().then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))),
      ).catch(() => {}),
      self.clients.claim(),
    ]),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === "navigate") {
    handleNavigationEvent(event, req, url);
    return;
  }

  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(handleAsset(req));
    return;
  }
});

/** Launch breadcrumbs — written into the cache (the only storage a SW can
 *  reach cheaply); the app posts them to /api/auth/pwa-log on the next
 *  successful boot. Fire-and-forget: a hung CacheStorage just drops the log. */
const LOG_KEY = "/__sw-log";
function swLog(type, extra) {
  (async () => {
    const cache = await caches.open(CACHE);
    const prev = await cache
      .match(LOG_KEY)
      .then((r) => (r ? r.json() : []))
      .catch(() => []);
    prev.push(Object.assign({ t: Date.now(), e: type }, extra || {}));
    while (prev.length > 100) prev.shift();
    await cache.put(LOG_KEY, new Response(JSON.stringify(prev), { headers: { "content-type": "application/json" } }));
  })().catch(() => {});
}

/** caches.match that can never reject OR HANG. iOS CacheStorage can throw
 *  UnknownError on an evicted/corrupt store (failure mode 6) — and on cold
 *  launch it has been observed to simply never resolve, which would wedge
 *  every fallback path. A hang is treated as a miss (and logged). */
function safeCacheMatch(key, ms = 1500) {
  let settled = false;
  return Promise.race([
    caches.match(key).then(
      (r) => { settled = true; return r; },
      () => { settled = true; return undefined; },
    ),
    new Promise((resolve) => setTimeout(() => {
      if (!settled) swLog("cache-hang", { k: String(key) });
      resolve(undefined);
    }, ms)),
  ]);
}

/** Rebuild a Response from decoded text, PRESERVING the original headers
 *  (CSP etc. from public/_headers) and dropping only the ones that describe
 *  the compressed wire body — copying those onto a decoded body was v2's
 *  poisoning bug (failure mode 3). */
function rebuiltResponse(body, orig) {
  const headers = new Headers(orig ? orig.headers : undefined);
  ["content-encoding", "content-length", "transfer-encoding"].forEach((h) => headers.delete(h));
  if (!headers.get("content-type")) headers.set("content-type", "text/html; charset=utf-8");
  return new Response(body, {
    status: orig ? orig.status : 200,
    statusText: orig ? orig.statusText : "OK",
    headers,
  });
}

function looksLikeShell(resp, body) {
  const ct = (resp.headers.get("content-type") || "").toLowerCase();
  return resp.ok && ct.includes("text/html") && body.length > 200 && body.includes('id="root"');
}

/** Validate + store the shell, and precache the entry assets it references so
 *  the cached shell can never point at hashes that aren't cached (failure
 *  mode 5). Never throws. */
async function cacheShellIfValid(resp) {
  try {
    if (!resp || !resp.ok) return;
    const body = await resp.clone().text();
    if (!looksLikeShell(resp, body)) return;
    const cache = await caches.open(CACHE);
    await cache.put(SHELL_PATH, rebuiltResponse(body, resp));
    // Precache the shell's entry assets (index-*.js / *.css — lazy chunks are
    // fetched on demand and share the deploy). Bounded and best-effort.
    const assetPaths = [...new Set(body.match(/\/assets\/[A-Za-z0-9._-]+\.(?:js|css)/g) || [])].slice(0, 12);
    await Promise.all(
      assetPaths.map(async (p) => {
        try {
          if (await cache.match(p)) return;
          const r = await fetch(p);
          if (r.ok) await cache.put(p, r);
        } catch { /* best-effort */ }
      }),
    );
  } catch (err) {
    console.warn("[sw] shell cache write failed", err);
  }
}

function handleNavigationEvent(event, req, url) {
  swLog("nav", { u: url.pathname + url.search });
  // Lifetime extension MUST be registered synchronously (a late waitUntil
  // throws InvalidStateError). One promise covers the late shell refresh,
  // hard-capped so a permanently-stalled fetch can't pin the SW.
  let settleLate;
  const lateWork = new Promise((resolve) => { settleLate = resolve; });
  const lateCap = setTimeout(() => settleLate(), LATE_RESPONSE_CAP_MS);
  const finishLate = () => { clearTimeout(lateCap); settleLate(); };
  event.waitUntil(lateWork);

  // The network request runs independently of the serve decision: WHENEVER a
  // valid response lands — in time or minutes late — it refreshes the cached
  // shell + assets for the next launch.
  const networkPromise = fetch(req);
  networkPromise
    .then((resp) => cacheShellIfValid(resp))
    .catch(() => {})
    .then(finishLate, finishLate);

  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), NAV_TIMEOUT_MS); });
  const settled = networkPromise.then(
    (resp) => { clearTimeout(timer); return resp; },
    () => { clearTimeout(timer); return undefined; }, // network error
  );

  const attempt = Number(url.searchParams.get("_n") || 0);

  event.respondWith(
    Promise.race([settled, timeout])
      .then(async (networkResp) => {
        if (networkResp === null) {
          // Timeout — the cold-launch stall (failure mode 1). Serve the shell NOW.
          console.warn("[sw] navigation timed out after", NAV_TIMEOUT_MS, "ms — serving cached shell");
          const shell = await safeCacheMatch(SHELL_PATH);
          swLog("nav-timeout", { shell: !!shell, n: attempt });
          return shell || synthesizeReloader(attempt);
        }
        if (networkResp === undefined) {
          // Network error (offline etc.)
          const shell = await safeCacheMatch(SHELL_PATH);
          swLog("nav-error", { shell: !!shell, n: attempt });
          return shell || synthesizeReloader(attempt);
        }
        swLog("nav-ok", { s: networkResp.status });
        const ct = (networkResp.headers.get("content-type") || "").toLowerCase();
        if (networkResp.ok && ct.includes("text/html")) {
          let body;
          try {
            body = await networkResp.clone().text();
          } catch (err) {
            console.warn("[sw] could not read navigation body", err);
            return (await safeCacheMatch(SHELL_PATH)) || networkResp;
          }
          if (body.length > 200) {
            return rebuiltResponse(body, networkResp);
          }
          console.warn("[sw] navigation response too short (", body.length, "bytes) — falling back to cache");
          return (await safeCacheMatch(SHELL_PATH)) || networkResp;
        }
        // Non-HTML or non-ok navigations (redirects handled by fetch, 404s,
        // direct file hits) pass through untouched — never cached as shell.
        return networkResp;
      })
      .catch(() => synthesizeReloader(attempt)), // terminal guard (failure mode 6)
  );
}

async function handleAsset(req) {
  const cached = await safeCacheMatch(req);
  if (cached) return cached;
  try {
    // Timeout so a wedged asset fetch errors the module <script> quickly and
    // the index.html boot watchdog can recover, instead of hanging past its
    // deadline (failure mode 5).
    let timer;
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), ASSET_TIMEOUT_MS); });
    const resp = await Promise.race([
      fetch(req).then((r) => { clearTimeout(timer); return r; }),
      timeout,
    ]);
    if (resp === null) { swLog("asset-timeout", { u: new URL(req.url).pathname }); return new Response("", { status: 504 }); }
    if (resp.ok) {
      try {
        const cache = await caches.open(CACHE);
        cache.put(req, resp.clone()).catch(() => {});
      } catch { /* cache write is best-effort */ }
    }
    return resp; // 404 passes through — the boot watchdog recovers
  } catch (err) {
    return new Response("", { status: 504 });
  }
}

function synthesizeReloader(attempt) {
  // Empty cache + dead network. Retry with backoff, capped (failure mode 7).
  const n = Number.isFinite(attempt) ? attempt : 0;
  swLog("reloader", { n });
  if (n >= MAX_AUTO_RELOADS) {
    return rebuiltResponse(
      '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>GoodBrief — offline</title>' +
        '<div style="font-family:-apple-system,sans-serif;text-align:center;margin-top:35vh;color:#555">' +
        "<p>Can't reach GoodBrief right now.</p>" +
        '<button onclick="location.replace(\'/\')" style="padding:10px 24px;border-radius:10px;border:1px solid #ccc;background:#fff;font-size:16px">Try again</button></div>',
    );
  }
  const delay = 1200 * Math.pow(2, n);
  return rebuiltResponse(
    '<!doctype html><meta charset="utf-8"><title>Reloading…</title>' +
      `<script>setTimeout(function(){location.replace('/?_n=${n + 1}&_t=' + Date.now())}, ${delay})</script>` +
      '<p style="font-family:-apple-system,sans-serif;color:#888;text-align:center;margin-top:40vh">Reconnecting…</p>',
  );
}
