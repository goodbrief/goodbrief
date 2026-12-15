import { afterEach, expect, it, vi } from "vitest";
import { app } from "../../app.js";

// These entry points accept requests without a user or service bearer.
// Capability tokens, webhook signatures and passkey proofs are checked separately.
const publicRoutes = new Set([
  "GET /health",
  "GET /api/podcast/:token",
  // Like the feed itself, enclosures use a narrowly scoped URL capability.
  // podcastFeed.integration.test.ts verifies ownership and revocation.
  "GET /api/podcast/audio/:digestId/:proof",
  "HEAD /api/podcast/audio/:digestId/:proof",
  "GET /api/storage/cached-image/:filename",
  "GET /api/auth/approve/:token",
  "POST /api/auth/approve/:token",
  "GET /api/auth/deny/:token",
  "POST /api/auth/deny/:token",
  "POST /api/content/newsletter",
  "POST /api/security-reports/csp",
  "POST /api/public/enterprise-interest",
  "POST /api/auth/security/passkeys/authenticate/options",
  "POST /api/auth/security/passkeys/authenticate/verify",
  "GET /.well-known/oauth-authorization-server",
  "GET /.well-known/oauth-authorization-server/mcp",
  "GET /.well-known/oauth-protected-resource",
  "GET /.well-known/oauth-protected-resource/mcp",
  "POST /oauth/register",
  "GET /oauth/authorize",
  "POST /oauth/token",
  "POST /oauth/revoke",
  "OPTIONS /mcp",
]);

vi.mock("../../lib/db.js", () => {
  const unexpected = () => { throw new Error("Anonymous route check reached the database"); };
  return { query: unexpected, queryOne: unexpected, queryRows: unexpected, getPool: unexpected };
});

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it.each(["GET", "HEAD"])("rejects a malformed audio capability before database access (%s)", async (method) => {
  vi.stubEnv("EDGE_GATE", "");
  const response = await app.request("/api/podcast/audio/00000000-0000-4000-8000-000000000000/invalid", { method });
  expect(response.status).toBe(404);
  expect(response.headers.get("location")).toBeNull();
  expect(response.headers.get("cache-control")).toContain("no-store");
});

it("requires authentication on every mounted endpoint outside the public allowlist", async () => {
  // Exercise route auth behind the edge, with an origin accepted by the passkey middleware.
  vi.stubEnv("EDGE_GATE", "");
  vi.stubEnv("FIREBASE_AUTH_EMULATOR_HOST", "");
  vi.stubGlobal("fetch", () => { throw new Error("Anonymous route check reached the network"); });
  const registered = new Set(app.routes.map(r => `${r.method} ${r.path}`));
  expect([...publicRoutes].filter(key => !registered.has(key))).toEqual([]);

  // Hono records both use() and all() as ALL. Probe their paths too. A
  // pass-through middleware may legitimately reach the test's 404 fallback.
  app.notFound(c => c.text("route probe fell through", 404));
  for (const key of registered) {
    if (publicRoutes.has(key)) continue;
    const [method, pattern] = key.split(" ");
    const path = pattern.replace(/:\w+|\*/g, "00000000-0000-4000-8000-000000000000");
    const methods = method === "ALL" ? ["GET", "POST", "PUT", "PATCH", "DELETE", "PROBE"] : [method];
    for (const verb of methods) {
      const matches = app.router.match(verb, path)[0];
      const matched = matches.some(match => {
        const [, route] = match[0];
        return route.method === method && route.path === pattern;
      });
      expect(matched, `Supply a matching sample path for ${key}`).toBe(true);
      const response = await app.request(path, { method: verb, headers: { Origin: "https://app.goodbrief.co" } });
      if (method === "ALL" && response.status === 404 && await response.text() === "route probe fell through") continue;
      const label = `${verb} ${pattern}`;
      expect([401, 403], label).toContain(response.status);
      // An origin check or an invalid webhook signature can also return 403/401.
      // Require the missing-credential response from one of the real auth paths.
      const { error } = await response.json();
      expect([
        "Missing or invalid Authorization header", "Missing Authorization header",
        "Please sign in again", "invalid_token",
      ], label).toContain(error);
    }
  }
});
