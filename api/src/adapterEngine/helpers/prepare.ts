import { invalid, safeName } from "../limits.js";
import type { Definition, Field } from "../types.js";
import { compilePipeline } from "./pipeline.js";
import { compileHelper } from "./registry.js";
import type { Row } from "./types.js";

export function prepareHelpers(def: Definition) {
  const fields = new Map<string, Field>();
  const derivations = new Map<string, (row: Row) => number | string | null>();
  def.fields?.forEach((field, i) => {
    // Only earlier, already coerced fields are visible. This rules out cycles.
    if (field.derive) derivations.set(field.name, compileHelper(field.derive, "/fields/" + i + "/derive", fields).run);
    fields.set(field.name, field);
  });
  const validation = (def.extract?.validate ?? []).map((ref, i) =>
    compileHelper(ref, "/extract/validate/" + i, fields).run);
  const selection = (def.extract?.select ?? []).map((ref, i) =>
    compileHelper(ref, "/extract/select/" + i, fields));
  const names = new Set<string>();
  const statistics = (def.view?.statistics ?? []).map(({ name, pipeline }, i) => {
    const path = "/view/statistics/" + i;
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name) || !safeName(name) || names.has(name)) {
      invalid(path + "/name", "invalid or repeated statistic name");
    }
    names.add(name);
    return { name, run: compilePipeline(pipeline, path + "/pipeline", fields) };
  });
  return { derivations, validation, selection, statistics };
}
