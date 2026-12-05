import { displayMoney } from "../money.js";
import { allowedUrl, containsPolicyUrl } from "../urls.js";
import type { Value } from "../types.js";
import type { Row } from "../helpers/types.js";
import type { ListingDefinition, ListingDeps } from "./types.js";

function display(value?: Value) {
  if (value == null) return "";
  if (Array.isArray(value)) return value.join(", ");
  if (typeof value !== "object") return String(value);
  return displayMoney(value);
}

export function cardFor(card: ListingDefinition["card"], row: Row, deps: ListingDeps) {
  const get = (key?: string) => key ? row[key] : undefined;
  const text = (key?: string) => {
    const value = display(get(key));
    return containsPolicyUrl(value) ? "" : value;
  };
  const url = (key?: string) => {
    const value = get(key);
    return typeof value === "string" ? allowedUrl(deps.network, value)?.href ?? null : null;
  };
  return {
    title: text(card.title), subtitle: text(card.subtitle), price: text(card.price),
    image: url(card.image), link: url(Object.prototype.hasOwnProperty.call(row, "$canonicalUrl") ? "$canonicalUrl" : card.link),
    badges: (card.badges ?? []).map(text).filter(Boolean),
  };
}
