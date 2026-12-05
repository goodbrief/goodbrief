import type { ListingDefinition } from "./listing/types.js";
import type { PoolClient } from "pg";
import { RecordServiceError } from "./recordService.js";
import { displayMoney } from "./money.js";
import { trackerField } from "./embeddedDestination.js";
import { usesListingResolver } from "./identity.js";
import { listingLimits, limits } from "./limits.js";
import { normalizeNetwork } from "./network.js";
import { bindingParents, observationRecordJoin, recordArticleGuard, transaction } from "./persistence.js";
import { checkedValue, slotValue, valueColumns, type RecordFields } from "./recordValues.js";
import type { Definition, Value } from "./types.js";
import { comparisons, containsSql, literalText, type FilterOperator } from "./recordFilters.js";

export interface ViewQuery {
  population: "latestPerListing" | "observations";
  filters?: { field: string; op: FilterOperator; value: Value }[];
  sort?: { field: string; direction: "asc" | "desc" };
  limit?: number;
  after?: { value: Value | null; id: string };
}
interface PopulationRow {
  id: string; identityKey: string | null; fields: RecordFields; observedAt: string;
  inputId: string | null; cardIndex: number | null; definitionVersionId: string;
}
type DatabaseRow = PopulationRow & { exactDate: string };
type ListingFields = Record<string, string | number | { amount: number; currency: string }>;
export type ViewRow = Omit<PopulationRow, "fields"> & { fields: ListingFields; cursor: { value: Value | null; id: string } };

// C5 consumes scalar display values. Keep typed cursors independent of this projection.
function listingFields(fields: RecordFields): ListingFields {
  const result: ListingFields = Object.create(null);
  for (const [name, value] of Object.entries(fields)) {
    if (typeof value === "string" || typeof value === "number") result[name] = value;
    else if (typeof value === "boolean") result[name] = String(value);
    else if (value && !Array.isArray(value)) {
      const { amount, currency, qualifier } = value;
      if (qualifier) result[name] = displayMoney(value);
      else if (amount !== null) result[name] = { amount, currency };
    }
  }
  return result;
}

export function listListingBindings(owner: string) {
  return transaction(async c => (await c.query<{ bindingId: string; feedId: string }>(`SELECT b.id AS "bindingId", b.feed_id AS "feedId"
    FROM ${bindingParents}
    WHERE b.user_id=$1 AND jsonb_typeof(v.definition #> '{view,listing}')='object'
      AND EXISTS (SELECT 1 FROM adapter_records r
        WHERE r.user_id=b.user_id AND r.binding_id=b.id AND r.feed_id=b.feed_id AND ${recordArticleGuard} LIMIT 1)
    ORDER BY b.id`, [owner])).rows);
}

interface BindingPin { definition: Definition; id: string; publish_mode: string }

async function readPin(c: PoolClient, owner: string, bindingId: string) {
  await c.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const { rows: [pin] } = await c.query<BindingPin>(`SELECT v.id,v.definition,b.publish_mode FROM ${bindingParents}
    WHERE b.user_id=$1 AND b.id=$2`, [owner, bindingId]);
  return pin;
}

export function readListingPopulation(owner: string, bindingId: string, options: ViewQuery): Promise<ViewRow[]> {
  return transaction(async c => {
    const pin = await readPin(c, owner, bindingId);
    if (!pin) throw new Error("Binding unavailable");
    return readPopulationPage(c, owner, bindingId, pin, options);
  });
}

