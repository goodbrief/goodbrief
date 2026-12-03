import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import { ErrorBoundary } from "./ErrorBoundary.tsx";
import "./index.css";

// Signal the index.html boot watchdog that the bundle loaded and executed —
// without this flag it self-heals (clears SW caches + reloads) on its deadline.
(window as Window & { __gbBooted?: boolean }).__gbBooted = true;

// Deploys replace hashed chunk files; an app kept open across a deploy 404s
// on the next lazy import (Vite emits vite:preloadError — seen 2026-07-11 as
// "Failed to fetch dynamically imported module: MetricStoryView-*.js"). One
// auto-reload picks up the new build; a 60s guard prevents reload loops when
// the network itself is the problem (then the error boundary shows).
window.addEventListener("vite:preloadError", (event: Event) => {
  const last = Number(sessionStorage.getItem("gb-chunk-reload") || 0);
  if (Date.now() - last < 60_000) return;
  sessionStorage.setItem("gb-chunk-reload", String(Date.now()));
  event.preventDefault?.();
  window.location.reload();
});
try { sessionStorage.removeItem("gb-boot-retry"); } catch { /* private mode */ }

// Ship any launch breadcrumbs (SW cache log + watchdog localStorage log) to
// the API so white-screen launches can be diagnosed post-hoc. Delayed so auth
// has restored; stores are only cleared once the POST succeeds.
setTimeout(async () => {
  try {
    let swLog: unknown = null;
    try {
      const r = await caches.match("/__sw-log");
      if (r) swLog = await r.json();
    } catch { /* cache unavailable */ }
    let wd: unknown = null;
    try { wd = JSON.parse(localStorage.getItem("gb-wd") || "null"); } catch { /* ignore */ }
    const swLen = Array.isArray(swLog) ? swLog.length : 0;
    const wdLen = Array.isArray(wd) ? wd.length : 0;
    if (swLen + wdLen === 0) return;
    const { http } = await import("@/lib/http");
    await http.post("/api/auth/pwa-log", {
      sw: swLog, wd,
      standalone: (navigator as Navigator & { standalone?: boolean }).standalone === true,
      ua: navigator.userAgent,
    });
    try { localStorage.removeItem("gb-wd"); } catch { /* ignore */ }
    try { const c = await caches.open("gb-shell-v3"); await c.delete("/__sw-log"); } catch { /* ignore */ }
  } catch { /* best-effort — keep breadcrumbs for next boot */ }
}, 10000);

createRoot(document.getElementById("root")!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
);

// Register the service worker that handles iOS PWA cold-launch failures.
// Done unconditionally (not gated on window.load) because in some iOS
// standalone contexts the load event apparently never fires, leaving the
// registration code dormant — verified in Web Inspector: manual
// `navigator.serviceWorker.register("/sw.js")` succeeded after the bundle
// had already executed.
if ("serviceWorker" in navigator) {
  navigator.serviceWorker
    .register("/sw.js")
    .then((reg) => console.info("SW registered, scope:", reg.scope))
    .catch((err) => console.warn("SW registration failed", err));
}
