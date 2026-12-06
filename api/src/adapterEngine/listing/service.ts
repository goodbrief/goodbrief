import { allFieldsCompatible, hasListingPopulation } from "../listingHistory.js";
import type { PoolClient } from "pg";
import { bindingParents, transaction } from "../persistence.js";
import { RecordServiceError } from "../recordService.js";
import { listingFields } from "../recordView.js";
import { usesListingResolver } from "../identity.js";
import { containsPolicyUrl } from "../urls.js";
import { normalizeNetwork } from "../network.js";
import type { Definition } from "../types.js";
import type { Row } from "../helpers/types.js";
import { chipLabels } from "./filters.js";
import { visibleStatistic } from "./statistics.js";
import { cardFor } from "./card.js";
import { cachedView } from "./cache.js";
import { listingBlocks, timeWindows, type StatisticBlock, type ListingPage, type ListingDefinition } from "./types.js";
import { aggregateBlocks, eligibility } from "./aggregate.js";
import { checkListingQuery, invalidQuery, listingQuery, type ListingQuery } from "./query.js";

interface Pin { id: string; binding_id: string; definition: Definition; publish_mode: string; feed_id: string; revision: string; compatible: boolean; today: string }
type Context = { c: PoolClient; owner: string; binding: string; pin: Pin; view: ListingDefinition; state: ListingQuery };

async function page({ c, owner, binding, pin, view, state }: Context): Promise<ListingPage> {
  await c.query("SET LOCAL jit = off");
  const q = listingQuery(owner, binding, pin, view, state, pin.today);
  const base = "WITH " + q.ctes.join(",") + " ";
  let total: number | undefined;
  const controls = [];
  for (const f of view.filters ?? []) {
    let options: string[] = [];
    let moreOptions = false;
    if (f.kind === "timeWindow") options = [...timeWindows];
    if (f.kind === "enum") {
      // A minimum-sample selector is based on the eligible population and current
      // time window, before narrowing to a single group or advanced range.
      const windows = view.filters.filter(f => f.kind === "timeWindow");
      const windowState = Object.fromEntries(windows.filter(w => state.filters && Object.hasOwn(state.filters, w.name))
        .map(w => [w.name, state.filters[w.name]]));
      const choices = f.minimumOptions
        ? listingQuery(owner, binding, pin, { ...view, filters: windows }, { filters: windowState, dedup: state.dedup, zone: state.zone }, pin.today)
        : listingQuery(owner, binding, pin, { ...view, dedup: undefined, filters: [] }, {}, pin.today);
      const key = choices.text(f.step.params.field);
      // When counts and choices use the same unfiltered population, count
      // the missing-key group as well and reuse the total for pagination.
      const countPopulation = total === undefined && q.from === "population" && !f.minimumOptions;
      const predicates = countPopulation ? [] : [key + " IS NOT NULL", ...(f.minimumOptions ? eligibility(choices) : [])];
      const res = await c.query(`WITH ${choices.ctes.join(",")} SELECT ${key} AS key
        ${countPopulation ? ",sum(count(*)) OVER ()::int AS total" : ""} FROM ${choices.from}
        ${predicates.length ? "WHERE " + predicates.join(" AND ") : ""} GROUP BY 1
        HAVING count(*)>=${choices.bind(f.minimumOptions ?? 1)} ORDER BY 1 NULLS LAST LIMIT 201`, choices.args);
      if (countPopulation) total = res.rows[0]?.total ?? 0;
      const keys = res.rows.map(row => row.key).filter(key => key !== null);
      moreOptions = keys.length > 200;
      options = keys.slice(0, 200).filter(key => !containsPolicyUrl(key));
    }
    controls.push({ name: f.name, kind: f.kind, label: f.label, chips: chipLabels(f, options), options, moreOptions });
  }
  total ??= (await c.query(base + "SELECT count(*)::int AS n FROM " + q.from, q.args)).rows[0].n as number;
  const raw = listingQuery(owner, binding, pin, { ...view, population: "observations", filters: [], dedup: undefined }, {}, pin.today);
  const rawTotal = view.population === "observations" && q.from === "population" ? total :
    (await c.query("WITH " + raw.ctes.join(",") + " SELECT count(*)::int AS n FROM population", raw.args)).rows[0].n;
  const pageSize = state.pageSize ?? 50, pages = Math.max(1, Math.ceil(total / pageSize));
  const pageNumber = Math.min(state.page ?? 1, pages);
  const sorts = pin.definition.fields.filter(f => f.filterable && f.display !== false && !["url", "urlList", "textList"].includes(f.type));
  let order = q.order;
  if (state.sort) {
    const f = sorts.find(f => f.name === state.sort.field);
    if (!f) invalidQuery();
    const expr = ["integer", "number", "money"].includes(f.type) ? q.numeric(f.name) : q.text(f.name);
    order = `${expr} ${state.sort.direction === "asc" ? "ASC" : "DESC"} NULLS LAST,id DESC`;
  }
  const cardKeys = new Set(["$canonicalUrl", ...Object.values(view.card).flat()]);
  const pairs = [...cardKeys].map(name => {
    const key = q.bind(name) + "::text";
    return key + ",fields->" + key;
  });
  // Project the card keys only for the visible slice, including on deep pages.
  const { rows } = await c.query(base + `SELECT jsonb_build_object(${pairs.join(",")}) AS fields FROM
    (SELECT fields FROM ${q.from} ORDER BY ${order} LIMIT ${q.bind(pageSize)} OFFSET ${q.bind((pageNumber - 1) * pageSize)}) visible`, q.args);
  const deps = { now: Date.now(), timeZone: state.zone ?? "UTC", network: pin.definition.network && normalizeNetwork(pin.definition.network) };
  const resolved = usesListingResolver(pin.definition);
  return {
    label: view.label, icon: view.icon ?? "list", filters: controls, appliedFilters: q.appliedFilters, dedup: q.dedup, dedupLabel: view.dedup?.label,
    search: !!view.searchFields?.length, sortFields: sorts.map(f => f.name), hasStatistics: listingBlocks(view).length > 0,
    total, rawTotal, page: pageNumber, pages, pageSize, cards: rows.map(({ fields }) => {
      const row: Row = listingFields(resolved ? { ...fields, $canonicalUrl: fields.$canonicalUrl ?? "" } : fields);
      // The scalar population projection flattens qualified money for other readers.
      if (view.card.price && fields[view.card.price] != null) row[view.card.price] = fields[view.card.price];
      return cardFor(view.card, row, deps);
    })
  };
}


