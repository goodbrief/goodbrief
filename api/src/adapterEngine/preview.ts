import { identity, sourceField } from "./identity.js";
import { trackerField, extractedUrl } from "./embeddedDestination.js";
import { coerce } from "./coerce.js";
import { bodyHasMarker, extractRows } from "./extract.js";
import { DefinitionError, limits, PreviewLimit } from "./limits.js";
import { parseDate } from "./helpers/dates.js";
import { expectedCards } from "./helpers/reconcile.js";
import { malformed } from "./helpers/classifieds.js";
import { matchesEnvelope, matchesSender } from "./match.js";
import { allowedUrl, normalizeNetwork } from "./network.js";
import { checkJson } from "./schema.js";
import type { Definition, PreviewDeps, PreviewInput, PreviewResult, Value } from "./types.js";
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

// The webhook and replay classify the same bounded, pinned input. No transport is used.
export function isNotApplicable(def: Definition, input: PreviewInput) {
  const rule = def.notApplicable;
  if (!rule || !validInput(input, true) || input.kind !== "newsletter" || !matchesSender(def.match, input.sender)) return false;
  if (rule.subject?.some(s => input.subject.includes(s))) return true;
  return !!(input.body && rule.body && bodyHasMarker(input.body, !!def.extract.html, rule.body));
}

function outputLength(value: Value) {
  if (typeof value === "string") return value.length;
  if (Array.isArray(value)) return value.reduce((total, entry) => total + entry.length, 0);
  if (typeof value === "object" && value.qualifier) return value.qualifier.length + 1;
  return 1;
}

interface Extraction { result: PreviewResult; extracted: number }
type Purpose = "preview" | "ingestion";

function preview(definition: unknown, input: PreviewInput, deps: PreviewDeps, purpose: Purpose): Extraction {
  const { def, derivations, validation, selection, statistics } = prepareDefinition(definition);
  const result: PreviewResult = { items: [], rejected: [], identityKeys: [], warnings: [] };
  const extraction = { result, extracted: 0 };
  if (def.kind === "editorialDefaults") return extraction;
  // Legacy public previews omit classification. Every bound run needs a publication decision.
  const publicationRules = !!(def.emptyResult || def.publish?.mode || def.notApplicable);
  const classify = purpose === "ingestion" || publicationRules || !!(def.extract.html?.layouts || def.extract.expectedCount);
  const classifyHtml = classify && !!def.extract.html;
  if (isNotApplicable(def, input)) {
    result.outcome = "notApplicable";
    return extraction;
  }
  if (!validInput(input, classifyHtml)) {
    result.warnings.push("Invalid or oversized preview input");
    return extraction;
  }
  if (!matchesEnvelope(def, input)) return extraction;
  // A1.1 projects a fetched crawler layout even when the response is blank.
  const layoutCrawl = input.kind === "crawler" && def.extract.html?.layouts && !publicationRules;
  const expected = def.extract.expectedCount && input.kind === "newsletter" ? expectedCards(input.subject) : undefined;
  const zeroRule = def.extract.expectedCount?.zeroIsFailure;
  const promised = !!zeroRule && typeof expected === "number" && expected > 0;
  if (classifyHtml && !layoutCrawl && !input.body?.trim()) {
    result.outcome = promised ? "unexpectedZero" : "missingHtml";
    if (promised) result.warnings.push(`Expected ${expected} cards, recognized 0`);
    return extraction;
  }
  const bodyMismatch = def.match.bodyContains && !input.body.includes(def.match.bodyContains);
  if (bodyMismatch && zeroRule !== "whenLinksPresent") {
    if (classify) result.outcome = promised ? "unexpectedZero" : "unrecognizedTemplate";
    if (promised) result.warnings.push(`Expected ${expected} cards, recognized 0`);
    return extraction;
  }
  const policy = def.network && normalizeNetwork(def.network);
  const base = input.kind === "crawler" ? input.url : input.baseUrl;
  if (base !== undefined && policy && !allowedUrl(policy, base)) {
    result.warnings.push("Base URL outside network policy");
    return extraction;
  }
  const tracker = trackerField(def);
  const rule = def.emptyResult;
  const { rows, matched, markerFound, linksPresent } = extractRows(input.body, def.extract,
    rule?.when === "marker" ? rule.marker : undefined,
    zeroRule === "whenLinksPresent" ? href => !!extractedUrl(policy, href, base, tracker?.prefix) : undefined);
  if (bodyMismatch) {
    result.outcome = promised || linksPresent ? "unexpectedZero" : "unrecognizedTemplate";
    if (result.outcome === "unexpectedZero") result.warnings.push("No items extracted from expected bulletin");
    return extraction;
  }
  if (classify) {
    if (matched) result.outcome = "matched";
    else if (expected === 0 || markerFound || rule?.when === "noItems") result.outcome = "matchedEmpty";
    else result.outcome = "unrecognizedTemplate";
  }
  if (expected === "invalid") result.warnings.push("Invalid expected card count");
  else if (expected !== undefined && expected !== matched) {
    result.warnings.push(`Expected ${expected} cards, recognized ${matched}`);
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
  const source = def.identity.source && sourceField(def);
  const originalIndices = source || deps.includeCardIndices ? new Map<Record<string, Value>, number>() : null;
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
      const value = coerce(field, raw, policy, base, !!source || field.filterable, tracker);
      if (value !== undefined) {
        valueLength += outputLength(value);
        if (valueLength > limits.outputChars) throw new PreviewLimit("Preview value limit exceeded");
        item[field.name] = value;
      } else if ((field.required && field.name !== source) || def.identity.fields?.includes(field.name)) failed.push(field.name);
      else if (raw !== null && raw !== undefined) {
        if (result.warnings.length < 32) result.warnings.push(`Item ${index}: invalid field ${field.name}`);
        else if (result.warnings.length === 32) result.warnings.push("Additional field warnings omitted");
      }
    }
    if (failed.length) {
      result.rejected.push({ index, reason: "Missing or invalid fields: " + failed.join(", ") });
      continue;
    }
    // Envelope fields can satisfy the identity even on a malformed line.
    if (classify && def.extract.lines && !Object.keys(row).length) {
      result.rejected.push({ index, reason: "Unrecognized line" });
      continue;
    }
    const failure = validation.findIndex(test => !test(item, now));
    if (failure >= 0) {
      result.rejected.push({ index, reason: "Failed /extract/validate/" + failure });
      continue;
    }
    originalIndices?.set(item, index);
    accepted.push(item);
  }
  for (const op of selection) {
    accepted = op.kind === "select" ? op.run(accepted) : accepted.filter(row => op.run(row, now));
  }
  projectRows(def, statistics, result, accepted, originalIndices, now);
  if (zeroRule && typeof expected === "number" && expected !== result.items.length && matched !== result.items.length)
    result.warnings.push(`Expected ${expected} cards, accepted ${result.items.length}`);
  if (zeroRule && !result.items.length && (promised || linksPresent)) {
    result.outcome = "unexpectedZero";
    result.warnings.push("No items extracted from expected bulletin");
  }
  return { result, extracted: matched };
}

