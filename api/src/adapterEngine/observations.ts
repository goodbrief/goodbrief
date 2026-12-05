import type { ClientBase } from "pg";
import { limits } from "./limits.js";
import { bindingParents, observationRecordJoin, recordArticleGuard, runnable, transaction } from "./persistence.js";
import { checkedValue, typedFields, type RecordFields } from "./recordValues.js";
import { normalizeNetwork } from "./network.js";
import { projectCurrent, projectIssue } from "./recordProjection.js";
import type { Definition, Value } from "./types.js";
import { digestParts, identity, observationKey, sourceField } from "./identity.js";

export interface RecordBinding {
  binding_id: string; feed_id: string; definition_version_id: string; definition: Definition;
  publish_mode: "item" | "issue"; include_in_search: boolean;
}

export async function lockRecordBinding(c: ClientBase, owner: string, binding: string) {
  const { rows: [row] } = await c.query<RecordBinding & { enabled: boolean }>(`SELECT b.id AS binding_id,b.feed_id,b.definition_version_id,
    b.publish_mode,b.include_in_search,v.definition,(b.mode='active' AND ${runnable}) AS enabled FROM ${bindingParents}
    WHERE b.user_id=$1 AND b.id=$2 FOR UPDATE OF b FOR SHARE OF d,f`, [owner, binding]);
  if (!row) throw new Error("Binding unavailable");
  return row;
}

export interface Observation {
  fields: RecordFields; identityKey: string | null; observedAt: string; inputId: string; cardIndex: number;
  copiedCanonicalUrl?: string;
}

// Called with the owned binding locked for the entire transaction. Only a new delivery can add values.
// A queued delivery can finish on an earlier pin. A copy always uses the current pin.
export async function saveObservations(c: ClientBase, owner: string, binding: RecordBinding, observations: Observation[], copied = false) {
  if (observations.length > limits.items) throw new Error("Observation batch too large");
  const values = typedFields(binding.definition);
  const def = binding.definition;
  const names = def.identity.fields ?? [sourceField(def)];
  const rows = observations.map(o => {
    const complete = names.every(name => Object.hasOwn(o.fields, name));
    const expected = complete ? identity(names, o.fields) : null;
    if (expected !== o.identityKey || (!complete && !def.identity.source)) throw new Error("Invalid record identity");
    const observation_key = observationKey(binding.feed_id, o.inputId, o.cardIndex, copied);
    return { observation_key, input_id: o.inputId, card_index: o.cardIndex, fields: o.fields,
      identity_key: o.identityKey, observed_at: o.observedAt, slots: values(o.fields),
      resolution: copied && o.copiedCanonicalUrl ? { listingId: o.fields.listingId, $canonicalUrl: o.copiedCanonicalUrl } : undefined };
  });
  const result = await c.query<{ count: number; keys: string[] }>(`WITH input AS MATERIALIZED (
    SELECT * FROM jsonb_to_recordset($4) AS x(observation_key text,input_id text,card_index int,identity_key text,
      fields jsonb,observed_at timestamptz,slots jsonb,resolution jsonb)
  ), saved AS (
    INSERT INTO adapter_record_observations(user_id,binding_id,definition_version_id,observation_key,input_id,card_index,
      identity_key,observed_at,fields,copied,resolution)
    SELECT b.user_id,b.id,source.id,x.observation_key,x.input_id,x.card_index,x.identity_key,x.observed_at,x.fields,$5,x.resolution
    FROM ${bindingParents} JOIN adapter_definition_versions source ON source.user_id=b.user_id
      AND source.definition_id=d.id AND source.version<=v.version AND source.id=$3
    CROSS JOIN input x WHERE b.user_id=$1 AND b.id=$2 AND (NOT $5 OR source.id=v.id)
    ON CONFLICT (user_id,binding_id,observation_key) DO NOTHING
    RETURNING user_id,binding_id,id,observation_key,identity_key
  ), slots AS (
    INSERT INTO adapter_record_values(user_id,binding_id,observation_id,field_name,filterable,value_text,value_num,currency,qualifier,value_date,value_bool)
    SELECT o.user_id,o.binding_id,o.id,s.* FROM saved o JOIN input x USING (observation_key)
    CROSS JOIN LATERAL jsonb_to_recordset(x.slots) AS s(field_name text,filterable boolean,value_text text,
      value_num numeric,currency text,qualifier text,value_date date,value_bool boolean)
  ), affected AS (
    SELECT identity_key FROM saved
    UNION ALL
    SELECT o.identity_key FROM input x JOIN adapter_record_observations o USING (observation_key)
      WHERE NOT $5 AND o.user_id=$1 AND o.binding_id=$2 AND o.definition_version_id=$3
  ) SELECT (SELECT count(*)::int FROM saved) AS count,ARRAY(SELECT DISTINCT identity_key FROM affected
    WHERE identity_key IS NOT NULL) AS keys`, [owner, binding.binding_id, binding.definition_version_id, JSON.stringify(rows), copied]);
  return result.rows[0];
}

