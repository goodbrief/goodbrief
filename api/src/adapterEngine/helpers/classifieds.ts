import { parseNumber } from "../coerce.js";
import type { Field, Money } from "../types.js";
import { invalid } from "../limits.js";
import type { Derive, Params, Ref, Row } from "./types.js";

// Distinguish a present but malformed value (bounded field diagnostic) from an absent part.
export const malformed = Symbol("malformed derived field");

export function parseMoney(p: Params["parseMoney"], row: Row): Money | typeof malformed | null {
  const raw = row[p.field];
  if (typeof raw !== "string") return null;
  const qualifiers = p.qualifiers ?? [];
  if (qualifiers.includes(raw)) return { amount: null, currency: p.currency, qualifier: raw };
  const suffixQualifier = qualifiers.find(q => raw.endsWith(q) && /\s/u.test(raw.charAt(raw.length - q.length - 1)));
  const prefixQualifier = qualifiers.find(q => raw.startsWith(q) && /\s/u.test(raw.charAt(q.length)));
  if (prefixQualifier && suffixQualifier) return malformed;
  const qualifier = suffixQualifier ?? prefixQualifier;
  let digits = raw;
  if (suffixQualifier) digits = raw.slice(0, -suffixQualifier.length).trimEnd();
  if (prefixQualifier) digits = raw.slice(prefixQualifier.length).trimStart();
  const symbols = [p.currency, ...(p.symbols ?? [])];
  const prefix = symbols.find(s => digits.startsWith(s));
  const suffix = symbols.find(s => digits.endsWith(s));
  if (prefix) digits = digits.slice(prefix.length).trimStart();
  else if (suffix) digits = digits.slice(0, -suffix.length).trimEnd();
  const amount = parseNumber(digits, p.locale);
  if (amount === undefined || amount < 0) return malformed;
  return qualifier ? { amount, currency: p.currency, qualifier } : { amount, currency: p.currency };
}

export function parseQuantity(p: Params["parseQuantity"], row: Row) {
  const raw = row[p.field];
  if (typeof raw !== "string") return null;
  if (!raw.endsWith(p.unit)) return malformed;
  const value = parseNumber(raw.slice(0, -p.unit.length).trimEnd(), p.locale);
  return value !== undefined && value >= 0 ? value : malformed;
}

export function monthYear(p: Params["monthYear"], row: Row) {
  const raw = row[p.field];
  if (typeof raw !== "string") return null;
  const prefixed = p.prefix && raw.startsWith(p.prefix) && /\s/u.test(raw.charAt(p.prefix.length));
  const text = prefixed ? raw.slice(p.prefix.length).trimStart() : raw;
  const match = /^(\d{1,2})\/(\d{4})$/.exec(text);
  if (!match || +match[1] < 1 || +match[1] > 12) return malformed;
  const month = match[1];
  if (p.formats && !p.formats.some(format => format === "MM/YYYY" ? month.length === 2 : !month.startsWith("0"))) {
    return malformed;
  }
  return match[2] + "-" + month.padStart(2, "0");
}

export function titleTruncated(p: Params["titleTruncated"], row: Row) {
  const title = row[p.field];
  return typeof title === "string" ? /(?:\.{3}|…)\s*$/u.test(title) : null;
}

export function moneyAmount(p: Params["moneyAmount"], row: Row) {
  const money = row[p.field];
  if (!money || typeof money !== "object" || Array.isArray(money)) return null;
  return money.currency === p.currency && !money.qualifier ? money.amount : null;
}

export function datePart(p: Params["datePart"], row: Row) {
  const date = row[p.field];
  // Source types are validated month or calendar date fields.
  return typeof date === "string" ? Number(date.slice(0, 4)) : null;
}

export function bucketFloor(p: Params["bucketFloor"], row: Row) {
  const value = row[p.field];
  if (typeof value !== "number") return null;
  const bucket = Math.floor(value / p.size) * p.size;
  return Math.abs(bucket) <= Number.MAX_SAFE_INTEGER ? bucket : malformed;
}

export function checkClassifiedHelper(field: Field, fields: Map<string, Field>, path: string) {
  const ref: Ref<Derive> = field.derive;
  if (!("field" in ref.params)) return;
  const source = fields.get(ref.params.field);
  if (!source) return; // The registry reports unavailable references for every helper.
  let inputs: Field["type"][] = ["text", "enum"];
  let outputs: Field["type"][] = ["number", "integer"];
  switch (ref.helper) {
    case "parseMoney":
      outputs = ["money"];
      if (ref.params.currency !== field.currency) invalid(path + "/params/currency", "currency must match the money field");
      for (const literals of [ref.params.symbols, ref.params.qualifiers]) {
        if (literals?.some(s => s !== s.trim() || /\p{Cc}/u.test(s)) || new Set(literals).size !== (literals?.length ?? 0)) {
          invalid(path + "/params", "expected unique trimmed literals");
        }
      }
      break;
    case "parseQuantity": break;
    case "specLine":
      if (["fuel", "registration", "emissionClass"].includes(ref.params.part)) outputs = ["text", "enum"];
      break;
    case "euroClass": outputs = ["text", "enum"]; break;
    case "monthYear": outputs = ["month"]; break;
    case "titleTruncated": outputs = ["boolean"]; break;
    case "moneyAmount":
      inputs = ["money"];
      if (!/^[A-Z]{3}$/.test(ref.params.currency)) invalid(path + "/params/currency", "invalid currency");
      break;
    case "datePart": inputs = ["month", "date"]; break;
    case "bucketFloor": inputs = ["number", "integer"]; break;
    default: return;
  }
  if (!inputs.includes(source.type)) invalid(path + "/params/field", "incompatible input field type");
  if (!outputs.includes(field.type)) invalid(path, "incompatible derived field type");
}
