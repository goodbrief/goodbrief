import { describe, expect, it } from "vitest";
import { normalizeMetricDimensions, validateMetricPoint } from "../metricStory.js";

const sources = [{ url: "https://www.bfs.admin.ch/official-value", title: "Official value" }];
const base = {
  found: true,
  value: 5.5,
  period: "Q2 2026",
  period_date: "2026-06-30",
  source_index: 1,
  notes: "Share of the registered passenger-car fleet",
  confidence: "high" as const,
};

describe("validateMetricPoint", () => {
  it("accepts a cited observation from a genuinely newer quarterly period", () => {
    const result = validateMetricPoint({
      parsed: base,
      sources,
      latestDate: new Date("2026-03-31T00:00:00Z"),
      frequency: "quarterly",
      valueType: "percentage",
      now: new Date("2026-08-02T00:00:00Z"),
    });
    expect(result.point).toMatchObject({ value: 5.5, source: sources[0] });
    expect(result.point?.recordedAt).toBe("2026-06-30T00:00:00.000Z");
  });

  it("rejects an invented or missing citation", () => {
    expect(validateMetricPoint({
      parsed: { ...base, source_index: 2 }, sources,
      latestDate: null, frequency: "quarterly", valueType: "percentage",
    }).reason).toBe("missing grounded citation");
  });

  it("accepts newer cited observations between expected publication intervals", () => {
    expect(validateMetricPoint({
      parsed: { ...base, period_date: "2026-04-18" }, sources,
      latestDate: new Date("2026-03-31T00:00:00Z"),
      frequency: "quarterly", valueType: "percentage",
      now: new Date("2026-08-02T00:00:00Z"),
    }).point?.recordedAt).toBe("2026-04-18T00:00:00.000Z");
  });

  it("rejects low-confidence and out-of-range percentages", () => {
    expect(validateMetricPoint({
      parsed: { ...base, confidence: "low" }, sources,
      latestDate: null, frequency: "quarterly", valueType: "percentage",
    }).reason).toBe("low confidence");
    expect(validateMetricPoint({
      parsed: { ...base, value: 101 }, sources,
      latestDate: null, frequency: "quarterly", valueType: "percentage",
    }).reason).toBe("percentage outside 0–100");
  });

  it.each(["weekly", "monthly", "quarterly", "annually", "as_available"] as const)("allows automatic and manual %s checks between intervals, but never duplicates", frequency => {
    for (const manualSync of [false, true]) {
    const args = { parsed: { ...base, period_date: "2026-04-01" }, sources,
      latestDate: new Date("2026-03-31T00:00:00Z"), frequency, valueType: "percentage",
      now: new Date("2026-08-02T00:00:00Z"), manualSync };
    expect(validateMetricPoint(args).point?.value).toBe(5.5);
    expect(validateMetricPoint({ ...args, parsed: { ...args.parsed, period_date: "2026-03-31" } }).reason).toBe("period already captured");
    expect(validateMetricPoint({ ...args, parsed: { ...args.parsed, source_index: 9 } }).reason).toBe("missing grounded citation");
    }
  });
});

describe("normalizeMetricDimensions", () => {
  it("trims, deduplicates, removes blanks, and caps comparison series", () => {
    expect(normalizeMetricDimensions([
      " EU27 ", "United States", "EU27", "", "UK", "China", "India",
      "Japan", "Canada", "Brazil", "Australia",
    ])).toEqual(["EU27", "United States", "UK", "China", "India", "Japan", "Canada", "Brazil"]);
  });

  it("rejects non-array values", () => {
    expect(normalizeMetricDimensions("EU27, United States")).toEqual([]);
  });
});