async function readPopulationPage(c: PoolClient, owner: string, bindingId: string, pin: BindingPin, options: ViewQuery): Promise<ViewRow[]> {
  const latest = options.population === "latestPerListing";
  const limit = options.limit ?? 100;
  if ((!latest && options.population !== "observations") || !Number.isInteger(limit) || limit < 1 || limit > limits.items ||
      (options.filters && (!Array.isArray(options.filters) || options.filters.length > 8))) throw new Error("Invalid record page");
  const args: unknown[] = [owner, bindingId, pin.id];
  const param = (value: unknown) => "$" + args.push(value);
  const predicates = ["b.user_id=$1", "b.id=$2", "v.id=$3", recordArticleGuard];
  const joins: string[] = [];
  const policy = pin.definition.network && normalizeNetwork(pin.definition.network);
  const tracker = trackerField(pin.definition);
  function declared(name: string) {
    const field = pin.definition.fields.find(f => f.name === name && f.filterable);
    if (!field) throw new Error("Expected a declared filterable field");
    return field;
  }
  function joinValue(name: string, optional: boolean) {
    const column = valueColumns[declared(name).type], alias = "s" + joins.length;
    joins.push(`${optional ? "LEFT JOIN" : "JOIN"} adapter_record_values ${alias} ON ${alias}.user_id=b.user_id
      AND ${alias}.binding_id=b.id AND ${alias}.observation_id=o.id AND ${alias}.field_name=${param(name)}
      AND ${alias}.filterable AND ${alias}.${column} IS NOT NULL`);
    return { expr: alias + "." + column, text: column === "value_text" };
  }
  function operand(name: string, raw: Value) {
    const field = declared(name);
    const slot = slotValue(field, checkedValue(field, raw, policy, tracker));
    if (slot === null) throw new Error("A numeric filter or cursor requires an amount");
    return param(slot);
  }
  for (const filter of options.filters ?? []) {
    const { expr, text } = joinValue(filter.field, false);
    if (filter.op === "contains") {
      if (!["text", "enum"].includes(declared(filter.field).type) || !literalText(filter.value)) throw new Error("Invalid record filter");
      predicates.push(containsSql(expr, param(filter.value)));
      continue;
    }
    if (!Object.hasOwn(comparisons, filter.op)) throw new Error("Invalid record filter");
    const bound = operand(filter.field, filter.value), op = comparisons[filter.op];
    if (text) {
      const prefixOp = op === "<" ? "<=" : op === ">" ? ">=" : op;
      predicates.push(`left(${expr},256) ${prefixOp} left(${bound},256) COLLATE "C"`);
    }
    predicates.push(`${expr} ${op} ${bound}`);
  }
  const row = latest ? "r" : "o";
  const date = row + ".observed_at", id = row + ".id";
  const sort = options.sort;
  if (sort && !["asc", "desc"].includes(sort.direction)) throw new Error("Invalid record sort");
  const { expr, text } = sort ? joinValue(sort.field, true) : { expr: date, text: false };
  const dir = sort?.direction === "asc" ? "ASC" : "DESC";
  if (options.after) {
    const cursor = options.after;
    if (typeof cursor.id !== "string" || cursor.id.length !== 36) throw new Error("Invalid record cursor");
    const tie = `${id} ${dir === "ASC" ? ">" : "<"} ${param(cursor.id)}::uuid`;
    if (cursor.value === null) predicates.push(`(${expr} IS NULL AND ${tie})`);
    else {
      if (!sort && (typeof cursor.value !== "string" || cursor.value.length > 64 || !Number.isFinite(Date.parse(cursor.value))))
        throw new Error("Invalid record date cursor");
      const bound = sort ? operand(sort.field, cursor.value) : param(cursor.value);
      predicates.push(`(${expr} IS NULL OR ${expr} ${dir === "ASC" ? ">" : "<"} ${bound} OR (${expr}=${bound} AND ${tie}))`);
    }
  }
  const recordLink = "r.user_id=b.user_id AND r.feed_id=b.feed_id AND r.binding_id=b.id";
  const observationLink = "o.user_id=b.user_id AND o.binding_id=b.id AND o.definition_version_id=v.id";
  const issue = pin.publish_mode === "issue";
  const population = latest
    ? `JOIN adapter_records r ON ${recordLink} LEFT JOIN adapter_record_observations o ON ${observationLink}
        AND o.current_record_id=r.id ${issue ? "" : "AND o.identity_key=r.identity_key"}`
    : `JOIN adapter_record_observations o ON ${observationLink} ${observationRecordJoin(issue)}`;
  if (!latest) predicates.push("(o.identity_key IS NULL OR r.id IS NOT NULL)", "(o.current_record_id IS NULL OR o.current_record_id=r.id)");
  if (latest && issue) predicates.push(`(o.id IS NULL OR NOT EXISTS (
    SELECT 1 FROM adapter_record_observations newer WHERE newer.user_id=o.user_id AND newer.binding_id=o.binding_id
      AND newer.definition_version_id=o.definition_version_id AND newer.identity_key=o.identity_key
      AND (newer.observed_at,newer.card_index,newer.observation_key) > (o.observed_at,o.card_index,o.observation_key)))`);
  const fields = latest ? "r.fields" : "o.fields || coalesce(o.resolution,'{}')";
  const select = `SELECT ${id},${latest && issue ? "coalesce(o.identity_key,r.identity_key)" : row + ".identity_key"} AS "identityKey",${fields} AS fields,
    to_char(${date} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "observedAt",${date}::text AS "exactDate",
    o.input_id AS "inputId",o.card_index AS "cardIndex",v.id AS "definitionVersionId" FROM ${bindingParents} ${population} ${joins.join(" ")}
    WHERE ${predicates.join(" AND ")}`;
  function page(rows: DatabaseRow[], missing = false): ViewRow[] {
    const resolver = usesListingResolver(pin.definition);
    return rows.map(({ exactDate, ...row }) => ({ ...row, fields: listingFields(resolver
      ? { $canonicalUrl: "", ...row.fields } : row.fields), cursor: {
      id: row.id, value: missing ? null : sort ? row.fields[sort.field] : exactDate,
    } }));
  }
  const size = "$" + (args.length + 1);
  const order = `${text ? `left(${expr},256) ${dir},` : ""}${expr} ${dir},${id} ${dir}`;
  if (!sort) return page((await c.query<DatabaseRow>(`${select} ORDER BY ${order} LIMIT ${size}`, [...args, limit])).rows);

  // The non-null stream can start at the typed index. Seek the missing-value
  // tail only if the first stream did not fill the page, in the same snapshot.
  const present = options.after?.value === null ? [] : (await c.query<DatabaseRow>(
    `${select} AND ${expr} IS NOT NULL ORDER BY ${order} LIMIT ${size}`, [...args, limit])).rows;
  if (present.length === limit) return page(present);
  const missing = await c.query<DatabaseRow>(`${select} AND ${expr} IS NULL ORDER BY ${id} ${dir} LIMIT ${size}`,
    [...args, limit - present.length]);
  return page(present).concat(page(missing.rows, true));
}

