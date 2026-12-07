import { dedupByFields } from "../helpers/records.js";
import type { Row } from "../helpers/types.js";
import { limits, listingLimits } from "../limits.js";
import { readMoney } from "../money.js";
import { cardFor } from "./card.js";
import { chipLabels, listingFilter } from "./filters.js";
import { statistic, withStatisticDisplays } from "./statistics.js";
import { groupByField } from "../helpers/statistics.js";
import { listingBlocks, visibleStatistic } from "./types.js";
import type { FilterValue, ListingDefinition, ListingDeps, ListingState } from "./types.js";
const has = (row: object, key: string) => Object.prototype.hasOwnProperty.call(row, key);

function listingRows(records: readonly Row[]) {
  if (records.length > listingLimits.records) throw new RangeError("Listing views support at most 5000 records");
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
        if (value.length > limits.value || chars > listingLimits.text) throw new RangeError("Listing text limit exceeded");
      } else if (typeof value === "number") {
        if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) throw new RangeError("Invalid listing number");
      } else {
        const money = readMoney(value);
        if (!money) throw new RangeError("Invalid listing value");
        chars += money.qualifier?.length ?? 0;
        if (chars > listingLimits.text) throw new RangeError("Listing text limit exceeded");
        own[key] = money;
        continue;
      }
      own[key] = value;
    }
    return own;
  });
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
  const dedup = !!view.dedup && (state.dedup ?? view.dedup.defaultEnabled ?? false);
  const deduplicate = (input: Row[]) => dedup ? dedupByFields(view.dedup.step.params, input, view.dedupBeforeFilters, view.dedup.fallbackKey) : input;
  const all = view.dedupBeforeFilters ? deduplicate(rows) : rows;
  function filterRows(skip?: string) {
    let result = all;
    if (state.q) {
      const needle = state.q.toLowerCase();
      result = result.filter(r => (view.searchFields ?? ["title", "description"]).some(f => String(readMoney(r[f])?.amount ?? r[f] ?? "").toLowerCase().includes(needle)));
    }
    for (const { matches, control } of controls) if (matches && control.name !== skip) result = result.filter(matches);
    return view.dedupBeforeFilters ? result : deduplicate(result);
  }
  rows = filterRows();
  if (state.sort) {
    const { field, direction } = state.sort;
    rows = [...rows].sort((a, b) => {
      const x = readMoney(a[field])?.amount ?? a[field], y = readMoney(b[field])?.amount ?? b[field];
      if (x == null || y == null) return Number(x == null) - Number(y == null);
      return (x < y ? -1 : x > y ? 1 : 0) * (direction === "asc" ? 1 : -1);
    });
  }
  const options = Array.isArray(view.statistics) ? undefined : view.statistics;
  function eligible(input: Row[]) {
    return input.map(row => {
      const r: Row = Object.assign(Object.create(null), row);
      for (const name of Object.keys(r)) {
        const money = readMoney(r[name]);
        if (money) { if (money.amount === null) delete r[name]; else r[name] = money.amount; }
      }
      for (const ratio of options?.ratios ?? []) {
        const n = r[ratio.numerator], d = r[ratio.denominator];
        if (typeof n === "number" && n && typeof d === "number" && d) {
          r[ratio.name] = ratio.decimals === undefined ? n / d : Number((n / d).toFixed(ratio.decimals));
        }
      }
      return r;
    }).filter(r => (options?.eligibility ?? []).every(rule => {
      const value = r[rule.field];
      return rule.equals !== undefined ? value === rule.equals : typeof value !== "number" || (rule.ignoreZero && value === 0) ||
        ((rule.min === undefined || value >= rule.min) && (rule.max === undefined || value <= rule.max));
    }));
  }
  const sample = eligible(rows);
  const advanced = !!state.q || controls.some(c => c.value !== undefined && ["range", "contains"].includes(c.control.kind));

  const pageSize = Number.isSafeInteger(state.pageSize) ? Math.max(1, Math.min(200, state.pageSize)) : 50;
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Number.isSafeInteger(state.page) ? Math.max(1, Math.min(state.page, pages)) : 1;
  const offset = (page - 1) * pageSize;
  return {
    label: view.label, icon: view.icon ?? "list", page, pages, pageSize, total: rows.length, rawTotal: records.length, dedup,
    appliedFilters, filters: controls.map(({ control }, i) => {
      const f = view.filters[i];
      if (f.kind !== "enum" || !f.minimumOptions) return { ...control, chips: chipLabels(f, control.options) };
      const windows = controls.filter(c => c.control.kind === "timeWindow" && c.matches);
      const inPeriod = all.filter(row => windows.every(c => c.matches(row)));
      const options = groupByField({ field: f.step.params.field, minGroupSize: f.minimumOptions },
        eligible(view.dedupBeforeFilters ? inPeriod : deduplicate(inPeriod))).map(g => g.key);
      const visible = options.slice(0, 200);
      return { ...control, options: visible, moreOptions: options.length > 200, chips: chipLabels(f, visible) };
    }),
    cards: rows.slice(offset, offset + pageSize).map(row => cardFor(view.card, row, deps)),
    statistics: listingBlocks(view).flatMap(block => {
      const name = block.kind === "timeSeries" && block.comparisonFilter;
      const filter = name && view.filters.find(f => f.name === name);
      const val = name && appliedFilters[name];
      const comparison = filter && filter.kind === "enum" && typeof val === "string" && val
        ? { rows: eligible(filterRows(name)), field: filter.step.params.field, value: val } : undefined;
      const result = statistic(block, sample, deps.timeZone, advanced, comparison);
      return visibleStatistic(result) ? [withStatisticDisplays(result, block, deps.fields)] : [];
    }),
  };
}
