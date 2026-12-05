import { localRegistry } from "../helpers/localRegistry.js";
import type { Row } from "../helpers/types.js";
import { limits } from "../limits.js";
import type { Value } from "../types.js";
import { allowedUrl, containsPolicyUrl } from "../urls.js";
import { listingFilter } from "./filters.js";
import { statistic } from "./statistics.js";
import type { FilterValue, ListingDefinition, ListingDeps, ListingState } from "./types.js";
const has = (row: object, key: string) => Object.prototype.hasOwnProperty.call(row, key);

function listingRows(records: readonly Row[]) {
  if (records.length > 5000) throw new RangeError("Listing views support at most 5000 records");
  let chars = 0;
  return records.map(row => {
    const keys = Object.keys(row);
    if (keys.length > (has(row, "$canonicalUrl") ? 65 : 64)) throw new RangeError("Too many listing fields");
    // A missing field such as "toString" must stay missing for every helper.
    const own: Row = Object.create(null);
    for (const key of keys) {
      const value = row[key];
      if (key.length > 48) throw new RangeError("Listing field name too long");
      if (typeof value === "string") {
        chars += value.length;
        if (value.length > limits.value || chars > 8 * 1024 * 1024) throw new RangeError("Listing text limit exceeded");
      } else if (typeof value === "number") {
        if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) throw new RangeError("Invalid listing number");
      } else if (typeof value !== "object" || !value || Array.isArray(value) || Object.keys(value).length !== 2 ||
          typeof value.amount !== "number" || !Number.isFinite(value.amount) || Math.abs(value.amount) > Number.MAX_SAFE_INTEGER ||
          typeof value.currency !== "string" || !/^[A-Z]{3}$/.test(value.currency)) {
        // Listings accept text, finite numbers and plain money; other engine values stay out of the view.
        throw new RangeError("Invalid listing value");
      }
      own[key] = value;
    }
    return own;
  });
}

function display(value?: Value) {
  if (value == null) return "";
  if (Array.isArray(value)) return value.join(", ");
  return typeof value === "object" ? value.amount + " " + value.currency : String(value);
}

function cardFor(card: ListingDefinition["card"], row: Row, deps: ListingDeps) {
  const get = (key?: string) => key ? row[key] : undefined;
  const text = (key?: string) => {
    const value = get(key);
    return containsPolicyUrl(value, deps.network) ? "" : display(value);
  };
  const url = (key?: string) => {
    const value = get(key);
    return typeof value === "string" ? allowedUrl(deps.network, value)?.href ?? null : null;
  };
  return {
    title: text(card.title), subtitle: text(card.subtitle), price: text(card.price),
    image: url(card.image), link: url(has(row, "$canonicalUrl") ? "$canonicalUrl" : card.link),
    badges: (card.badges ?? []).map(text).filter(Boolean),
  };
}

// The API validates the definition once at the trust boundary. Only records
// belonging to that definition and owner are supplied by the caller.
export function computeListingView(view: ListingDefinition, records: readonly Row[], state: ListingState, deps: ListingDeps) {
  if (!Number.isFinite(deps.now) || !Number.isFinite(new Date(deps.now).getTime())) throw new RangeError("Invalid listing clock");
  if (!deps.timeZone || deps.timeZone.length > 64) throw new RangeError("Invalid listing time zone");
  let rows = listingRows(records);
  const controls = (view.filters ?? []).map(filter => listingFilter(filter,
    state.filters && Object.prototype.hasOwnProperty.call(state.filters, filter.name) ? state.filters[filter.name] : undefined, rows, deps.now));
  const appliedFilters: Record<string, FilterValue> = Object.fromEntries(
    controls.filter(c => c.value !== undefined).map(c => [c.control.name, c.value]));
  for (const { matches } of controls) if (matches) rows = rows.filter(matches);
  const dedup = !!view.dedup && (state.dedup ?? view.dedup.defaultEnabled ?? false);
  if (dedup) rows = localRegistry.dedupByFields.compile(view.dedup.step.params, "").run(rows);

  const pageSize = Number.isSafeInteger(state.pageSize) ? Math.max(1, Math.min(200, state.pageSize)) : 50;
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Number.isSafeInteger(state.page) ? Math.max(1, Math.min(state.page, pages)) : 1;
  const offset = (page - 1) * pageSize;
  return {
    label: view.label, icon: view.icon ?? "list", page, pages, pageSize, total: rows.length, dedup,
    appliedFilters, filters: controls.map(c => c.control),
    cards: rows.slice(offset, offset + pageSize).map(row => cardFor(view.card, row, deps)),
    statistics: (view.statistics ?? []).map(block => statistic(block, rows, deps.timeZone)),
  };
}