// Only send inputs used by the pinned layout. A hidden identity/date can still be
// needed for deduplication. Resolver-backed cards use the server-owned URL.
function readerFields(view: ListingDefinition, resolvedLinks: boolean) {
  const { link, ...card } = view.card;
  const fields = new Set<string>(Object.values(card).flat());
  fields.add("$canonicalUrl");
  if (link && !resolvedLinks) fields.add(link);
  function add(step: { params: object }) {
    const p = step.params;
    if ("field" in p && typeof p.field === "string") fields.add(p.field);
    if ("dateField" in p && typeof p.dateField === "string") fields.add(p.dateField);
    if ("fallbackField" in p && typeof p.fallbackField === "string") fields.add(p.fallbackField);
  }
  for (const filter of view.filters ?? []) add(filter.step);
  if (view.dedup) {
    add(view.dedup.step);
    for (const name of view.dedup.step.params.fields) fields.add(name);
  }
  for (const block of view.statistics ?? []) {
    if ("group" in block) add(block.group);
    if ("measure" in block) add(block.measure);
    if ("measures" in block) block.measures.forEach(m => add(m.step));
    if ("bins" in block) add(block.bins);
  }
  return fields;
}

// Keep all keyset reads in one snapshot so publication during a read cannot skew totals.
export function readReaderListing(owner: string, bindingId: string) {
  return transaction(async c => {
    const pin = await readPin(c, owner, bindingId);
    const listing = pin?.definition.view?.listing;
    if (!listing) throw new RecordServiceError(404, "Listing unavailable");
    const network = pin.definition.network && normalizeNetwork(pin.definition.network);
    const visible = readerFields(listing, usesListingResolver(pin.definition));
    const records: ListingFields[] = [];
    let chars = 0;
    let after: ViewQuery["after"];
    const limit = 100;
    for (;;) {
      const rows = await readPopulationPage(c, owner, bindingId, pin, { population: "latestPerListing", limit, after });
      for (const row of rows) {
        const fields: ListingFields = Object.create(null);
        for (const [key, value] of Object.entries(row.fields)) {
          if (!visible.has(key)) continue;
          fields[key] = value;
          if (typeof value === "string") {
            if (value.length > limits.value) throw new RecordServiceError(413, "Listing exceeds the reader limit");
            chars += value.length;
          }
        }
        records.push(fields);
        if (records.length > listingLimits.records || chars > listingLimits.text) {
          throw new RecordServiceError(413, "Listing exceeds the reader limit");
        }
      }
      if (rows.length < limit) break;
      after = rows[rows.length - 1].cursor;
    }
    if (!records.length) throw new RecordServiceError(404, "Listing unavailable");
    return { listing, network: network && { allowedOrigins: network.allowedOrigins, pathPrefixes: network.pathPrefixes }, records };
  });
}
