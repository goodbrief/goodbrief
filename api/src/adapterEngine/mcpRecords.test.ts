import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mcpRoutes } from "../routes/mcp.js";
import { MCP_CONTENT_SAFETY, MCP_CONTENT_TRUST } from "../lib/mcpUntrustedContent.js";
import { queryOne } from "../lib/db.js";
import { createRecordService } from "./recordService.js";
import { mountAdapterRecordRoutes } from "./routes.js";
import { id, MemoryRecordStore, owner, other } from "./testing/recordStore.js";

vi.mock("../lib/firebase.js", () => ({ getAuth: () => ({ getUser: async () => ({ disabled: false, emailVerified: true }) }) }));
vi.mock("../lib/db.js", () => ({
  query: vi.fn().mockResolvedValue({ rows: [] }),
  queryOne: vi.fn(),
  getPool: vi.fn(() => ({
    connect: vi.fn(async () => ({
      query: vi.fn(async (sql: string) => {
        if (sql.includes("FROM mcp_usage")) return { rows: [{ total_calls: 0, write_calls: 0, total_retry_after: null, write_retry_after: null }] };
        if (sql.includes("INSERT INTO mcp_usage")) return { rows: [{ id: "usage-fixture" }] };
        return { rows: [] };
      }),
      release: vi.fn(),
    })),
  })),
}));
vi.mock("../middleware/auth.js", () => ({ requireAuth: vi.fn() }));

const names = ["list_adapter_records", "search_adapter_records", "fetch_adapter_record"];
function authenticate(user = owner, scope = "articles:read") {
  vi.mocked(queryOne).mockResolvedValue({
    id: "fixture-grant", user_id: user, client_id: "fixture-client", scope, write_permissions: ["library"],
  });
}

function client(store?: MemoryRecordStore) {
  const app = new Hono();
  if (store) mountAdapterRecordRoutes(app, { store, requireAuth: vi.fn() });
  app.route("/", mcpRoutes);
  async function rpc(method: string, params?: unknown) {
    const response = await app.request("/mcp", {
      method: "POST", headers: { Authorization: "Bearer fixture-only", "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    expect(response.status).toBe(200);
    return (await response.json()).result;
  }
  return {
    list: async () => (await rpc("tools/list")).tools,
    call: (name: string, args = {}) => rpc("tools/call", { name, arguments: args }),
  };
}

beforeEach(() => authenticate());


describe("adapter records on the MCP endpoint", () => {
  it("preserves complete discovery and existing tool output without a binding", async () => {
    const baseline = client();
    const store = new MemoryRecordStore();
    store.bindings.clear();
    store.records = [];
    const mounted = client(store);
    const existing = await baseline.list();
    expect(existing.some(tool => names.includes(tool.name))).toBe(false);
    const tools = await mounted.list();
    expect(tools.filter(tool => !names.includes(tool.name))).toEqual(existing);
    expect(tools.filter(tool => names.includes(tool.name)).map(tool => tool.name)).toEqual(names);
    const ordinary = await baseline.call("describe_library");
    expect(ordinary.isError).toBeUndefined();
    expect(await mounted.call("describe_library")).toEqual(ordinary);
    expect((await mounted.call(names[0])).structuredContent.records).toEqual([]);
    for (const name of names) {
      expect(await baseline.call(name)).toMatchObject({ isError: true, content: [{ text: "Unknown tool: " + name }] });
    }
  });

  it("checks articles:read for discovery and every direct invocation", async () => {
    authenticate(owner, "recaps:read");
    const store = new MemoryRecordStore();
    const spies = [vi.spyOn(store, "listRecords"), vi.spyOn(store, "searchRecords"), vi.spyOn(store, "getRecord")];
    const rpc = client(store);
    expect((await rpc.list()).some(tool => names.includes(tool.name))).toBe(false);
    for (const name of names) {
      expect(await rpc.call(name)).toMatchObject({ isError: true, content: [{ text: "Missing OAuth scope: articles:read" }] });
    }
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it("lists, searches and fetches only public fields of the authenticated owner's records", async () => {
    const store = new MemoryRecordStore();
    store.records[0].title = "Fixture 25%";
    store.records[1].summary = "A 25% entry";
    store.records[2].title = "Other 25%";
    const rpc = client(store);
    const list = await rpc.call("list_adapter_records", { limit: 2 });
    expect(list.structuredContent.records.map(r => r.id)).toEqual([id(24), id(22)]);
    const last = await rpc.call("list_adapter_records", { cursor: list.structuredContent.next_cursor });
    expect(last.structuredContent.records.map(r => r.id)).toEqual([id(21)]);
    const search = await rpc.call("search_adapter_records", { q: "25%", feed_id: id(1) });
    expect(search.structuredContent.records.map(r => r.id)).toEqual([id(22), id(21)]);
    const fetch = await rpc.call("fetch_adapter_record", { id: id(21) });
    expect(fetch.structuredContent).toEqual({
      content_trust: MCP_CONTENT_TRUST, content_safety: MCP_CONTENT_SAFETY,
      id: id(21), title: "Fixture 25%", summary: "A bulletin entry", feed_id: id(1),
      binding_id: id(11), created_at: store.records[0].created_at,
    });
    expect(JSON.parse(fetch.content[0].text)).toEqual(fetch.structuredContent);
    expect((await rpc.call("search_adapter_records", { q: "fixture-internal" })).structuredContent.records).toEqual([]);
    authenticate(other);
    expect((await rpc.call("fetch_adapter_record", { id: id(21) }))).toEqual(await rpc.call("fetch_adapter_record", { id: id(99) }));
    expect(await rpc.call("fetch_adapter_record", { id: id(21) })).toMatchObject({ isError: true, content: [{ text: "Record not found" }] });
    expect(await rpc.call("list_adapter_records", { feed_id: id(1) })).toMatchObject({ isError: true, content: [{ text: "Feed not found" }] });
  });

  it("rejects caller-supplied identity, search fields and invalid pagination through MCP", async () => {
    const rpc = client(new MemoryRecordStore());
    for (const [name, args] of [
      ["list_adapter_records", { owner_id: other }], ["search_adapter_records", { q: "entry", fields: ["internal_note"] }],
      ["list_adapter_records", { limit: "2" }], ["search_adapter_records", { q: "a".repeat(257) }],
      ["fetch_adapter_record", { id: id(21), user_id: other }],
    ] as const) {
      expect(await rpc.call(name, args)).toMatchObject({ isError: true, content: [{ text: "Invalid adapter record arguments" }] });
    }
  });

  it("fails closed if storage returns a row from another owner or parent", async () => {
    const store = new MemoryRecordStore();
    const row = await store.getRecord(owner, id(21));
    const service = createRecordService(store);
    for (const key of ["owner_id", "feed_owner_id", "binding_owner_id"]) {
      const wrong = { ...row, [key]: other };
      vi.spyOn(store, "getRecord").mockResolvedValue(wrong);
      vi.spyOn(store, "listRecords").mockResolvedValue([wrong]);
      vi.spyOn(store, "searchRecords").mockResolvedValue([wrong]);
      for (const pending of [
        () => service.getRecord(owner, { id: id(21) }), () => service.listRecords(owner, {}),
        () => service.searchRecords(owner, { q: "entry" }),
      ]) await expect(pending()).rejects.toMatchObject({ status: 404 });
    }
  });
});
