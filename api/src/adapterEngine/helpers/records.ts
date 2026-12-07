import { invalid } from "../limits.js";
import { dateValue } from "./dates.js";
import type { ListingKeyPart, Params, Row } from "./types.js";

export function ratio(p: Params["ratio"], row: Row) {
  const n = row[p.numerator];
  const d = row[p.denominator];
  if (typeof n !== "number" || typeof d !== "number" || !d || (!n && p.zero === undefined)) return null;
  const scale = 10 ** (p.decimals ?? 0);
  const scaled = Math[p.rounding ?? "round"]((n / d) * scale);
  return Number.isSafeInteger(scaled) ? scaled / scale : null;
}

export function normalizeText(p: Params["normalizeText"], row: Row) {
  const value = row[p.field];
  return typeof value === "string" ? value.normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase() : null;
}

export function labelMapper(p: Params["mapLabel"], pointer: string) {
  const labels = new Map<string, string>();
  p.table.forEach(({ from, to }, i) => {
    if (labels.has(from)) invalid(pointer + "/table/" + i + "/from", "duplicate label");
    labels.set(from, to);
  });
  return (row: Row) => {
    const key = row[p.field];
    return typeof key === "string" ? labels.get(key) ?? null : null;
  };
}

export function rangePredicate(p: Params["plausibleRange"], pointer: string) {
  if (p.min > p.max) invalid(pointer + "/max", "maximum below minimum");
  return (row: Row) => {
    const n = row[p.field];
    return typeof n === "number" && (p.inclusive ? n >= p.min && n <= p.max : n > p.min && n < p.max);
  };
}

// Complete tuples in either key connect rows. A bridge can join two groups
// after both have been seen, so choose representatives only after all unions.
function dedupGroups(rows: Row[], fields: string[], matchMissing: boolean, fallback?: ListingKeyPart[]) {
  const parent = rows.map((_, i) => i);
  function root(i: number) {
    while (i !== parent[i]) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  }
  for (const key of fallback ? [fields, fallback] : [fields]) {
    const seen = new Map<string, number>();
    rows.forEach((row, i) => {
      const parts = key.map(part => typeof part === "string" ? row[part] : normalizeText(part.params, row));
      if (fallback ? parts.some(v => v == null || v === "") : !matchMissing && parts.includes(undefined)) return;
      const tuple = JSON.stringify(parts);
      const previous = seen.get(tuple);
      if (previous === undefined) seen.set(tuple, i);
      else parent[root(i)] = root(previous);
    });
  }
  return parent.map(root);
}

export function dedupByFields(p: Params["dedupByFields"], rows: Row[], matchMissing = false, fallback?: ListingKeyPart[]) {
  const groups = dedupGroups(rows, p.fields, matchMissing, fallback);
  const winners = new Map<number, { row: Row; time?: number }>();
  rows.forEach((row, i) => {
    const old = winners.get(groups[i]);
    const time = dateValue(row, p);
    if (!old || (time !== undefined && (old.time === undefined || (p.keep === "earliest" ? time < old.time : time > old.time)))) {
      winners.set(groups[i], { row, time });
    }
  });
  const selected = [...winners.values()];
  if (p.order !== "input") {
    selected.sort((a, b) => {
      if (a.time === undefined) return Number(b.time !== undefined);
      if (b.time === undefined) return -1;
      return p.order === "dateAsc" ? a.time - b.time : b.time - a.time;
    });
  }
  return selected.map(entry => entry.row);
}
