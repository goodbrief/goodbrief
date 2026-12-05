import { compatibleSlot, hasListingPopulation, latestIssueRecord, listingRecords, observationFields, recordFields, versionInHistory } from "./listingHistory.js";
import type { PoolClient } from "pg";
import { displayMoney } from "./money.js";
import { trackerField } from "./embeddedDestination.js";
import { usesListingResolver } from "./identity.js";
import { limits } from "./limits.js";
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
export function listingFields(fields: RecordFields): ListingFields {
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
      AND ${hasListingPopulation}
    ORDER BY b.id`, [owner])).rows);
}

interface BindingPin { definition: Definition; id: string; publish_mode: string; has_history: boolean }

async function readPin(c: PoolClient, owner: string, bindingId: string) {
  await c.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const { rows: [pin] } = await c.query<BindingPin>(`SELECT v.id,v.definition,b.publish_mode,
    (b.listing_history - 'legacy' <> '{}'::jsonb) AS has_history FROM ${bindingParents}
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
    const key = param(name);
    joins.push(`${optional ? "LEFT JOIN" : "JOIN"} adapter_record_values ${alias} ON ${alias}.user_id=b.user_id
      AND ${alias}.binding_id=b.id AND ${alias}.observation_id=o.id AND ${alias}.field_name=${key} AND ${compatibleSlot(key)}
      AND (${alias}.filterable${pin.has_history ? " OR o.definition_version_id<>b.definition_version_id" : ""}) AND ${alias}.${column} IS NOT NULL`);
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
  const observationLink = `o.user_id=b.user_id AND o.binding_id=b.id AND ${versionInHistory("o")}`;
  const issue = pin.publish_mode === "issue";
  const population = latest
    ? `JOIN ${issue ? listingRecords : "adapter_records r"} ON ${recordLink} LEFT JOIN adapter_record_observations o ON ${observationLink}
        AND ${issue ? "(o.id=r.copy_observation_id OR (r.copy_observation_id IS NULL AND o.current_record_id=r.id))" : "o.current_record_id=r.id AND o.identity_key=r.identity_key"}`
    : `JOIN adapter_record_observations o ON ${observationLink} ${observationRecordJoin(issue)}`;
  if (latest && issue) predicates.push(latestIssueRecord);
  if (!latest) predicates.push("(o.identity_key IS NULL OR r.id IS NOT NULL)", "(o.current_record_id IS NULL OR o.current_record_id=r.id)");
  const fields = latest ? recordFields : observationFields;
  const listingIdentity = latest && issue ? `coalesce(o.identity_key,(SELECT link.identity_key FROM adapter_issue_copy_children link
    WHERE link.record_id=r.id AND link.user_id=r.user_id AND link.binding_id=r.binding_id AND link.representative),r.identity_key)` : row + ".identity_key";
  const select = `SELECT ${id},${listingIdentity} AS "identityKey",${fields} AS fields,
    to_char(${date} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "observedAt",${date}::text AS "exactDate",
    o.input_id AS "inputId",o.card_index AS "cardIndex",coalesce(o.definition_version_id,${latest ? "r.listing_version_id," : ""}v.id) AS "definitionVersionId" FROM ${bindingParents} ${population} ${joins.join(" ")}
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
