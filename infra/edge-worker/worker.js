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

function allowsOrigin(origin, env) {
  return CORS_POLICY.origins.includes(origin)
    || (env.ALLOW_LOCALHOST_CORS === "true" && CORS_POLICY.localOrigins.includes(origin));
}

// Fixed scopes keep approval tokens, challenge IDs and query strings out of keys.
function rateLimitRoute(method, pathname) {
  // The origin router decodes ASCII letters in paths before matching.
  const path = pathname.replace(/%([0-9a-f]{2})/gi, (escape, hex) => {
    const char = String.fromCharCode(parseInt(hex, 16));
    return /[a-z0-9_-]/i.test(char) ? char : escape;
  });
  const read = method === "GET" || method === "HEAD";
  if (path === "/oauth/register" && method === "POST") return ["OAUTH_REGISTER_LIMIT", "register"];
  if (path === "/oauth/token" && method === "POST") return ["OAUTH_TOKEN_LIMIT", "token"];
  if (path === "/oauth/authorize" && read) return ["OAUTH_AUTHORIZE_LIMIT", "authorize"];
  if (path === "/api/content/newsletter" && method === "POST") return ["NEWSLETTER_LIMIT", "mail"];
  if (!path.startsWith("/api/auth/") || method === "OPTIONS") return;
  if (path.startsWith("/api/auth/security/")) return ["SECURITY_LIMIT", read ? "read" : "ceremony"];
  if (path === "/api/auth/profile") return ["AUTH_LIMIT", read ? "profile-read" : "profile-write"];
  if (/^\/api\/auth\/(approve|deny)(\/|$)/.test(path)) return ["AUTH_LIMIT", "approval"];
  if (method === "POST") return ["AUTH_LIMIT", "auth-post"];
}

const warnedBindings = new Set();
async function checkRateLimit([name, scope], request, env) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  try {
    const { success } = await env[name].limit({ key: scope + ":" + ip });
    if (success) return;
  } catch {
    // A missing or unavailable binding leaves authorization to the origin.
    if (!warnedBindings.has(name)) {
      warnedBindings.add(name);
      console.warn(`Rate limit binding ${name} unavailable; forwarding to origin.`);
    }
    return;
  }
  const headers = { "Cache-Control": "no-store", "Retry-After": "60", "Vary": "Origin" };
  const origin = request.headers.get("Origin");
  if (allowsOrigin(origin, env)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Expose-Headers"] = "Retry-After";
  }
  return Response.json({ error: "Too many requests" }, { status: 429, headers });
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS" && request.headers.has("Access-Control-Request-Method")) {
      const origin = request.headers.get("Origin");
      const method = request.headers.get("Access-Control-Request-Method");
      const rawHeaders = request.headers.get("Access-Control-Request-Headers");
      const headers = rawHeaders === null ? [] : rawHeaders.split(",").map(h => h.trim().toLowerCase());
      const allowedOrigin = allowsOrigin(origin, env);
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
    const route = rateLimitRoute(request.method, url.pathname);
    if (route) {
      const limited = await checkRateLimit(route, request, env);
      if (limited) return limited;
    }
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
