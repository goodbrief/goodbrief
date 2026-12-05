// goodbrief-edge: origin-pull proxy for api-app.goodbrief.co.
// - Injects the shared X-Edge-Token header the API's edgeGate requires
//   (replaces the GCLB ingress restriction, deleted 2026-06-12, ~$19/mo).
// - Pins immutable cached images into Cloudflare's edge cache so repeat
//   loads never hit Cloud Run (the paths are content-addressed SHA-1 names
//   with public,max-age=30d,immutable from the origin).
// Kept equal to the API policy by scripts/edge-worker.test.mjs.
export const CORS_POLICY = {
  "origins": ["https://app.goodbrief.co"],
  "localOrigins": ["http://localhost:5173", "http://localhost:8080"],
  "methods": ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  "headers": ["Content-Type", "Authorization"],
  "maxAge": 600
};

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS" && request.headers.has("Access-Control-Request-Method")) {
      const origin = request.headers.get("Origin");
      const method = request.headers.get("Access-Control-Request-Method");
      const rawHeaders = request.headers.get("Access-Control-Request-Headers");
      const headers = rawHeaders === null ? [] : rawHeaders.split(",").map(h => h.trim().toLowerCase());
      const allowedOrigin = CORS_POLICY.origins.includes(origin)
        || (env.ALLOW_LOCALHOST_CORS === "true" && CORS_POLICY.localOrigins.includes(origin));
      const allowed = allowedOrigin && CORS_POLICY.methods.includes(method)
        && headers.every(h => CORS_POLICY.headers.some(allowed => allowed.toLowerCase() === h));
      const responseHeaders = {
        "Vary": "Origin, Access-Control-Request-Method, Access-Control-Request-Headers",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      };
      if (allowed) Object.assign(responseHeaders, {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": CORS_POLICY.methods.join(","),
        "Access-Control-Allow-Headers": CORS_POLICY.headers.join(","),
        "Access-Control-Max-Age": String(CORS_POLICY.maxAge),
      });
      // Policy-only: no origin fetch, auth verdict, cookie or user data. Actual
      // requests still traverse the edge token, approval and live MFA checks.
      return new Response(null, { status: allowed ? 204 : 403, headers: responseHeaders });
    }
    const url = new URL(request.url);
    url.hostname = env.ORIGIN_HOST;
    const immutableImage =
      request.method === "GET" && url.pathname.startsWith("/api/storage/cached-image/");
    const req = new Request(url, request);
    req.headers.set("X-Edge-Token", env.EDGE_TOKEN);
    return fetch(
      req,
      immutableImage ? { cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": 2592000, "300-599": -1 } } } : undefined,
    );
  },
};
