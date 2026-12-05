import { Hono, type Context, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createRecordService, recordPage, RecordServiceError, type AdapterRecordService, type AdapterRecordStore } from "./recordService.js";
import { listListingBindings, readReaderListing } from "./recordView.js";
import { uuid, validateControl } from "../lib/mcpControlSchema.js";

interface RouteOptions {
  store: AdapterRecordStore;
  requireAuth: MiddlewareHandler;
  gate?: boolean;
}

// The caller passes the resolved ADAPTER_ENGINE setting; anything but an explicit true stays off.
function engineEnabled(gate?: boolean) {
  return gate === true;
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
  routes.get("/search", async c => c.json(await search(c.get("userId"), pageInput(c, !service))));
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

export function createAdapterRecordRoutes({ store, requireAuth, gate }: RouteOptions) {
  if (!engineEnabled(gate)) return new Hono();
  const service = createRecordService(store);
  return recordRoutes(requireAuth, service.searchRecords, service);
}

// The production reader mount shares the record-search authentication and error handling.
export function recordSearchRoutes(read: AdapterRecordStore["searchRecords"], requireAuth: MiddlewareHandler) {
  const routes = recordRoutes(requireAuth, (owner, input) => recordPage(owner, input, "typed", read));
  routes.use("/listings/*", async (c, next) => {
    if (c.get("verifiedSessionOwner") !== c.get("userId")) return c.json({ error: "User session required" }, 401);
    if (Object.keys(c.req.query()).length) return c.json({ error: "Unexpected listing parameters" }, 400);
    await next();
  });
  routes.get("/listings", async c => c.json({ bindings: await listListingBindings(c.get("userId")) }));
  routes.get("/listings/:binding", async c => {
    const binding = c.req.param("binding");
    try { validateControl(binding, uuid); } catch { throw new RecordServiceError(400, "Invalid binding"); }
    return c.json(await readReaderListing(c.get("userId"), binding));
  });
  return routes;
}

/** Call before mounting the existing MCP router, once the A2 store is available. */
export function mountAdapterRecordRoutes(app: Hono, options: RouteOptions) {
  if (!engineEnabled(options.gate)) return;
  const service = createRecordService(options.store);
  app.route("/api/adapter-records", recordRoutes(options.requireAuth, service.searchRecords, service));
  app.use("/mcp", async (c, next) => {
    c.set("adapterRecordService", service);
    await next();
  });
}
