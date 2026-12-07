// Build ordinary JSON Schema from closed, server-owned alternatives. The shape
// interpreter and external JSON Schema consumers see the same discriminants.
import { listingIcons } from "./types.js";

const field = { $ref: "#/$defs/fieldName" };
const label = { type: "string", minLength: 1, maxLength: 128 };
const object = (properties: Record<string, unknown>, required: string[]) =>
  ({ type: "object", additionalProperties: false, properties, required });
const array = (items: unknown, maxItems: number) => ({ type: "array", minItems: 1, maxItems, items });
const helper = (...names: string[]) => ({ $ref: "#/$defs/helper", properties: { helper: { enum: names } } });
const bound = (name: string, params: unknown) => object({ helper: { const: name }, params }, ["helper", "params"]);
const fieldParam = object({ field }, ["field"]);
const metric = helper("min", "max", "median", "mean", "count");
const fraction = { type: "number", minimum: 0, maximum: 1 };
const count = { type: "integer", minimum: 1, maximum: 1000000 };
const number = { type: "number", minimum: -Number.MAX_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER };
const measures = array(object({
  label, display: object({ prefix: label, suffix: label, compact: { type: "boolean" } }, []), decimals: { type: "integer", minimum: 0, maximum: 6 }, positiveOnly: { type: "boolean" }, step: {
    anyOf: [metric,
      bound("percentile", object({ field, fraction }, ["field", "fraction"]))]
  }
}, ["label", "step"]), 8);

export const periodProperties = {
  dateField: field, fallbackField: field, period: { enum: ["month", "week", "day"] },
  dropFirst: { type: "boolean" }, format: { enum: ["YYYY-MM", "YY-MM"] },
};
const period = bound("groupByPeriod", object(periodProperties, ["dateField", "period"]));

function alternatives(common: Record<string, unknown>, variants: Record<string, ReturnType<typeof object>>) {
  const base = { ...common, kind: { enum: Object.keys(variants) } };
  const keys = Object.values(variants).flatMap(v => Object.keys(v.properties));
  return {
    ...object({ ...Object.fromEntries(keys.map(key => [key, true])), ...base }, Object.keys(base)),
    allOf: Object.entries(variants).map(([kind, variant]) => ({
      if: { properties: { kind: { const: kind } } },
      then: { ...variant, properties: { ...base, ...variant.properties } },
    })),
  };
}

const filter = alternatives({ name: field, label }, {
  enum: object({ minimumOptions: count, chips: helper("mapLabel"), step: bound("groupByField", fieldParam) }, ["step"]),
  range: object({ includeMissing: { type: "boolean" }, step: bound("plausibleRange", fieldParam) }, ["step"]),
  contains: object({ step: helper("normalizeText") }, ["step"]),
  timeWindow: object({ step: helper("inTimeWindow") }, ["step"]),
});
const blockVariants = {
  summary: object({ headline: { type: "boolean" }, measures }, ["measures"]),
  groupedTable: object({
    group: helper("groupByField"), minimum: helper("minGroupSize"),
    labelMap: helper("mapLabel"), orderMeasure: { type: "integer", minimum: 0, maximum: 7 }, chartMeasure: { type: "integer", minimum: 0, maximum: 7 }, missingLabel: label, filteredMinimum: count, selectFilter: field, measures
  }, ["group", "measures"]),
  timeSeries: object({ referenceHeadline: label, hideWhenInsufficient: { type: "boolean" }, group: period, measure: metric, comparisonFilter: field, minPoints: count }, ["group", "measure"]),
  trend: object({ group: period, measure: metric, direction: helper("trendDirection"), emptyValue: { const: "flat" } }, ["group", "measure", "direction"]),
  histogram: object({ clip: helper("percentileClip"), bins: helper("histogram"), sizing: object({ low: fraction, high: fraction, target: count, overflow: number, increment: count, minSample: count, minBins: count }, ["low", "high", "target", "overflow", "increment", "minSample", "minBins"]) }, ["bins"]),
  yearly: object({ hideWhenInsufficient: { type: "boolean" }, dateField: field, fallbackField: field, measures, minSample: count, minYears: count }, ["dateField", "measures", "minSample", "minYears"]),
};
for (const variant of Object.values(blockVariants)) variant.properties.sampleField = field;
const blocks = array(alternatives({ label }, blockVariants), 16);
const statistics = object({
  blocks,
  ratios: array(object({ name: field, numerator: field, denominator: field, decimals: { type: "integer", minimum: 0, maximum: 6 } }, ["name", "numerator", "denominator"]), 8),
  eligibility: array(object({ field, equals: label, min: number, max: number, ignoreZero: { type: "boolean" } }, ["field"]), 12),
}, ["blocks"]);

export const listingSchema = object({
  version: { const: 1 }, label, icon: { enum: [...listingIcons] },
  card: object({
    title: field, subtitle: field, price: field, image: field, link: field,
    badges: array(field, 8)
  }, ["title"]),
  filters: array(filter, 16),
  dedup: object({ label, defaultEnabled: { type: "boolean" }, step: helper("dedupByFields"),
    fallbackKey: array({ anyOf: [field, bound("normalizeText", fieldParam)] }, 64) }, ["label", "step"]),
  statistics: { anyOf: [blocks, statistics] }, searchFields: array(field, 16),
  population: { enum: ["observations", "latestPerListing"] }, dedupBeforeFilters: { type: "boolean" },
}, ["version", "label", "card"]);
