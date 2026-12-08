import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import { mcpRoutes } from "../../../routes/mcp.js";
import { getPool, queryOne } from "../../../lib/db.js";
import { mountAuthoringRoutes } from "../routes.js";
import { authoringTools } from "../mcp.js";
import { authoringService } from "../proposals.js";
import { candidate, fixtures } from "../input.js";
import { replaySamples } from "../replay.js";
import { validateDefinition } from "../../validate.js";
import { samples, definition } from "./fixtures.js";
import lines from "../../examples/classifieds.definition.json" with { type: "json" };

const poolQueries = vi.hoisted(() => [] as string[]);
vi.mock("../../../lib/firebase.js", () => ({ getAuth: () => ({ getUser: async () => ({ disabled: false, emailVerified: true }) }) }));
vi.mock("../../../lib/db.js", () => ({
  getPool: vi.fn(() => ({
    connect: vi.fn(async () => ({
      query: vi.fn(async (sql: string) => {
        poolQueries.push(sql);
        if (sql.includes("FROM mcp_usage")) return { rows: [{ total_calls: 0, write_calls: 0, total_retry_after: null, write_retry_after: null }] };
        if (sql.includes("INSERT INTO mcp_usage")) return { rows: [{ id: "usage-fixture" }] };
        return { rows: [] };
      }),
      release: vi.fn(),
    })),
  })),
  query: vi.fn().mockResolvedValue({ rows: [] }),
  queryOne: vi.fn(),
}));
const owner = randomUUID();
function client(scope = "articles:read", permissions = ["sources"]) {
  vi.mocked(queryOne).mockResolvedValue({ user_id: owner, scope, write_permissions: permissions });
  const app = new Hono();
  mountAuthoringRoutes(app, { requireAuth: vi.fn() });
  app.route("/", mcpRoutes);
  const rpc = async (method: string, params = {}) => {
    const r = await app.request("/mcp", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer fixture" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    return (await r.json()).result;
  };
  return { app, list: async () => (await rpc("tools/list")).tools.map(t => t.name),
    call: (name: string, args = {}) => rpc("tools/call", { name, arguments: args }) };
}
afterEach(() => { poolQueries.length = 0; vi.restoreAllMocks(); vi.clearAllMocks(); });

it("mounts the authenticated authoring routes in the production router", async () => {
  const { app } = await import("../../../app.js");
  const r = await app.request("/api/adapter-authoring/receipts", { method: "POST" });
  expect(r.status).toBe(401);
  expect(getPool).not.toHaveBeenCalled();
});

it("requires both articles:read and explicit source consent for every MCP tool", async () => {
  for (const api of [() => client("recaps:read"), () => client("articles:read", [])]) {
    const limited = api();
    for (const t of authoringTools) {
      expect(await limited.list()).not.toContain(t.name);
      expect((await limited.call(t.name)).isError).toBe(true);
    }
  }
  const enabled = client();
  expect(await enabled.list()).toEqual(expect.arrayContaining(authoringTools.map(t => t.name)));
  const spy = vi.spyOn(authoringService, "getResult").mockResolvedValue(null);
  await enabled.call("get_adapter_proposal_result", { proposalId: "fixture" });
  expect(spy).toHaveBeenCalledWith(owner, { proposalId: "fixture" });
  for (const name of ["mint_adapter_receipt", "confirm_adapter", "rollback_adapter"]) {
    expect(await enabled.list()).not.toContain(name);
    expect((await enabled.call(name, { confirmed: true })).isError).toBe(true);
  }
  expect(poolQueries.every(sql => /^(BEGIN|COMMIT|ROLLBACK)$/.test(sql) || sql.includes("pg_advisory_xact_lock") || sql.includes("mcp_usage"))).toBe(true);
});

it("rejects oversized trees, fixture counts, body bytes and combined fixtures before issuing SQL", async () => {
  const example = samples.positive[0];
  for (const patch of [
    { candidate: { ...definition, fields: Array(65).fill(definition.fields[0]) } },
    { samples: { ...samples, negative: Array(9).fill(example) } },
    { samples: { ...samples, positive: [{ ...example, body: "€".repeat(50000) }] } },
    { samples: { ...samples, positive: Array(3).fill({ ...example, body: "x".repeat(100000) }) } },
    { samples: { ...samples, negative: [] } },
  ]) await expect(authoringService.propose(owner, { candidate: definition, samples, baseRevision: 0, ...patch })).rejects.toThrow();
  expect(getPool).not.toHaveBeenCalled();
});

it("caps serialized definition bytes even when individual schema limits pass", () => {
  const table = Array.from({ length: 1000 }, (_, i) => ({ from: String(i), to: "€".repeat(128) }));
  const oversized = { ...lines, fields: [...lines.fields,
    { name: "label", type: "text", derive: { helper: "mapLabel", params: { field: "title", table } } }] };
  expect(() => validateDefinition(oversized)).not.toThrow();
  expect(() => candidate(oversized)).toThrow("too large");
});

it("reports missing HTML, changed templates, rejected fields and optional coercion failures", () => {
  const sample = samples.positive[0];
  const result = replaySamples(validateDefinition(definition), { ...samples,
    positive: [{ ...sample, body: "" }, { ...sample, body: "<p>Unrecognized</p>" }] });
  expect(result.positive.map(r => r.outcome)).toEqual(["missingHtml","unrecognizedTemplate"]);
  const def = validateDefinition({ ...lines, fields: [...lines.fields, { name: "price", type: "number" }],
    extract: { lines: { ...lines.extract.lines, columns: [...lines.extract.lines.columns, { field: "price", index: 2 }] } } });
  const broken = { kind: "newsletter" as const, sender: "fixture@example.com", subject: "Example", body: "Item |  | unknown" };
  const failed = replaySamples(def, { ...samples, positive: [broken] }).positive[0];
  expect(failed.fieldErrors).toEqual(expect.arrayContaining([{ field: "price", index: 0, reason: "invalid" },
    { field: "key", index: 0, reason: "missingOrInvalid" }]));
  expect(failed.rejected[0].reason).toContain("key");
});

it("replays only the recorded crawler body and canonicalizes equivalent samples", () => {
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected network"));
  const recorded = { kind: "crawler" as const, url: "https://example.org/results", body: "Example | https://example.com/listings/item" };
  const inputs = fixtures({ positive: [recorded], negative: [{ ...recorded, url: "https://example.org/elsewhere" }] });
  expect(fixtures({ negative: inputs.samples.negative, now: 0, positive: [{ body: recorded.body, url: recorded.url, kind: recorded.kind }] }).digest)
    .toBe(inputs.digest);
  const def = validateDefinition({ ...lines, kind: "crawler", match: { origin: "https://example.org", pathPrefix: "/results" },
    network: { allowedOrigins: ["https://example.org"], pathPrefixes: ["/results"] } });
  expect(replaySamples(def, inputs.samples)).toMatchObject({ passed: true, positive: [{ items: [{ title: "Example", key: "item" }] }] });
  expect(fetchSpy).not.toHaveBeenCalled();
});

it("reports ingestion outcomes for HTML definitions that predate layout and empty-result rules", () => {
  const def = validateDefinition({ ...lines, match: { senderAddress: "fixture@example.com" }, extract: { html: { items: "article", columns: [
    { field: "title", selector: "h2" }, { field: "key", selector: "p" },
  ] } } });
  const envelope = { kind: "newsletter" as const, sender: "fixture@example.com", subject: "Bulletin" };
  const result = replaySamples(def, { now: 0,
    positive: [envelope, { ...envelope, body: "<main></main>" }],
    negative: [{ ...envelope, sender: "other@example.com" }],
  });
  expect(result.positive.map(r => r.outcome)).toEqual(["missingHtml", "unrecognizedTemplate"]);
  expect(result.negative[0].outcome).toBe("unmatched");
  expect(result.passed).toBe(false);
});
