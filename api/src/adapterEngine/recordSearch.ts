import { allFieldsCompatible, latestIssueRecord, listingRecordParents, recordFields } from "./listingHistory.js";
import { bindingParents, recordArticleGuard, recordParents, transaction } from "./persistence.js";
import { RecordServiceError, type RecordPageQuery, type SearchFilter, type StoredAdapterRecord } from "./recordService.js";
import type { Definition } from "./types.js";
import { comparisons, containsSql, literalText } from "./recordFilters.js";

function filterColumn(field: Definition["fields"][number] | undefined, filter: SearchFilter) {
  if (field && ["number", "integer", "money"].includes(field.type) && typeof filter.value === "number" &&
      Object.hasOwn(comparisons, filter.op)) return "value_num";
  if (field && ["text", "enum"].includes(field.type) && literalText(filter.value) &&
      (filter.op === "contains" || filter.op === "eq")) return "value_text";
  throw new RecordServiceError(400, "Invalid typed record filter");
}

export function recordFilterSql(definition: Definition, filter: SearchFilter, bind: (v: unknown) => string, fields = recordFields) {
  const field = definition.fields.find(f => f.name === filter.field && f.filterable);
  if (filter.op === "in") {
    if (!field || !["text","enum"].includes(field.type) || !Array.isArray(filter.value) ||
        !filter.value.length || !filter.value.every(literalText)) throw new RecordServiceError(400,"Invalid typed record filter");
    return `(${fields}->>${bind(field.name)}::text)=ANY(${bind(filter.value)}::text[])`;
  }
  const column = filterColumn(field,filter);
  const key = bind(field.name), operand = bind(filter.value);
  const value = column === "value_num"
    ? `CASE WHEN jsonb_typeof(${fields}->${key}::text)='number' THEN (${fields}->${key}::text)::numeric
       WHEN jsonb_typeof(${fields}->${key}::text->'amount')='number' THEN (${fields}->${key}::text->'amount')::numeric END`
    : `(${fields}->>${key}::text)`;
  return filter.op === "contains" ? containsSql(value,operand) : `${value} ${comparisons[filter.op]} ${operand}`;
}

export function searchRecords(owner: string, page: RecordPageQuery, q?: string) {
  return transaction(async c => {
    await c.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const args: unknown[] = [owner];
    const bind = (value: unknown) => "$" + args.push(value);
    const where = ["r.user_id=$1", recordArticleGuard];
    let definition: Definition | undefined;
    let parents = listingRecordParents, fields = recordFields;
    if (page.feedId || page.bindingId) {
      const { rows: [pin] } = await c.query<{ id: string; definition: Definition; publish_mode: string; compatible: boolean }>(
        `SELECT b.id,v.definition,b.publish_mode,${allFieldsCompatible} AS compatible FROM ${bindingParents}
        WHERE b.user_id=$1 AND ($2::uuid IS NULL OR b.feed_id=$2) AND ($3::uuid IS NULL OR b.id=$3)`,
        [owner, page.feedId, page.bindingId]);
      if (!pin) {
        if (page.bindingId || !(await c.query("SELECT 1 FROM feeds WHERE user_id=$1 AND id=$2", [owner, page.feedId])).rowCount) return null;
        return {rows:[],total:0};
      }
      definition = pin.definition;
      if (pin.publish_mode === "item") parents = recordParents;
      if (pin.compatible) fields = "r.fields";
      where.push("r.binding_id=" + bind(pin.id));
    }
    if (parents === listingRecordParents) where.push(latestIssueRecord);
    if (q) {
      const term = bind(q);
      where.push(containsSql("public.adapter_search_text(r.fields,r.search_fields)",term));
    }
    if (page.since) where.push("r.observed_at>="+bind(page.since)+"::timestamptz");
    if (page.until) where.push("r.observed_at<"+bind(page.until)+"::timestamptz");
    for (const filter of page.filters ?? []) where.push(recordFilterSql(definition,filter,bind,fields));
    const {rows:[{total}]} = await c.query(`SELECT count(*)::int AS total FROM ${parents} WHERE ${where.join(" AND ")}`,args);
    const order = page.sort === "observed_at" ? "r.observed_at" : "r.created_at";
    if (page.after) where.push(`(${order},r.id)<(${bind(page.after.created_at)}::timestamptz,${bind(page.after.id)}::uuid)`);
    const rows = (await c.query<StoredAdapterRecord>(`SELECT r.id,r.feed_id,r.binding_id,r.user_id AS owner_id,
      f.user_id AS feed_owner_id,b.user_id AS binding_owner_id,
      to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
      to_char(r.observed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS observed_at,
      ${fields}->>'$canonicalUrl' AS canonical_url,
      coalesce((SELECT jsonb_object_agg(fact->>'name',${fields}->(fact->>'name')) FROM jsonb_array_elements(v.definition->'fields') fact
        WHERE fact->'filterable'='true'::jsonb AND fact->>'type' IN ('number','integer','money','text','enum','boolean','month','date')
          AND ${fields} ? (fact->>'name')), '{}'::jsonb) AS fields,
      left(coalesce(${fields}->>'title',''),500) AS title,left(coalesce(${fields}->>'description',''),2048) AS summary
      FROM ${parents} WHERE ${where.join(" AND ")} ORDER BY ${order} DESC,r.id DESC LIMIT ${bind(page.take)}`, args)).rows;
    return {rows,total};
  });
}
