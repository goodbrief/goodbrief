import type { PoolClient, QueryResultRow } from "pg";
import { containsPolicyUrl } from "../urls.js";
import type { ListingSql } from "./query.js";
import type { ListingBlock, Measure, StatisticBlock } from "./types.js";

function aggregate(q: ListingSql, { step, positiveOnly, decimals }: Measure, select?: string) {
  const filters = select ? [select] : [];
  let expr: string;
  if (step.helper === "count") expr = "count(*)";
  else {
    const n = q.numeric(step.params.field);
    if (positiveOnly) filters.push(n + ">0");
    switch (step.helper) {
      case "min": case "max": expr = `${step.helper}(${n})`; break;
      case "mean": expr = `avg(${n})`; break;
      case "percentile": expr = `percentile_cont(${q.bind(step.params.fraction)}) WITHIN GROUP (ORDER BY ${n})`; break;
      case "median": {
        const variant = step.params.variant;
        expr = `${variant === "mean" ? "percentile_cont" : "percentile_disc"}(0.5) WITHIN GROUP (ORDER BY ${n} ${variant === "upper" ? "DESC" : "ASC"})`;
        break;
      }
    }
  }
  if (filters.length) expr += ` FILTER (WHERE ${filters.join(" AND ")})`;
  if (step.helper === "mean" && step.params.rounding) expr = `${step.params.rounding}(${expr})`;
  if (decimals !== undefined) expr = `round((${expr})::numeric,${q.bind(decimals)})`;
  return `(${expr})::float8`;
}

export function eligibility(q: ListingSql) {
  const eligible: string[] = [];
  for (const rule of q.options?.eligibility ?? []) {
    if (rule.equals !== undefined) { eligible.push(`${q.text(rule.field)}=${q.bind(rule.equals)}`); continue; }
    const n = q.numeric(rule.field);
    const allowed = [];
    if (rule.min !== undefined) allowed.push(`${n}>=${q.bind(rule.min)}`);
    if (rule.max !== undefined) allowed.push(`${n}<=${q.bind(rule.max)}`);
    eligible.push(`(${n} IS NULL OR ${rule.ignoreZero ? n + "=0 OR " : ""}(${allowed.join(" AND ")}))`);
  }
  return eligible;
}

type Comparison = { field: string; value: string };
interface AggregatePlan { sql: string; render: (rows: QueryResultRow[]) => StatisticBlock }

// Decode dates, amounts and derived ratios once, then reuse that population for every chart.
export async function aggregateBlocks(c: PoolClient, source: ListingSql, blocks: ListingBlock[], filtered: boolean, comparison?: Comparison) {
  const columns = new Map<string, { name: string; expr: string }>();
  function column(key: string, make: () => string) {
    if (!columns.has(key)) columns.set(key, { name: "v" + columns.size, expr: make() });
    return columns.get(key).name;
  }
  const q = {
    ...source,
    numeric: (field: string) => column("n:" + field, () => source.numeric(field)),
    text: (field: string) => column("s:" + field, () => source.text(field)),
    date: (p: Parameters<ListingSql["date"]>[0], local = false) =>
      column(JSON.stringify([p.dateField, p.fallbackField, local]), () => source.date(p, local)),
  };
  const predicates = eligibility(q);
  const plans = blocks.map(block => planBlock(q, block, filtered, comparison));
  const projection = [...columns.values()].map(({ expr, name }) => expr + " AS " + name).join(",") || "1";
  const queries = plans.map(({ sql }, i) => `(SELECT coalesce(json_agg(result),'[]') FROM (${sql}) result) AS b${i}`);
  const { rows: [result] } = await c.query(`WITH ${q.ctes.join(",")},
    projected AS MATERIALIZED (SELECT ${projection} FROM ${q.from}),
    eligible AS MATERIALIZED (SELECT * FROM projected ${predicates.length ? "WHERE " + predicates.join(" AND ") : ""})
    SELECT ${queries.join(",")}`, q.args);
  return plans.map((plan, i) => plan.render(result["b" + i]));
}

