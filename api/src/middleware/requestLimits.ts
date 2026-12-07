import { bodyLimit } from "hono/body-limit";
import type { MiddlewareHandler } from "hono";

export function requestBodyLimit(path: string): number {
  // Cap public auth ceremonies before the global guard buffers chunked bodies.
  if (path === "/api/auth/security" || path.startsWith("/api/auth/security/")) return 32 * 1024;
  // Apply the telemetry cap before the global middleware buffers a chunked
  // request; the route also enforces it when mounted alone in tests.
  if (path === "/api/security-reports/csp") return 16 * 1024;
  if (path === "/api/public/enterprise-interest") return 8 * 1024;
  // Large modern uploads bypass the API via signed PUT. These are legacy
  // multipart exceptions, not permission to buffer unbounded JSON elsewhere.
  if (path === "/api/storage/upload") return 25 * 1024 * 1024 + 65536;
  if (/^\/api\/articles\/[^/]+\/attachments$/.test(path)) return 10 * 1024 * 1024 + 65536;
  if (path === "/api/content/newsletter") return 8 * 1024 * 1024;
  return 4 * 1024 * 1024;
}
export const requestLimits: MiddlewareHandler = (c, next) =>
  bodyLimit({ maxSize: requestBodyLimit(c.req.path), onError: c => c.json({ error: "Request body is too large. Use the file uploader for large documents." }, 413) })(c, next);

// Availability guard, not an authorization boundary; bounded per-instance map.
const searches = new Map<string, { start: number; count: number }>();
export const feedSearchLimit: MiddlewareHandler = async (c, next) => {
  const user = c.get("userId");
  if (!user) return c.json({ error: "A user account is required" }, 403);
  const now = Date.now();
  for (const [key, entry] of searches) if (now - entry.start >= 60_000) searches.delete(key);
  const entry = searches.get(user) || { start: now, count: 0 };
  if (entry.count >= 30 || (!searches.has(user) && searches.size >= 10000)) {
    c.header("Retry-After", "60"); return c.json({ error: "Too many searches. Retry shortly." }, 429);
  }
  entry.count++; searches.set(user, entry); await next();
};
