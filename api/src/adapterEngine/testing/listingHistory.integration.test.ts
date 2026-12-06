import { readFileSync } from "node:fs";
import { Context } from "hono";
import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
import { bindFeed, readListingPopulation, saveVersion } from "../store.js";
import { readReaderListing } from "../listing/service.js";
import { timeWindows, type ListingDefinition } from "../listing/types.js";
import { searchRecords } from "../recordSearch.js";
import { copyAdapterRecords } from "../copyRecords.js";
import { fixtureListing, seedListing } from "./__tests__/listingReaderFixture.js";
import { processNextRun, routeMail } from "../worker.js";
import { card, typedDefinition } from "./__tests__/newsletterFixtures.js";
import type { Definition } from "../types.js";

let pool: Pool;
vi.mock("../../lib/db.js", () => ({
  getPool: () => pool,
  queryOne: async (sql, args) => (await pool.query(sql, args)).rows[0] ?? null,
  queryRows: async (sql, args) => (await pool.query(sql, args)).rows,
}));
type Seed = Awaited<ReturnType<typeof seedListing>>;
const observations: ListingDefinition = { ...fixtureListing, population: "observations" };

async function repin(s: Seed, listing: ListingDefinition, fields = typedDefinition.fields) {
  const { rows: [old] } = await pool.query(`SELECT v.definition_id,v.version,b.publish_mode,b.include_in_search
    FROM feed_adapter_bindings b JOIN adapter_definition_versions v ON v.id=b.definition_version_id WHERE b.id=$1`, [s.binding]);
  const def: Definition = { ...typedDefinition, fields, view: { listing } };
  const next = await saveVersion(s.owner, old.definition_id, old.version, def);
  const session = new Context(new Request("https://example.org/confirm"));
  session.set("userId", s.owner);
  session.set("isCron", false);
  expect(await bindFeed(s.owner, {
    confirmed: true, feedId: s.feed, versionId: next.id, mode: "active",
    publishMode: old.publish_mode, includeInSearch: old.include_in_search
  }, session)).toBe(s.binding);
  return next.id;
}

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("listing history across pins", () => {
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, db => { pool = db; });
  beforeEach(() => vi.stubEnv("ADAPTER_ENGINE", "on"));
  afterEach(() => vi.unstubAllEnvs());

  it("retains copied and live sightings in every window, monthly series and YoY with fresh cache validators", async () => {
    const s = await seedListing(pool, 40, observations);
    await pool.query(`UPDATE adapter_record_observations SET fields=jsonb_set(fields,'{listed}',to_jsonb(
      to_char(current_date-make_interval(months => (fields->>'quantity')::int%32),'YYYY-MM-DD'))) WHERE binding_id=$1`, [s.binding]);
    const c = await pool.connect();
    try {
      await c.query("CREATE TABLE history_sample(owner_key text,feed uuid,id int,day date,code text,caption text)");
      await c.query("INSERT INTO history_sample VALUES ($1,$2,1,current_date-10,'import','Imported'),($1,$2,2,current_date,'import','Imported')", [s.owner, s.feed]);
      await copyAdapterRecords(c, s.owner, s.binding, "apply", {
        table: "history_sample", ownerColumn: "owner_key",
        feedColumn: "feed", idColumn: "id", dateColumn: "day", columns: { code: "key", caption: "title" }
      });
    } finally { c.release(); }
    const read = (period: typeof timeWindows[number], kind: "page" | "statistics") =>
      readReaderListing(s.owner, s.binding, { filters: { period } }, kind);
    const before = [];
    for (const window of timeWindows) before.push(await read(window, "statistics"));
    const blocks = JSON.parse(before[0].body);
    expect(blocks[0].values[0].value).toBe(52);
    expect(blocks[2].points.length).toBeGreaterThan(12);
    expect(blocks[4].rows.length).toBeGreaterThan(1);
    const firstPage = await read("all", "page");
    await repin(s, { ...observations, searchFields: ["title", "category"] });
    for (const [i, window] of timeWindows.entries()) {
      const after = await read(window, "statistics");
      expect(after.body).toBe(before[i].body);
      expect(after.etag).not.toBe(before[i].etag);
    }
    const page = await read("all", "page");
    expect(page.body).toBe(firstPage.body);
    expect(page.etag).not.toBe(firstPage.etag);
    expect(await searchRecords(s.owner, { bindingId: s.binding, take: 50 }, "Imported")).toMatchObject({ total: 1 });
    expect(await readListingPopulation(s.owner, s.binding, { population: "observations" })).toHaveLength(52);
    expect(await readListingPopulation(s.owner, s.binding, { population: "latestPerListing" })).toHaveLength(41);
  });

  it("matches historical projections and only rewrites changed origins on a large re-pin", async () => {
    const listing = { ...observations, searchFields: ["title"] };
    const seed = await seedListing(pool, 9000, listing);
    const fields = typedDefinition.fields.map(f => f.name === "category" ? { name: f.name, type: "text" as const } : f);
    const current = await repin(seed, listing, fields);
    const { rows: [v] } = await pool.query("SELECT definition_id FROM adapter_definition_versions WHERE id=$1", [current]);
    const definition = { ...typedDefinition, fields, view: { listing: { ...listing, searchFields: ["title", "category"] } } };
    const next = await saveVersion(seed.owner, v.definition_id, 2, definition);
    await pool.query(`UPDATE adapter_records SET listing_version_id=CASE WHEN right(identity_key,1)='1' THEN NULL ELSE $2::uuid END
      WHERE binding_id=$1 AND right(identity_key,1) IN ('0','1')`, [seed.binding, current]);

    const c = await pool.connect();
    const pin = (version: string) => c.query("UPDATE feed_adapter_bindings SET definition_version_id=$2 WHERE id=$1", [seed.binding, version]);
    const snapshot = async () => (await c.query(`SELECT string_agg(encode(array_send(search_fields),'hex')||'/'||
      encode(array_send(listing_excluded_fields),'hex'),',' ORDER BY id) AS bytes FROM adapter_records WHERE binding_id=$1`,
      [seed.binding])).rows[0].bytes;
    const counts = async () => (await c.query(`SELECT n_tup_upd::int AS writes,
      coalesce(pg_stat_get_xact_function_calls('adapter_record_search_fields()'::regprocedure),0)::int AS lookups,
      coalesce(pg_stat_get_xact_function_calls('adapter_records_guard_created_at()'::regprocedure),0)::int AS guards
      FROM pg_stat_xact_user_tables WHERE relname='adapter_records'`)).rows[0];
    try {
      await c.query("BEGIN; SET LOCAL track_functions='all'; SAVEPOINT original");
      const down = readFileSync(new URL("../../../../tools/db/migrations/adapter-listing-repin-fast.down.sql", import.meta.url), "utf8");
      await c.query(down.replace(/^BEGIN;\n|COMMIT;\n$/g, ""));
      const original = await counts();
      await pin(next.id);
      expect(await counts()).toEqual({ writes: original.writes + 9000, lookups: original.lookups + 9000, guards: original.guards + 9000 });
      const expected = await snapshot();
      await c.query("ROLLBACK TO original");
      const before = await counts();
      const changed = (await c.query("SELECT count(*)::int AS n FROM adapter_records WHERE binding_id=$1 AND listing_version_id=$2",
        [seed.binding, current])).rows[0].n;
      await pin(next.id);
      expect(await counts()).toEqual({ writes: before.writes + changed, lookups: before.lookups, guards: before.guards });
      expect((await snapshot()) === expected).toBe(true);

      const same = await saveVersion(seed.owner, v.definition_id, 3, definition, c);
      const beforeSame = await counts();
      const revision = async () => Number((await c.query("SELECT listing_revision FROM feed_adapter_bindings WHERE id=$1", [seed.binding])).rows[0].listing_revision);
      const previousRevision = await revision();
      await pin(same.id);
      expect(await counts()).toEqual(beforeSame);
      expect(await revision()).toBe(previousRevision + 1);

      // A direct write later in the same transaction must still derive and validate the projection.
      const { rows: [r] } = await c.query(`UPDATE adapter_records SET search_fields='{}' WHERE binding_id=$1
        AND identity_key=lpad('10',64,'0') RETURNING search_fields`, [seed.binding]);
      expect(r.search_fields).toEqual(["title", "category"]);
      await c.query("SAVEPOINT valid");
      await expect(c.query("UPDATE adapter_records SET listing_version_id=gen_random_uuid() WHERE binding_id=$1", [seed.binding]))
        .rejects.toThrow("Record version outside binding history");
      await c.query("ROLLBACK TO valid");
      await expect(pin(seed.version))
        .rejects.toThrow("Record version outside binding history");
    } finally { await c.query("ROLLBACK"); c.release(); }
  }, 30_000);

  it("reads a copied issue sighting through its existing child and keeps the same record ID", async () => {
    const s = await seedListing(pool, 1, observations);
    await pool.query("UPDATE feed_adapter_bindings SET publish_mode='issue',include_in_search=true WHERE id=$1", [s.binding]);
    // An issue child has a delivery-scoped physical key. The copy tool keeps
    // the published child and links the imported head by listing identity.
    const { rows: [child] } = await pool.query(`UPDATE adapter_records SET identity_key=repeat('e',64)
      WHERE binding_id=$1 RETURNING id`, [s.binding]);
    const { rows: [copy] } = await pool.query(`INSERT INTO adapter_record_observations(user_id,binding_id,definition_version_id,
      observation_key,input_id,card_index,identity_key,observed_at,fields,copied)
      SELECT user_id,binding_id,definition_version_id,repeat('f',64),'stock/1',0,identity_key,observed_at+interval '1 day',
        fields || '{"title":"Imported card","category":"desk"}',true FROM adapter_record_observations WHERE binding_id=$1
      RETURNING id,identity_key`, [s.binding]);
    const stats = () => readReaderListing(s.owner, s.binding, {}, "statistics");
    expect(JSON.parse((await stats()).body)[0].values[0].value).toBe(1);
    await pool.query(`INSERT INTO adapter_issue_copy_children(user_id,binding_id,identity_key,record_id,copy_head_id,representative)
      VALUES ($1,$2,$3,$4,$5,true)`, [s.owner, s.binding, copy.identity_key, child.id, copy.id]);
    const before = await stats();
    expect(JSON.parse(before.body)[0].values[0].value).toBe(2);
    await repin(s, { ...observations, searchFields: ["title"] });
    expect((await stats()).body).toBe(before.body);
    expect(await readListingPopulation(s.owner, s.binding, { population: "latestPerListing" })).toMatchObject([
      { id: child.id, definitionVersionId: s.version, fields: { title: "Imported card" } }]);
    expect(await searchRecords(s.owner, { bindingId: s.binding, take: 5 }, "Imported")).toMatchObject({ total: 1, rows: [{ id: child.id }] });
    vi.resetModules();
    const { executeReadTool } = await import("../../lib/mcpReadTools.js");
    expect(await executeReadTool(s.owner, new Set(["articles:read"]), "search", {
      query: "Imported", types: ["adapter_record"], include_total: true
    })).toMatchObject({ total_count: 1, results: [{ id: child.id }] });
    await repin(s, { ...fixtureListing, searchFields: ["title"] });
    expect(JSON.parse((await readReaderListing(s.owner, s.binding)).body)).toMatchObject({ total: 1, cards: [{ title: "Imported card" }] });
  });

  it("retains the source types of queued deliveries and updates one record across versions", async () => {
    const s = await seedListing(pool, 0, observations);
    const queue = (id: string, day: string, price: number) => routeMail(s.owner, s.feed, {
      messageId: id, sender: "sample@example.com", subject: "Workshop", html: "",
      observedAt: day + "T00:00:00Z", text: JSON.stringify({ cards: [card("shared", price)] }),
    });
    expect(await queue("queued", "2025-03-02", 10)).toBe("queued");
    const fields = typedDefinition.fields.map(f => f.name === "quantity" ? { ...f, type: "integer" as const } : f);
    const version = await repin(s, observations, fields);
    await processNextRun();
    const latest = () => readListingPopulation(s.owner, s.binding, { population: "latestPerListing" });
    const [original] = await latest();
    expect(original.definitionVersionId).toBe(s.version);
    expect(original.fields).not.toHaveProperty("quantity");
    for (const [day, price] of [["2025-03-01", 20], ["2025-03-03", 30]] as const) {
      expect(await queue(day, day, price)).toBe("queued");
      await processNextRun();
    }
    expect(await latest()).toMatchObject([{ id: original.id, definitionVersionId: version, fields: { quantity: 15 } }]);
    const sorted = await readListingPopulation(s.owner, s.binding, {
      population: "observations", sort: { field: "quantity", direction: "asc" },
    });
    expect(sorted.map(r => r.cursor.value)).toEqual([10, 15, null]);
    expect((await searchRecords(s.owner, { bindingId: s.binding, take: 10 })).rows).toMatchObject([
      { id: original.id, fields: { quantity: 15 } },
    ]);
  });

  it("discovers a binding with only a prior pending observation and excludes unrelated revisions", async () => {
    const s = await seedListing(pool, 0, observations);
    const { rows: [other] } = await pool.query(`WITH d AS (INSERT INTO adapter_definitions(user_id,name,kind)
      VALUES ($1,'Other','newsletter') RETURNING id)
      INSERT INTO adapter_definition_versions(user_id,definition_id,version,digest,definition,created_by)
      SELECT $1,d.id,1,repeat('a',64),v.definition,$1 FROM d,adapter_definition_versions v WHERE v.id=$2 RETURNING id`, [s.owner, s.version]);
    await pool.query(`INSERT INTO adapter_record_observations(user_id,binding_id,definition_version_id,observation_key,input_id,
      card_index,observed_at,fields) VALUES ($1,$2,$3,repeat('a',64),'pending',0,now(),'{"title":"Pending"}'),
      ($1,$2,$4,repeat('b',64),'unrelated',0,now(),'{}')`, [s.owner, s.binding, s.version, other.id]);
    await repin(s, { ...observations, searchFields: ["title"] });
    const { listListingBindings } = await import("../recordView.js");
    expect(await listListingBindings(s.owner)).toEqual([{ feedId: s.feed, bindingId: s.binding }]);
    expect(JSON.parse((await readReaderListing(s.owner, { feedId: s.feed })).body)).toMatchObject({ total: 1, cards: [{ title: "Pending" }] });
  });

  it("treats equal SQL representations with different declared types as missing across readers", async () => {
    const s = await seedListing(pool, 12, observations);
    const fields = typedDefinition.fields.map(f => f.name === "quantity" ? { ...f, type: "integer" as const } :
      f.name === "category" ? { name: f.name, type: "text" as const, filterable: true } : f);
    await repin(s, observations, fields);
    const page = (state = {}) => readReaderListing(s.owner, s.binding, state).then(r => JSON.parse(r.body));
    expect(await page()).toMatchObject({ total: 15 });
    expect(await page({ q: "desk" })).toMatchObject({ total: 0 });
    expect(await page({ filters: { quantity: { min: 1 } } })).toMatchObject({ total: 0 });
    expect(await page({ q: "catalog-12" })).toMatchObject({ total: 1 });
    for (const population of ["observations", "latestPerListing"] as const) {
      const rows = await readListingPopulation(s.owner, s.binding, { population, sort: { field: "quantity", direction: "asc" } });
      expect(rows.every(r => r.cursor.value === null && r.definitionVersionId === s.version && !("quantity" in r.fields))).toBe(true);
      expect(rows.length).toBe(population === "observations" ? 15 : 12);
    }
    const stats = JSON.parse((await readReaderListing(s.owner, s.binding, {}, "statistics")).body);
    expect(stats[0].values.map(m => m.value)).toEqual([15, 50, null, null, null, null, null]);
    const records = await searchRecords(s.owner, { bindingId: s.binding, take: 15 });
    expect(records.total).toBe(12);
    expect(records.rows.every(r => !("quantity" in r.fields) && !("category" in r.fields))).toBe(true);
    vi.resetModules();
    const { executeReadTool } = await import("../../lib/mcpReadTools.js");
    const collection = (input: object) => executeReadTool(s.owner, new Set(["articles:read"]), "list_library_records", {
      collection: "adapter_record", binding_id: s.binding, include_total: true, ...input
    });
    expect(await collection({ query: "desk" })).toMatchObject({ total_count: 0 });
    expect(await collection({ filters: [{ field: "quantity", op: "gte", value: 1 }] })).toMatchObject({ total_count: 0 });
    expect(await collection({ query: "catalog" })).toMatchObject({ total_count: 12 });
    // Restoring the original type makes the original observations readable again.
    await repin(s, observations);
    expect(await collection({ query: "desk" })).toMatchObject({ total_count: 6 });
  });
});
