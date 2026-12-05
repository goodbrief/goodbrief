import type { Pool } from "pg";
import { readFileSync,writeFileSync } from "node:fs";
import { describe, it, expect, vi } from "vitest";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
import { fixtureListing, listingApp, seedListing } from "./__tests__/listingReaderFixture.js";
import { executeReadTool } from "../../lib/mcpReadTools.js";
import { computeListingView } from "../listing/compute.js";
import { typedDefinition } from "./__tests__/newsletterFixtures.js";

let pool: Pool;
vi.mock("../../lib/db.js", () => ({ getPool: () => pool }));
describe.skipIf(!process.env.LISTING_BEFORE_MODULE)("listing benchmark", () => {
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, p => { pool = p; });
  it("measures complete responses from the reader and MCP collection", async () => {
    const { owner, binding, version } = await seedListing(pool, 20000, {
      ...fixtureListing, statistics: [
        { kind: "summary", label: "Supply", measures: [{ label: "Count", step: { helper: "count", params: {} } }] },
      ]
    });
    const migration = (name: string, direction: string) => readFileSync(new URL("../../../../tools/db/migrations/adapter-listing-" + name + "." + direction + ".sql", import.meta.url), "utf8");
    await pool.query(migration("history", "down"));
    await pool.query(migration("pages", "down"));
    for (const table of ["adapter_records", "adapter_record_observations", "feed_adapter_bindings"]) await pool.query("ANALYZE " + table);
    expect((await pool.query("SELECT count(*)::int AS n FROM adapter_record_observations")).rows[0].n).toBe(25000);
    const before = await import(/* @vite-ignore */ "../" + process.env.LISTING_BEFORE_MODULE);
    const metrics: Record<string, { p50: number; p95: number }> = {};
    async function time(label: string, fn: () => Promise<unknown>, prepare?: () => Promise<unknown>) {
      const ms = [];
      for (let i = 0; i < 50; i++) {
        if (prepare) await prepare();
        const t = performance.now();
        await fn();
        ms.push(performance.now() - t);
      }
      ms.sort((a, b) => a - b);
      metrics[label] = { p50: +ms[24].toFixed(1), p95: +ms[47].toFixed(1) };

    }
    const failures = [];
    for (let i = 0; i < 3; i++) {
      const start = performance.now();
      try {
        const model = await before.readReaderListing(owner, binding);
        computeListingView(model.listing, model.records, {}, { timeZone: "UTC", now: Date.now() });
        throw new Error("Expected the historical reader limit");
      } catch (error) {
        if (error.status !== 413 && error.code !== "57014") throw error;
        failures.push({ outcome: error.status ?? "database timeout", ms: +(performance.now() - start).toFixed(1) });
      }
    }

    await pool.query(migration("pages", "up"));
    await pool.query(migration("history", "up"));
    // Time the richer view on the original observations after a real version change.
    const { rows: [pin] } = await pool.query(`INSERT INTO adapter_definition_versions(user_id,definition_id,version,digest,definition,created_by)
      SELECT user_id,definition_id,2,repeat('d',64),$2,created_by FROM adapter_definition_versions WHERE id=$1 RETURNING id`,
      [version, { ...typedDefinition, view: { listing: fixtureListing } }]);
    await pool.query("UPDATE feed_adapter_bindings SET definition_version_id=$2 WHERE id=$1", [binding, pin.id]);
    // The migration and re-pin update index metadata in bulk. Measure steady-state
    // reads after reclaiming those obsolete tuples, independently of autovacuum.
    await pool.query("VACUUM (ANALYZE) adapter_records");
    const app = listingApp(owner), url = "/records/listings/" + binding;
    const fetchJson = async (path: string) => {
      const r = await app.request(path);
      expect(r.status).toBe(200);
      return r.json();
    };
    const clear = () => pool.query("DELETE FROM adapter_view_cache WHERE binding_id=$1", [binding]);
    await time("First page (cold)", () => fetchJson(url), clear);
    await time("Statistics (cold)", () => fetchJson(url + "/statistics"), clear);
    await time("Statistics (warm)", () => fetchJson(url + "/statistics"));
    await time("Page 390 (cold)", () => fetchJson(url + "?state=" + encodeURIComponent('{"page":390}')), clear);
    await time("First page + statistics (cold, parallel)", () => Promise.all([fetchJson(url), fetchJson(url + "/statistics")]), clear);
    await time("MCP collection", () => executeReadTool(owner, new Set(["articles:read"]), "list_library_records", {
      collection: "adapter_record", binding_id: binding, query: "desk", include_total: true, limit: 100,
      filters: [{ field: "quantity", op: "gte", value: 20 }],
    }));
    const { rows: [history] } = await pool.query(`INSERT INTO adapter_definition_versions(user_id,definition_id,version,digest,definition,created_by)
      SELECT user_id,definition_id,3,repeat('e',64),jsonb_set(definition,'{view,listing,population}','"observations"'),created_by
      FROM adapter_definition_versions WHERE id=$1 RETURNING id`, [pin.id]);
    await pool.query("UPDATE feed_adapter_bindings SET definition_version_id=$2 WHERE id=$1", [binding, history.id]);
    await pool.query("VACUUM (ANALYZE) adapter_records");
    expect(await fetchJson(url)).toMatchObject({ total: 25000 });
    await time("Observation statistics (cold)", () => fetchJson(url + "/statistics"), clear);
    writeFileSync(process.env.LISTING_TIMINGS_PATH,JSON.stringify({metrics,failures}),{flag:"wx"});
  }, 600000);
});
