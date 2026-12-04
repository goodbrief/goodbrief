import { dateValue } from "./dates.js";
import type { Params, Row } from "./types.js";

// A series can contain several observations at the same instant. An ambiguous
// endpoint cannot establish a price change, even when input order is stable.
export function observedChange(p: Params["observedChange"], rows: Row[]) {
  const listing = rows[0]?.[p.listingField];
  if (typeof listing !== "string" && typeof listing !== "number") return null;
  const prices = new Map<number, number | null>();
  for (const row of rows) {
    if (row[p.listingField] !== listing) return null;
    const time = dateValue(row, p);
    const value = row[p.field];
    if (time === undefined || typeof value !== "number") continue;
    if (!prices.has(time)) prices.set(time, value);
    else if (prices.get(time) !== value) prices.set(time, null);
  }
  if (prices.size < 2) return null;
  const first = prices.get(Math.min(...prices.keys()));
  const last = prices.get(Math.max(...prices.keys()));
  return first === null || last === null ? null : last - first;
}
