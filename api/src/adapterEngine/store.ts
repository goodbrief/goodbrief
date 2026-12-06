import { canonicalJson } from "./canonicalJson.js";
import { createHash } from "node:crypto";
import type { Context } from "hono";
import { internalRequestOwner } from "../lib/internalUserRequest.js";
import type { PoolClient } from "pg";
import { query, queryOne } from "../lib/db.js";
import { bindingParents, recordParents, recordArticleGuard, runnable, transaction } from "./persistence.js";
import type { Definition } from "./types.js";
import { validateDefinition } from "./validate.js";

export { upsertRecords } from "./publication.js";

export async function appendAudit(client: PoolClient, owner: string, definitionId: string, action: string, digest: string | null) {
  const result = await client.query(`INSERT INTO adapter_audit_events (user_id,definition_id,actor,action,digest)
    SELECT user_id,id,user_id,$3,$4 FROM adapter_definitions WHERE user_id=$1 AND id=$2`,
    [owner, definitionId, action, digest]);
  if (!result.rowCount) throw new Error("Definition unavailable");
}
export function audit(owner: string, definitionId: string, action: string, digest: string | null = null) {
  return transaction(client => appendAudit(client, owner, definitionId, action, digest));
}

export function createDefinition(owner: string, name: string, kind: Definition["kind"]): Promise<string> {
  return transaction(async client => {
    const { rows: [row] } = await client.query(`INSERT INTO adapter_definitions(user_id,name,kind)
      VALUES ($1,$2,$3) RETURNING id`, [owner, name, kind]);
    await appendAudit(client, owner, row.id, "create", null);
    return row.id;
  });
}

// Receipt consumption, version CAS and optional feed binding share one commit.
function inTransaction<T>(client: PoolClient | undefined, work: (c: PoolClient) => Promise<T>) {
  return client ? work(client) : transaction(work);
}

export async function saveVersion(owner: string, definitionId: string, expectedBase: number, value: unknown, client?: PoolClient) {
  if (!Number.isSafeInteger(expectedBase) || expectedBase < 0 || expectedBase >= 2_147_483_647)
    throw new Error("Invalid expected base version");
  const definition = validateDefinition(value);
  const json = canonicalJson(definition);
  if (Buffer.byteLength(json) > 256 * 1024) throw new Error("Definition exceeds storage limit");
  const digest = createHash("sha256").update(json).digest("hex");
  return inTransaction(client, async client => {
    const { rows: [d] } = await client.query(`SELECT current_version_id FROM adapter_definitions
      WHERE id=$2 AND user_id=$1 AND kind=$3 AND status <> 'archived' FOR UPDATE`, [owner, definitionId, definition.kind]);
    if (!d) throw new Error("Definition unavailable");
    const { rows: [v] } = await client.query(`INSERT INTO adapter_definition_versions
      (user_id,definition_id,version,definition,digest,created_by)
      SELECT $1,$2,$3::int+1,$4,$5,$1 WHERE $3=COALESCE((SELECT version FROM adapter_definition_versions
        WHERE id=$6 AND user_id=$1 AND definition_id=$2),0) RETURNING id,version,digest`,
      [owner, definitionId, expectedBase, json, digest, d.current_version_id]);
    if (!v) throw new Error("Definition base version conflict");
    await client.query("UPDATE adapter_definitions SET current_version_id=$3,updated_at=now() WHERE id=$2 AND user_id=$1",
      [owner, definitionId, v.id]);
    await appendAudit(client, owner, definitionId, "save_version", digest);
    return v as { id: string; version: number; digest: string };
  });
}

// The session is established by requireAuth. MCP delegation also passes requireAuth,
// so explicitly reject its in-process capability as well as cron credentials.
export interface BindingApproval {
  confirmed: true; feedId: string; versionId: string;
  mode: "shadow" | "active"; publishMode: "item" | "items" | "issue"; includeInSearch: boolean;
}
export async function bindFeed(owner: string, approval: BindingApproval, session: Context, client?: PoolClient): Promise<string> {
  if (approval.confirmed !== true || !owner || session.get("userId") !== owner ||
    session.get("isCron") !== false || internalRequestOwner(session.req.raw))
    throw new Error("Owner confirmation required");
  return inTransaction(client, c => persistReviewedBinding(c, owner, approval));
}