// Reproject the same accepted source observations after ingestion verifies their listing IDs.
export function projectRows(def: Definition, statistics: ReturnType<typeof prepareDefinition>["statistics"],
  result: PreviewResult, accepted: PreviewResult["items"], originalIndices: Map<PreviewResult["items"][number], number> | null, now: () => number) {
  const source = def.identity.source && sourceField(def);
  const indices = new Map<string, number>();
  const latest: typeof accepted | undefined = statistics.some(s => s.population === "latestPerListing") ? [] : undefined;
  const times: number[] = [];
  for (const item of accepted) {
    const key = source && !Object.prototype.hasOwnProperty.call(item, source)
      ? null : identity(source ? [source] : def.identity.fields, item);
    const index = indices.get(key) ?? indices.size;
    if (key !== null) indices.set(key, index);
    const output = source ? result.items.length : index;
    result.items[output] = item;
    result.identityKeys[output] = key;
    if (originalIndices) (result.cardIndices ??= [])[output] = originalIndices.get(item);
    if (latest && key !== null) {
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
}

export function extractDefinitionInput(definition: unknown, input: PreviewInput, deps: PreviewDeps = {},
  purpose: Purpose = "ingestion"): Extraction {
  try { return preview(definition, input, deps, purpose); }
  catch (err) {
    if (!(err instanceof PreviewLimit)) throw err;
    return { result: { items: [], rejected: [], identityKeys: [], warnings: [err.message] }, extracted: 0 };
  }
}

export function runDefinitionPreview(definition: unknown, input: PreviewInput, deps: PreviewDeps = {}): PreviewResult {
  return extractDefinitionInput(definition, input, deps, "preview").result;
}
