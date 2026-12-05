import { bindingParents, latestIssueChild, recordArticleGuard, listingParents, transaction } from "./persistence.js";
import { RecordServiceError, type RecordPageQuery, type SearchFilter, type StoredAdapterRecord } from "./recordService.js";
import type { Definition } from "./types.js";
import { comparisons, containsSql } from "./recordFilters.js";

function filterColumn(field: Definition["fields"][number] | undefined, filter: SearchFilter) {
  if (field && ["number", "integer", "money"].includes(field.type) && typeof filter.value === "number" &&
      Object.hasOwn(comparisons, filter.op)) return "value_num";
  if (field && ["text", "enum"].includes(field.type) && typeof filter.value === "string" &&
      (filter.op === "contains" || filter.op === "eq")) return "value_text";
  throw new RecordServiceError(400, "Invalid typed record filter");
}

export function searchRecords(owner: string, page: RecordPageQuery, q?: string) {
  return transaction(async c => {
    await c.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const args: unknown[] = [owner];
    const bind = (value: unknown) => "$" + args.push(value);
    const where = ["r.user_id=$1", recordArticleGuard, latestIssueChild];
    let definition: Definition | undefined;
    if (page.feedId || page.bindingId) {
      const { rows: [pin] } = await c.query<{ id: string; definition: Definition }>(`SELECT b.id,v.definition FROM ${bindingParents}
        WHERE b.user_id=$1 AND ($2::uuid IS NULL OR b.feed_id=$2) AND ($3::uuid IS NULL OR b.id=$3)`,
        [owner, page.feedId, page.bindingId]);
      if (!pin) {
        if (page.bindingId || !(await c.query("SELECT 1 FROM feeds WHERE user_id=$1 AND id=$2", [owner, page.feedId])).rowCount) return null;
        return [];
      }
      definition = pin.definition;
      where.push("r.binding_id=" + bind(pin.id));
    }
    if (q) {
      const term = bind(q);
      where.push(`(${containsSql("r.fields->>'title'", term)} OR ${containsSql("r.fields->>'description'", term)})`);
    }
    for (const filter of page.filters ?? []) {
      const { field, op, value } = filter;
      const column = filterColumn(definition?.fields.find(f => f.name === field && f.filterable), filter);
      const operand = bind(value);
      const predicate = op === "contains" ? containsSql("s.value_text", operand) :
        `s.${column} ${comparisons[op]} ${operand}`;
      where.push(`EXISTS (SELECT 1 FROM adapter_record_observations o JOIN adapter_record_values s
        ON s.observation_id=o.id AND s.user_id=o.user_id AND s.binding_id=o.binding_id
        WHERE o.id=r.observation_id AND o.user_id=b.user_id AND o.binding_id=b.id AND o.definition_version_id=v.id
        AND s.filterable AND s.field_name=${bind(field)} AND ${predicate})`);
    }
    if (page.after) where.push(`(r.created_at,r.id)<(${bind(page.after.created_at)}::timestamptz,${bind(page.after.id)}::uuid)`);
    return (await c.query<StoredAdapterRecord>(`SELECT r.id,r.feed_id,r.binding_id,r.user_id AS owner_id,
      f.user_id AS feed_owner_id,b.user_id AS binding_owner_id,
      to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
      r.fields->>'$canonicalUrl' AS canonical_url,
      coalesce((SELECT jsonb_object_agg(fact->>'name',r.fields->(fact->>'name')) FROM jsonb_array_elements(v.definition->'fields') fact
        WHERE fact->'filterable'='true'::jsonb AND fact->>'type' IN ('number','integer','money','text','enum','boolean','month','date')
          AND r.fields ? (fact->>'name')), '{}'::jsonb) AS fields,
      left(coalesce(r.fields->>'title',''),500) AS title,left(coalesce(r.fields->>'description',''),2048) AS summary
      FROM ${listingParents} WHERE ${where.join(" AND ")} ORDER BY r.created_at DESC,r.id DESC LIMIT ${bind(page.take)}`, args)).rows;
  });
}