// Called inside the transaction that authorized the binding.
export async function persistReviewedBinding(client: PoolClient, owner: string, approval: BindingApproval): Promise<string> {
  const { rows: [b] } = await client.query(`INSERT INTO feed_adapter_bindings
    (user_id,feed_id,definition_version_id,mode,publish_mode,include_in_search)
    SELECT $1,f.id,v.id,$4,$5,$6 FROM feeds f, adapter_definition_versions v
    JOIN adapter_definitions d ON d.id=v.definition_id AND d.user_id=v.user_id
    WHERE f.id=$2 AND f.user_id=$1 AND v.id=$3 AND v.user_id=$1 AND d.status='active'
      AND (v.definition #>> '{publish,mode}' IS NULL OR
        v.definition #>> '{publish,mode}' = CASE WHEN $5='item' THEN 'items' ELSE $5 END)
      AND (f.feed_subtype IS DISTINCT FROM 'classifieds' OR jsonb_typeof(v.definition #> '{view,listing}')='object')
      AND d.kind=f.feed_type AND d.kind IN ('newsletter','crawler')
      AND EXISTS (SELECT 1 FROM profiles p WHERE p.user_id=$1 AND p.approved AND p.signup_rejected_at IS NULL)
    ON CONFLICT (feed_id) DO UPDATE SET definition_version_id=excluded.definition_version_id,
      mode=excluded.mode,paused_at=NULL
    WHERE feed_adapter_bindings.user_id=excluded.user_id
      AND feed_adapter_bindings.publish_mode=excluded.publish_mode
      AND feed_adapter_bindings.include_in_search=excluded.include_in_search
      AND (feed_adapter_bindings.definition_version_id=excluded.definition_version_id OR EXISTS (
        SELECT 1 FROM adapter_definition_versions pinned
        JOIN adapter_definition_versions proposed ON proposed.definition_id=pinned.definition_id
          AND proposed.user_id=pinned.user_id AND proposed.version>pinned.version
        WHERE pinned.id=feed_adapter_bindings.definition_version_id AND pinned.user_id=excluded.user_id
          AND proposed.id=excluded.definition_version_id))
    RETURNING id`,
    [owner, approval.feedId, approval.versionId, approval.mode, approval.publishMode === "items" ? "item" : approval.publishMode, approval.includeInSearch]);
  if (!b) throw new Error("Feed or version unavailable");
  if (approval.mode === "shadow") {
    await client.query(`UPDATE adapter_runs SET shadow=true WHERE user_id=$1 AND binding_id=$2
      AND status IN ('pending','running')`, [owner, b.id]);
  }
  const { rows: [v] } = await client.query("SELECT definition_id,digest FROM adapter_definition_versions WHERE user_id=$1 AND id=$2",
    [owner, approval.versionId]);
  await appendAudit(client, owner, v.definition_id, "bind_" + approval.mode, v.digest);
  return b.id;
}

export function pauseBinding(owner: string, bindingId: string) {
  return transaction(async client => {
    const { rows: [b] } = await client.query(`SELECT d.id,v.digest FROM ${bindingParents}
      WHERE b.user_id=$1 AND b.id=$2 FOR UPDATE OF b`, [owner, bindingId]);
    if (!b) throw new Error("Binding unavailable");
    await client.query("UPDATE feed_adapter_bindings SET paused_at=COALESCE(paused_at,now()) WHERE user_id=$1 AND id=$2", [owner, bindingId]);
    await client.query(`UPDATE adapter_runs SET status='paused', generation=generation+1, finished_at=now(),
      lease_owner=NULL,lease_expires_at=NULL,checkpoint='{}' WHERE user_id=$1 AND binding_id=$2 AND status IN ('running','pending')`, [owner, bindingId]);
    await appendAudit(client, owner, b.id, "pause", b.digest);
  });
}

// A paused binding still owns routing. Only absence allows an unbound feed to fall through.
export async function getActiveBindingForFeed(owner: string, feedId: string) {
  return queryOne<{ id: string; mode: "active" | "shadow"; enabled: boolean; definition: Definition }>(`
    SELECT b.id,b.mode,(${runnable}) AS enabled,v.definition FROM ${bindingParents}
    WHERE b.feed_id=$2 AND b.user_id=$1`, [owner, feedId]);
}

export async function listRecords(owner: string, limit = 50, before?: { created_at: string; id: string }) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("Invalid page size");
  // Text preserves PostgreSQL microseconds when using the last row as a cursor.
  return (await query(`SELECT r.id,r.feed_id,r.article_id,r.fields,r.identity_key,r.observed_at::text,r.created_at::text
    FROM ${recordParents} WHERE r.user_id=$1 AND ${recordArticleGuard}
      AND ($2::timestamptz IS NULL OR (r.created_at,r.id)<($2,$3::uuid))
    ORDER BY r.created_at DESC,r.id DESC LIMIT $4`, [owner, before?.created_at, before?.id, limit])).rows;
}

export { readListingPopulation } from "./recordView.js";
export { resolveObservation } from "./observations.js";
