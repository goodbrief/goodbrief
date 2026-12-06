import { expect, it } from "vitest";
import { computeListingView } from "./compute.js";
import { validateDefinition } from "../validate.js";
import type { ListingDefinition, ListingState, Measure } from "./types.js";
import { typedDefinition } from "../testing/__tests__/newsletterFixtures.js";

const median = { helper: "median", params: { field: "rate", variant: "upper" } } as const;
const mean = { helper: "mean", params: { field: "rate" } } as const;
const metrics: Measure[] = [
  { label: "Supply", step: { helper: "count", params: {} } },
  { label: "Median", step: median },
  { label: "Mean", step: mean },
  { label: "Low", step: { helper: "min", params: { field: "rate" } } },
  { label: "High", step: { helper: "max", params: { field: "rate" } } },
  { label: "P25", step: { helper: "percentile", params: { field: "rate", fraction: 0.25 } } },
];
const group = { helper: "groupByPeriod", params: { period: "month", dateField: "listed", dropFirst: true } } as const;
const view: ListingDefinition = {
  version: 1, label: "Inventory", card: { title: "title" }, dedupBeforeFilters: true,
  filters: [{ kind: "timeWindow", name: "time", label: "When", step: { helper: "inTimeWindow", params: { dateField: "listed", window: "all" } } }],
  dedup: { label: "Earliest", defaultEnabled: true, step: { helper: "dedupByFields", params: { dateField: "listed", fields: ["key"], keep: "earliest", order: "dateDesc" } } },
  statistics: {
    ratios: [{ name: "rate", numerator: "price", denominator: "quantity" }],
    eligibility: [{ field: "price", min: 10, ignoreZero: true }, { field: "quantity", max: 12 }, { field: "category", equals: "desk" }, { field: "rate", min: 5 }],
    blocks: [
      { kind: "summary", label: "Sample", measures: metrics },
      { kind: "yearly", label: "Years", sampleField: "rate", dateField: "listed", measures: metrics.slice(0, 2), minSample: 10, minYears: 2 },
      { kind: "timeSeries", label: "Month", minPoints: 2, sampleField: "rate", group, measure: median },
      { kind: "trend", label: "Direction", emptyValue: "flat", sampleField: "rate", group, measure: mean, direction: { helper: "trendDirection", params: {} } },
      {
        kind: "histogram", label: "Histogram", bins: { helper: "histogram", params: { field: "rate", niceSteps: [2, 5] } },
        sizing: { low: 0.05, high: 0.95, target: 10, overflow: 75, increment: 5, minSample: 5, minBins: 3 }
      },
    ]
  },
};
const rows = Array.from({ length: 10 }, (_, i) => ({
  title: "Item " + i, key: String(i), price: { currency: "EUR", amount: 20 * (i + 1) },
  category: "desk", quantity: 2, listed: i === 0 ? "2023-12-01" : i < 5 ? "2024-01-10" : "2024-06-10"
}));
const deps = { timeZone: "UTC", now: Date.parse("2024-06-15") };
const run = (input = rows, state: ListingState = {}) => computeListingView(view, input, state, deps);

it("validates references and rejects invalid derived fields and eligibility rules", () => {
  const def = { ...typedDefinition, view: { listing: view } };
  expect(validateDefinition(def)).toBe(def);
  for (const eligibility of [[{ field: "quantity" }], [{ field: "quantity", min: 6, max: 1 }], [{ field: "absent", min: 1 }]]) {
    expect(() => validateDefinition({ ...def, view: { listing: { ...view, statistics: { ...view.statistics, eligibility } } } })).toThrow();
  }
});
it("computes all measures on eligible rows, with chart-specific sample gates", () => {
  const extra = [{ ...rows[0], category: "lamp" }, { ...rows[0], price: { currency: "EUR", amount: 1 } },
  { ...rows[0], quantity: 13 }, { ...rows[0], quantity: 10 }].map((r, i) => ({ ...r, key: "extra" + i }));
  const r = run([...rows, ...extra]);
  expect(r.total).toBe(14);
  const [summary, years, months, trend, hist] = r.statistics;
  expect(summary).toMatchObject({ values: [10, 60, 55, 10, 100, 32.5].map(value => ({ value })) });
  expect(years).toMatchObject({ rows: [{ key: "2023", values: [1, 10, null] }, { key: "2024", values: [9, 60, 500] }] });
  expect(months).toMatchObject({ points: [{ key: "2024-01", value: 40 }, { key: "2024-06", value: 80 }] });
  expect(trend).toMatchObject({ value: "up" });
  expect(hist).toMatchObject({ buckets: expect.arrayContaining([{ bucket: 75, count: 3 }]) });
  expect(run(rows.slice(0, 5)).statistics.map(b => b.label)).not.toContain("Month");
  expect(run(rows.slice(0, 1)).statistics).toContainEqual({ kind: "trend", label: "Direction", value: "flat" });
  expect(run(rows.slice(0, 9)).statistics.map(b => b.label)).not.toContain("Years");
  expect(run(rows.map(r => ({ ...r, listed: "2024-01-01" }))).statistics.map(b => b.label)).not.toContain("Years");
  expect(run([]).statistics.map(b => b.label)).toEqual(["Sample", "Direction"]);
});
it("uses calendar months and deduplicates before narrowing to the selected window", () => {
  const missingKeys = rows.map(({ key: _key, ...rest }) => rest);
  expect(computeListingView(view, missingKeys, {}, deps).total).toBe(1);
  const repeated = { ...rows[0], listed: "2024-06-14", price: { amount: 99, currency: "EUR" } };
  for (const [window, total] of [["all", 10], ["last3Months", 5], ["last6Months", 9], ["last12Months", 10], ["last24Months", 10]] as const) {
    expect(run([...rows, repeated], { filters: { time: window } }).total).toBe(total);
  }
  expect(run([...rows, repeated], { dedup: false, filters: { time: "last3Months" } }).total).toBe(6);
});