// A copy may append to a previous import. Replacing a live A2 record could lose
// an article or a pre-migration snapshot that rollback cannot reconstruct.
export async function checkCopyTargets(c: ClientBase, owner: string, binding: string, keys: string[]) {
  const conflict = await c.query(`SELECT 1 FROM adapter_records r WHERE r.user_id=$1 AND r.binding_id=$2
    AND r.identity_key=ANY($3::text[]) AND (r.article_id IS NOT NULL OR NOT EXISTS
      (SELECT 1 FROM adapter_record_observations o WHERE o.user_id=r.user_id AND o.binding_id=r.binding_id
        AND o.current_record_id=r.id AND o.copied))
    UNION ALL SELECT 1 FROM adapter_record_observations o WHERE o.user_id=$1 AND o.binding_id=$2
      AND o.identity_key=ANY($3::text[]) AND NOT o.copied AND o.current_record_id IS NOT NULL LIMIT 1`, [owner, binding, keys]);
  if (conflict.rowCount) throw new Error("Copy conflicts with an existing record");
}

// The caller holds the binding lock. Keep the extracted snapshot and index the verified
// scalar separately. Replays attach only observations which still lack an identity.
export async function attachIdentities(c: ClientBase, owner: string, binding: RecordBinding, name: string,
  values: { observation_key: string; identity_key: string; value: Value; canonical_url?: string }[]) {
  if (!values.length) return [];
  const field = binding.definition.fields.find(f => f.name === name);
  const result = await c.query<{ identity_key: string }>(`WITH input AS (
    SELECT * FROM jsonb_to_recordset($4) AS x(observation_key text,identity_key text,value jsonb,canonical_url text)
  ), attached AS (
    UPDATE adapter_record_observations o SET identity_key=x.identity_key,resolution=jsonb_strip_nulls(
      jsonb_build_object($5::text,x.value,'$canonicalUrl',x.canonical_url))
    FROM input x WHERE o.user_id=$1 AND o.binding_id=$2 AND o.definition_version_id=$3
      AND o.observation_key=x.observation_key AND o.identity_key IS NULL
    RETURNING o.user_id,o.binding_id,o.id,x.value,x.identity_key
  ), slots AS (INSERT INTO adapter_record_values(user_id,binding_id,observation_id,field_name,filterable,value_text,value_num)
    SELECT user_id,binding_id,id,$5,$6,CASE WHEN jsonb_typeof(value)='string' THEN value #>> '{}' END,
      CASE WHEN jsonb_typeof(value)='number' THEN (value #>> '{}')::numeric END FROM attached)
    SELECT DISTINCT identity_key FROM attached`,
    [owner, binding.binding_id, binding.definition_version_id, JSON.stringify(values), name, field.filterable === true]);
  return result.rows.map(row => row.identity_key);
}

// The original observation remains immutable except for attaching its resolved identity.
// A conflicting second resolution fails without moving either listing.
export function resolveObservation(owner: string, bindingId: string, id: string, resolved: Value) {
  return transaction(async c => {
    const binding = await lockRecordBinding(c, owner, bindingId);
    if (!binding.enabled) throw new Error("Binding inactive");
    if (!binding.definition.identity.source) throw new Error("Expected a source identity");
    const name = sourceField(binding.definition);
    const field = binding.definition.fields.find(f => f.name === name);
    const value = checkedValue(field, resolved, binding.definition.network && normalizeNetwork(binding.definition.network));
    const key = identity([name], { [name]: value });
    const params = [owner, bindingId, id, binding.definition_version_id];
    const { rows: [o] } = await c.query(`SELECT o.identity_key,o.copied,o.input_id,o.observation_key FROM adapter_record_observations o
      JOIN feed_adapter_bindings b ON b.id=o.binding_id AND b.user_id=o.user_id
      ${observationRecordJoin(binding.publish_mode === "issue")}
      WHERE o.user_id=$1 AND o.binding_id=$2 AND o.id=$3 AND o.definition_version_id=$4
      AND (o.current_record_id IS NULL OR o.current_record_id=r.id)
      AND (o.identity_key IS NULL OR (r.id IS NOT NULL AND ${recordArticleGuard})) FOR UPDATE OF o`, params);
    if (!o || (o.identity_key && o.identity_key !== key)) throw new Error("Observation unavailable");
    if (o.identity_key) return;
    if (o.copied) await checkCopyTargets(c, owner, bindingId, [key]);
    await attachIdentities(c, owner, binding, name, [{ observation_key: o.observation_key, identity_key: key, value }]);
    if (binding.publish_mode === "issue" && !o.copied) {
      // Historical inputs without a message ID use the run's stored idempotency digest.
      const { rows: runs } = await c.query(`SELECT id,started_at::text,checkpoint #>> '{input,subject}' AS subject
        FROM adapter_runs WHERE user_id=$1 AND binding_id=$2 AND checkpoint->>'versionId'=$3 AND checkpoint ? 'issueArticleId'
        AND idempotency_key=ANY($4::text[]) AND coalesce(checkpoint->>'inputId',checkpoint #>> '{input,inputId}',idempotency_key)=$5`,
        [owner, bindingId, binding.definition_version_id, [digestParts(bindingId, o.input_id), o.input_id], o.input_id]);
      if (runs.length !== 1) throw new Error("Issue unavailable");
      const [run] = runs;
      await projectIssue(c, owner, binding, { id: run.id, inputId: o.input_id, published: true, subject: run.subject, startedAt: run.started_at });
    } else {
      await projectCurrent(c, owner, binding, [key], { publishArticles: !o.copied });
    }
  });
}
