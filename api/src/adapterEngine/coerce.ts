import { allowedUrl, type NetworkPolicy } from "./network.js";
import type { Field, Locale, Money, Value } from "./types.js";
import { limits } from "./limits.js";

const numeric = {
  "en-US": /^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/,
  "de-DE": /^[+-]?(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d+)?$/,
  "de-CH": /^[+-]?(?:\d+|\d{1,3}(?:'\d{3})+)(?:\.\d+)?$/,
  "fr-CH": /^[+-]?(?:\d+|\d{1,3}(?: \d{3})+|\d{1,3}(?:'\d{3})+)(?:[.,]\d+)?$/,
};
export function parseNumber(raw: string, locale: Locale) {
  let s = raw.replaceAll("’", "'").replace(/[\u00a0\u202f]/g, " ");
  if (!numeric[locale].test(s)) return;
  if (locale === "de-DE") s = s.replaceAll(".", "").replace(",", ".");
  else if (locale === "en-US") s = s.replaceAll(",", "");
  else s = s.replace(/[ ']/g, "").replace(",", ".");
  const n = Number(s);
  if (Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER) return n;
}

function date(s: string) {
  const local = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(s);
  const iso = local ? `${local[3]}-${local[2]}-${local[1]}` : s;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return;
  const instant = new Date(iso + "T00:00:00Z");
  if (Number.isFinite(+instant) && instant.toISOString().slice(0, 10) === iso) return iso;
}

export function coerce(field: Field, raw: unknown, policy?: NetworkPolicy, base?: string): Value | undefined {
  if (field.type === "boolean") return typeof raw === "boolean" ? raw : undefined;
  if (field.type === "urlList" || field.type === "textList") {
    if (!Array.isArray(raw) || raw.length > 8) return;
    const scalar: Field = { ...field, type: field.type === "urlList" ? "url" : "text" };
    const values = raw.map(value => coerce(scalar, value, policy, base));
    return values.every((v): v is string => typeof v === "string") ? values : undefined;
  }
  if (field.derive?.helper === "parseMoney") {
    // Only the compiled parser supplies this structured value. Legacy money columns stay scalar.
    if (raw && typeof raw === "object" && "currency" in raw && raw.currency === field.currency && "amount" in raw &&
        (raw.amount === null || typeof raw.amount === "number")) return raw as Money;
    return;
  }
  if (typeof raw !== "string" && typeof raw !== "number") return;
  const source = String(raw);
  if (source.length > limits.value || (field.maxLength && Array.from(source).length > field.maxLength)) return;
  const s = source.trim();
  if (!s || /[^\t\n\r\u0020-\u007e\u0080-\u{10ffff}]/u.test(s)) return;
  switch (field.type) {
    case "text":
      if (field.format === "literal") return source;
      return !field.format || /^[a-z0-9-]+$/.test(source) ? s : undefined;
    case "enum": return field.values.includes(s) ? s : undefined;
    case "month": return /^\d{4}-(?:0[1-9]|1[0-2])$/.test(s) ? s : undefined;
    case "date": return date(s);
    case "url": return allowedUrl(policy, s, base)?.href;
    case "integer":
    case "number":
    case "money": {
      // A JSON number is already locale-independent. Strings must follow the declared locale.
      let amount = typeof raw === "number" && Math.abs(raw) <= Number.MAX_SAFE_INTEGER ? raw : undefined;
      if (typeof raw === "string") {
        let digits = s;
        if (field.type === "money") {
          if (s.startsWith(field.currency + " ")) digits = s.slice(4).trim();
          else if (s.endsWith(" " + field.currency)) digits = s.slice(0, -4).trim();
        }
        amount = parseNumber(digits, field.locale ?? "en-US");
      }
      if (amount === undefined || (field.type === "integer" && !Number.isSafeInteger(amount))) return;
      return field.type === "money" ? { amount, currency: field.currency } : amount;
    }
  }
}
