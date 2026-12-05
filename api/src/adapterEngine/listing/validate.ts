import { compileHelper } from "../helpers/registry.js";
import type { HelperName, Ref } from "../helpers/types.js";
import { invalid, safeName } from "../limits.js";
import type { Field } from "../types.js";
import type { ListingDefinition } from "./types.js";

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
  const names = new Set<string>();
  view.filters?.forEach((filter, i) => {
    const path = base + "/filters/" + i;
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(filter.name) || !safeName(filter.name) || names.has(filter.name)) {
      invalid(path + "/name", "invalid or repeated filter name");
    }
    names.add(filter.name);
    if (filter.kind === "enum") field(filter.step.params.field, path + "/step/params/field", ["enum"]);
    else if (filter.kind === "range") field(filter.step.params.field, path + "/step/params/field", ["integer", "number"]);
    else step(filter.step, path + "/step");
  });
  if (view.dedup) step(view.dedup.step, base + "/dedup/step");
  view.statistics?.forEach((block, i) => {
    const path = base + "/statistics/" + i;
    if ("measures" in block) block.measures.forEach((m, j) => step(m.step, path + "/measures/" + j + "/step"));
    if (block.kind === "groupedTable") {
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
      if (block.clip) {
        step(block.clip, path + "/clip");
        if (block.clip.params.field !== block.bins.params.field) invalid(path + "/clip/params/field", "expected histogram field");
      }
    }
  });
}
