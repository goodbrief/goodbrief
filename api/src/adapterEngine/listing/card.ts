import { monthYear } from "../helpers/classifieds.js";
import { displayMoney } from "../money.js";
import { allowedUrl, containsPolicyUrl } from "../urls.js";
import type { Field, Locale, Value } from "../types.js";
import type { Row } from "../helpers/types.js";
import type { ListingDefinition, ListingDeps, StatisticNumberDisplay } from "./types.js";

const groupedNumber = new Intl.NumberFormat("de-CH", { maximumSignificantDigits: 21 });
const yearNumber = new Intl.NumberFormat("de-CH", { maximumSignificantDigits: 21, useGrouping: false });

export function formatStatisticNumber(value: number | null, display?: StatisticNumberDisplay) {
  if (value == null) return "—";
  const year = display?.format === "year";
  const compact = display?.compact && !year;
  // ICU versions differ on the Swiss grouping apostrophe.
  const n = compact && Math.abs(value) >= 1e6 ? (value / 1e6).toFixed(1) + "M" :
    compact && Math.abs(value) >= 1000 ? Math.round(value / 1000) + "k" :
      (year ? yearNumber : groupedNumber).format(value).replace(/'/g, "’");
  return [display?.prefix, n, display?.suffix].filter(Boolean).join(" ");
}

export function listingCountLabel(count: number) {
  return count.toLocaleString() + (count === 1 ? " listing" : " listings");
}

const unitSymbols = { squareMetres: "m²", km: "km", PS: "PS", kW: "kW" } as const;

function priceLabel(value: number | { amount: number; currency: string }, locale: Locale = "en-US") {
  const options: Intl.NumberFormatOptions = { maximumSignificantDigits: 21 };
  if (typeof value !== "number") Object.assign(options, { style: "currency", currency: value.currency, currencyDisplay: "code" });
  return new Intl.NumberFormat(locale, options).format(typeof value === "number" ? value : value.amount)
    .replace(/\u00a0/g, " ").replace(/'/g, "’");
}

function display(value?: Value, price = false, field?: Field) {
  if (value == null) return "";
  if (Array.isArray(value)) return value.join(", ");
  const locale = field?.derive?.helper === "parseMoney" ? field.derive.params.locale : field?.locale;
  if (price && typeof value === "number") return priceLabel(value, locale);
  if (typeof value !== "object") return String(value);
  if (!price || value.amount === null || !locale) return displayMoney(value);
  const label = priceLabel({ amount: value.amount, currency: value.currency }, locale);
  return value.qualifier ? `${label} ${value.qualifier}` : label;
}

export function cardFor(card: ListingDefinition["card"], row: Row, deps: ListingDeps) {
  const get = (key?: string) => key ? row[key] : undefined;
  const text = (key?: string, price = false) => {
    const value = display(get(key), price, deps.fields?.find(f => f.name === key));
    return containsPolicyUrl(value) ? "" : value;
  };
  const url = (key?: string) => {
    const value = get(key);
    return typeof value === "string" ? allowedUrl(deps.network, value)?.href ?? null : null;
  };
  const badge = (key: string) => {
    const label = text(key);
    const quantity = deps.fields?.find(f => f.derive?.helper === "parseQuantity" && f.derive.params.field === key);
    const step = quantity?.derive;
    if (step?.helper !== "parseQuantity" || !(step.params.unit in unitSymbols)) return label;
    const symbol = unitSymbols[step.params.unit as keyof typeof unitSymbols];
    const parts = /^(\d+(?:[.,]\d+)?)\s*([^\d\s]+(?:\^?[23])?)$/u.exec(label);
    const unit = parts?.[2].replace(/\^?2$/, "²").replace(/\^?3$/, "³");
    return unit === symbol ? parts[1] + " " + symbol : label;
  };
  const month = deps.fields?.find(f => f.derive?.helper === "monthYear" && f.derive.params.field === card.subtitle)?.derive;
  const parsed = month?.helper === "monthYear" ? monthYear(month.params, row) : null;
  const subtitle = typeof parsed === "string" ? parsed.slice(5) + "/" + parsed.slice(0, 4) : text(card.subtitle);
  return {
    title: text(card.title), subtitle, price: text(card.price, true),
    image: url(card.image), link: url(Object.prototype.hasOwnProperty.call(row, "$canonicalUrl") ? "$canonicalUrl" : card.link),
    badges: (card.badges ?? []).map(badge).filter(Boolean),
  };
}
