// Shared by server previews and the browser reader. Runtime imports must be browser-safe.
import schema from "../definitionSchema.js";
import { invalid } from "../limits.js";
import type { Field, Network, Value } from "../types.js";
import { bucketFloor, datePart, malformed, moneyAmount, monthYear, parseMoney, parseQuantity, titleTruncated } from "./classifieds.js";
import { postalAddress, tokenMapper } from "./listingLabels.js";
import { observedChange } from "./observations.js";
import { euroClass, specLine } from "./specLine.js";
import { inTimeWindow, periodGrouper } from "./dates.js";
import { dedupByFields, labelMapper, normalizeText, rangePredicate, ratio } from "./records.js";
import type { ResolveBatch } from "./resolveRedirects.js";
import { extremum, groupByField, histogram, mean, median, percentileClip, trendDirection } from "./statistics.js";
import type { Bucket, Group, HelperName, Now, Params, Point, Ref, Row, Trend } from "./types.js";

interface Operations {
  network: ResolveBatch;
  derive: (row: Row) => Value | typeof malformed | null;
  predicate: (row: Row, now: Now) => boolean;
  select: (rows: Row[]) => Row[];
  group: (rows: Row[]) => Group[];
  groupFilter: (groups: Group[]) => Group[];
  metric: (rows: Row[]) => number | null;
  histogram: (rows: Row[]) => Bucket[];
  trend: (series: Point[]) => Trend | null;
}

interface Kinds {
  resolveRedirects: "network";
  parseMoney: "derive"; parseQuantity: "derive"; specLine: "derive"; monthYear: "derive";
  euroClass: "derive"; datePart: "derive"; moneyAmount: "derive"; bucketFloor: "derive"; titleTruncated: "derive";
  postalAddress: "derive"; mapToken: "derive";
  ratio: "derive"; normalizeText: "derive"; mapLabel: "derive";
  plausibleRange: "predicate"; inTimeWindow: "predicate";
  dedupByFields: "select"; percentileClip: "select";
  groupByField: "group"; groupByPeriod: "group"; minGroupSize: "groupFilter";
  median: "metric"; mean: "metric"; min: "metric"; max: "metric"; count: "metric";
  observedChange: "metric";
  histogram: "histogram"; trendDirection: "trend";
}

type Operation<K extends keyof Operations> = { [T in K]: { kind: T; run: Operations[T] } }[K];
interface Entry<N extends HelperName> {
  name: N; version: 1; parameterSchema: (typeof schema.$defs)[`${N}Params`];
  compile: (p: Params[N], path: string, network?: Network) => Operation<Kinds[N]>;
}
export type Catalogue = { readonly [N in HelperName]: Entry<N> };

export function entry<N extends HelperName>(name: N, compile: Entry<N>["compile"]): Entry<N> {
  return { name, version: 1, parameterSchema: schema.$defs[`${name}Params`], compile };
}

