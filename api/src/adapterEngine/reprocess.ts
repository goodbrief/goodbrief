import { debit } from "./budget.js";
import { runParents } from "./leases.js";
import { runnable, transaction } from "./persistence.js";

// Queue the same input and pin for the ordinary consumer. A generation supplied
// from the terminal run makes a repeated request harmless, even after completion.
export function reprocessRun(owner: string, id: string, generation: number) {
  if (!Number.isSafeInteger(generation) || generation < 1) throw new Error("Invalid generation");
  return transaction(async c => {
    const { rows: [run] } = await c.query(`SELECT d.id AS definition_id FROM ${runParents}
      WHERE j.id=$2 AND j.user_id=$1 AND j.generation=$3 AND j.status IN ('done','failed')
        AND j.checkpoint->>'versionId'=v.id::text AND j.checkpoint->'input' ? 'body'
        AND ${runnable} FOR UPDATE OF b,j FOR SHARE OF f,d`, [owner, id, generation]);
    if (!run) return false;
    await debit(c, owner, run.definition_id);
    await c.query(`UPDATE adapter_runs SET status='pending',available_at=now(),finished_at=NULL,error_class=NULL,
      checkpoint=checkpoint-'preview',counts=jsonb_strip_nulls(jsonb_build_object(
        'requests',counts->'requests','attempts',0))
      WHERE user_id=$1 AND id=$2`, [owner, id]);
    return true;
  });
}
