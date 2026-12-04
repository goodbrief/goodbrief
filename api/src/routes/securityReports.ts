import { clientAddress } from "../lib/apiIngress.js";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createHmac, randomBytes } from "node:crypto";
import { logError } from "../lib/errorLogger.js";
import { deliveryApiOrigin, readerOrigins } from "../lib/publicOrigins.js";

const directives = new Set(["default-src", "script-src", "script-src-elem", "script-src-attr", "style-src", "style-src-elem", "style-src-attr", "img-src", "font-src", "connect-src", "media-src", "frame-src", "worker-src", "child-src", "object-src", "base-uri", "form-action", "frame-ancestors", "manifest-src", "navigate-to"]);
const knownOrigins = new Map([
  ["https://storage.googleapis.com", "storage"], ["https://fonts.googleapis.com", "google-fonts"],
  ["https://fonts.gstatic.com", "google-fonts"], ["https://static.cloudflareinsights.com", "cloudflare"],
  ["https://www.youtube.com", "youtube"], ["https://www.youtube-nocookie.com", "youtube"],
  ["https://player.vimeo.com", "vimeo"], ["https://www.loom.com", "loom"],
]);
function origin(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 8192) return null;
  try { return new URL(value).origin; } catch { return null; }
}
function resourceClass(value: unknown): string {
  if (value === "inline" || value === "eval" || value === "wasm-eval") return value;
  if (typeof value !== "string") return "unknown";
  if (/^(chrome-extension|moz-extension|safari-extension):/.test(value)) return "extension";
  if (value.startsWith("data:")) return "data";
  if (value.startsWith("blob:")) return "blob";
  const parsed = origin(value);
  if (parsed === deliveryApiOrigin()) return "api";
  if (parsed && readerOrigins().includes(parsed)) return "app";
  return parsed ? knownOrigins.get(parsed) || "external" : "unknown";
}
export function sanitizeCspReport(input: { type?: string; body?: Record<string, string>; "csp-report"?: Record<string, string> }): Record<string, string> | null {
  if (!input || typeof input !== "object") return null;
  if (input.type !== undefined && input.type !== "csp-violation") return null;
  const body = input["csp-report"] || input.body;
  if (!body) return null;
  const documentOrigin = origin(body.documentURL ?? body["document-uri"]);
  if (!documentOrigin || !readerOrigins().includes(documentOrigin)) return null;
  const directive = body.effectiveDirective ?? body["effective-directive"];
  if (!directives.has(directive)) return null;
  // Fixed-vocabulary values only. Even attacker-controlled hostnames can carry
  // secrets; never persist them, paths, samples, policy, referrers or headers.
  return { directive, disposition: body.disposition === "report" ? "report" : "enforce",
    blocked: resourceClass(body.blockedURL ?? body["blocked-uri"]),
    source: resourceClass(body.sourceFile ?? body["source-file"]), trust: "unverified-browser-report" };
}
export function createSecurityReportsRoutes() {
  const routes = new Hono();
  const salt = randomBytes(32);
  let minute = 0, total = 0;
  const callers = new Map<string, number>(), seen = new Map<string, number>();
  routes.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (c.req.header("Origin") && !readerOrigins().includes(c.req.header("Origin"))) return c.body(null, 403);
    const nowMinute = Math.floor(Date.now() / 60_000);
    if (minute !== nowMinute) { minute = nowMinute; total = 0; callers.clear(); }
    // Use the address from the configured ingress. No IP is persisted/logged.
    const id = createHmac("sha256", salt).update(clientAddress(c, "rate-limit") || "unknown").digest("hex");
    const count = callers.get(id) || 0;
    if (total >= 60 || count >= 10) { c.header("Retry-After", "60"); return c.body(null, 429); }
    total++; callers.set(id, count + 1); await next();
  });
  routes.post("/csp", bodyLimit({ maxSize: 16 * 1024 }), async c => {
    const type = c.req.header("Content-Type")?.split(";")[0].trim();
    if (!["application/csp-report", "application/reports+json", "application/json"].includes(type || "")) return c.body(null, 415);
    let body: unknown; try { body = await c.req.json(); } catch { return c.body(null, 400); }
    const reports = Array.isArray(body) ? body : [body];
    if (reports.length > 20) return c.body(null, 400);
    const now = Date.now();
    for (const [key, expires] of seen) if (expires <= now) seen.delete(key);
    for (const input of reports) {
      const safe = sanitizeCspReport(input); if (!safe) continue;
      const key = JSON.stringify(safe);
      if (seen.has(key) || seen.size >= 200) continue;
      seen.set(key, now + 600_000);
      await logError({ source: "client", functionName: "csp-report", level: "warn",
        message: "Browser security policy violation (unverified telemetry)", details: safe });
    }
    return c.body(null, 204);
  });
  return routes;
}
export const securityReportsRoutes = createSecurityReportsRoutes();
