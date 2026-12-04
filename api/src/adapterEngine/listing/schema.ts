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
const measures = array(object({ label, step: metric }, ["label", "step"]), 8);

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
  enum: object({ step: bound("groupByField", fieldParam) }, ["step"]),
  range: object({ step: bound("plausibleRange", fieldParam) }, ["step"]),
  contains: object({ step: helper("normalizeText") }, ["step"]),
  timeWindow: object({ step: helper("inTimeWindow") }, ["step"]),
});
const block = alternatives({ label }, {
  summary: object({ measures }, ["measures"]),
  groupedTable: object({ group: helper("groupByField"), minimum: helper("minGroupSize"),
    labelMap: helper("mapLabel"), measures }, ["group", "measures"]),
  timeSeries: object({ group: period, measure: metric }, ["group", "measure"]),
  trend: object({ group: period, measure: metric, direction: helper("trendDirection") }, ["group", "measure", "direction"]),
  histogram: object({ clip: helper("percentileClip"), bins: helper("histogram") }, ["bins"]),
});

export const listingSchema = object({
  version: { const: 1 }, label, icon: { enum: [...listingIcons] },
  card: object({ title: field, subtitle: field, price: field, image: field, link: field,
    badges: array(field, 8) }, ["title"]),
  filters: array(filter, 16),
  dedup: object({ label, defaultEnabled: { type: "boolean" }, step: helper("dedupByFields") }, ["label", "step"]),
  statistics: array(block, 16),
}, ["version", "label", "card"]);
