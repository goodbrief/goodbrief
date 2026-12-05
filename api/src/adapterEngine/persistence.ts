import type { PoolClient } from "pg";
import { acquireBoundedClient } from "../lib/boundedReadDb.js";

export async function transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await acquireBoundedClient();
  let discard = false;
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL statement_timeout = '10s'");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { discard = true; }
    throw error;
  } finally {
    client.release(discard);
  }
}

// All ancestry must be intact, including the existing feed (whose PK is id alone).
export const bindingParents = `feed_adapter_bindings b
  JOIN feeds f ON f.id=b.feed_id AND f.user_id=b.user_id
  JOIN adapter_definition_versions v ON v.id=b.definition_version_id AND v.user_id=b.user_id
  JOIN adapter_definitions d ON d.id=v.definition_id AND d.user_id=b.user_id`;
export const runnable = `b.paused_at IS NULL AND d.status='active' AND d.kind=f.feed_type
  AND EXISTS (SELECT 1 FROM profiles p WHERE p.user_id=b.user_id AND p.approved AND p.signup_rejected_at IS NULL)
  AND (f.extraction_config->'paused') IS DISTINCT FROM 'true'::jsonb`;
// The physical issue child and its live card describe the published issue forever.
// Expose the winning snapshot under the child's ID. Typed filters must use the same
// observation as the displayed fields. An equal timestamp belongs to the live card.
export const listingParents = `adapter_records physical JOIN (${bindingParents})
  ON physical.binding_id=b.id AND physical.user_id=b.user_id AND physical.feed_id=b.feed_id
  LEFT JOIN LATERAL (
    SELECT id,user_id,binding_id,identity_key,observed_at,card_index,observation_key
    FROM adapter_record_observations WHERE current_record_id=physical.id LIMIT 1
  ) live ON live.user_id=b.user_id AND live.binding_id=b.id
  LEFT JOIN adapter_issue_copy_children link ON b.publish_mode='issue' AND link.record_id=physical.id
    AND link.user_id=b.user_id AND link.binding_id=b.id
  LEFT JOIN LATERAL (
    SELECT id,user_id,binding_id,identity_key,observed_at,fields,resolution,copied
    FROM adapter_record_observations WHERE id=link.copy_head_id LIMIT 1
  ) copy ON link.representative
    AND copy.user_id=b.user_id AND copy.binding_id=b.id AND copy.identity_key=link.identity_key AND copy.copied
  CROSS JOIN LATERAL (
    SELECT physical.id,physical.user_id,physical.binding_id,physical.feed_id,physical.article_id,physical.created_at,
      coalesce(live.identity_key,link.identity_key,physical.identity_key) AS identity_key,
      CASE WHEN copy.observed_at>physical.observed_at THEN copy.id ELSE live.id END AS observation_id,
      CASE WHEN copy.observed_at>physical.observed_at THEN copy.fields || coalesce(copy.resolution,'{}') ELSE physical.fields END AS fields,
      greatest(copy.observed_at,physical.observed_at) AS observed_at
  ) r`;

// Suppress earlier children of the same listing before search, filtering or paging.
// Both copy-only and pre-observation records can be read without a live pointer.
export const latestIssueChild = `(link.representative IS DISTINCT FROM false AND (b.publish_mode<>'issue' OR live.id IS NULL OR NOT EXISTS (
  SELECT FROM adapter_record_observations n WHERE n.user_id=b.user_id AND n.binding_id=b.id
    AND n.identity_key=live.identity_key AND n.current_record_id IS NOT NULL AND NOT n.copied
    AND (n.observed_at,n.card_index,n.observation_key)>(live.observed_at,live.card_index,live.observation_key))))`;
export const recordParents = `adapter_records r JOIN (${bindingParents})
  ON b.id=r.binding_id AND b.user_id=r.user_id AND b.feed_id=r.feed_id`;
export const recordArticleGuard = `(r.article_id IS NULL OR EXISTS (SELECT 1 FROM articles a
  WHERE a.id=r.article_id AND a.feed_id=r.feed_id AND a.user_id=r.user_id))`;

// A live issue child is keyed by delivery as well as listing. Its winning card points
// to the child; other observations of that listing in the delivery share the child.
export function observationRecordJoin(issue: boolean) {
  const owned = "r.user_id=o.user_id AND r.binding_id=o.binding_id AND r.feed_id=b.feed_id";
  if (!issue) return `LEFT JOIN adapter_records r ON ${owned} AND r.identity_key=o.identity_key`;
  return `LEFT JOIN LATERAL (
    SELECT w.current_record_id FROM adapter_record_observations w
    WHERE NOT o.copied AND w.user_id=o.user_id AND w.binding_id=o.binding_id AND w.definition_version_id=o.definition_version_id
      AND w.identity_key=o.identity_key AND w.observed_at=o.observed_at AND w.input_id=o.input_id
      AND NOT w.copied AND w.current_record_id IS NOT NULL LIMIT 1
  ) child ON true LEFT JOIN adapter_issue_copy_children lineage ON o.copied AND lineage.user_id=o.user_id
    AND lineage.binding_id=o.binding_id AND lineage.identity_key=o.identity_key AND lineage.representative
    LEFT JOIN adapter_records r ON ${owned}
    AND (r.id=child.current_record_id OR (o.copied AND (r.id=lineage.record_id OR (lineage.record_id IS NULL AND r.identity_key=o.identity_key))))`;
}
