import { expect, it, vi } from "vitest";
import { runDefinitionPreview } from "../index.js";
import type { Definition, Field } from "../types.js";
import type { Ref, ViewStep } from "./types.js";

const fields: Field[] = [
  { name: "entry", type: "integer" }, { name: "listing", type: "integer" }, { name: "category", type: "text" },
  { name: "listed", type: "date" }, { name: "received", type: "date" }, { name: "price", type: "number" },
];
const dedup: Ref<"dedupByFields"> = { helper: "dedupByFields", params: {
  fields: ["listing"], dateField: "listed", fallbackField: "received", keep: "latest", order: "input",
} };
const plausible: Ref<"plausibleRange"> = { helper: "plausibleRange", params: { field: "price", min: 5, max: 500, inclusive: true } };
const monthly: Ref<"groupByPeriod"> = { helper: "groupByPeriod", params: {
  dateField: "listed", fallbackField: "received", period: "month", zone: "UTC", dropFirst: true,
} };
const median: Ref<"median"> = { helper: "median", params: { field: "price", variant: "upper" } };
const measures: Ref<ViewStep>[] = [median, { helper: "mean", params: { field: "price", rounding: "round" } },
  { helper: "min", params: { field: "price" } }, { helper: "max", params: { field: "price" } }, { helper: "count", params: {} }];

it("reproduces an independent listings analysis with closed view pipelines", () => {
  const stats = (name: string, ...pipeline: Ref<ViewStep>[]) => ({ name, pipeline });
  const def: Definition = {
    schemaVersion: 1, name: "Listing statistics", kind: "newsletter", match: { senderDomain: "example.com" },
    fields, identity: { fields: ["entry"] },
    extract: { json: { items: "$[*]", columns: fields.map(f => ({ field: f.name, path: "$." + f.name })) } },
    view: { statistics: [
      stats("unique", dedup), stats("plausible", dedup, plausible),
      ...measures.map(metric => stats(metric.helper, dedup, plausible, monthly, metric)),
      stats("categories", dedup, plausible, { helper: "groupByField", params: { field: "category", minGroupSize: 10 } }, median),
      stats("distribution", dedup, plausible, { helper: "percentileClip", params: { field: "price", pLow: 0.05, pHigh: 0.95 } },
        { helper: "histogram", params: { field: "price", bucketSize: 25 } }),
      stats("trend", dedup, plausible, monthly, median, { helper: "trendDirection", params: {} }),
    ] },
  };
  const rows = Array.from({ length: 76 }, (_, i) => {
    const received = `2024-0${1 + Math.floor(i / 19)}-10`;
    return { entry: i, listing: i, category: i < 35 ? "desk" : i < 67 ? "lamp" : "shelf", received,
      ...(i % 3 ? { listed: received } : {}), price: i % 17 === 0 ? 999 : 8 + i * 3 };
  });
  rows.push({ ...rows[2], entry: 76, received: "2024-04-20", listed: "2024-04-20", price: 84 },
    { ...rows[5], entry: 77, received: "2023-12-10", listed: "2023-12-10", price: 55 });
  const deps = { clock: { now: vi.fn() }, fetcher: { get: vi.fn() }, model: { complete: vi.fn() } };
  const r = runDefinitionPreview(def, { kind: "newsletter", sender: "list@example.com", subject: "Catalog", body: JSON.stringify(rows) }, deps);
  expect(r.items).toEqual(rows);
  expect(r.rejected).toEqual([]);
  expect(r.warnings).toEqual([]);

  // Pick winners independently by sorting each listing's editions. Use known
  // fixture months and categories for the reference, including the small group.
  const date = (r: typeof rows[number]) => r.listed ?? r.received;
  const unique = Array.from({ length: 76 }, (_, i) => rows.filter(r => r.listing === i)
    .sort((a, b) => date(b).localeCompare(date(a)))[0]);
  const eligible = unique.filter(r => r.price >= 5 && r.price <= 500);
  expect(r.statistics.unique).toEqual(unique);
  expect(r.statistics.plausible).toEqual(eligible);
  const prices = (rs: typeof rows) => rs.map(r => r.price).sort((a, b) => a - b);
  const summarize = (ns: number[]) => ({
    median: ns[Math.floor(ns.length / 2)], mean: Math.round(ns.reduce((a, b) => a + b) / ns.length),
    min: ns[0], max: ns.at(-1), count: ns.length,
  });
  const months = ["2024-02", "2024-03", "2024-04"].map(key =>
    ({ key, summary: summarize(prices(eligible.filter(r => date(r).startsWith(key)))) }));
  for (const metric of ["median", "mean", "min", "max", "count"] as const) {
    expect(r.statistics[metric]).toEqual(months.map(({ key, summary }) => ({ key, value: summary[metric] })));
  }
  const expectedGroups = ["desk", "lamp", "shelf"].flatMap(key => {
    const ns = prices(eligible.filter(row => row.category === key));
    return ns.length >= 10 ? [{ key, value: summarize(ns).median }] : [];
  });
  expect(r.statistics.categories).toEqual(expectedGroups);
  const sorted = prices(eligible);
  const clipped = sorted.filter(n => n >= sorted[Math.floor(sorted.length * 0.05)] && n <= sorted[Math.floor(sorted.length * 0.95)]);
  const bins = [];
  for (let bucket = 0; bucket <= 500; bucket += 25) {
    const count = clipped.filter(n => n >= bucket && n < bucket + 25).length;
    if (count) bins.push({ bucket, count });
  }
  expect(r.statistics.distribution).toEqual(bins);
  const change = months.at(-1).summary.median - months[0].summary.median;
  expect(r.statistics.trend).toBe(change > 0 ? "up" : change < 0 ? "down" : "flat");
  for (const spy of [deps.clock.now, deps.fetcher.get, deps.model.complete]) expect(spy).not.toHaveBeenCalled();
});
