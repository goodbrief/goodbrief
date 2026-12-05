import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import { mcpRoutes } from "../../../routes/mcp.js";
import { getPool, query, queryOne } from "../../../lib/db.js";
import { mountAuthoringRoutes } from "../routes.js";
import { authoringTools } from "../mcp.js";
import { authoringService } from "../proposals.js";
import { candidate, fixtures } from "../input.js";
import { modelProposal } from "../model.js";
import { replaySamples } from "../replay.js";
import { validateDefinition } from "../../validate.js";
import { samples, definition } from "./fixtures.js";
import lines from "../../examples/classifieds.definition.json" with { type: "json" };

vi.mock("../../../lib/firebase.js", () => ({ getAuth: () => ({ getUser: async () => ({ disabled: false, emailVerified: true }) }) }));
vi.mock("../../../lib/db.js", () => ({ getPool: vi.fn(), query: vi.fn().mockResolvedValue({ rows: [] }), queryOne: vi.fn() }));
const owner = randomUUID();
function client(gate?: boolean, scope = "articles:read", permissions = ["sources"]) {
  vi.mocked(queryOne).mockResolvedValue({ user_id: owner, scope, write_permissions: permissions });
  const app = new Hono();
  mountAuthoringRoutes(app, { gate, requireAuth: vi.fn() });
  app.route("/", mcpRoutes);
  const rpc = async (method: string, params = {}) => {
    const r = await app.request("/mcp", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer fixture" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    return (await r.json()).result;
  };
  return { app, list: async () => (await rpc("tools/list")).tools.map(t => t.name),
    call: (name: string, args = {}) => rpc("tools/call", { name, arguments: args }) };
}
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.clearAllMocks(); });

it("keeps the mount, MCP discovery, dispatch and all authoring SQL off, including an omitted gate", async () => {
  vi.stubEnv("ADAPTER_ENGINE", "on");
  for (const gate of [undefined, false]) {
    const api = client(gate);
    for (const path of ["proposals", "test", "receipts", "confirm", "model"]) {
      expect((await api.app.request("/api/adapter-authoring/" + path, { method: "POST" })).status).toBe(404);
    }
    expect((await api.app.request("/api/adapter-authoring/proposals/" + randomUUID())).status).toBe(404);
    const names = await api.list();
    for (const t of authoringTools) {
      expect(names).not.toContain(t.name);
      expect((await api.call(t.name)).isError).toBe(true);
    }
  }
  vi.stubEnv("ADAPTER_ENGINE", "off");
  const byId = { proposalId: randomUUID() };
  const args = { baseRevision: 0, samples };
  await expect(authoringService.propose(owner, { ...args, candidate: definition })).rejects.toThrow("disabled");
  await expect(authoringService.testProposal(owner, byId)).rejects.toThrow("disabled");
  await expect(authoringService.getResult(owner, byId)).rejects.toThrow("disabled");
  const generate = vi.fn();
  await expect(modelProposal(owner, args, generate)).rejects.toThrow("disabled");
  expect(generate).not.toHaveBeenCalled();
  expect(getPool).not.toHaveBeenCalled();
  for (const [sql] of [...vi.mocked(query).mock.calls, ...vi.mocked(queryOne).mock.calls]) {
    expect(sql).not.toMatch(/adapter_(proposals|confirmation_receipts|model_|definitions|audit)/);
  }
});

it("keeps authoring absent from the production router with the default deployment setting", async () => {
  vi.stubEnv("ADAPTER_ENGINE", undefined);
  const { app } = await import("../../../app.js");
  expect(app.routes.some(route => route.path.startsWith("/api/adapter-authoring"))).toBe(false);
  const response = await app.request("/api/adapter-authoring/receipts", { method: "POST" });
  expect(response.status).toBe(404);
  expect(query).not.toHaveBeenCalled();
  expect(queryOne).not.toHaveBeenCalled();
  expect(getPool).not.toHaveBeenCalled();
});

it.each(["shadow", "on"])("mounts the authenticated authoring routes in the production router for %s", async mode => {
  vi.resetModules();
  vi.stubEnv("ADAPTER_ENGINE", mode);
  const { app } = await import("../../../app.js");
  const r = await app.request("/api/adapter-authoring/receipts", { method: "POST" });
  expect(r.status).toBe(401);
  expect(getPool).not.toHaveBeenCalled();
});

it("requires both articles:read and explicit source consent for every MCP tool", async () => {
  for (const api of [() => client(true, "recaps:read"), () => client(true, "articles:read", [])]) {
    const limited = api();
    for (const t of authoringTools) {
      expect(await limited.list()).not.toContain(t.name);
      expect((await limited.call(t.name)).isError).toBe(true);
    }
  }
  const enabled = client(true);
  expect(await enabled.list()).toEqual(expect.arrayContaining(authoringTools.map(t => t.name)));
  const spy = vi.spyOn(authoringService, "getResult").mockResolvedValue(null);
  await enabled.call("get_adapter_proposal_result", { proposalId: "fixture" });
  expect(spy).toHaveBeenCalledWith(owner, { proposalId: "fixture" });
  for (const name of ["mint_adapter_receipt", "confirm_adapter", "rollback_adapter"]) {
    expect(await enabled.list()).not.toContain(name);
    expect((await enabled.call(name, { confirmed: true })).isError).toBe(true);
  }
  expect(getPool).not.toHaveBeenCalled();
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
