import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { AuthoringError } from "../authoring/mcp.js";
import { list, create } from "./service.js";

export function mountClassifiedsRoutes(app: Hono, options: { requireAuth: MiddlewareHandler }) {
  const routes = new Hono();
  routes.use("*", options.requireAuth, async (c, next) => {
    if (!c.get("userId") || c.get("isCron") !== false) return c.json({ error: "Owner required" }, 403);
    c.header("Cache-Control", "no-store");
    await next();
  });
  routes.onError((err, c) => {
    if (err instanceof AuthoringError) return c.json({ error: err.message }, err.status);
    throw new Error("Classifieds database or service failure");
  });
  routes.get("/", async c => {
    const args: Record<string, unknown> = Object.create(null);
    for (const [key, v] of new URL(c.req.url).searchParams) {
      if (Object.hasOwn(args, key)) throw new AuthoringError(400, "Duplicate query parameter");
      args[key] = key === "limit" && /^\d{1,3}$/.test(v) ? Number(v)
        : key === "include_total" && ["true", "false"].includes(v) ? v === "true" : v;
    }
    return c.json(await list(c.get("userId"), args));
  });
  routes.post("/", bodyLimit({ maxSize: 32 * 1024, onError: c => c.json({ error: "Request too large" }, 413) }), async c => {
    let args: unknown;
    try { args = await c.req.json(); } catch { throw new AuthoringError(400, "Expected JSON object"); }
    return c.json(await create(c.get("userId"), args), 201);
  });
  app.route("/api/classifieds", routes);
}
