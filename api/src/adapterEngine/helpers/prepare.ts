import { invalid, safeName } from "../limits.js";
import type { Definition, Field } from "../types.js";
import { compilePipeline } from "./pipeline.js";
import { compileHelper } from "./registry.js";
import { checkClassifiedHelper } from "./classifieds.js";
import type { Derive } from "./types.js";

export function prepareHelpers(def: Definition) {
  const fields = new Map<string, Field>();
  const derivations = new Map<string, ReturnType<typeof compileHelper<Derive>>["run"]>();
  def.fields?.forEach((field, i) => {
    // Only earlier, already coerced fields are visible. This rules out cycles.
    if (field.derive) {
      const path = "/fields/" + i + "/derive";
      checkClassifiedHelper(field, fields, path);
      derivations.set(field.name, compileHelper(field.derive, path, fields).run);
    }
    fields.set(field.name, field);
  });
  const validation = (def.extract?.validate ?? []).map((ref, i) =>
    compileHelper(ref, "/extract/validate/" + i, fields).run);
  const selection = (def.extract?.select ?? []).map((ref, i) =>
    compileHelper(ref, "/extract/select/" + i, fields));
  const names = new Set<string>();
  const statistics = (def.view?.statistics ?? []).map(({ name, pipeline, population }, i) => {
    const path = "/view/statistics/" + i;
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name) || !safeName(name) || names.has(name)) {
      invalid(path + "/name", "invalid or repeated statistic name");
    }
    names.add(name);
    return { name, population, run: compilePipeline(pipeline, path + "/pipeline", fields) };
  });
  return { derivations, validation, selection, statistics };
}