function planBlock(q: ListingSql, block: ListingBlock, filtered: boolean, comparison?: Comparison): AggregatePlan {
  const { kind, label } = block;
  const prefix = "WITH sample AS (SELECT * FROM eligible" +
    (block.sampleField ? " WHERE " + q.numeric(block.sampleField) + " IS NOT NULL" : "") + ") ";
  const plan = (sql: string, render: AggregatePlan["render"]) => ({ sql: prefix + sql, render });
  if (kind === "summary") {
    return plan(`SELECT ARRAY[${block.measures.map(m => aggregate(q, m)).join(",")}] AS vals FROM sample`,
      ([row]) => ({ kind, label, values: block.measures.map((m, i) => ({ label: m.label, value: row.vals[i] })) }));
  }
  if (kind === "groupedTable" || kind === "yearly") {
    const group = kind === "yearly" ? `to_char(${q.date(block, true)},'YYYY')` : q.text(block.group.params.field);
    const key = kind === "groupedTable" && block.missingLabel ? `coalesce(${group},${q.bind(block.missingLabel)})` : group;
    const minimum = kind === "groupedTable" ? (filtered && block.filteredMinimum || Math.max(block.minimum?.params.size ?? 1, block.group.params.minGroupSize ?? 1)) : 1;
    const measures = block.measures.map(m => aggregate(q, m));
    const order = kind === "groupedTable" && block.orderMeasure !== undefined ? `(vals)[${block.orderMeasure + 1}] DESC NULLS LAST,key` : "key";
    return plan(`SELECT * FROM (SELECT ${key} AS key,count(*)::int AS n,ARRAY[${measures.join(",")}] AS vals
      FROM sample WHERE ${key} IS NOT NULL GROUP BY 1 HAVING count(*)>=${q.bind(minimum)}) groups ORDER BY ${order}`, data => {
      const columns = block.measures.map(m => m.label);
      if (kind === "yearly") {
        const enough = data.length >= block.minYears && data.reduce((s, r) => s + r.n, 0) >= block.minSample;
        const rows = (enough ? data : []).map(({ key, vals }, i) => ({
          key, label: key, values: vals.flatMap((v: number | null, j: number) => {
            if (block.measures[j].step.helper === "count") return [v];
            const last = data[i - 1]?.vals[j];
            return [v, v == null || !last ? null : Math.round((v / last - 1) * 1000) / 10];
          }),
        }));
        return { kind: "groupedTable", label, columns: columns.flatMap((col, i) => block.measures[i].step.helper === "count" ? [col] : [col, col + " Δ %"]), rows };
      }
      const labels = new Map(block.labelMap?.params.table.map(row => [row.from, row.to]));
      const rows = data.filter(row => !containsPolicyUrl(row.key)).map(row => {
        const display = labels.get(row.key) ?? row.key;
        return { key: row.key, label: containsPolicyUrl(display) ? "—" : display, values: row.vals };
      });
      return { kind, label, columns, chartMeasure: block.chartMeasure, selectFilter: block.selectFilter, rows };
    });
  }
  if (kind === "timeSeries" || kind === "trend") {
    const p = block.group.params, day = q.date(p, true);
    const selected = comparison && `${q.text(comparison.field)}=${q.bind(comparison.value)}`;
    const measure = { label, step: block.measure };
    return plan(`SELECT to_char(date_trunc(${q.bind(p.period)},${day}),'${p.period === "month" ? "YYYY-MM" : "YYYY-MM-DD"}') AS key,
      ${aggregate(q, measure, selected)} AS value ${selected ? "," + aggregate(q, measure) + " AS comparison" : ""}
      FROM sample WHERE ${day} IS NOT NULL GROUP BY 1 ${selected ? "HAVING count(*) FILTER (WHERE " + selected + ")>0" : ""}
      ORDER BY 1 OFFSET ${p.dropFirst && !selected ? 1 : 0}`, points => {
      const series = points.map(({ key, value, ...rest }) => ({ key: p.format === "YY-MM" ? key.slice(2) : key, value, ...rest }));
      if (kind === "timeSeries") return { kind, label, points: series.length >= (block.minPoints ?? 1) ? series : [] };
      const first = series[0]?.value, last = series.at(-1)?.value;
      return { kind, label, value: first == null || last == null ? block.emptyValue ?? null : first < last ? "up" : first > last ? "down" : "flat" };
    });
  }
  const p = block.bins.params, sizing = block.sizing;
  const n = q.numeric(p.field);
  const low = block.clip?.params.pLow ?? sizing?.low ?? 0, high = block.clip?.params.pHigh ?? sizing?.high ?? 1;
  // The reference percentile picks the element at floor(N*p), capped at N-1.
  const at = (fraction: number) => `ns[least(cardinality(ns),floor(cardinality(ns)*${q.bind(fraction)}::numeric)::int+1)]`;
  const width = p.bucketSize ? q.bind(p.bucketSize) + "::numeric" : `coalesce((SELECT min(step) FROM unnest(${q.bind(p.niceSteps)}::numeric[]) step
    WHERE step>=target),${sizing ? "ceil(target/" + q.bind(sizing.increment) + ")*" + q.bind(sizing.increment) : q.bind(p.niceSteps.at(-1)) + "::numeric"})`;
  const bucket = sizing ? `least(${q.bind(sizing.overflow)},CASE WHEN n>=${q.bind(sizing.overflow)} THEN ${q.bind(sizing.overflow)}::numeric ELSE floor(n/width)*width END)` : "floor(n/width)*width";
  // Materialize the single row of bin parameters. If PostgreSQL inlines it into
  // the cross join, it can sort the entire sample again for each number.
  return plan(`,numbers AS (SELECT ${n} AS n FROM sample WHERE ${n} IS NOT NULL),
    ordered AS (SELECT array_agg(n ORDER BY n) AS ns FROM numbers),bounds AS (SELECT ${at(low)} AS lo,${at(high)} AS hi FROM ordered
    WHERE cardinality(ns)>=${q.bind(sizing?.minSample ?? 1)}),widths AS MATERIALIZED (SELECT lo,hi,${width} AS width FROM
      (SELECT *, (hi-lo)/${q.bind(sizing?.target ?? 10)} AS target FROM bounds) targets)
    SELECT (${bucket})::float8 AS bucket,count(*)::int AS count FROM numbers CROSS JOIN widths
    ${block.clip ? "WHERE n BETWEEN lo AND hi" : ""} GROUP BY 1 ORDER BY 1`, data => {
    return { kind, label, buckets: data.length < (sizing?.minBins ?? 1) ? [] : data.map(({ bucket, count }) => ({ bucket, count })) };
  });
}
