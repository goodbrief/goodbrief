import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { bindingParents, runnable, transaction } from "./persistence.js";
import type { Definition, PreviewInput } from "./types.js";

export type WorkInput = Extract<PreviewInput, { kind: "newsletter" }> | { kind: "crawler"; url: string };
export interface Lease {
  id: string; lease_owner: string; generation: number;
}
export interface Claimed extends Lease {
  user_id: string; checkpoint: WorkInput; definition: Definition; started_at: Date;
}
export const runParents = `${bindingParents} JOIN adapter_runs j ON j.binding_id=b.id AND j.user_id=b.user_id`;
const due = `j.status IN ('pending','running') AND j.available_at<=now()
  AND (j.lease_expires_at IS NULL OR j.lease_expires_at<=clock_timestamp())`;
const ready = `${due} AND ${runnable}`;

// Lock the binding before the job in each mutating transaction (also the pause order).
async function takeLease(client: PoolClient, owner?: string, runId?: string): Promise<Claimed | null> {
  // Targeted crawls and the cron queue use the same lock/eligibility predicate.
  const { rows: [row] } = await client.query(`SELECT j.id,j.user_id,j.generation,v.definition FROM ${runParents}
    WHERE ${ready} ${runId ? "AND j.user_id=$1 AND j.id=$2" : ""}
    ORDER BY j.available_at,j.id LIMIT 1 FOR UPDATE OF b,j SKIP LOCKED`, runId ? [owner, runId] : []);
  if (!row) return null;
  if (row.generation >= 3) {
    await client.query(`UPDATE adapter_runs SET status='failed',finished_at=now(),error_class='expired',
      checkpoint='{}',lease_expires_at=NULL,lease_owner=NULL WHERE user_id=$1 AND id=$2`, [row.user_id, row.id]);
    return null;
  }
  const { rows: [lease] } = await client.query(`UPDATE adapter_runs SET status='running',generation=generation+1,
    lease_owner=$3,lease_expires_at=clock_timestamp()+interval '60 seconds'
    WHERE user_id=$1 AND id=$2 RETURNING user_id,id,lease_owner,generation,checkpoint,started_at`,
    [row.user_id, row.id, randomUUID()]);
  return { ...lease, definition: row.definition } as Claimed;
}

export function claim(owner: string, id: string) {
  if (!owner || !id) throw new Error("Missing adapter run identity");
  return transaction(client => takeLease(client, owner, id));
}

export function claimNext() {
  return transaction(client => takeLease(client));
}

export async function lockedLease(c: PoolClient, owner: string, lease: Lease) {
  const { rows: [row] } = await c.query(`SELECT j.shadow,j.started_at::text,b.mode,b.id AS binding_id,b.feed_id,b.publish_mode,
    b.include_in_search,d.id AS definition_id,v.definition FROM ${runParents}
    WHERE j.user_id=$1 AND j.id=$2 AND j.lease_owner=$3 AND j.generation=$4 AND j.status='running'
      AND j.lease_expires_at>clock_timestamp() AND ${runnable} FOR UPDATE OF b,j FOR SHARE OF d,f`,
    [owner, lease.id, lease.lease_owner, lease.generation]);
  if (!row) throw new Error("Adapter lease expired or fenced");
  return row;
}

export class RunFailure extends Error {
  constructor(readonly category: "rate_limit" | "transport" | "input" | "policy" | "database" | "internal") { super(category); }
}
export function failLease(owner: string, lease: Lease, category: RunFailure["category"]) {
  return transaction(async c => {
    await lockedLease(c, owner, lease);
    const retry = lease.generation < 3 && ["transport", "rate_limit", "database"].includes(category);
    await c.query(`UPDATE adapter_runs SET status=$3,lease_owner=NULL,lease_expires_at=NULL,error_class=$4,
      available_at=now()+$5::int*interval '1 second',finished_at=CASE WHEN $6 THEN NULL ELSE now() END,
      checkpoint=CASE WHEN $6 THEN checkpoint ELSE '{}' END WHERE user_id=$1 AND id=$2`,
      [owner, lease.id, retry ? "pending" : "failed", category, 60 * lease.generation, retry]);
  });
}
