import type { PoolClient } from "pg";
import { debit } from "./budget.js";
import { observationKey, usesListingResolver } from "./identity.js";
import { runParents, takeLease } from "./leases.js";
import { limits } from "./limits.js";
import { requireEngine, runnable, transaction } from "./persistence.js";

type Request = { owner: string } | { cronRepair: true };

// The terminal generation fences duplicate requests, including a retry after completion.
async function queueReplay(c: PoolClient, request: Request, id: string, generation: number) {
  if (!Number.isSafeInteger(generation) || generation < 1) throw new Error("Invalid generation");
  const cron = "cronRepair" in request;
  const { rows: [run] } = await c.query(`SELECT d.id AS definition_id,b.id AS binding_id,b.feed_id,v.id AS version_id,
    j.user_id,v.definition,j.status,j.shadow,b.mode,j.checkpoint ? 'repairIndices' AS repairing,
    j.checkpoint->'listingLinks' AS links,j.checkpoint->'input' ? 'body' AS recorded,
    coalesce(j.checkpoint->>'inputId',j.checkpoint #>> '{input,inputId}',j.idempotency_key) AS input_id
    FROM ${runParents} WHERE j.id=$1 AND j.generation=$2 AND j.status IN ('done','failed')
      ${cron ? "" : "AND j.user_id=$3"} AND j.checkpoint->>'versionId'=v.id::text
      AND ${runnable} FOR UPDATE OF b,j FOR SHARE OF f,d`, cron ? [id, generation] : [id, generation, request.owner]);
  if (!run) return null;
  const owner: string = run.user_id;
  let indices: number[] = [];
  if (requireEngine() === "on" && !run.shadow && run.mode === "active" && (run.status === "done" || run.repairing) &&
      run.links && usesListingResolver(run.definition)) {
    const keys = Object.keys(run.links).map(Number).filter(i => Number.isInteger(i) && i >= 0 && i < limits.items)
      .map(index => observationKey(run.feed_id, run.input_id, index));
    const pending = await c.query<{ card_index: number }>(`SELECT card_index FROM adapter_record_observations
      WHERE user_id=$1 AND binding_id=$2 AND definition_version_id=$3 AND observation_key=ANY($4::text[])
      AND identity_key IS NULL AND NOT copied ORDER BY card_index`, [owner, run.binding_id, run.version_id, keys]);
    indices = pending.rows.map(row => row.card_index);
  }
  const repair = indices.length > 0;
  if (!repair && (cron || !run.recorded)) return null;
  await debit(c, owner, run.definition_id);
  // Only a new terminal repair gets a fresh network allowance. All claims of that
  // repair share the durable counter, and already attached cards are reused.
  await c.query(`UPDATE adapter_runs SET status='pending',available_at=now(),finished_at=NULL,error_class=NULL,
    checkpoint=(checkpoint-'preview'-'repairIndices') || CASE WHEN $3 THEN jsonb_build_object(
      'repairIndices',$4::jsonb,'deliveryCounts',coalesce(checkpoint->'deliveryCounts',counts)) ELSE '{}'::jsonb END,
    counts=jsonb_strip_nulls(jsonb_build_object(
      'requests',CASE WHEN $3 THEN '0'::jsonb ELSE counts->'requests' END,'attempts',0))
    WHERE user_id=$1 AND id=$2`, [owner, id, repair, JSON.stringify(indices)]);
  return owner;
}

export async function reprocessRun(owner: string, id: string, generation: number) {
  return !!await transaction(c => queueReplay(c, { owner }, id, generation));
}

// The trusted cron supplies a run and generation. The locked parent supplies its owner.
export function claimCronRepair(id: string, generation: number) {
  return transaction(async c => {
    const owner = await queueReplay(c, { cronRepair: true }, id, generation);
    // Keep the binding and run locked through claim. A losing duplicate cannot
    // briefly lock the parent and make the winning targeted claim skip its row.
    return owner ? takeLease(c, owner, id) : null;
  });
}
