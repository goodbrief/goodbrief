import { createHash } from "node:crypto";
import { invalid } from "./limits.js";
import type { Definition, Value } from "./types.js";

export function digestParts(...parts: string[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export function observationKey(feed: string, input: string, index: number, copied = false) {
  return digestParts(copied ? "copy" : "input", feed, input, String(index));
}

export function sourceField(def: Definition) {
  const path = def.identity.source;
  if (def.fields.some(field => field.name === path)) return path;
  const columns = def.extract.json?.columns.filter(column => column.path === (path.startsWith("$.") ? path : "$." + path));
  if (columns?.length === 1) return columns[0].field;
  // A resolver may supply this declared scalar after HTML or text extraction.
  const resolved = path.startsWith("resolved.") && path.slice("resolved.".length);
  if (!columns?.length && resolved && def.fields.some(f => f.name === resolved)) return resolved;
  invalid("/identity/source", "expected a declared field or a unique mapped JSON path");
}

export function usesListingResolver(def: Definition) {
  return !!def.resolveLinks && def.identity?.source === "resolved.listingId" && sourceField(def) === "listingId";
}

export function identity(fields: string[], item: Record<string, Value>) {
  // Typed tuples preserve field boundaries, embedded delimiters and money values.
  const parts = fields.map(name => {
    const value = item[name];
    return [name, typeof value === "string" ? value.normalize("NFC").replace(/\s+/gu, " ").trim() : value];
  });
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}