async function statistics({ c, owner, binding, pin, view, state }: Context) {
  const blocks: StatisticBlock[] = [];
  const groups = new Map<string, { indices: number[]; comparison?: { field: string; value: string } }>();
  const definitions = listingBlocks(view);
  definitions.forEach((block, index) => {
    const selector = block.kind === "timeSeries" && view.filters?.find(f => f.name === block.comparisonFilter);
    const value = selector && state.filters?.[selector.name];
    const comparison = selector && selector.kind === "enum" && typeof value === "string" && value
      ? { field: selector.step.params.field, value } : undefined;
    const key = comparison ? selector.name : "";
    if (!groups.has(key)) groups.set(key, { indices: [], comparison });
    groups.get(key).indices.push(index);
  });
  // Each dashboard statement is planned for this request. Compiling its many
  // aggregate expressions can take longer than computing the statistics.
  if (groups.size) await c.query("SET LOCAL jit = off");
  for (const [skip, { indices, comparison }] of groups) {
    const q = listingQuery(owner, binding, pin, view, state, pin.today, skip);
    const advanced = !!state.q || view.filters?.some(f => ["contains", "range"].includes(f.kind) && q.appliedFilters[f.name] !== undefined);
    const result = await aggregateBlocks(c, q, indices.map(i => definitions[i]), advanced, comparison);
    indices.forEach((index, i) => { blocks[index] = result[i]; });
  }
  return blocks.filter((result, i) => visibleStatistic(definitions[i], result));
}

export function readReaderListing(owner: string, target: string | { feedId: string }, state: ListingQuery = {}, kind: "page" | "statistics" = "page") {
  checkListingQuery(state);
  if (kind === "statistics") {
    const { page: _page, pageSize: _size, sort: _sort, ...filters } = state;
    state = filters;
  }
  return transaction(async c => {
    const byBinding = typeof target === "string";
    const { rows: [pin] } = await c.query<Pin>(`SELECT v.id,v.definition,b.id AS binding_id,b.feed_id,b.publish_mode,b.listing_revision AS revision,${allFieldsCompatible} AS compatible,
      to_char(current_timestamp AT TIME ZONE $3,'YYYY-MM-DD') AS today FROM ${bindingParents}
      WHERE b.user_id=$1 AND ${byBinding ? "b.id" : "b.feed_id"}=$2 AND ${hasListingPopulation}
      FOR SHARE OF b`, [owner, byBinding ? target : target.feedId, state.zone || "UTC"]);
    const view = pin?.definition.view?.listing;
    if (!view) throw new RecordServiceError(404, "Listing unavailable");
    const binding = pin.binding_id;
    const context = { c, owner, binding, pin, view: { ...view, searchFields: view.searchFields ?? pin.definition.view.searchFields }, state };
    return cachedView(c, owner, binding, pin.id, pin.revision, { view: "listing-v4", kind, state, day: pin.today }, () =>
      kind === "page" ? page(context) : statistics(context));
  });
}
