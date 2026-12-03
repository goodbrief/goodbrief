/**
 * Edge gate — the app-level replacement for the GCLB ingress restriction
 * (2026-06-12; the GCLB cost ~$19/month purely to enable
 * ingress=internal-and-cloud-load-balancing).
 *
 * Topology: Cloudflare Worker on api-app.goodbrief.co/* injects
 * `X-Edge-Token: <EDGE_TOKEN>` and forwards to the public *.run.app URL.
 * This middleware rejects anything that arrives without that header UNLESS
 * the caller presents a trusted service bearer — those keep their direct
 * *.run.app path:
 *   - Cloud Scheduler OIDC (audience pinned to the *.run.app URL)
 *   - CRON_SECRET (operator curl + internal self-calls)
 *
 * Production enforces the gate unless EDGE_GATE=monitor is explicitly set.
 * Outside production, enforcement is opt-in via EDGE_GATE=enforce.
 * Rejections return 404 (not 401/403) so the gate doesn't advertise itself.
 * The sole legacy-feed exception returns a fixed public 301, never content or
 * next(): old podcast subscriptions are repaired without bypassing the gate.
 */

import type { Context, Next } from "hono";
import { getSecret } from "../lib/secrets.js";
import { safeCompare, verifySchedulerOIDC } from "./auth.js";
import { legacyPodcastRedirect } from "../lib/publicPodcastUrl.js";

if (process.env.NODE_ENV === "production" && process.env.EDGE_GATE === "monitor") {
  console.warn("EDGE_GATE=monitor disables production edge gate enforcement.");
}

export async function edgeGate(c: Context, next: Next): Promise<Response | void> {
  const mode = process.env.EDGE_GATE;
  if (mode === "monitor" || (process.env.NODE_ENV !== "production" && mode !== "enforce")) return next();

  const header = c.req.header("x-edge-token");
  if (header) {
    const edgeToken = await getSecret("EDGE_TOKEN");
    if (edgeToken && safeCompare(header, edgeToken)) return next();
  }

  const auth = c.req.header("Authorization");
  if (auth?.startsWith("Bearer ")) {
    const token = auth.slice(7);
    const cronSecret = await getSecret("CRON_SECRET");
    if (cronSecret && safeCompare(token, cronSecret)) return next();
    if (await verifySchedulerOIDC(token)) return next();
  }

  // A failed (including empty) proxy/service credential must remain a 404.
  // Otherwise a misconfigured edge would redirect the public feed to itself.
  const feedRedirect = header === undefined && auth === undefined
    ? legacyPodcastRedirect(c.req.method, c.req.url) : null;
  if (feedRedirect) {
    // Existing podcast clients followed an internal RSS self-link. Migrate only
    // that exact read-only feed shape; all data still traverses the edge gate.
    c.header("Cache-Control", "private, max-age=86400");
    c.header("X-Robots-Tag", "noindex, nofollow, noarchive, nosnippet");
    c.header("Referrer-Policy", "no-referrer");
    return c.redirect(feedRedirect, 301);
  }
  return c.json({ error: "Not found" }, 404);
}
