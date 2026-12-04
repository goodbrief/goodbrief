import { describe, expect, it, vi } from "vitest";
import { runDefinitionPreview, validateDefinition } from "../index.js";
import { DefinitionError } from "../limits.js";
import type { Definition, Field, PreviewDeps } from "../types.js";
import { registry } from "./registry.js";
import type { Derive, Ref, Row, ViewStep } from "./types.js";
import schema from "../definition.schema.json" with { type: "json" };

const fields: Field[] = [
  { name: "id", type: "integer" }, { name: "label", type: "text" }, { name: "n", type: "number" },
  { name: "d", type: "number" }, { name: "date", type: "text" }, { name: "fallback", type: "date" },
];
const base: Definition = {
  name: "Samples", kind: "newsletter", schemaVersion: 1, match: { subjectContains: "Samples" },
  fields, identity: { fields: ["id"] },
  extract: { json: { items: "$[*]", columns: fields.map(f => ({ field: f.name, path: "$." + f.name })) } },
};
function preview(def: unknown, rows: Row[], deps?: PreviewDeps) {
  return runDefinitionPreview(def, { kind: "newsletter", subject: "Samples", sender: "mail@example.com",
    body: JSON.stringify(rows) }, deps);
}
function derive(ref: Ref<Derive>, type: Field["type"] = "number"): Definition {
  return { ...base, fields: [...fields, { name: "result", type, derive: ref }] };
}
function view(pipeline: Ref<ViewStep>[]): Definition {
  return { ...base, view: { statistics: [{ name: "result", pipeline }] } };
}
function invalidAt(def: unknown, pointer: string) {
  let error: unknown;
  try { validateDefinition(def); } catch (e) { error = e; }
  expect(error).toBeInstanceOf(DefinitionError);
  expect(error).toMatchObject({ pointer });
}

it("registers one versioned implementation and closed parameter schema per permitted name", () => {
  const allowed = schema.$defs.helper.properties.helper.enum;
  expect(Object.keys(registry).sort()).toEqual([...allowed].sort());
  for (const spec of Object.values(registry)) {
    expect(spec.version).toBe(1);
    expect(spec.parameterSchema).toBe(schema.$defs[spec.name + "Params"]);
    expect(spec.parameterSchema.additionalProperties).toBe(false);
  }
});

it.each([["round", 3], ["floor", 2], ["ceil", 3]] as const)("derives a %s ratio only for nonzero operands", (rounding, want) => {
  const params = { numerator: "n", denominator: "d", rounding };
  const ref = { helper: "ratio", params } as const;
  const rows = [{ id: 1, n: 8, d: 3 }, { id: 2, n: 0, d: 3 }, { id: 3, n: 2, d: 0 }, { id: 4, d: 3 }, { id: 5, n: 3 }];
  expect(preview(derive(ref), rows).items.map(row => row.result ?? null)).toEqual([want, null, null, null, null]);
  const run = registry.ratio.compile(params, "").run;
  for (const row of rows.slice(1)) expect(run(row)).toBeNull();
});

it("normalizes Unicode text before exact, prototype-safe label lookup", () => {
  const def = derive({ helper: "normalizeText", params: { field: "label" } }, "text");
  def.fields.push({ name: "category", type: "enum", values: ["Desk", "Chair"], required: true,
    derive: { helper: "mapLabel", params: { field: "result", table: [{ from: "café desk", to: "Desk" },
      { from: "__proto__", to: "Chair" }] } } });
  const r = preview(def, [{ id: 1, label: " CAFE\u0301 \t DESK " }, { id: 2, label: "__proto__" }, { id: 3, label: "toString" }]);
  expect(r.items.map(row => [row.result, row.category])).toEqual([["café desk", "Desk"], ["__proto__", "Chair"]]);
  expect(r.rejected).toEqual([{ index: 2, reason: "Missing or invalid fields: category" }]);
});

it("validates rows before selection and identity replacement", () => {
  const range = { helper: "plausibleRange", params: { field: "n", min: 0, max: 2, inclusive: false } } as const;
  const rows = [{ id: 1, n: 0, d: 1 }, { id: 1, n: 1, d: 2 }, { id: 1, n: 2, d: 3 }, { id: 2, d: 1 }];
  const checked = preview({ ...base, extract: { ...base.extract, validate: [range] } }, rows);
  expect(checked.items).toEqual([rows[1]]);
  expect(checked.rejected.map(r => r.index)).toEqual([0, 2, 3]);
  expect(checked.rejected[0].reason).toContain("/extract/validate/0");
  const filtered = preview({ ...base, extract: { ...base.extract, select: [range] } }, rows);
  expect(filtered.items).toEqual([rows[1]]);
  expect(filtered.rejected).toEqual([]);
  expect(preview(view([{ ...range, params: { ...range.params, inclusive: true } }]), rows)
    .statistics.result).toEqual([rows[2]]);
});

