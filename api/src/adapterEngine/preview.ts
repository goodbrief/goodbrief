import { createHash } from "node:crypto";
import { coerce } from "./coerce.js";
import { extractRows } from "./extract.js";
import { DefinitionError, limits, PreviewLimit } from "./limits.js";
import { matchesInput } from "./match.js";
import { allowedUrl, normalizeNetwork } from "./network.js";
import { checkJson } from "./schema.js";
import type { PreviewDeps, PreviewInput, PreviewResult, Value } from "./types.js";
import { prepareDefinition } from "./validate.js";

function validInput(input: PreviewInput) {
  try { checkJson(input, "", 1, 8, limits.bodyBytes); }
  catch (err) {
    if (err instanceof DefinitionError) return false;
    throw err;
  }
  if (!input || typeof input.body !== "string" || Buffer.byteLength(input.body) > limits.bodyBytes) return false;
  if (input.kind === "crawler") return typeof input.url === "string" && input.url.length <= limits.value;
  return input.kind === "newsletter" && typeof input.sender === "string" && input.sender.length <= 256 &&
    typeof input.subject === "string" && input.subject.length <= 1024 &&
    (input.baseUrl === undefined || (typeof input.baseUrl === "string" && input.baseUrl.length <= limits.value));
}

function identity(fields: string[], item: Record<string, Value>) {
  // Typed tuples preserve field boundaries, embedded delimiters and money values.
  const parts = fields.map(name => {
    const value = item[name];
    return [name, typeof value === "string" ? value.normalize("NFC").replace(/\s+/gu, " ").trim() : value];
  });
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function preview(definition: unknown, input: PreviewInput, deps: PreviewDeps = {}): PreviewResult {
  const { def, derivations, validation, selection, statistics } = prepareDefinition(definition);
  const result: PreviewResult = { items: [], rejected: [], identityKeys: [], warnings: [] };
  if (def.kind === "editorialDefaults") return result;
  if (!validInput(input)) {
    result.warnings.push("Invalid or oversized preview input");
    return result;
  }
  if (!matchesInput(def, input)) return result;
  const policy = def.network && normalizeNetwork(def.network);
  const base = input.kind === "crawler" ? input.url : input.baseUrl;
  if (base !== undefined && policy && !allowedUrl(policy, base)) {
    result.warnings.push("Base URL outside network policy");
    return result;
  }
  const rows = extractRows(input.body, def.extract);
  let snapshot: number | undefined;
  function now() {
    if (snapshot === undefined) snapshot = deps.clock?.now();
    if (!Number.isFinite(snapshot) || !Number.isFinite(new Date(snapshot).getTime())) {
      throw new PreviewLimit("A valid preview clock is required");
    }
    return snapshot;
  }

  let accepted: Record<string, Value>[] = [];
  let valueLength = 0;
  for (const [index, row] of rows.entries()) {
    const item: Record<string, Value> = Object.create(null);
    const failed: string[] = [];
    for (const field of def.fields) {
      const derive = derivations.get(field.name);
      const raw = derive ? derive(item) : row[field.name];
      const value = coerce(field, raw, policy, base);
      if (value !== undefined) {
        valueLength += typeof value === "string" ? value.length : 1;
        if (valueLength > limits.outputChars) throw new PreviewLimit("Preview value limit exceeded");
        item[field.name] = value;
      } else if (field.required || def.identity.fields.includes(field.name)) failed.push(field.name);
      else if (raw !== null && raw !== undefined) {
        if (result.warnings.length < 32) result.warnings.push(`Item ${index}: invalid field ${field.name}`);
        else if (result.warnings.length === 32) result.warnings.push("Additional field warnings omitted");
      }
    }
    if (failed.length) {
      result.rejected.push({ index, reason: "Missing or invalid fields: " + failed.join(", ") });
      continue;
    }
    const failure = validation.findIndex(test => !test(item, now));
    if (failure >= 0) {
      result.rejected.push({ index, reason: "Failed /extract/validate/" + failure });
      continue;
    }
    accepted.push(item);
  }
  for (const op of selection) {
    accepted = op.kind === "select" ? op.run(accepted) : accepted.filter(row => op.run(row, now));
  }
  const indices = new Map<string, number>();
  for (const item of accepted) {
    const key = identity(def.identity.fields, item);
    const old = indices.get(key);
    if (old === undefined) {
      indices.set(key, result.items.length);
      result.identityKeys.push(key);
      result.items.push(item);
    } else result.items[old] = item;
  }
  if (statistics.length) {
    result.statistics = Object.fromEntries(statistics.map(({ name, run }) => [name, run(result.items, now)]));
  }
  return result;
}

export function runDefinitionPreview(definition: unknown, input: PreviewInput, deps: PreviewDeps = {}): PreviewResult {
  try { return preview(definition, input, deps); }
  catch (err) {
    if (!(err instanceof PreviewLimit)) throw err;
    return { items: [], rejected: [], identityKeys: [], warnings: [err.message] };
  }
}
