import { Hono, type Context, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { authoringService } from "./service.js";
import { AuthoringError } from "./mcp.js";

declare module "hono" {
  interface ContextVariableMap {
    adapterAuthoring?: typeof authoringService;
  }
}
async function json(c: Context) {
  if (c.req.header("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json")
    throw new AuthoringError(400, "Expected application/json");
  try { return await c.req.json(); } catch { throw new AuthoringError(400, "Invalid JSON"); }
}
export function mountAuthoringRoutes(app: Hono, options: { gate?: boolean; requireAuth: MiddlewareHandler }) {
  if (options.gate !== true) return;
  const routes = new Hono();
  routes.use("*", options.requireAuth, async (c, next) => {
    if (!c.get("userId") || c.get("isCron") !== false) return c.json({ error: "Owner session required" }, 403);
    c.header("Cache-Control", "no-store");
    await next();
  });
  routes.use("*", bodyLimit({ maxSize: 540 * 1024, onError: c => c.json({ error: "Authoring request too large" }, 413) }));
  routes.onError((err, c) => {
    if (err instanceof AuthoringError) return c.json({ error: err.message }, err.status);
    // PostgreSQL diagnostics can contain a fragment of the rejected row.
    throw new Error("Adapter authoring database or service failure");
  });
  routes.post("/proposals", async c => c.json(await authoringService.propose(c.get("userId"), await json(c)), 201));
  routes.post("/test", async c => c.json(await authoringService.testProposal(c.get("userId"), await json(c))));
  routes.get("/proposals/:id", async c => c.json(await authoringService.getResult(c.get("userId"), { proposalId: c.req.param("id") })));
  routes.post("/receipts", async c => {
    const { mintReceipt } = await import("./confirmation.js");
    return c.json(await mintReceipt(c, await json(c)), 201);
  });
  routes.post("/confirm", async c => {
    const { consumeReceipt } = await import("./confirmation.js");
    return c.json(await consumeReceipt(c, await json(c)));
  });
  routes.post("/model", async c => {
    const { modelProposal } = await import("./model.js");
    const { sessionOwner } = await import("./confirmation.js");
    return c.json(await modelProposal(sessionOwner(c), await json(c)), 201);
  });
  app.route("/api/adapter-authoring", routes);
  app.use("/mcp", async (c, next) => { c.set("adapterAuthoring", authoringService); await next(); });
}
