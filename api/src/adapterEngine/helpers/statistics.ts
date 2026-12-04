import { invalid } from "../limits.js";
import type { Group, Params, Point, Row, Trend } from "./types.js";

export function numbers(rows: Row[], field: string) {
  return rows.map(row => row[field]).filter((n): n is number => typeof n === "number");
}

export function median(p: Params["median"], rows: Row[]) {
  const ns = numbers(rows, p.field).sort((a, b) => a - b);
  if (!ns.length) return null;
  const lower = ns[Math.floor((ns.length - 1) / 2)];
  const upper = ns[Math.floor(ns.length / 2)];
  if (p.variant === "mean") return (lower + upper) / 2;
  return p.variant === "upper" ? upper : lower;
}

export function mean(p: Params["mean"], rows: Row[]) {
  const ns = numbers(rows, p.field);
  if (!ns.length) return null;
  const average = ns.reduce((sum, n) => sum + n, 0) / ns.length;
  return p.rounding ? Math[p.rounding](average) : average;
}

export function extremum(field: string, rows: Row[], choose: (...ns: number[]) => number) {
  const ns = numbers(rows, field);
  return ns.length ? choose(...ns) : null;
}

export function percentileClip(p: Params["percentileClip"], pointer: string) {
  if (p.pLow > p.pHigh) invalid(pointer + "/pHigh", "upper percentile below lower percentile");
  return (rows: Row[]) => {
    const sorted = numbers(rows, p.field).sort((a, b) => a - b);
    if (!sorted.length) return [];
    const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
    const lo = at(p.pLow), hi = at(p.pHigh);
    return rows.filter(row => {
      const n = row[p.field];
      return typeof n === "number" && lo <= n && n <= hi;
    });
  };
}

export function histogram(p: Params["histogram"], pointer: string) {
  p.niceSteps?.forEach((step, i) => {
    if (i && step <= p.niceSteps[i - 1]) invalid(pointer + "/niceSteps/" + i, "steps must increase");
  });
  return (rows: Row[]) => {
    const ns = numbers(rows, p.field);
    if (!ns.length) return [];
    const target = (Math.max(...ns) - Math.min(...ns)) / 10;
    const size = p.bucketSize ?? p.niceSteps.find(step => step >= target) ?? p.niceSteps.at(-1)!;
    const counts = new Map<number, number>();
    for (const n of ns) {
      const bucket = Math.floor(n / size) * size;
      counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
    }
    return [...counts].sort(([a], [b]) => a - b).map(([bucket, count]) => ({ bucket, count }));
  };
}

export function groupByField(p: Params["groupByField"], rows: Row[]): Group[] {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const value = row[p.field];
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") continue;
    const key = String(value);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(row);
  }
  return [...groups.keys()].sort().filter(key => groups.get(key)!.length >= (p.minGroupSize ?? 1))
    .map(key => ({ key, items: groups.get(key)! }));
}

export function trendDirection(series: Point[]): Trend | null {
  const first = series[0]?.value, last = series.at(-1)?.value;
  if (first == null || last == null) return null;
  if (last === first) return "flat";
  return last > first ? "up" : "down";
}
