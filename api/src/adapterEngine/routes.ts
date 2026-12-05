import { Hono, type Context, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createRecordService, recordPage, RecordServiceError, type AdapterRecordService, type AdapterRecordStore } from "./recordService.js";
import { listListingBindings } from "./recordView.js";
import { uuid, validateControl } from "../lib/mcpControlSchema.js";

import { readReaderListing } from "./listing/service.js";
import { representation } from "./listing/cache.js";
import { invalidQuery } from "./listing/query.js";

function cachedResponse(c: Context, data: {body: string; etag: string}) {
  c.header("Cache-Control","private, no-cache");
  c.header("Vary","Authorization, Cookie",{append:true});
  c.header("ETag",data.etag);
  const tags = c.req.header("If-None-Match")?.split(",").map(s=>s.trim().replace(/^W\//,""));
  if (tags?.includes(data.etag) || tags?.includes("*")) return c.body(null,304);
  return c.body(data.body,200,{"Content-Type":"application/json; charset=utf-8"});
}

interface RouteOptions {
  store: AdapterRecordStore;
  requireAuth: MiddlewareHandler;
}

declare module "hono" {
  interface ContextVariableMap {
    adapterRecordService?: AdapterRecordService;
  }
}

function pageInput(c: Context, typed = false) {
  const args: Record<string, unknown> = Object.create(null);
  for (const [key, values] of Object.entries(c.req.queries())) {
    if (values.length !== 1) throw new RecordServiceError(400, "Duplicate query parameter");
    const value = values[0];
    if (typed && key === "filters") {
      try { args.filters = JSON.parse(value); } catch { throw new RecordServiceError(400, "Invalid record filters"); }
      continue;
    }
    args[key] = key === "limit" && /^\d{1,3}$/.test(value) ? Number(value) : value;
  }
  return args;
}

function recordRoutes(requireAuth: MiddlewareHandler, search: AdapterRecordService["searchRecords"], service?: AdapterRecordService) {
  const routes = new Hono();
  const requireOwner: MiddlewareHandler = async (c, next) => {
    if (!c.get("userId") || c.get("isCron")) return c.json({ error: "User authentication required" }, 401);
    if (c.req.url.length > 4096) return c.json({ error: "Request URL too long" }, 414);
    c.header("Cache-Control", "no-store");
    await next();
  };
  for (const scope of service ? ["*"] : ["/search", "/listings/*"]) {
    routes.use(scope, requireAuth, requireOwner);
  }
  routes.onError((err, c) => {
    if (err instanceof RecordServiceError) return c.json({ error: err.message }, err.status);
    throw new Error("Adapter record service unavailable");
  });
  routes.get("/search", async c => c.json(await search(c.get("userId"), pageInput(c, true))));
  if (!service) return routes;
  routes.get("/", async c => c.json(await service.listRecords(c.get("userId"), pageInput(c))));
  routes.get("/:id", async c => c.json(await service.getRecord(c.get("userId"), { id: c.req.param("id") })));
  routes.post("/reprocess", bodyLimit({ maxSize: 1024, onError: c => c.json({ error: "Request body too large" }, 413) }), async c => {
    if (c.req.header("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return c.json({ error: "Expected application/json" }, 415);
    }
    let input: unknown;
    try { input = await c.req.json(); } catch { return c.json({ error: "Invalid JSON" }, 400); }
    return c.json(await service.requestReprocess(c.get("userId"), input), 202);
  });
  return routes;
}

export function createAdapterRecordRoutes({ store, requireAuth }: RouteOptions) {
  const service = createRecordService(store);
  return recordRoutes(requireAuth, service.searchRecords, service);
}

// The production reader mount shares the record-search authentication and error handling.
export function recordSearchRoutes(read: AdapterRecordStore["searchRecords"], requireAuth: MiddlewareHandler) {
  const routes = recordRoutes(requireAuth, (owner, input) => recordPage(owner, input, "typed", read));
  routes.use("/listings/*", async (c, next) => {
    if (c.get("verifiedSessionOwner") !== c.get("userId")) return c.json({ error: "User session required" }, 401);
    await next();
  });
  routes.get("/listings", async c => {
    if (Object.keys(c.req.query()).length) invalidQuery();
    const owner = c.get("userId");
    return cachedResponse(c,representation({bindings:await listListingBindings(owner)},owner));
  });
  for (const kind of ["page","statistics"] as const) {
    const suffix = kind === "page" ? "" : "/statistics";
    for (const base of ["/listings/:binding", "/listings/feed/:feedId"] as const) {
      routes.get(base + suffix, async c => {
        const feedId = c.req.param("feedId");
        const id = feedId ?? c.req.param("binding");
        try { validateControl(id, uuid); } catch {
          if (feedId !== undefined) throw new RecordServiceError(404, "Listing unavailable");
          invalidQuery();
        }
        const params = c.req.queries();
        if (Object.keys(params).some(k => k !== "state") || params.state?.length > 1) invalidQuery();
        let state;
        try { state = JSON.parse(params.state?.[0] ?? "{}"); } catch { invalidQuery(); }
        return cachedResponse(c, await readReaderListing(c.get("userId"), feedId ? { feedId } : id, state, kind));
      });
    }
  }
  return routes;
}

/** Call before mounting the existing MCP router, once the A2 store is available. */
export function mountAdapterRecordRoutes(app: Hono, options: RouteOptions) {
  const service = createRecordService(options.store);
  app.route("/api/adapter-records", recordRoutes(options.requireAuth, service.searchRecords, service));
  app.use("/mcp", async (c, next) => {
    c.set("adapterRecordService", service);
    await next();
  });
}
