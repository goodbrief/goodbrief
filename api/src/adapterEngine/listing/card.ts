import { displayMoney } from "../money.js";
import { allowedUrl, containsPolicyUrl } from "../urls.js";
import type { Value } from "../types.js";
import type { Row } from "../helpers/types.js";
import type { ListingDefinition, ListingDeps } from "./types.js";

const groupedNumber = new Intl.NumberFormat("de-CH", { maximumSignificantDigits: 21 });

// ICU versions differ on the Swiss grouping apostrophe.
export function formatListingNumber(amount: number) {
  return groupedNumber.format(amount).replace(/'/g, "’");
}

function display(value?: Value, price = false) {
  if (value == null) return "";
  if (Array.isArray(value)) return value.join(", ");
  if (price && typeof value === "number") return formatListingNumber(value);
  if (typeof value !== "object") return String(value);
  if (!price || value.amount === null) return displayMoney(value);
  const amount = formatListingNumber(value.amount);
  const label = value.currency === "CHF" ? `CHF ${amount}` : `${amount} ${value.currency}`;
  return value.qualifier ? `${label} ${value.qualifier}` : label;
}

export function cardFor(card: ListingDefinition["card"], row: Row, deps: ListingDeps) {
  const get = (key?: string) => key ? row[key] : undefined;
  const text = (key?: string, price = false) => {
    const value = display(get(key), price);
    return containsPolicyUrl(value) ? "" : value;
  };
  const url = (key?: string) => {
    const value = get(key);
    return typeof value === "string" ? allowedUrl(deps.network, value)?.href ?? null : null;
  };
  return {
    title: text(card.title), subtitle: text(card.subtitle), price: text(card.price, true),
    image: url(card.image), link: url(Object.prototype.hasOwnProperty.call(row, "$canonicalUrl") ? "$canonicalUrl" : card.link),
    badges: (card.badges ?? []).map(key => text(key).replace(/^(\d+(?:[.,]\d+)?)\s*m\^?2$/u, "$1 m²")).filter(Boolean),
  };
}
