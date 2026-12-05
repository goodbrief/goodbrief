import type { NetworkPolicy } from "./network.js";
import type { Field, Locale, Money, Value } from "./types.js";
import { extractedUrl, type trackerField } from "./embeddedDestination.js";
import { readMoney } from "./money.js";
import { limits } from "./limits.js";

const numeric = {
  "en-US": /^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/,
  "de-DE": /^[+-]?(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d+)?$/,
  "de-CH": /^[+-]?(?:\d+|\d{1,3}(?:'\d{3})+)(?:\.\d+)?$/,
  "fr-CH": /^[+-]?(?:\d+|\d{1,3}(?: \d{3})+|\d{1,3}(?:'\d{3})+)(?:[.,]\d+)?$/,
};
export function parseNumber(raw: string, locale: Locale) {
  let s = raw.replace(/’/g, "'").replace(/[\u00a0\u202f]/g, " ");
  if (!numeric[locale].test(s)) return;
  if (locale === "de-DE") s = s.replace(/\./g, "").replace(",", ".");
  else if (locale === "en-US") s = s.replace(/,/g, "");
  else s = s.replace(/[ ']/g, "").replace(",", ".");
  const n = Number(s);
  if (Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER) return n;
}

export function parseMoneyAmount(digits: string, locale: Locale) {
  if (locale === "de-CH" || locale === "fr-CH") {
    if (/\.[–—-]$/u.test(digits)) {
      digits = digits.slice(0, -2);
      if (/[.,]/.test(digits)) return;
    }
    if (locale === "de-CH") digits = digits.replace(/\u202f/g, "'");
  }
  return parseNumber(digits, locale);
}

function date(s: string) {
  const local = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(s);
  const iso = local ? `${local[3]}-${local[2]}-${local[1]}` : s;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return;
  const instant = new Date(iso + "T00:00:00Z");
  if (Number.isFinite(+instant) && instant.toISOString().slice(0, 10) === iso) return iso;
}

function structuredMoney(field: Field, raw: object): Money | undefined {
  const money = readMoney(raw);
  if (!money || money.currency !== field.currency) return;
  const parser = field.derive?.helper === "parseMoney" ? field.derive.params : undefined;
  if (parser && ((money.amount !== null && money.amount < 0) || (money.qualifier && !parser.qualifiers?.includes(money.qualifier)))) return;
  return money;
}

export function coerce(field: Field, raw: unknown, policy?: NetworkPolicy, base?: string, recordInput = field.filterable === true,
  tracker?: ReturnType<typeof trackerField>): Value | undefined {
  if (field.type === "boolean") {
    if (recordInput && (raw === "true" || raw === "false")) return raw === "true";
    return typeof raw === "boolean" ? raw : undefined;
  }
  if (field.type === "urlList" || field.type === "textList") {
    if (!Array.isArray(raw) || raw.length > 8) return;
    const scalar: Field = { ...field, type: field.type === "urlList" ? "url" : "text" };
    const values = raw.map(value => coerce(scalar, value, policy, base));
    return values.every((v): v is string => typeof v === "string") ? values : undefined;
  }
  if (field.type === "money" && raw && typeof raw === "object" && (recordInput || field.derive?.helper === "parseMoney")) {
    return structuredMoney(field, raw);
  }
  if (field.derive?.helper === "parseMoney") return;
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
    case "url": return extractedUrl(policy, s, base, field.name === tracker?.name ? tracker.prefix : undefined);
    case "integer":
    case "number":
    case "money": {
      // A JSON number is already locale-independent. Strings must follow the declared locale.
      let amount = typeof raw === "number" && Math.abs(raw) <= Number.MAX_SAFE_INTEGER ? raw : undefined;
      if (typeof raw === "string") {
        let digits = s;
        if (field.type === "money") {
          const gap = field.locale === "de-CH" || field.locale === "fr-CH" ? /\s/u : / /;
          if (s.startsWith(field.currency) && gap.test(s.charAt(3))) digits = s.slice(4).trim();
          else if (s.endsWith(field.currency) && gap.test(s.charAt(s.length - 4))) digits = s.slice(0, -4).trim();
        }
        amount = (field.type === "money" ? parseMoneyAmount : parseNumber)(digits, field.locale ?? "en-US");
      }
      if (amount === undefined || (field.type === "integer" && !Number.isSafeInteger(amount))) return;
      return field.type === "money" ? { amount, currency: field.currency } : amount;
    }
  }
}
