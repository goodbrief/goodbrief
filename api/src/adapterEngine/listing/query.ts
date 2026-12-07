import { latestIssueRecord, listingRecords, observationFields, observationSnapshot, recordFields, versionInHistory } from "../listingHistory.js";
import { containsSql, literalText } from "../recordFilters.js";
import { RecordServiceError } from "../recordService.js";
import type { DateFields } from "../helpers/types.js";
import type { Definition } from "../types.js";
import { observationRecordJoin, recordArticleGuard } from "../persistence.js";
import { timeWindows, type ListingDefinition, type ListingState } from "./types.js";
import { validateControl, object, string } from "../../lib/mcpControlSchema.js";
import { listingStateSchema } from "./stateSchema.js";

const querySchema = object({
  ...listingStateSchema.properties,
  zone: { ...string(64), format: "iana-time-zone" },
});

export type ListingQuery = ListingState & { zone?: string };
export function invalidQuery(): never { throw new RecordServiceError(400, "Invalid listing query"); }
export function checkListingQuery(input: ListingQuery) {
  try { validateControl(input, querySchema); } catch { invalidQuery(); }
  if (input.q && !literalText(input.q)) invalidQuery();
}

export interface ListingPin { definition: Definition; publish_mode: string; feed_id: string; compatible: boolean }

