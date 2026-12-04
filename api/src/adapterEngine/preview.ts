import { createHash } from "node:crypto";
import { coerce } from "./coerce.js";
import { extractRows } from "./extract.js";
import { DefinitionError, limits, PreviewLimit } from "./limits.js";
import { parseDate } from "./helpers/dates.js";
import { expectedCards } from "./helpers/reconcile.js";
import { malformed } from "./helpers/classifieds.js";
import { matchesInput } from "./match.js";
import { allowedUrl, normalizeNetwork } from "./network.js";
import { checkJson } from "./schema.js";
import type { PreviewDeps, PreviewInput, PreviewResult, Value } from "./types.js";
import { prepareDefinition } from "./validate.js";

function validInput(input: PreviewInput, allowMissingBody: boolean) {
  try { checkJson(input, "", 1, 8, limits.bodyBytes); }
  catch (err) {
    if (err instanceof DefinitionError) return false;
    throw err;
  }
  if (!input) return false;
  const missingBody = allowMissingBody && input.kind === "newsletter" && input.body == null;
  if (!missingBody && (typeof input.body !== "string" || Buffer.byteLength(input.body) > limits.bodyBytes)) return false;
  if (input.kind === "crawler") return typeof input.url === "string" && input.url.length <= limits.value;
  return input.kind === "newsletter" && typeof input.sender === "string" && input.sender.length <= 256 &&
    typeof input.subject === "string" && input.subject.length <= 1024 &&
    (input.baseUrl === undefined || (typeof input.baseUrl === "string" && input.baseUrl.length <= limits.value));
}

function outputLength(value: Value) {
  if (typeof value === "string") return value.length;
  if (Array.isArray(value)) return value.reduce((total, entry) => total + entry.length, 0);
  if (typeof value === "object" && value.qualifier) return value.qualifier.length + 1;
  return 1;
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
  const classify = !!(def.extract.html?.layouts || def.extract.expectedCount);
  if (!validInput(input, classify)) {
    result.warnings.push("Invalid or oversized preview input");
    return result;
  }
  if (classify && input.kind === "newsletter" && def.kind === "newsletter") {
    // The envelope must match before reporting any template diagnostic.
    if (!matchesInput({ ...def, match: { ...def.match, bodyContains: undefined } }, input)) return result;
    if (!input.body?.trim()) {
      result.outcome = "missingHtml";
      return result;
    }
    if (!matchesInput(def, input)) {
      result.outcome = "unrecognizedTemplate";
      return result;
    }
  } else if (!matchesInput(def, input)) return result;
  const policy = def.network && normalizeNetwork(def.network);
  const base = input.kind === "crawler" ? input.url : input.baseUrl;
  if (base !== undefined && policy && !allowedUrl(policy, base)) {
    result.warnings.push("Base URL outside network policy");
    return result;
  }
  const rows = extractRows(input.body, def.extract);
  const expected = def.extract.expectedCount && input.kind === "newsletter" ? expectedCards(input.subject) : undefined;
  if (classify) result.outcome = rows.length ? "matched" : expected === 0 ? "matchedEmpty" : "unrecognizedTemplate";
  if (expected === "invalid") result.warnings.push("Invalid expected card count");
  else if (expected !== undefined && expected !== rows.length) {
    result.warnings.push(`Expected ${expected} cards, recognized ${rows.length}`);
  }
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
      let raw: unknown = derive ? derive(item) : row[field.name];
      if (field.fromInput && input.kind === "newsletter") {
        raw = input[field.fromInput];
        if (field.fromInput === "receivedAt" && raw !== undefined && !parseDate(raw)) raw = malformed;
      }
      const value = coerce(field, raw, policy, base);
      if (value !== undefined) {
        valueLength += outputLength(value);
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
  const latest: typeof accepted | undefined = statistics.some(s => s.population === "latestPerListing") ? [] : undefined;
  const times: number[] = [];
  for (const item of accepted) {
    const key = identity(def.identity.fields, item);
    const index = indices.get(key) ?? result.items.length;
    if (!indices.has(key)) {
      indices.set(key, index);
      result.identityKeys.push(key);
    }
    result.items[index] = item;
    if (latest) {
      const time = parseDate(item.observedAt)?.ms ?? -Infinity;
      // Dated rows win. Equal or absent dates keep input replacement order.
      if (times[index] === undefined || time >= times[index]) {
        times[index] = time;
        latest[index] = item;
      }
    }
  }
  if (statistics.length) {
    result.statistics = Object.fromEntries(statistics.map(({ name, population, run }) => {
      const rows = population === "observations" ? accepted : population === "latestPerListing" ? latest : result.items;
      return [name, run(rows, now)];
    }));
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
