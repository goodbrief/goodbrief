import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { adapterEngineMode } from "../lib/cloudResources.js";
import { attemptCap, recordIncident, recordShadowIncident, retryDelay, storedFailure, type FailureClass } from "./failures.js";
import { bindingParents, requireEngine, runnable, transaction } from "./persistence.js";
import type { Definition, PreviewInput } from "./types.js";

export { RunFailure } from "./failures.js";
export type WorkInput = PreviewInput | { kind: "crawler"; url: string };
export interface Lease {
  id: string; lease_owner: string; generation: number;
}
export interface Claimed extends Lease {
  repairIndices?: number[]; user_id: string; checkpoint: WorkInput; definition: Definition; started_at: Date;
}
export const runParents = `${bindingParents} JOIN adapter_runs j ON j.binding_id=b.id AND j.user_id=b.user_id`;
// Deliveries pin their input format and definition together. Legacy bare inputs acquire a pin on first claim.
const executionParents = `${runParents} JOIN adapter_definition_versions run_version
  ON run_version.user_id=b.user_id AND run_version.definition_id=d.id AND run_version.version<=v.version
  AND run_version.id::text=CASE WHEN j.checkpoint ? 'kind' THEN v.id::text ELSE j.checkpoint->>'versionId' END`;
const due = `j.status IN ('pending','running') AND j.available_at<=now()
  AND (j.lease_expires_at IS NULL OR j.lease_expires_at<=clock_timestamp())`;
const ready = `${due} AND ${runnable}`;

// Lock the binding before the job in each mutating transaction (also the pause order).
export async function takeLease(client: PoolClient, owner?: string, runId?: string): Promise<Claimed | null> {
  // Targeted crawls and the cron queue use the same lock/eligibility predicate.
  const { rows: [row] } = await client.query(`SELECT j.id,j.user_id,j.binding_id,run_version.id AS version_id,run_version.definition,
      coalesce((j.counts->>'attempts')::int,j.generation) AS attempts FROM ${executionParents}
    WHERE ${ready} ${requireEngine() === "shadow" ? "AND NOT (j.checkpoint ? 'repairIndices')" : ""} ${runId ? "AND j.user_id=$1 AND j.id=$2" : ""}
    ORDER BY j.available_at,j.id LIMIT 1 FOR UPDATE OF b,j SKIP LOCKED`, runId ? [owner, runId] : []);
  if (!row) return null;
  if (row.attempts >= attemptCap) {
    await client.query(`UPDATE adapter_runs SET status='failed',finished_at=now(),error_class='expired',
      counts=counts || '{"extracted":0,"inserted":0}',lease_expires_at=NULL,lease_owner=NULL WHERE user_id=$1 AND id=$2`, [row.user_id, row.id]);
    await recordIncident(client, row.user_id, row.binding_id, "expired");
    return null;
  }
  const { rows: [lease] } = await client.query(`UPDATE adapter_runs SET status='running',generation=generation+1,
    counts=jsonb_set(counts,'{attempts}',to_jsonb($4::int)),
    checkpoint=CASE WHEN checkpoint ? 'kind' THEN jsonb_build_object('input',checkpoint,'inputId',checkpoint->>'inputId','versionId',$5::uuid) ELSE checkpoint END,
    lease_owner=$3,lease_expires_at=clock_timestamp()+interval '60 seconds'
    WHERE user_id=$1 AND id=$2 RETURNING user_id,id,lease_owner,generation,checkpoint,started_at`,
    [row.user_id, row.id, randomUUID(), row.attempts + 1, row.version_id]);
  return { ...lease, repairIndices: lease.checkpoint.repairIndices, checkpoint: lease.checkpoint.input, definition: row.definition } as Claimed;
}

export function claim(owner: string, id: string) {
  if (!owner || !id) throw new Error("Missing adapter run identity");
  return transaction(client => takeLease(client, owner, id));
}

export function claimNext() {
  return transaction(client => takeLease(client));
}

export async function lockedLease(c: PoolClient, owner: string, lease: Lease) {
  const { rows: [row] } = await c.query(`SELECT j.shadow,j.started_at::text,j.counts,j.checkpoint ? 'repairIndices' AS repairing,
    j.checkpoint #>> '{input,subject}' AS subject,j.checkpoint ? 'issueArticleId' AS issue_published,
    COALESCE(j.checkpoint #>> '{input,receivedAt}',j.checkpoint #>> '{input,observedAt}',j.started_at::text) AS observed_at,
    COALESCE(j.checkpoint->>'inputId',j.checkpoint #>> '{input,inputId}',j.idempotency_key) AS input_id,
    run_version.id AS definition_version_id,
    b.mode,b.id AS binding_id,b.feed_id,b.publish_mode,b.include_in_search,d.id AS definition_id,run_version.definition FROM ${executionParents}
    WHERE j.user_id=$1 AND j.id=$2 AND j.lease_owner=$3 AND j.generation=$4 AND j.status='running'
      AND j.checkpoint->>'versionId'=run_version.id::text AND j.lease_expires_at>clock_timestamp() AND ${runnable} FOR UPDATE OF b,j FOR SHARE OF d,f`,
    [owner, lease.id, lease.lease_owner, lease.generation]);
  if (!row) throw new Error("Adapter lease expired or fenced");
  return row;
}

export function failLease(owner: string, lease: Lease, category: FailureClass, extracted = 0) {
  return transaction(async c => {
    const binding = await lockedLease(c, owner, lease);
    const shadow = binding.shadow || binding.mode === "shadow" || adapterEngineMode() === "shadow";
    const delay = shadow ? 0 : retryDelay(category, binding.counts.attempts);
    await c.query(`UPDATE adapter_runs SET status=$3,shadow=$7,lease_owner=NULL,lease_expires_at=NULL,error_class=$4,
      available_at=now()+$5::int*interval '1 second',finished_at=CASE WHEN $5=0 THEN now() ELSE NULL END,
      counts=counts || jsonb_build_object('extracted',$6::int,'inserted',0) WHERE user_id=$1 AND id=$2`,
      [owner, lease.id, delay ? "pending" : "failed", category, delay, extracted, shadow]);
    if (shadow) await recordShadowIncident(c, owner, binding.binding_id, category);
    else if (!delay) await recordIncident(c, owner, binding.binding_id, category);
  });
}

// Fence only the observed generation. A completed preview or a newer replay owns its result.
export function failShadowDelivery(owner: string, id: string, generation: number, category: FailureClass) {
  return transaction(async c => {
    const { rows: [run] } = await c.query(`SELECT b.id,j.shadow,j.generation,j.status,j.error_class,(${runnable}) AS enabled
      FROM ${runParents} WHERE j.user_id=$1 AND j.id=$2 FOR UPDATE OF b,j`, [owner, id]);
    if (!run?.enabled || run.status === "paused") return "paused" as const;
    if (run.status === "failed") return storedFailure(run.error_class);
    if (!run.shadow || run.generation !== generation || run.status === "done") return null;
    const errorClass = category === "pending" && run.status === "pending" && run.error_class
      ? storedFailure(run.error_class) : category;
    await c.query(`UPDATE adapter_runs SET status='failed',finished_at=now(),error_class=$3,
      generation=greatest(generation,1),lease_owner=NULL,lease_expires_at=NULL WHERE user_id=$1 AND id=$2`, [owner, id, errorClass]);
    await recordShadowIncident(c, owner, run.id, errorClass);
    return errorClass;
  });
}
