import { mountClassifiedsRoutes } from "./adapterEngine/classifieds/routes.js";
import { mountAuthoringRoutes } from "./adapterEngine/authoring/routes.js";
import { recordSearchRoutes } from "./adapterEngine/routes.js";
import { searchRecords } from "./adapterEngine/recordSearch.js";
import { requireAuth } from "./middleware/auth.js";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { compress } from "hono/compress";
import { CORS_POLICY, corsOrigin } from "./lib/corsPolicy.js";
import { feedsRoutes } from "./routes/feeds.js";
import { articlesRoutes } from "./routes/articles.js";
import { articleAttachmentRoutes } from "./routes/articleAttachments.js";
import { tagsRoutes } from "./routes/tags.js";
import { digestsRoutes } from "./routes/digests.js";
import { recapModulesRoutes } from "./routes/recapModules.js";
import { storiesRoutes } from "./routes/stories.js";
import { contentRoutes } from "./routes/content.js";
import { authRoutes } from "./routes/auth.js";
import { accountSecurityRoutes } from "./routes/accountSecurity.js";
import { adminRoutes } from "./routes/admin.js";
import { storageRoutes } from "./routes/storage.js";
import { podcastRoutes } from "./routes/podcast.js";
import { ttsRoutes } from "./routes/tts.js";
import { publicationRoutes } from "./routes/publications.js";
import { mcpRoutes, mcpUserRoutes } from "./routes/mcp.js";
import { apiIngress } from "./lib/apiIngress.js";
import { edgeGate, loadBalancerGate } from "./middleware/edgeGate.js";
import { requestLimits } from "./middleware/requestLimits.js";
import { securityReportsRoutes } from "./routes/securityReports.js";
import { enterpriseInterestRoutes } from "./routes/enterpriseInterest.js";
import { sourceHealthRoutes } from "./routes/sourceHealth.js";
import { randomUUID } from 'node:crypto';
import { adminAlertExecution } from './lib/adminAlertPolicy.js';
import { logError } from './lib/errorLogger.js';

export const app = new Hono();

// The load balancer host check also covers preflights. Worker preflights
// retain their historical policy-only response before edge authentication.
app.use("*", (c, next) => apiIngress() === "load-balancer" ? loadBalancerGate(c, next) : next());

// Global CORS
app.use(
  "*",
  cors({
    origin: corsOrigin,
    allowMethods: CORS_POLICY.methods,
    allowHeaders: CORS_POLICY.headers,
    maxAge: CORS_POLICY.maxAge,
  }),
);

// Security headers
app.use("*", async (c, next) => {
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", "DENY");
});

app.use("*", (c, next) => apiIngress() === "edge-worker" ? edgeGate(c, next) : next());
app.use("*", requestLimits);
app.use('*', (_c,next) => adminAlertExecution.run(randomUUID(),next));

// Origin compression (gzip via CompressionStream, Node 22). Cloudflare
// compresses the edge→client leg regardless, but the origin→edge leg carried
// raw JSON — article list responses run to hundreds of kB. Skip binaries
// (/api/storage images are already-compressed formats) and the chat SSE
// stream (compression would buffer events).
const compressMw = compress();
app.use("*", (c, next) => {
  const p = c.req.path;
  if (p === "/mcp" && apiIngress() === "load-balancer") return next();
  if (p.startsWith("/api/storage/") || p === "/api/articles/chat" || /\/attachments\/[^/]+\/download$/.test(p)) return next();
  return compressMw(c, next);
});

// Health check
app.get("/health", (c) => c.json({ status: "ok" }));

// Mount routes
app.route("/api/feeds", feedsRoutes);
app.route("/api/source-health", sourceHealthRoutes);
app.route("/api/security-reports", securityReportsRoutes);
app.route("/api/public", enterpriseInterestRoutes);
app.route("/api/articles", articlesRoutes);
app.route("/api/articles", articleAttachmentRoutes);
app.route("/api/tags", tagsRoutes);
app.route("/api/digests", digestsRoutes);
app.route("/api/recap-modules", recapModulesRoutes);
app.route("/api/stories", storiesRoutes);
app.route("/api/content", contentRoutes);
app.route("/api/auth", authRoutes);
app.route("/api/auth/security", accountSecurityRoutes);
app.route("/api/admin", adminRoutes);
app.route("/api/storage", storageRoutes);
app.route("/api/podcast", podcastRoutes);
app.route("/api/tts", ttsRoutes);
app.route("/api/publications", publicationRoutes);
app.route("/api/mcp", mcpUserRoutes);
app.route("/api/adapter-records", recordSearchRoutes(searchRecords, requireAuth));
mountClassifiedsRoutes(app, { requireAuth });
mountAuthoringRoutes(app, { requireAuth });
// Standards-based remote MCP + OAuth discovery live at the API origin root so
// Grok, Cursor, Claude, and ChatGPT can discover the authorization server from
// the protected resource URL without a separate proxy or shared credential.
app.route("/", mcpRoutes);

// 404 fallback
app.notFound((c) => c.json({ error: "Not found" }, 404));

// Global error handler — log details server-side, return generic message to client
app.onError(async (err, c) => {
  console.error("Unhandled error:", err);
  await logError({functionName:'unhandled-api',userId:c.get('userId'),message:err.message,error:err});
  return c.json({ error: "Internal server error" }, 500);
});
