import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
import { computeListingView } from "../listing/compute.js";
import type { ListingBlock, ListingDefinition } from "../listing/types.js";
import { fixtureListing, listingApp, seedListing } from "./__tests__/listingReaderFixture.js";

const adaptive = {
  kind: "histogram", label: "Price distribution", bins: { helper: "histogram", params: { field: "price", niceSteps: [10, 50, 100] } },
  sizing: { low: 0.1, high: 0.9, target: 10, overflow: 90000, increment: 100, minBins: 2, minSample: 5 },
} satisfies ListingBlock;

const fixed = {
  kind: "histogram", label: "Fixed bins", bins: { helper: "histogram", params: { field: "price", bucketSize: 50 } },
} satisfies ListingBlock;

let pool: Pool;
vi.mock("../../lib/db.js", () => ({ getPool: () => pool }));

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("listing histograms", () => {
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, db => { pool = db; });

  it("preserves bucket boundaries, counts and sample gates across filters", async () => {
    const listing: ListingDefinition = { ...fixtureListing, statistics: [
      { ...adaptive, sizing: { ...adaptive.sizing, overflow: 650 } },
      { kind: "histogram", label: "Clipped prices", bins: adaptive.bins,
        clip: { helper: "percentileClip", params: { field: "price", pLow: 0.2, pHigh: 0.8 } } },
      fixed,
    ] };
    const { owner, binding, feed } = await seedListing(pool, 80, listing);
    const { rows } = await pool.query("SELECT fields FROM adapter_records WHERE binding_id=$1", [binding]);
    const app = listingApp(owner);
    for (const state of [{}, { filters: { category: "desk" } }, { filters: { quantity: { min: 49 } } }, { q: "absent" }]) {
      const response = await app.request("/records/listings/feed/" + feed + "/statistics?state=" + encodeURIComponent(JSON.stringify(state)));
      expect(response.status).toBe(200);
      const reference = computeListingView(listing, rows.map(row => row.fields), state, { now: Date.UTC(2024, 0), timeZone: "UTC" });
      expect(await response.json()).toEqual(reference.statistics);
    }
  });

  it("bins the winners from 12,000 copied observations within five seconds", async () => {
    const { owner, feed, binding } = await seedListing(pool, 9600, {
      ...fixtureListing, population: "observations", dedupBeforeFilters: true,
      dedup: { ...fixtureListing.dedup, defaultEnabled: true }, statistics: [adaptive, fixed],
    });
    await pool.query("UPDATE feed_adapter_bindings SET publish_mode='issue' WHERE id=$1", [binding]);
    await pool.query("UPDATE adapter_record_observations SET copied=true WHERE binding_id=$1", [binding]);
    await pool.query("ANALYZE adapter_record_observations");
    await pool.query("ANALYZE adapter_records");
    const start = performance.now();
    const response = await listingApp(owner).request("/records/listings/feed/" + feed + "/statistics");
    expect(response.status).toBe(200);
    expect(performance.now() - start).toBeLessThan(5000);
    const [histogram] = await response.json();
    expect(histogram.buckets.reduce((sum, bin) => sum + bin.count, 0)).toBe(9600);
    expect(histogram.buckets.at(-1)).toEqual({ bucket: 90000, count: 601 });
  }, 45000);
});
