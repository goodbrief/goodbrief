import { describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
import { housingHistory, seedHousingBrowser } from "./__tests__/housingBrowserFixture.js";
import { listingApp } from "./__tests__/listingReaderFixture.js";

let pool: Pool;
vi.mock("../../lib/db.js", () => ({ getPool: () => pool }));

// Independent arithmetic on source rows, before they become linked copy snapshots.
function reference(rows: ReturnType<typeof housingHistory>) {
  const winners = new Map<string, typeof rows[number]>();
  for (const r of [...rows].sort((a, b) => a.date.localeCompare(b.date))) {
    const tuple = [r.address, r.city, r.priceAmount, r.area, r.rooms].join("|");
    if (!winners.has(tuple)) winners.set(tuple, r);
  }
  const supply: typeof rows = [...winners.values()].filter(r => r.transaction === "buy" && !(r.priceAmount && r.priceAmount < 500000 ||
    r.rooms > 12 || r.area > 500 || r.priceAmount && r.area && r.priceAmount / r.area < 3000));
  const sorted = (ns: number[]) => ns.filter(n => n > 0).sort((a,b) => a-b);
  const median = (ns: number[]) => { const values = sorted(ns); return values[Math.floor(values.length / 2)]; };
  const ratios = supply.filter(r => r.priceAmount && r.area);
  const ratio = (r: typeof rows[number]) => Math.round(r.priceAmount / r.area);
  const units = sorted(ratios.map(ratio)), prices = sorted(supply.map(r => r.priceAmount));
  const span = (prices[Math.floor(.95 * prices.length)] - prices[Math.floor(.05 * prices.length)]) / 30;
  const width = [50000,100000,200000,250000,500000,1000000].find(w => w >= span) ?? Math.ceil(span / 100000) * 100000;
  const bins = new Map<number, number>();
  for (const n of prices) {
    const key = n >= 10000000 ? 10000000 : Math.floor(n / width) * width;
    bins.set(key, (bins.get(key) ?? 0) + 1);
  }
  const groups: Record<string, typeof rows> = {};
  for (const r of ratios) (groups[r.date.slice(0, 4)] ??= []).push(r);
  const years = Object.entries(groups).map(([key, g]) => ({ key, n: g.length, p: median(g.map(r => r.priceAmount)), u: median(g.map(ratio)) }));
  const delta = (v: number, prev?: number) => prev ? Math.round((v / prev - 1) * 1000) / 10 : null;
  return { cards: [[median(units), units[0], units.at(-1)], [median(prices), supply.length], [median(supply.map(r => r.area))], [median(supply.map(r => r.rooms))]],
    years: years.map(({ key,n,p,u }, i) => ({ key, label: key, values: [n,p,delta(p,years[i-1]?.p),u,delta(u,years[i-1]?.u)] })),
    bins: [...bins].sort(([a],[b]) => a-b).map(([bucket,count]) => ({bucket,count})) };
}

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("copied listing history", () => {
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, p => { pool = p; });
  it.each([21, 9000, ...(process.env.LISTING_BENCHMARK ? [28000] : [])])("compares %i copied observations with source arithmetic", async size => {
    const rows = housingHistory(size);
    if (size === 21) {
      rows.forEach((r, i) => Object.assign(r, { address: "Lane " + i, priceAmount: i < 6 ? 2054000 : 2037568, area: 100, rooms: 4.5,
        transaction: "buy", date: new Date(Date.UTC(i < 6 || i > 12 ? 2022 : 2023, i < 12 ? i % 6 : 2, 15, 12)).toISOString() }));
      Object.assign(rows[12], rows[0], { transaction: "rent", date: "2023-12-15T12:00:00Z" });
      rows[13].priceAmount = undefined; rows[14].priceAmount = 0;
      Object.assign(rows[15], { priceAmount: 600000, area: 0 });
      rows[16].priceAmount = 499999;
      Object.assign(rows[17], { priceAmount: 600000, area: 501 });
      Object.assign(rows[18], { priceAmount: 600000, area: 200, rooms: 12.5 });
      Object.assign(rows[19], { priceAmount: 599999, area: 200 });
      Object.assign(rows[20], { priceAmount: 600000, area: 200, rooms: 12 });
    }
    const { owner, feed } = await seedHousingBrowser(pool, rows);
    const api = listingApp(owner), path = "/records/listings/feed/" + feed;
    const t = performance.now(), response = await api.request(path + "/statistics");
    expect(response.status).toBe(200);
    const stats = await response.json(), elapsed = Math.round(performance.now() - t);
    const expected = reference(rows);
    expect(stats.slice(0,4).map(b => b.values.map(v => v.value))).toEqual(expected.cards);
    expect(stats.at(-1).rows).toEqual(expected.years);
    expect(stats[5].buckets).toEqual(expected.bins.length >= 3 ? expected.bins : []);
    expect(await (await api.request(path + '?state=%7B%22dedup%22%3Afalse%7D')).json()).toMatchObject({ total: size, rawTotal: size });
    if (size === 21) {
      expect(expected.cards).toEqual([[20376,3000,20540],[2037568,16],[100],[4.5]]);
      expect(stats[4].points).toHaveLength(11);
      expect(expected.years.map(r => r.values.slice(0,3))).toEqual([[7,2054000,null],[6,2037568,-0.8]]);
    }
    if (process.env.LISTING_BENCHMARK) {
      console.info(JSON.stringify({ size, elapsed, cards: expected.cards, years: expected.years }));
      expect(elapsed).toBeLessThan(1500);
    }
  }, 90000);
});
