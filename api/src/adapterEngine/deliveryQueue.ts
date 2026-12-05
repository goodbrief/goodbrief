import type { PoolClient } from "pg";
import { adapterEngineMode } from "../lib/cloudResources.js";
import { debit, digestParts } from "./budget.js";
import { logShadowFailure, recordShadowIncident, RunFailure, type FailureClass } from "./failures.js";
import type { WorkInput } from "./leases.js";
import { PreviewLimit } from "./limits.js";
import { bindingParents, runnable, transaction } from "./persistence.js";
import { isNotApplicable } from "./preview.js";
import { getActiveBindingForFeed } from "./store.js";
import type { Definition } from "./types.js";

export interface DeliveryJob {
  id: string; status: string; shadow: boolean; ordinary: boolean; generation: number; error_class: FailureClass | null; received_at: string | null;
}

const jobFields = `id,status,shadow,generation,error_class,checkpoint ? 'notApplicable' AS ordinary,
  coalesce(checkpoint #>> '{input,receivedAt}',checkpoint->>'receivedAt') AS received_at`;

interface Delivery {
  kind: WorkInput["kind"]; inputId: string; eventId?: string; receivedAt?: string;
  input(definition: Definition): WorkInput;
}

function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 1024;
}

// Select the mode and pin under the same binding lock used for deduplication.
export async function queueDelivery(owner: string, feedId: string, delivery: Delivery) {
  let shadow = adapterEngineMode() === "shadow";
  let binding: Awaited<ReturnType<typeof getActiveBindingForFeed>>;
  async function enqueue(c: PoolClient, failure?: FailureClass) {
    const { rows: [b] } = await c.query(`SELECT b.id,b.mode,v.id AS version_id,v.definition,d.id AS definition_id,f.feed_type,
      (${runnable}) AS enabled FROM ${bindingParents} WHERE b.user_id=$1 AND b.id=$2 AND f.id=$3 FOR UPDATE OF b`,
      [owner, binding.id, feedId]);
    if (!b?.enabled) {
      if (shadow) return "paused" as const;
      throw new RunFailure("policy");
    }
    shadow = adapterEngineMode() === "shadow" || b.mode === "shadow";
    if (b.feed_type !== delivery.kind) throw new RunFailure("policy");
    if (failure && !shadow) throw new RunFailure(failure);
    let input: WorkInput;
    if (!failure) {
      try {
        if (!validId(delivery.inputId)) throw new RunFailure("input");
        input = delivery.input(b.definition);
      } catch (error) {
        if (!shadow || !(error instanceof RunFailure)) throw error;
        failure = error.category;
      }
    }
    const key = validId(delivery.inputId) ? digestParts(b.id, delivery.inputId)
      : validId(delivery.eventId) ? digestParts(b.id, "invalid-input-id", delivery.eventId) : null;
    if (!key) throw new RunFailure("input");
    const { rows: [old] } = await c.query<DeliveryJob>(`SELECT ${jobFields} FROM adapter_runs
      WHERE user_id=$1 AND binding_id=$2 AND idempotency_key=$3`, [owner, b.id, key]);
    if (old) {
      // A deployment can switch to shadow while an active job is still queued.
      if (shadow && !old.shadow && (old.status === "pending" || old.status === "running")) {
        await c.query("UPDATE adapter_runs SET shadow=true WHERE user_id=$1 AND id=$2", [owner, old.id]);
        old.shadow = true;
      }
      return { job: old, shadow };
    }
    await debit(c, owner, b.definition_id);
    let ordinary = false;
    if (!failure && b.definition.notApplicable && input.kind === "newsletter") {
      try { ordinary = isNotApplicable(b.definition, input); }
      catch (error) {
        // Oversized input follows the worker's usual bounded failure path.
        if (!(error instanceof PreviewLimit)) throw error;
      }
    }
    const checkpoint = failure ? { receivedAt: delivery.receivedAt } :
      { input, inputId: delivery.inputId, versionId: b.version_id, ...(ordinary && { notApplicable: true }) };
    const { rows: [job] } = await c.query<DeliveryJob>(`INSERT INTO adapter_runs
      (user_id,binding_id,idempotency_key,checkpoint,shadow,status,error_class,finished_at)
      VALUES ($1,$2,$3,$4,$5,CASE WHEN $6::text IS NULL THEN 'pending' ELSE 'failed' END,$6,
        CASE WHEN $6 IS NOT NULL THEN now() END) RETURNING ${jobFields}`,
      [owner, b.id, key, JSON.stringify(checkpoint), shadow, failure ?? null]);
    if (failure) await recordShadowIncident(c, owner, b.id, failure);
    return { job, shadow };
  }
  try {
    binding = await getActiveBindingForFeed(owner, feedId);
    if (!binding) return "legacy";
    if (!binding.enabled) return "paused";
    shadow ||= binding.mode === "shadow";
    return await transaction(c => enqueue(c));
  } catch (error) {
    if (!shadow) throw error;
    // An enqueue can fail before it has a run ID (e.g. an invalid JSONB string).
    // One bounded attempt can still record the class without storing that input.
    if (binding && !(error instanceof RunFailure)) {
      try { return await transaction(c => enqueue(c, "database")); }
      catch (retryError) { if (!shadow) throw retryError; }
    }
    logShadowFailure(error instanceof RunFailure ? error.category : "database");
    return "legacy";
  }
}
