import { invalid } from "../limits.js";
import { dateValue } from "./dates.js";
import type { Params, Row } from "./types.js";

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

export function dedupByFields(p: Params["dedupByFields"], rows: Row[], matchMissing = false) {
  const seen = new Map<string, number>();
  const selected: { row: Row; time?: number }[] = [];
  for (const row of rows) {
    const parts = p.fields.map(field => row[field]);
    const key = !matchMissing && parts.includes(undefined) ? undefined : JSON.stringify(parts);
    const i = key === undefined ? undefined : seen.get(key);
    const time = dateValue(row, p);
    if (i === undefined) {
      if (key !== undefined) seen.set(key, selected.length);
      selected.push({ row, time });
    } else {
      const old = selected[i].time;
      if (time !== undefined && (old === undefined || (p.keep === "earliest" ? time < old : time > old))) {
        selected[i] = { row, time };
      }
    }
  }
  if (p.order !== "input") {
    selected.sort((a, b) => {
      if (a.time === undefined) return Number(b.time !== undefined);
      if (b.time === undefined) return -1;
      return p.order === "dateAsc" ? a.time - b.time : b.time - a.time;
    });
  }
  return selected.map(entry => entry.row);
}