export const localRegistry: Omit<Catalogue, "resolveRedirects"> = {
  ratio: entry("ratio", p => ({ kind: "derive", run: row => ratio(p, row) })),
  normalizeText: entry("normalizeText", p => ({ kind: "derive", run: row => normalizeText(p, row) })),
  mapLabel: entry("mapLabel", (p, path) => ({ kind: "derive", run: labelMapper(p, path) })),
  plausibleRange: entry("plausibleRange", (p, path) => ({ kind: "predicate", run: rangePredicate(p, path) })),
  inTimeWindow: entry("inTimeWindow", p => ({ kind: "predicate", run: (row, now) => inTimeWindow(p, row, now) })),
  dedupByFields: entry("dedupByFields", p => ({ kind: "select", run: rows => dedupByFields(p, rows) })),
  percentileClip: entry("percentileClip", (p, path) => ({ kind: "select", run: percentileClip(p, path) })),
  groupByField: entry("groupByField", p => ({ kind: "group", run: rows => groupByField(p, rows) })),
  groupByPeriod: entry("groupByPeriod", (p, path) => ({ kind: "group", run: periodGrouper(p, path) })),
  minGroupSize: entry("minGroupSize", p => ({ kind: "groupFilter", run: groups => groups.filter(g => g.items.length >= p.size) })),
  median: entry("median", p => ({ kind: "metric", run: rows => median(p, rows) })),
  mean: entry("mean", p => ({ kind: "metric", run: rows => mean(p, rows) })),
  min: entry("min", p => ({ kind: "metric", run: rows => extremum(p.field, rows, Math.min) })),
  max: entry("max", p => ({ kind: "metric", run: rows => extremum(p.field, rows, Math.max) })),
  count: entry("count", () => ({ kind: "metric", run: rows => rows.length })),
  histogram: entry("histogram", (p, path) => ({ kind: "histogram", run: histogram(p, path) })),
  trendDirection: entry("trendDirection", () => ({ kind: "trend", run: trendDirection })),
  postalAddress: entry("postalAddress", p => ({ kind: "derive", run: row => postalAddress(p, row) })),
  mapToken: entry("mapToken", p => ({ kind: "derive", run: tokenMapper(p) })),
  parseMoney: entry("parseMoney", p => ({ kind: "derive", run: row => parseMoney(p, row) })),
  parseQuantity: entry("parseQuantity", p => ({ kind: "derive", run: row => parseQuantity(p, row) })),
  euroClass: entry("euroClass", p => ({ kind: "derive", run: row => euroClass(row[p.field]) })),
  specLine: entry("specLine", p => ({ kind: "derive", run: row => specLine(p, row) })),
  monthYear: entry("monthYear", p => ({ kind: "derive", run: row => monthYear(p, row) })),
  datePart: entry("datePart", p => ({ kind: "derive", run: row => datePart(p, row) })),
  moneyAmount: entry("moneyAmount", p => ({ kind: "derive", run: row => moneyAmount(p, row) })),
  bucketFloor: entry("bucketFloor", p => ({ kind: "derive", run: row => bucketFloor(p, row) })),
  titleTruncated: entry("titleTruncated", p => ({ kind: "derive", run: row => titleTruncated(p, row) })),
  observedChange: entry("observedChange", p => ({ kind: "metric", run: rows => observedChange(p, rows) })),
};

const numeric = new Set<HelperName>(["ratio", "plausibleRange", "percentileClip", "histogram", "median", "mean", "max", "min"]);

export function compileHelper<N extends Exclude<HelperName, "resolveRedirects">>(ref: Ref<N>, path: string, fields: Map<string, Field>) {
  const paramsPath = path + "/params";
  function checkField(name: string, key: string) {
    const field = fields.get(name);
    if (!field) invalid(paramsPath + "/" + key, "unknown or unavailable field");
    if ((numeric.has(ref.helper) || (ref.helper === "observedChange" && key === "field")) && field.type !== "number" && field.type !== "integer") {
      invalid(paramsPath + "/" + key, "expected a numeric field");
    }
    if (["normalizeText", "mapLabel"].includes(ref.helper) && !["text", "enum", "url", "date"].includes(field.type)) {
      invalid(paramsPath + "/" + key, "expected a string field");
    }
    if (key === "listingField" && !["text", "integer", "number", "url", "enum"].includes(field.type)) invalid(paramsPath + "/" + key, "expected a listing key");
    if (ref.helper === "groupByField" && !["text", "enum", "url", "date", "month", "number", "integer"].includes(field.type)) {
      invalid(paramsPath + "/" + key, "expected a scalar grouping field");
    }
    if (["dateField", "fallbackField"].includes(key) && field.type !== "date" && field.type !== "text") {
      invalid(paramsPath + "/" + key, "expected date or ISO text field");
    }
  }
  for (const key of ["field", "listingField", "numerator", "denominator", "dateField", "fallbackField"] as const) {
    if (Object.prototype.hasOwnProperty.call(ref.params, key)) checkField(ref.params[key], key);
  }
  if ("fields" in ref.params) {
    const seen = new Set<string>();
    ref.params.fields.forEach((name, i) => {
      checkField(name, "fields/" + i);
      if (seen.has(name)) invalid(paramsPath + "/fields/" + i, "repeated field");
      seen.add(name);
    });
  }
  return localRegistry[ref.helper].compile(ref.params, paramsPath);
}
