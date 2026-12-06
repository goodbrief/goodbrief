import { localRegistry } from "../helpers/localRegistry.js";
import { dateValue, parseDate } from "../helpers/dates.js";
import type { Ref, Row } from "../helpers/types.js";
import type { Field } from "../types.js";
import type { ListingBlock, Metric, ListingMetric, Measure, StatisticBlock, StatisticNumberDisplay } from "./types.js";

export function withStatisticDisplays(result: StatisticBlock, block: ListingBlock, fields?: readonly Field[]): StatisticBlock {
  function year(name: string) {
    const field = fields?.find(f => f.name === name);
    return field?.type === "integer" && field.derive?.helper === "datePart" && field.derive.params.part === "year" ? "year" as const : undefined;
  }
  function display(step: ListingMetric, options?: Measure["display"]): StatisticNumberDisplay | undefined {
    const format = step.helper !== "count" ? year(step.params.field) : undefined;
    return format ? { ...options, format } : options;
  }
  if (result.kind === "summary" && block.kind === "summary") {
    return { ...result, values: result.values.map((value, i) => ({ ...value, display: display(block.measures[i].step, block.measures[i].display) })) };
  }
  if (result.kind === "groupedTable" && (block.kind === "groupedTable" || block.kind === "yearly")) {
    const displays = block.measures.flatMap(({ step, display: options }) => {
      const measure = display(step, options) ?? null;
      return block.kind === "yearly" && step.helper !== "count" ? [measure, "percent" as const] : [measure];
    });
    return displays.some(Boolean) ? { ...result, displays } : result;
  }
  if (result.kind === "timeSeries" && block.kind === "timeSeries") return { ...result, display: display(block.measure) };
  if (result.kind === "histogram" && block.kind === "histogram") return { ...result, format: year(block.bins.params.field) };
  return result;
}

export function summary(block: Extract<ListingBlock, { kind: "summary" }>, values: (number | null)[]): StatisticBlock {
  return { kind: "summary", label: block.label, headline: block.headline, values: block.measures.map((m, i) => ({
    label: m.label, value: values[i], metric: block.headline ? m.step.helper : undefined,
  })) };
}

export function annual(block: Extract<ListingBlock, { kind: "yearly" }>, data: { key: string; vals: (number | null)[]; n: number }[]): StatisticBlock {
  const enough = data.length >= block.minYears && data.reduce((sum, r) => sum + r.n, 0) >= block.minSample;
  return { kind: "groupedTable", label: block.label, year: true,
    columns: block.measures.flatMap(m => m.step.helper === "count" ? [m.label] : [m.label, "YoY"]),
    rows: (enough ? data : []).map(({ key, vals }, i) => ({ key, label: key, values: vals.flatMap((value, j) => {
      if (block.measures[j].step.helper === "count") return [value];
      const last = data[i - 1]?.vals[j];
      return [value, value == null || !last ? null : Math.round((value / last - 1) * 1000) / 10];
    }) })),
  };
}

function baseMetric<N extends Metric>(ref: Ref<N>) {
  return localRegistry[ref.helper].compile(ref.params, "").run;
}

function metric(ref: ListingMetric) {
  if (ref.helper === "percentile") return (rows: Row[]) => {
    const ns = rows.map(r => r[ref.params.field]).filter((n): n is number => typeof n === "number").sort((a, b) => a - b);
    const x = (ns.length - 1) * ref.params.fraction;
    return ns.length ? ns[Math.floor(x)] + (ns[Math.ceil(x)] - ns[Math.floor(x)]) * (x % 1) : null;
  };
  return baseMetric(ref);
}

function measure(m: Measure, rows: Row[]) {
  const field = m.step.helper !== "count" && m.step.params.field;
  const value = metric(m.step)(m.positiveOnly && field ? rows.filter(r => Number(r[field]) > 0) : rows);
  return m.decimals === undefined || value == null ? value : Number(value.toFixed(m.decimals));
}

