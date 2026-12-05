import { digestParts } from "./identity.js";
import type { PoolClient } from "pg";
import { lockedLease, RunFailure, type Lease } from "./leases.js";
import { normalizeNetwork } from "./network.js";
import { transaction } from "./persistence.js";

export { digestParts } from "./identity.js";

// All callers acquire scopes in the same order. A denied scope rolls back all debits.
export async function debit(c: PoolClient, owner: string, definition: string, origin?: string) {
  const operation = origin ? "get" : "input";
  const scopes: [string, string, number][] = [["owner", owner, 120], ["definition", definition, 30]];
  if (origin) scopes.push(["destination", origin, 60]);
  for (const [scope, id, limit] of scopes) {
    const result = await c.query(`INSERT INTO adapter_rate_limits AS bucket(scope_key,window_start,used)
      VALUES ($1,date_trunc('minute',statement_timestamp()),1)
      ON CONFLICT (scope_key) DO UPDATE SET window_start=excluded.window_start,
        used=CASE WHEN bucket.window_start<excluded.window_start THEN 1 ELSE bucket.used+1 END
      WHERE bucket.window_start<excluded.window_start OR bucket.used<$2`, [digestParts(operation, scope, id), limit]);
    if (!result.rowCount) throw new RunFailure("rate_limit");
  }
  await c.query(`DELETE FROM adapter_rate_limits WHERE scope_key IN
    (SELECT scope_key FROM adapter_rate_limits WHERE window_start < now()-interval '1 day'
      ORDER BY window_start LIMIT 16 FOR UPDATE SKIP LOCKED)`);
}
export function debitHop(owner: string, lease: Lease, origin: string, http = true) {
  return transaction(async c => {
    const binding = await lockedLease(c, owner, lease);
    if (!http) return debit(c, owner, binding.definition_id, origin);
    const policy = normalizeNetwork(binding.definition.network);
    const charged = await c.query(`UPDATE adapter_runs SET counts=jsonb_set(counts,'{requests}',
      to_jsonb(coalesce((counts->>'requests')::int,0)+1))
      WHERE user_id=$1 AND id=$2 AND coalesce((counts->>'requests')::int,0)<$3`,
      [owner, lease.id, policy.maxRequestsPerRun]);
    if (!charged.rowCount) throw new RunFailure("policy");
    await debit(c, owner, binding.definition_id, origin);
  });
}
