import { compileHelper } from "../helpers/registry.js";
import type { HelperName, Ref } from "../helpers/types.js";
import { invalid, safeName } from "../limits.js";
import type { Field } from "../types.js";
import { listingBlocks, type ListingDefinition } from "./types.js";

export function validateSearchFields(names: string[] | undefined, declared: Field[], path: string) {
  if (!names) return;
  if (new Set(names).size !== names.length) invalid(path, "repeated search field");
  for (const name of names) {
    const field = declared.find(f => f.name === name);
    if (!field || field.display === false || !["text", "enum", "number", "integer", "money"].includes(field.type)) {
      invalid(path, "expected a visible text or numeric search field");
    }
  }
}

export function validateListing(view: ListingDefinition, declared: Field[]) {
  const fields = new Map(declared.map(field => [field.name, field]));
  const base = "/view/listing";
  function field(name: string, path: string, allowed?: Field["type"][]) {
    const type = fields.get(name)?.type;
    if (!type || (allowed && !allowed.includes(type))) invalid(path, "unknown or incompatible field");
  }
  // Network helpers never run in a view; the schema and compileHelper reject them.
  const step = (ref: Ref, path: string) => {
    if (ref.helper === "resolveRedirects") invalid(path + "/helper", "network helpers are not allowed in views");
    return compileHelper(ref as Ref<Exclude<HelperName, "resolveRedirects">>, path, fields);
  };
  for (const [key, name] of Object.entries(view.card)) {
    const path = base + "/card/" + key;
    for (const ref of Array.isArray(name) ? name : [name]) {
      if (fields.get(ref)?.display === false) invalid(path, "hidden field in listing card");
    }
    if (Array.isArray(name)) {
      if (new Set(name).size !== name.length) invalid(path, "repeated badge field");
      name.forEach((badge, i) => field(badge, path + "/" + i));
    } else if (key === "link" || key === "image") field(name, path, ["url"]);
    else if (key === "price") field(name, path, ["money", "integer", "number"]);
    else field(name, path, ["enum", "text"]);
  }
  validateSearchFields(view.searchFields, declared, base + "/searchFields");
  const names = new Set<string>();
  view.filters?.forEach((filter, i) => {
    const path = base + "/filters/" + i;
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(filter.name) || !safeName(filter.name) || names.has(filter.name)) {
      invalid(path + "/name", "invalid or repeated filter name");
    }
    names.add(filter.name);
    if (filter.kind === "enum" && filter.chips) {
      step(filter.chips, path + "/chips");
      if (filter.chips.params.field !== filter.step.params.field) invalid(path, "expected selector field");
    }
    if (filter.kind === "enum") field(filter.step.params.field, path + "/step/params/field", ["enum", "text"]);
    else if (filter.kind === "range") field(filter.step.params.field, path + "/step/params/field", ["integer", "number", "money"]);
    else step(filter.step, path + "/step");
  });
  view.dedup?.fallbackKey?.forEach((part, i) => {
    const path = base + "/dedup/fallbackKey/" + i;
    if (typeof part === "string") field(part, path);
    else step(part, path);
  });
  if (view.dedup) step(view.dedup.step, base + "/dedup/step");
  const options = Array.isArray(view.statistics) ? undefined : view.statistics;
  const numeric: Field["type"][] = ["integer", "number", "money"];
  for (const ratio of options?.ratios ?? []) {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(ratio.name) || fields.has(ratio.name) || !safeName(ratio.name)) invalid(base + "/statistics/ratios", "repeated field");
    for (const key of [ratio.numerator, ratio.denominator]) {
      if (!declared.some(f => f.name === key)) invalid(base + "/statistics/ratios", "expected stored field");
      field(key, base + "/statistics/ratios", numeric);
    }
    fields.set(ratio.name, { name: ratio.name, type: "number" });
  }
  for (const rule of options?.eligibility ?? []) {
    field(rule.field, base + "/statistics/eligibility", rule.equals === undefined ? numeric : ["enum", "text"]);
    if ((rule.min === undefined && rule.max === undefined) === (rule.equals === undefined) || rule.min > rule.max)
      invalid(base + "/statistics/eligibility", "expected equality or ordered numeric bounds");
  }
  // Numeric statistics use the amount of the field's declared currency.
  for (const [name, f] of fields) if (f.type === "money") fields.set(name, { ...f, type: "number" });
  listingBlocks(view).forEach((block, i) => {
    const path = base + "/statistics/" + i;
    if (block.kind === "timeSeries" && block.referenceHeadline && !listingBlocks(view).some(b =>
      b.kind === "summary" && b.headline && b.label === block.referenceHeadline)) invalid(path, "expected headline reference");
    if (block.sampleField) field(block.sampleField, path + "/sampleField", numeric);
    if ("measures" in block) block.measures.forEach((m, j) => {
      if (m.step.helper === "percentile") field(m.step.params.field, path + "/measures/" + j, numeric);
      else step(m.step, path + "/measures/" + j + "/step");
    });
    if (block.kind === "yearly") {
      field(block.dateField, path + "/dateField", ["text", "date"]);
      if (block.fallbackField) field(block.fallbackField, path + "/fallbackField", ["text", "date"]);
    }
    const selector = block.kind === "groupedTable" ? block.selectFilter : block.kind === "timeSeries" ? block.comparisonFilter : undefined;
    if (selector && !view.filters?.some(f => f.name === selector && f.kind === "enum")) invalid(path, "expected enum filter");
    if (block.kind === "groupedTable") {
      if (block.orderMeasure >= block.measures.length || block.chartMeasure >= block.measures.length) invalid(path, "unknown sort measure");
      step(block.group, path + "/group");
      if (block.minimum) step(block.minimum, path + "/minimum");
      if (block.labelMap) {
        step(block.labelMap, path + "/labelMap");
        if (block.labelMap.params.field !== block.group.params.field) invalid(path + "/labelMap/params/field", "expected grouping field");
      }
    }
    if (block.kind === "timeSeries" || block.kind === "trend") {
      step({ helper: "groupByPeriod", params: { ...block.group.params, zone: "UTC" } }, path + "/group");
      step(block.measure, path + "/measure");
      if (block.kind === "trend") step(block.direction, path + "/direction");
    }
    if (block.kind === "histogram") {
      step(block.bins, path + "/bins");
      if (block.sizing && (block.sizing.low > block.sizing.high || !block.bins.params.niceSteps || block.clip)) invalid(path, "invalid adaptive histogram");
      if (block.clip) {
        step(block.clip, path + "/clip");
        if (block.clip.params.field !== block.bins.params.field) invalid(path + "/clip/params/field", "expected histogram field");
      }
    }
  });
}