it("deduplicates composite keys with fallback, stable ties, missing keys and explicit order", () => {
  const rows = [{ id: 1, label: "a", n: 1, date: "bad", fallback: "2024-02-01" },
    { id: 2, label: "b", n: 1, date: "2024-03-01" }, { id: 3, label: "a", n: 1, date: "2024-04-01" },
    { id: 4, label: "a", n: 2 }, { id: 5, n: 2 }, { id: 6, n: 2 }, { id: 7, label: "a", n: 1, date: "2024-04-01" }];
  const run = (keep: "earliest" | "latest", order: "input" | "dateAsc" | "dateDesc") =>
    preview({ ...base, extract: { ...base.extract, select: [{ helper: "dedupByFields",
      params: { fields: ["label", "n"], dateField: "date", fallbackField: "fallback", keep, order } }] } }, rows).items.map(r => r.id);
  expect(run("earliest", "input")).toEqual([1, 2, 4, 5, 6]);
  expect(run("latest", "dateAsc")).toEqual([2, 3, 4, 5, 6]);
  expect(run("latest", "dateDesc")).toEqual([3, 2, 4, 5, 6]);
});

it.each([["last3Months", "2024-02-29"], ["last6Months", "2023-11-30"], ["last12Months", "2023-05-31"],
  ["last24Months", "2022-05-31"]] as const)("uses a single injected instant for %s including both boundaries", (window, start) => {
  const clock = { now: vi.fn(() => Date.parse("2024-05-31")) };
  const before = new Date(Date.parse(start) - 1).toISOString();
  const rows = [{ id: 1, date: before }, { id: 2, date: "2024-02-30", fallback: start }, { id: 3, date: "2024-05-31" },
    { id: 4, date: "2024-06-01" }, { id: 5 }];
  const params = { dateField: "date", fallbackField: "fallback", window };
  const def = view([{ helper: "inTimeWindow", params }, { helper: "count", params: {} }]);
  expect(preview(def, rows, { clock }).statistics.result).toBe(2);
  expect(clock.now).toHaveBeenCalledTimes(1);
  expect(preview(def, rows).warnings).toEqual(["A valid preview clock is required"]);
  expect(preview(view([{ helper: "inTimeWindow", params: { ...params, window: "all" } }]), rows).statistics.result).toEqual(rows);
});

it("uses zoned calendar boundaries for day, Monday week and short month keys", () => {
  const rows = [{ id: 1, date: "2024-04-01T06:30:00Z" }, { id: 2, date: "2024-04-01T07:00:00Z" }];
  const grouped = (period: "week" | "day" | "month", format: "YY-MM" | "YYYY-MM" = "YYYY-MM") => preview(view([
    { helper: "groupByPeriod", params: { dateField: "date", period, zone: "America/Los_Angeles", format } },
    { helper: "count", params: {} },
  ]), rows).statistics.result;
  expect(grouped("day")).toEqual([{ key: "2024-03-31", value: 1 }, { key: "2024-04-01", value: 1 }]);
  expect(grouped("week")).toEqual([{ key: "2024-03-25", value: 1 }, { key: "2024-04-01", value: 1 }]);
  expect(grouped("month", "YY-MM")).toEqual([{ key: "24-03", value: 1 }, { key: "24-04", value: 1 }]);
});

it("handles even medians, optional mean rounding, empty metrics and floor buckets below zero", () => {
  const rows = [-4, -1, 0, 12].map((n, id) => ({ n, id }));
  const run = (step: Ref<ViewStep>, input = rows) => preview(view([step]), input).statistics.result;
  for (const [variant, want] of [["lower", -1], ["upper", 0], ["mean", -0.5]] as const) {
    expect(run({ helper: "median", params: { field: "n", variant } })).toBe(want);
  }
  for (const [rounding, want] of [["floor", 1], ["ceil", 2], ["round", 2]] as const) {
    expect(run({ helper: "mean", params: { field: "n", rounding } })).toBe(want);
  }
  expect(run({ helper: "mean", params: { field: "n" } })).toBe(1.75);
  for (const helper of ["min", "max", "mean"] as const) expect(run({ helper, params: { field: "n" } }, [])).toBeNull();
  const bins = [{ bucket: -4, count: 1 }, { bucket: -2, count: 1 }, { bucket: 0, count: 1 }, { bucket: 12, count: 1 }];
  expect(run({ helper: "histogram", params: { field: "n", niceSteps: [1, 2, 5] } })).toEqual(bins);
  expect(run({ helper: "histogram", params: { field: "n", bucketSize: 2 } })).toEqual(bins);
  expect(run({ helper: "percentileClip", params: { field: "n", pLow: 0, pHigh: 1 } })).toEqual(rows);
});

it.each([[1, 3, "up"], [2, 1, "down"], [2, 2, "flat"]] as const)("compares series endpoints %i and %i", (a, b, expected) => {
  const def = view([{ helper: "groupByField", params: { field: "label" } }, { helper: "minGroupSize", params: { size: 2 } },
    { helper: "max", params: { field: "n" } }, { helper: "trendDirection", params: {} }]);
  const rows = ["a", "a", "b", "c", "c"].map((label, id) => ({ label, id, n: label === "a" ? a : b }));
  expect(preview(def, rows).statistics.result).toBe(expected);
  expect(preview(def, []).statistics.result).toBeNull();
});

