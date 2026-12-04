import type { PoolClient } from "pg";
import { adapterEngineMode } from "../lib/cloudResources.js";
import { acquireBoundedClient } from "../lib/boundedReadDb.js";

export function requireEngine() {
  const mode = adapterEngineMode();
  if (mode === "off") throw new Error("Adapter ingestion is disabled");
  return mode;
}

export async function transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  requireEngine();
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
export const recordParents = `adapter_records r JOIN (${bindingParents})
  ON b.id=r.binding_id AND b.user_id=r.user_id AND b.feed_id=r.feed_id`;
export const recordArticleGuard = `(r.article_id IS NULL OR EXISTS (SELECT 1 FROM articles a
  WHERE a.id=r.article_id AND a.feed_id=r.feed_id AND a.user_id=r.user_id))`;