// All names and operands are parameters. Only closed engine operations emit SQL.
export function listingQuery(owner: string, binding: string, pin: ListingPin,
  view: ListingDefinition, state: ListingQuery, today: string,
  { skipFilter, args = [owner] }: { skipFilter?: string; args?: unknown[] } = {}) {
  const bind = (v: unknown) => "$" + args.push(v);
  // Issue history also uses $1 for its owner. Batched counts share that parameter.
  const ownerParam = "$1", bindingParam = bind(binding), feedParam = bind(pin.feed_id);
  const issue = pin.publish_mode === "issue";
  const history = view.population === "observations";
  const scope = `r.user_id=${ownerParam} AND r.binding_id=${bindingParam} AND r.feed_id=${feedParam}`;
  let source = `SELECT r.id,${pin.compatible ? "r.fields" : recordFields} AS fields,r.observed_at,r.created_at AS fallback_at FROM ${issue ? listingRecords : "adapter_records r"} WHERE ${scope} AND ${recordArticleGuard}`;
  if (history) {
    const join = observationRecordJoin(issue);
    source = `SELECT o.id,${pin.compatible ? observationSnapshot : observationFields} AS fields,o.observed_at,o.observed_at AS fallback_at
      FROM adapter_record_observations o JOIN feed_adapter_bindings b ON b.user_id=o.user_id AND b.id=o.binding_id AND b.feed_id=${feedParam}
      ${join} WHERE o.user_id=${ownerParam} AND o.binding_id=${bindingParam} AND ${versionInHistory("o")}
      AND (o.identity_key IS NULL OR r.id IS NOT NULL) AND (o.current_record_id IS NULL OR o.current_record_id=r.id) AND ${recordArticleGuard}`;
  } else if (issue) source += ` AND ${latestIssueRecord}`;
  const options = Array.isArray(view.statistics) ? undefined : view.statistics;
  const raw = (name: string) => `(fields->${bind(name)}::text)`;
  const text = (name: string) => `(fields->>${bind(name)}::text)`;
  function storedNumber(name: string) {
    const v = raw(name);
    return `(CASE WHEN jsonb_typeof(${v})='number' THEN (${v})::numeric WHEN jsonb_typeof(${v}->'amount')='number' THEN (${v}->'amount')::numeric END)`;
  }
  function numeric(name: string) {
    const ratio = options?.ratios?.find(r => r.name === name);
    if (!ratio) return storedNumber(name);
    const division = `(nullif(${storedNumber(ratio.numerator)},0)/nullif(${storedNumber(ratio.denominator)},0))`;
    return ratio.decimals === undefined ? division : `round(${division},${bind(ratio.decimals)})`;
  }
  function date(p: DateFields, local = false) {
    const zone = local ? bind(state.zone || "UTC") : "'UTC'";
    function stored(field: string) {
      const v = text(field);
      // PostgreSQL 15 JSONPath checks the calendar (including leap days) with
      // conversion errors suppressed. A nested CASE guards every subsequent cast.
      const day = "^[0-9]{4}-[0-9]{2}-[0-9]{2}";
      const clock = "([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9]([.][0-9]+)?)?";
      const offset = "(Z|[+-](0[0-9]|1[0-5]):[0-5][0-9])";
      return `CASE WHEN left(${v},4) <> '0000' AND to_jsonb(left(${v},10)) @? 'strict $.datetime()'
        THEN CASE WHEN ${v} ~ '${day}$' THEN ${v}::date::timestamp
          WHEN ${v} ~ '${day}T${clock}${offset}$' THEN ${v}::timestamptz AT TIME ZONE ${zone} END END`;
    }
    return `coalesce(${stored(p.dateField)},${p.fallbackField ? stored(p.fallbackField) + "," : ""}fallback_at AT TIME ZONE ${zone})`;
  }
  const conditions: string[] = [];
  const filters = view.filters ?? [];
  const appliedFilters: NonNullable<ListingState["filters"]> = {};
  for (const name of Object.keys(state.filters ?? {})) if (!filters.some(f => f.name === name)) invalidQuery();
  for (const filter of filters) {
    if (filter.name === skipFilter) continue;
    const val = state.filters && Object.hasOwn(state.filters, filter.name) ? state.filters[filter.name] : undefined;
    if (filter.kind === "timeWindow") {
      const window = val ?? filter.step.params.window;
      if (!timeWindows.some(w => w === window)) invalidQuery();
      if (window === "all") continue;
      const end = bind(today), months = Number(String(window).match(/\d+/)[0]);
      const day = date(filter.step.params, true);
      conditions.push(`${day} >= ${end}::date - make_interval(months => ${bind(months)}) AND ${day} < ${end}::date + 1`);
      appliedFilters[filter.name] = window;
      continue;
    }
    if (val === undefined || val === "") continue;
    if (filter.kind === "range") {
      if (typeof val !== "object") invalidQuery();
      if (val.min === undefined && val.max === undefined) continue;
      for (const side of ["min", "max"] as const) if (val[side] !== undefined) {
        const n = numeric(filter.step.params.field);
        conditions.push(`(${n} ${side === "min" ? ">=" : "<="} ${bind(val[side])}${filter.includeMissing ? " OR " + n + " IS NULL" : ""})`);
      }
    } else {
      if (!literalText(val)) invalidQuery();
      const v = text(filter.step.params.field);
      conditions.push(filter.kind === "enum" ? `${v}=${bind(val)}` :
        containsSql(`regexp_replace(trim(normalize(${v})), '[[:space:]]+', ' ', 'g')`, bind(val.normalize().trim().replace(/\s+/gu, " "))));
    }
    appliedFilters[filter.name] = val;
  }
  if (state.q) {
    const names = view.searchFields ?? ["title", "description"];
    const term = bind(state.q);
    conditions.push("(" + names.map(name => containsSql(pin.definition.fields.find(f => f.name === name)?.type === "money" ? numeric(name) + "::text" : text(name), term)).join(" OR ") + ")");
  }
  let from = "population";
  const ctes = [`population AS (${source})`];
  const filterRows = () => {
    if (conditions.length) { ctes.push(`filtered AS (SELECT * FROM ${from} WHERE ${conditions.join(" AND ")})`); from = "filtered"; }
  };
  if (!view.dedupBeforeFilters) filterRows();
  const dedup = !!view.dedup && (state.dedup ?? view.dedup.defaultEnabled ?? false);
  let order = "observed_at DESC,id DESC";
  if (dedup) {
    const p = view.dedup.step.params, keys = p.fields.map(raw), stamp = date(p);
    function partition(parts: string[], matchMissing = false) {
      const separate = matchMissing ? "" : `CASE WHEN ${parts.map(k => k + " IS NULL").join(" OR ")} THEN id END,`;
      return separate + parts.join(",");
    }
    let group = partition(keys, view.dedupBeforeFilters);
    if (view.dedup.fallbackKey) {
      const complete = (value: string) => `nullif(nullif(${value},'null'::jsonb),'""'::jsonb)`;
      // Match normalizeText's ECMAScript whitespace and locale-independent lowercasing.
      const space = String.raw`[\u0009-\u000d\u0020\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+`;
      const secondary = view.dedup.fallbackKey.map(part => typeof part === "string" ? complete(raw(part)) :
        `nullif(lower(trim(regexp_replace(normalize(${text(part.params.field)}), '${space}', ' ', 'g')) COLLATE "und-x-icu"),'')`);
      // Rank each distinct tuple once. Propagate the least primary rank across
      // both keys until stable, using one row per distinct pair per round.
      ctes.push(`keyed AS (SELECT *,dense_rank() OVER (ORDER BY ${partition(keys.map(complete))}) AS pk,
        dense_rank() OVER (ORDER BY ${partition(secondary)}) AS sk FROM ${from})`,
        `components AS (WITH RECURSIVE labels(pk,sk,grp,changed) AS (
          SELECT DISTINCT pk,sk,pk,true FROM keyed
          UNION ALL
          SELECT pk,sk,next_grp,bool_or(next_grp<>grp) OVER () FROM (
            SELECT pk,sk,grp,least(min(grp) OVER (PARTITION BY pk),min(grp) OVER (PARTITION BY sk)) AS next_grp
            FROM labels WHERE changed) step)
          SELECT pk,sk,grp FROM labels WHERE NOT changed)`);
      from = "keyed JOIN components USING (pk,sk)";
      group = "grp";
    }
    ctes.push(`ranked AS (SELECT *,row_number() OVER (PARTITION BY ${group} ORDER BY ${stamp}
      ${p.keep === "earliest" ? "ASC" : "DESC"} NULLS LAST,observed_at DESC,id DESC) AS duplicate FROM ${from})`,
      "unique_rows AS (SELECT * FROM ranked WHERE duplicate=1)");
    from = "unique_rows";
    if (p.order !== "input") order = `${stamp} ${p.order === "dateAsc" ? "ASC" : "DESC"} NULLS LAST,id DESC`;
  }
  if (view.dedupBeforeFilters) filterRows();
  return { args, bind, raw, text, numeric, date, options, from, ctes, order, dedup, appliedFilters };
}
export type ListingSql = ReturnType<typeof listingQuery>;

export function listingCountSql(q: ListingSql) {
  return `WITH ${q.ctes.join(",")} SELECT count(*)::int AS n FROM ${q.from}`;
}