describe("helper bounds and references", () => {
  const ref = (helper: string, params: object) => ({ helper, params });
  const prefix = "/view/statistics/0/pipeline";
  it.each([
    [ref("unknown", {}), "/helper"], [ref("constructor", {}), "/helper"], [ref("count", { code: "invalid" }), "/params/code"],
    [ref("count", null), "/params"], [ref("median", { field: "n", variant: "other" }), "/params/variant"],
    [ref("normalizeText", { field: "label" }), "/helper"], [ref("min", { field: "missing" }), "/params/field"],
    [ref("min", { field: "label" }), "/params/field"], [ref("minGroupSize", { size: 501 }), "/params/size"],
    [ref("groupByPeriod", { dateField: "date", period: "day", zone: "Invalid/Zone" }), "/params/zone"],
    [ref("groupByPeriod", { dateField: "n", period: "day", zone: "UTC" }), "/params/dateField"],
    [ref("plausibleRange", { field: "n", min: 4, max: 3, inclusive: true }), "/params/max"],
    [ref("percentileClip", { field: "n", pLow: 0.6, pHigh: 0.5 }), "/params/pHigh"],
    [ref("percentileClip", { field: "n", pLow: -0.1, pHigh: 1 }), "/params/pLow"],
    [ref("histogram", { field: "n", bucketSize: 0 }), "/params/bucketSize"],
    [ref("histogram", { field: "n", bucketSize: 1, niceSteps: [1] }), "/params"],
    [ref("histogram", { field: "n", niceSteps: [2, 1] }), "/params/niceSteps/1"],
    [ref("histogram", { field: "n", niceSteps: Array(33).fill(1) }), "/params/niceSteps"],
    [ref("dedupByFields", { fields: ["id", "id"], dateField: "date", keep: "latest", order: "input" }), "/params/fields/1"],
    [ref("trendDirection", {}), "/helper"],
  ])("rejects an invalid step at its definition pointer (%#)", (step, suffix) => {
    invalidAt({ ...base, view: { statistics: [{ name: "x", pipeline: [step] }] } }, prefix + "/0" + suffix);
  });

  it("limits map entries, derived dependencies, statistic names and pipeline length", () => {
    const table = Array.from({ length: 1000 }, (_, i) => ({ from: "k" + i, to: "v" + i }));
    const mapped = derive({ helper: "mapLabel", params: { field: "label", table } }, "text");
    expect(preview(mapped, [{ id: 1, label: "k999" }]).items[0].result).toBe("v999");
    table.push(table[0]);
    invalidAt(mapped, "/fields/6/derive/params/table");
    table.splice(1, 1);
    invalidAt(mapped, "/fields/6/derive/params/table/999/from");
    invalidAt(derive({ helper: "normalizeText", params: { field: "id" } }), "/fields/6/derive/params/field");
    invalidAt(derive({ helper: "normalizeText", params: { field: "result" } }), "/fields/6/derive/params/field");
    const step = ref("count", {});
    for (const [pipeline, path] of [[Array(17).fill(step), prefix], [[step, step], prefix + "/1/helper"]] as const) {
      invalidAt({ ...base, view: { statistics: [{ name: "x", pipeline }] } }, path);
    }
    const stat = { name: "x", pipeline: [step] };
    invalidAt({ ...base, view: { statistics: [stat, stat] } }, "/view/statistics/1/name");
    invalidAt({ ...base, view: { statistics: Array(17).fill(stat) } }, "/view/statistics");
    invalidAt({ ...base, view: { statistics: [{ ...stat, name: "__proto__" }] } }, "/view/statistics/0/name");
    invalidAt({ ...base, extract: { ...base.extract, validate: [step] } }, "/extract/validate/0/helper");
    invalidAt({ ...base, extract: { ...base.extract, select: [step] } }, "/extract/select/0/helper");
  });
});

it("keeps civil dates in the supplied month and limits total derived text", () => {
  const monthly = view([{ helper: "groupByPeriod", params: { dateField: "date", period: "month", zone: "America/Los_Angeles" } },
    { helper: "count", params: {} }]);
  expect(preview(monthly, [{ id: 1, date: "2024-04-01" }]).statistics.result).toEqual([{ key: "2024-04", value: 1 }]);

  const copies: Field[] = Array.from({ length: 50 }, (_, i) => ({ name: "label" + i, type: "text",
    derive: { helper: "normalizeText", params: { field: "label" } } }));
  const rows = Array.from({ length: 6 }, (_, id) => ({ id, label: "x".repeat(4096) }));
  expect(preview({ ...base, fields: [...fields, ...copies] }, rows)).toEqual({
    items: [], rejected: [], warnings: ["Preview value limit exceeded"], identityKeys: [],
  });
});
