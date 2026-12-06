import { containsPolicyUrl } from "../urls.js";
import { readMoney } from "../money.js";
import { localRegistry } from "../helpers/localRegistry.js";
import type { Row } from "../helpers/types.js";
import { timeWindows, type FilterValue, type ListingFilter } from "./types.js";

export function chipLabels(filter: ListingFilter, options: string[]) {
  if (filter.kind !== "enum" || !filter.chips) return undefined;
  const labels = new Map(filter.chips.params.table.map(({ from, to }) => [from, to]));
  return Object.fromEntries(options.filter(key => !containsPolicyUrl(key)).map(key => [key, containsPolicyUrl(labels.get(key)) ? key : labels.get(key) ?? key]));
}

export function listingFilter(filter: ListingFilter, raw: FilterValue | undefined, all: Row[], now: number) {
  const text = typeof raw === "string" && raw.length <= 256 && Array.from(raw).length <= 128 ? raw : "";
  const clock = () => now;
  const { name, label, kind } = filter;
  let value: FilterValue | undefined;
  let options: string[] = [];
  let matches: ((row: Row) => boolean) | undefined;
  switch (kind) {
    case "enum": {
      const { field } = filter.step.params;
      if (!filter.minimumOptions) {
        options = localRegistry.groupByField.compile({ field }, "").run(all).map(g => g.key);
      }
      if (text) {
        value = text;
        matches = row => row[field] === text;
      }
      break;
    }
    case "contains": {
      const { field } = filter.step.params;
      const normalize = localRegistry.normalizeText.compile({ field }, "").run;
      const needle = normalize({ [field]: text });
      if (typeof needle === "string" && needle) {
        value = text;
        matches = row => {
          const haystack = normalize(row);
          return typeof haystack === "string" && haystack.includes(needle);
        };
      }
      break;
    }
    case "range": {
      const range = typeof raw === "object" && raw ? raw : {};
      const min = Number.isFinite(range.min) ? range.min : undefined;
      const max = Number.isFinite(range.max) ? range.max : undefined;
      if (min !== undefined || max !== undefined) {
        value = { ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) };
        const params = { ...filter.step.params, min: min ?? -Infinity, max: max ?? Infinity, inclusive: true };
        const check = params.min <= params.max && localRegistry.plausibleRange.compile(params, "").run;
        matches = row => {
          const field = filter.step.params.field, n = readMoney(row[field])?.amount ?? row[field];
          return filter.includeMissing && typeof n !== "number" || !!check && check({ [field]: n }, clock);
        };
      }
      break;
    }
    case "timeWindow": {
      options = [...timeWindows];
      const window = timeWindows.find(w => w === text) ?? filter.step.params.window;
      if (window !== "all") {
        value = window;
        const check = localRegistry.inTimeWindow.compile({ ...filter.step.params, window }, "").run;
        matches = row => check(row, clock);
      }
      break;
    }
  }
  return { control: { name, label, kind, options }, value, matches };
}
