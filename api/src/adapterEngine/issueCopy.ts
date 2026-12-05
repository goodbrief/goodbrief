import type { ClientBase } from "pg";
import { identity, sourceField } from "./identity.js";
import type { RecordBinding } from "./observations.js";
import { recordArticleGuard } from "./persistence.js";

// C1 issue children have a delivery-scoped digest but no observation to supply the
// listing key. Index their stored identity fields once per operator transaction.
export async function indexLegacyIssueChildren(c: ClientBase, owner: string, binding: RecordBinding) {
  const fields = binding.definition.identity.fields ?? [sourceField(binding.definition)];
  await c.query("CREATE TEMP TABLE copy_issue_legacy (key text, id uuid, PRIMARY KEY(key,id)) ON COMMIT DROP");
  await c.query(`DECLARE legacy_children NO SCROLL CURSOR FOR
    SELECT r.id,r.identity_key,(SELECT jsonb_object_agg(key,value) FROM jsonb_each(r.fields) WHERE key=ANY($4)) AS fields
    FROM adapter_records r WHERE r.user_id=$1 AND r.binding_id=$2 AND r.feed_id=$3
      AND NOT EXISTS (SELECT FROM adapter_record_observations o WHERE o.current_record_id=r.id)`,
    [owner, binding.binding_id, binding.feed_id, fields]);
  for (;;) {
    const { rows } = await c.query("FETCH FORWARD 50 FROM legacy_children");
    if (!rows.length) break;
    const legacy = rows.flatMap(row => {
      if (!row.fields || !fields.every(name => Object.hasOwn(row.fields, name))) return [];
      const key = identity(fields, row.fields);
      return key === row.identity_key ? [] : [{ key, id: row.id }];
    });
    if (legacy.length) await c.query("INSERT INTO pg_temp.copy_issue_legacy SELECT * FROM jsonb_to_recordset($1) x(key text,id uuid)", [JSON.stringify(legacy)]);
  }
  await c.query("CLOSE legacy_children");
}

// Under the binding lock, attach copied sightings to the newest physical live child.
// Its own fields and live observation pointer continue to describe the published issue.
export async function attachIssueCopies(c: ClientBase, owner: string, binding: RecordBinding, keys: string[], legacy = false) {
  if (!keys.length) return keys;
  const params = [owner, binding.binding_id, binding.feed_id, keys];
  const { rows: attached } = await c.query(`WITH candidates AS (
    SELECT identity_key,current_record_id AS id,card_index,observation_key
    FROM adapter_record_observations WHERE user_id=$1 AND binding_id=$2 AND NOT copied
      AND current_record_id IS NOT NULL AND identity_key=ANY($4)
    UNION ALL SELECT identity_key,record_id,NULL::integer,NULL::text FROM adapter_issue_copy_children
      WHERE user_id=$1 AND binding_id=$2 AND identity_key=ANY($4)
    ${legacy ? "UNION ALL SELECT key,id,NULL::integer,NULL::text FROM pg_temp.copy_issue_legacy WHERE key=ANY($4)" : ""}
  ), children AS MATERIALIZED (
    SELECT DISTINCT ON (x.id) x.identity_key,x.id,r.observed_at,x.card_index,x.observation_key,${recordArticleGuard} AS owned
    FROM candidates x CROSS JOIN LATERAL (
      SELECT identity_key,user_id,binding_id,feed_id,article_id,observed_at FROM adapter_records WHERE id=x.id LIMIT 1
    ) r WHERE r.user_id=$1 AND r.binding_id=$2 AND r.feed_id=$3 AND r.identity_key<>x.identity_key
    ORDER BY x.id,x.card_index DESC NULLS LAST,x.observation_key DESC NULLS LAST
  ), heads AS MATERIALIZED (
    SELECT k.identity_key,h.id FROM (SELECT DISTINCT identity_key FROM children) k CROSS JOIN LATERAL (
      SELECT id FROM adapter_record_observations WHERE user_id=$1 AND binding_id=$2 AND identity_key=k.identity_key AND copied
      ORDER BY observed_at DESC,card_index DESC,observation_key DESC LIMIT 1
    ) h
  ), members AS (
    SELECT c.*,h.id AS copy_head_id,row_number() OVER(PARTITION BY c.identity_key ORDER BY
      c.observed_at DESC,c.card_index DESC NULLS LAST,c.observation_key DESC NULLS LAST,c.id DESC)=1 AS representative
    FROM children c JOIN heads h USING(identity_key)
  ), linked AS (
    INSERT INTO adapter_issue_copy_children AS link(user_id,binding_id,identity_key,record_id,copy_head_id,representative)
    SELECT $1,$2,identity_key,id,copy_head_id,representative FROM members WHERE owned
    ON CONFLICT (record_id) DO UPDATE SET copy_head_id=excluded.copy_head_id,representative=excluded.representative
    WHERE link.user_id=$1 AND link.binding_id=$2 AND link.identity_key=excluded.identity_key
      AND (link.copy_head_id,link.representative) IS DISTINCT FROM (excluded.copy_head_id,excluded.representative)
  ) SELECT m.identity_key,m.owned,r.id AS standalone FROM (
    SELECT identity_key,bool_and(owned) AS owned FROM members GROUP BY identity_key
  ) m LEFT JOIN adapter_records r ON r.feed_id=$3 AND r.identity_key=m.identity_key AND r.user_id=$1 AND r.binding_id=$2`, params);
  if (!attached.length) return keys;
  if (attached.some(row => !row.owned)) throw new Error("Record unavailable");
  // A live issue may arrive after a copy, or an older tool may have created a standalone head.
  const standalone = attached.map(row => row.standalone).filter(Boolean);
  if (standalone.length) {
    const removed = await c.query(`DELETE FROM adapter_records r WHERE r.user_id=$1 AND r.binding_id=$2 AND r.feed_id=$3
      AND r.id=ANY($4) AND r.article_id IS NULL AND r.copy_live_head IS NULL AND EXISTS (
        SELECT FROM adapter_record_observations o WHERE o.user_id=r.user_id AND o.binding_id=r.binding_id
          AND o.current_record_id=r.id AND o.copied AND o.record_only AND o.identity_key=r.identity_key)`, [...params.slice(0, 3), standalone]);
    if (removed.rowCount !== standalone.length) throw new Error("Cannot detach published record");
  }
  const collisions = new Set(attached.map(row => row.identity_key));
  return keys.filter(key => !collisions.has(key));
}
