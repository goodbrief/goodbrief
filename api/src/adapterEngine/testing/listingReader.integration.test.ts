import { randomUUID } from "node:crypto";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
import { listingApp, seedListing, fixtureListing } from "./__tests__/listingReaderFixture.js";
import { computeListingView } from "../listing/compute.js";
import type { Row } from "../helpers/types.js";
import type { ListingDefinition } from "../listing/types.js";
import { copyAdapterRecords } from "../copyRecords.js";

let pool: Pool;
vi.mock("../../lib/db.js", () => ({ getPool: () => pool }));
describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("paged listing reader", () => {
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, db => { pool = db; });
  beforeEach(() => vi.stubEnv("ADAPTER_ENGINE", "on"));
  afterEach(() => vi.unstubAllEnvs());

  it("revalidates page, stats and discovery after writes, copy and rollback", async () => {
    const { owner, binding, feed } = await seedListing(pool, 12);
    const app = listingApp(owner), path = "/records/listings/" + binding;
    const first = await app.request(path), stats = await app.request(path + "/statistics");
    expect(first.status).toBe(200);
    expect(stats.status).toBe(200);
    const tag = first.headers.get("etag"), statsTag = stats.headers.get("etag");
    expect(first.headers.get("Cache-Control")).toContain("private");
    const probe = (url: string, etag: string) => app.request(url, { headers: { "If-None-Match": etag } });
    expect((await probe(path, tag)).status).toBe(304);
    expect((await probe(path + "/statistics", statsTag)).status).toBe(304);
    expect((await probe("/records/listings", (await app.request("/records/listings")).headers.get("etag"))).status).toBe(304);
    expect((await listingApp("other-reader").request(path, { headers: { "If-None-Match": tag } })).status).toBe(404);
    await pool.query(`INSERT INTO adapter_record_observations(user_id,binding_id,definition_version_id,observation_key,input_id,card_index,observed_at,fields)
      SELECT user_id,id,definition_version_id,repeat('b',64),'extra',1,now(),'{}' FROM feed_adapter_bindings WHERE id=$1`, [binding]);
    expect((await probe(path, tag)).status).toBe(200);
    expect((await probe(path + "/statistics", statsTag)).status).toBe(200);
    const client = await pool.connect();
    const mapping = { table: "sample_stock", ownerColumn: "owner_key", feedColumn: "feed", idColumn: "id", dateColumn: "day", columns: { code: "key", caption: "title" } };
    try {
      await client.query("CREATE TABLE sample_stock(owner_key text,feed uuid,id integer,day date,code text,caption text)");
      await client.query("INSERT INTO sample_stock VALUES ($1,$2,1,'2024-01-01','extra','Extra')", [owner, feed]);
      await copyAdapterRecords(client, owner, binding, "apply", mapping);
      const copy = await app.request(path);
      expect(await copy.json()).toMatchObject({ total: 13 });
      await copyAdapterRecords(client, owner, binding, "rollback", mapping);
      const restored = await probe(path, copy.headers.get("etag"));
      expect(await restored.json()).toMatchObject({ total: 12 });
    } finally { client.release(); }
  });

  it("resolves a feed for its owner and gives the same 404 for foreign and missing feeds", async () => {
    const { owner, feed, binding } = await seedListing(pool, 3);
    const reader = listingApp(owner), other = listingApp(randomUUID());
    for (const suffix of ["", "/statistics"]) {
      const url = "/records/listings/feed/" + feed + suffix;
      const result = await reader.request(url);
      expect(result.status).toBe(200);
      expect(await result.json()).toEqual(await (await reader.request("/records/listings/" + binding + suffix)).json());
      const headers = { "If-None-Match": result.headers.get("etag") };
      expect((await reader.request(url, { headers })).status).toBe(304);
      for (const denied of [await other.request(url, { headers }),
        await reader.request("/records/listings/feed/" + randomUUID() + suffix, { headers })]) {
        expect(denied.status).toBe(404);
        expect(denied.headers.has("etag")).toBe(false);
        expect(await denied.json()).toEqual({ error: "Listing unavailable" });
      }
    }
  });

  it("aggregates the filtered population and handles yearly sample gates and ranges", async () => {
    const { owner, binding } = await seedListing(pool, 12);
    const app = listingApp(owner), path = "/records/listings/" + binding;
    const get = async (suffix: string, state: object = {}) => {
      const r = await app.request(path + suffix + "?" + new URLSearchParams({ state: JSON.stringify(state) }));
      expect(r.status).toBe(200); return r.json();
    };
    await pool.query(`UPDATE adapter_records SET fields=jsonb_set(fields,'{listed}',to_jsonb(CASE
      WHEN (fields->>'quantity')::int<7 THEN '2023-04-01' WHEN (fields->>'quantity')::int<10 THEN '2024-01-01' ELSE '2024-02-01' END::text))
      WHERE binding_id=$1`, [binding]);
    const [summary, groups, series, trend, years, hist] = await get("/statistics");
    expect(summary.values.map(m => m.value)).toEqual([12, 70, 9, 2, 13, 7.5, 11.9]);
    expect(groups.rows.map(r => r.values[0])).toEqual([6, 6]);
    expect(series.points.map(p => p.key)).toEqual(["2024-01", "2024-02"]);
    expect(trend.value).toBe("flat");
    expect(years.rows[1].values).toEqual([7, 90, 200, 9, 12.5]);
    expect(hist.buckets.reduce((s, b) => s + b.count, 0)).toBe(12);
    const state = { filters: { quantity: { min: 5, max: 8 } }, sort: { field: "quantity", direction: "asc" }, pageSize: 2, page: 2 };
    expect(await get("", state)).toMatchObject({ total: 4, cards: [{ title: "Item 6" }, { title: "Item 7" }] });
    const constrained = await get("/statistics", state);
    expect(constrained[0].values[0].value).toBe(4);
    expect(constrained.map(b => b.label)).not.toContain("Yearly prices");
    expect(await get("", { filters: { quantity: {} } })).toMatchObject({ total: 12, appliedFilters: {} });
    expect(await get("", { q: "catalog-12" })).toMatchObject({ total: 1 });
    expect((await get("/statistics", { filters: { category: "desk" } }))[2].points[0]).toHaveProperty("comparison");
    expect(await get("", { filters: { period: "last3Months" } })).toMatchObject({ total: 0 });
    expect((await get("/statistics", { q: "missing" })).map(b => b.kind)).toEqual(["summary", "trend"]);
    await pool.query(`UPDATE adapter_records SET fields=jsonb_set(fields,'{quantity}','101') WHERE binding_id=$1 AND fields->>'key'='catalog-1'`, [binding]);
    expect((await get("/statistics"))[0].values[0].value).toBe(11);
  });

  it("groups valid calendar dates and offset instants and falls back for malformed dates", async () => {
    const { owner, binding } = await seedListing(pool, 4, { ...fixtureListing, statistics: [{
      kind: "timeSeries", label: "By month", group: { helper: "groupByPeriod", params: { period: "month", dateField: "listed" } },
      measure: { helper: "count", params: {} },
    }] });
    const { rows: [fallback] } = await pool.query("SELECT to_char(created_at AT TIME ZONE 'UTC','YYYY-MM') AS month FROM adapter_records WHERE binding_id=$1 LIMIT 1", [binding]);
    await pool.query(`UPDATE adapter_records SET fields=jsonb_set(fields,'{listed}',to_jsonb(CASE fields->>'key'
        WHEN 'catalog-1' THEN '2024-02-29' WHEN 'catalog-2' THEN '2024-03-01T01:00:00+03:00'
        WHEN 'catalog-3' THEN '2023-02-29' ELSE '2024-01-01T25:00:00Z' END))
      WHERE binding_id=$1`, [binding]);
    const res = await listingApp(owner).request("/records/listings/" + binding + "/statistics");
    expect(res.status).toBe(200);
    const blocks = await res.json();
    expect(blocks[0].points).toEqual(expect.arrayContaining([{ key: "2024-02", value: 2 }, { key: fallback.month, value: 2 }]));
  });

  it("keeps repeated sightings in the observation population and deduplicates on demand", async () => {
    const { owner, binding } = await seedListing(pool, 12, { ...fixtureListing, population: "observations" });
    const app = listingApp(owner), path = "/records/listings/" + binding;
    expect(await (await app.request(path)).json()).toMatchObject({ total: 15 });
    expect(await (await app.request(path + "?state=" + encodeURIComponent('{"dedup":true}'))).json()).toMatchObject({ total: 12 });
  });

  it("joins complete keys transitively before ranking in the preview and paged reader", async () => {
    const view: ListingDefinition = { version: 1, label: "Catalog", card: { title: "title", badges: ["listed"] },
      dedupBeforeFilters: true, dedup: { label: "Combine", defaultEnabled: true,
        step: { helper: "dedupByFields", params: { fields: ["key"], dateField: "listed", keep: "latest", order: "dateDesc" } },
        fallbackKey: [{ helper: "normalizeText", params: { field: "title" } }, "quantity"] } };
    // The last bridge must connect two groups that already have representatives.
    const records: Row[] = [
      { key: "a", title: "First" }, { key: "b", title: "Tool set", quantity: 0 },
      { key: "b", title: "Clamp", quantity: 2 }, { title: "Clamp", quantity: 2 },
      { title: "Missing" }, { title: "Missing" }, { key: "c", title: "Tool set", quantity: 1 },
      { key: "a", title: " TOOL\u00a0  SET ", quantity: 0 },
    ].map((row, i) => ({ ...row, listed: "2038-01-0" + (8 - i) })) as Row[];
    const { owner, binding } = await seedListing(pool, records.length, view);
    await pool.query(`UPDATE adapter_records r SET fields=input.fields
      FROM jsonb_array_elements($2) WITH ORDINALITY input(fields,n)
      WHERE r.binding_id=$1 AND r.fields->>'key'='catalog-'||input.n`, [binding, JSON.stringify(records)]);
    const path = "/records/listings/" + binding, reader = listingApp(owner);
    const preview = computeListingView(view, records, {}, { now: 0, timeZone: "UTC" });
    expect(preview.cards.map(card => card.badges[0])).toEqual(["2038-01-08", "2038-01-04", "2038-01-03", "2038-01-02"]);
    expect(await (await reader.request(path)).json()).toMatchObject({ cards: preview.cards, total: 4 });
    expect(await (await reader.request(path + "?state=" + encodeURIComponent('{"dedup":false}'))).json()).toMatchObject({ total: 8 });
  });

  it("counts missing and overflow groups when the first page shares its enum scan", async () => {
    const { owner, binding } = await seedListing(pool, 205, { version: 1, label: "Stock", card: { title: "title" }, filters: [{
      name: "title", label: "Title", kind: "enum", step: { helper: "groupByField", params: { field: "title" } },
    }] });
    const reader = listingApp(owner), path = "/records/listings/" + binding;
    await pool.query("UPDATE adapter_records SET fields=fields-'title' WHERE binding_id=$1 AND fields->>'key'='catalog-1'", [binding]);
    const first = await (await reader.request(path)).json();
    expect(first).toMatchObject({ total: 205, pages: 5, filters: [{ moreOptions: true }] });
    expect(first.filters[0].options).toHaveLength(200);
    await pool.query("UPDATE adapter_records SET fields=fields-'title' WHERE binding_id=$1", [binding]);
    expect(await (await reader.request(path)).json()).toMatchObject({ total: 205, filters: [{ moreOptions: false, options: [] }] });
  });

  it("searches declared fields and typed/date filters in a private binding collection", async () => {
    vi.resetModules();
    const { executeReadTool } = await import("../../lib/mcpReadTools.js");
    const { owner, binding } = await seedListing(pool, 12);
    const scopes = new Set(["articles:read"]);
    const args = {
      collection: "adapter_record", binding_id: binding, query: "desk", since: "2022-01-01T00:00:00Z", until: "2023-01-01T00:00:00Z",
      filters: [{ field: "price", op: "gte", value: 50 }], include_total: true, limit: 2
    };
    const read = (args) => executeReadTool(owner, scopes, "list_library_records", args);
    const first = await read(args);
    expect(first).toMatchObject({ total_count: 4, has_more: true });
    expect(await read({ ...args, cursor: first.next_cursor })).toMatchObject({ total_count: 4, has_more: false });
    await pool.query("UPDATE adapter_records SET observed_at='2022-03-01' WHERE binding_id=$1", [binding]);
    const tied = await read(args), rest = await read({ ...args, cursor: tied.next_cursor });
    const ids = [...tied.records, ...rest.records].map(row => row.id);
    expect(ids).toEqual([...new Set(ids)].sort());
    expect(ids).toHaveLength(4);
    expect(await executeReadTool(owner, scopes, "search", { query: "desk", types: ["adapter_record"], include_total: true })).toMatchObject({ total_count: 0 });
  });
});
