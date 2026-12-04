/**
 * The default Worker gate authenticates the origin pull with EDGE_TOKEN.
 * Topology: Cloudflare Worker on the public API route injects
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
import { matchedRoutes } from "hono/route";
import { getSecret } from "../lib/secrets.js";
import { apiIngress, loadBalancerApiUrl, recordLoadBalancerClient } from "../lib/apiIngress.js";
import { validateOrigin } from "../lib/publicOrigins.js";
import { requireAuth, requireCron, requireScheduler, safeCompare, verifySchedulerOIDC } from "./auth.js";
import { legacyPodcastRedirect } from "../lib/publicPodcastUrl.js";

if (process.env.NODE_ENV === "production" && process.env.EDGE_GATE === "monitor" && apiIngress() === "edge-worker") {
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
  if (await hasServiceBearer(auth)) return next();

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

async function hasServiceBearer(auth: string | undefined): Promise<boolean> {
  if (!auth?.startsWith("Bearer ")) return false;
  const token = auth.slice(7);
  const cronSecret = await getSecret("CRON_SECRET");
  if (cronSecret && safeCompare(token, cronSecret)) return true;
  return verifySchedulerOIDC(token);
}

export async function loadBalancerGate(c: Context, next: Next): Promise<Response | void> {
  // Cloud Run terminates TLS. Use the HTTP authority, never a forwarded host
  // or scheme. Require agreement with the target for absolute-form requests.
  const host = c.req.header("host")?.toLowerCase().replace(/:443$/, "");
  const publicHost = loadBalancerApiUrl().host;
  if (host && new URL(c.req.url.replace(/^http:/, "https:")).host === host) {
    if (host === publicHost) {
      recordLoadBalancerClient(c);
      return next();
    }
    const native = process.env.CLOUD_RUN_API_URL;
    if (native && host === new URL(validateOrigin("CLOUD_RUN_API_URL", native)).host) {
      // A delivery must target an authenticated handler. Public endpoints and
      // preflights on the native host stay dark even with a service bearer.
      const route = matchedRoutes(c).find(r => r.method === c.req.method);
      if (route && (route.handler === requireCron || route.handler === requireScheduler || route.handler === requireAuth)
        && await hasServiceBearer(c.req.header("Authorization"))) return next();
    }
  }
  return c.json({ error: "Not found" }, 404);
}