export function statistic(block: ListingBlock, rows: Row[], zone: string, advanced = false,
  comparison?: { rows: Row[]; field: string; value: string }): StatisticBlock {
  const { kind, label } = block;
  if (block.sampleField) rows = rows.filter(r => typeof r[block.sampleField] === "number");
  switch (kind) {
    case "summary":
      return summary(block, block.measures.map(m => measure(m, rows)));
    case "groupedTable": {
      const field = block.group.params.field;
      if (block.missingLabel) rows = rows.map(r => r[field] == null ? { ...r, [field]: block.missingLabel } : r);
      const minimum = advanced && block.filteredMinimum || Math.max(block.minimum?.params.size ?? 1, block.group.params.minGroupSize ?? 1);
      const groups = localRegistry.groupByField.compile({ field, minGroupSize: minimum }, "").run(rows);
      const map = block.labelMap && localRegistry.mapLabel.compile(block.labelMap.params, "").run;
      const grouped = groups.map(({ key, items }) => ({
        key, label: String(map?.({ [block.group.params.field]: key }) ?? key), values: block.measures.map(m => measure(m, items)),
      }));
      if (block.orderMeasure !== undefined) grouped.sort((a, b) => (b.values[block.orderMeasure] ?? -Infinity) - (a.values[block.orderMeasure] ?? -Infinity));
      return { kind, label, columns: block.measures.map(m => m.label), rows: grouped, chartMeasure: block.chartMeasure, selectFilter: block.selectFilter };
    }
    case "yearly": {
      const groups = new Map<string, Row[]>();
      const fmt = new Intl.DateTimeFormat("en", { year: "numeric", timeZone: zone });
      for (const row of rows) {
        const ms = dateValue(row, block);
        if (ms === undefined) continue;
        const d = parseDate(row[block.dateField]) ?? parseDate(row[block.fallbackField]);
        const key = d?.day?.slice(0, 4) ?? fmt.format(ms);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(row);
      }
      return annual(block, [...groups.keys()].sort().map(key => ({
        key, n: groups.get(key).length, vals: block.measures.map(m => measure(m, groups.get(key))),
      })));
    }
    case "trend":
    case "timeSeries": {
      const group = localRegistry.groupByPeriod.compile({
        ...block.group.params, zone,
        dropFirst: comparison ? false : block.group.params.dropFirst
      }, "").run;
      const groups = group(rows);
      const measure = metric(block.measure);
      const referenceHeadline = kind === "timeSeries" ? block.referenceHeadline : undefined;
      const field = block.measure.helper !== "count" && block.measure.params.field;
      const mean = field && metric({ helper: "mean", params: { field, rounding: "round" } });
      const points = groups.map(({ key, items }) => ({ key, value: measure(items),
        ...(referenceHeadline && { count: items.length, mean: mean ? mean(items) : items.length }) }));
      if (kind === "timeSeries" && points.length < (block.minPoints ?? 1)) return { kind, label, referenceHeadline, period: referenceHeadline ? block.group.params.period : undefined, points: [] };
      if (comparison && kind === "timeSeries") {
        const full = block.sampleField ? comparison.rows.filter(r => typeof r[block.sampleField] === "number") : comparison.rows;
        const all = new Map(group(full).map(g => [g.key, measure(g.items)]));
        return { kind, label, referenceHeadline, period: referenceHeadline ? block.group.params.period : undefined, points: points.map(p => ({ ...p, comparison: all.get(p.key) ?? null })) };
      }
      return kind === "timeSeries" ? { kind, label, referenceHeadline, period: referenceHeadline ? block.group.params.period : undefined, points }
        : { kind, label, value: localRegistry.trendDirection.compile(block.direction.params, "").run(points) ?? block.emptyValue ?? null };
    }
    case "histogram": {
      if (block.sizing) {
        const p = block.sizing, field = block.bins.params.field;
        const ns = rows.map(r => r[field]).filter((n): n is number => typeof n === "number").sort((a, b) => a - b);
        if (ns.length < p.minSample) return { kind, label, overflow: p.overflow, buckets: [] };
        const at = (f: number) => ns[Math.min(ns.length - 1, Math.floor(ns.length * f))];
        const width = (at(p.high) - at(p.low)) / p.target;
        const size = block.bins.params.niceSteps.find(n => n >= width) ?? Math.ceil(width / p.increment) * p.increment;
        const counts = new Map<number, number>();
        for (const n of ns) {
          const bucket = n >= p.overflow ? p.overflow : Math.floor(n / size) * size;
          counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
        }
        return { kind, label, width: size, overflow: p.overflow, buckets: counts.size < p.minBins ? [] : [...counts].map(([bucket, count]) => ({ bucket, count })) };
      }
      const sample = block.clip ? localRegistry.percentileClip.compile(block.clip.params, "").run(rows) : rows;
      return { kind, label, buckets: localRegistry.histogram.compile(block.bins.params, "").run(sample) };
    }
  }
}
