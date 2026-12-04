import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { bindingParents } from "./persistence.js";

export const attemptCap = 3;
const attempts = {
  transport: attemptCap, rate_limit: attemptCap, database: attemptCap, expired: attemptCap,
  source_http: 1, missing_html: 1, unrecognized_template: 1, input: 1, policy: 1, internal: 1,
} as const;
export type FailureClass = keyof typeof attempts;
export class RunFailure extends Error {
  constructor(readonly category: FailureClass) { super(category); }
}

export function retryDelay(category: FailureClass, attempt: number) {
  return attempt < attempts[category] ? 60 * attempt : 0;
}

// One durable diagnostic per owner, binding and class. The locked binding and
// run failure commit together. Store only server-defined labels and references.
export async function recordIncident(c: PoolClient, owner: string, binding: string, category: FailureClass) {
  const key = createHash("sha256").update(JSON.stringify(["adapter-incident", owner, binding, category]))
    .digest("hex").slice(0, 32);
  const saved = await c.query(`INSERT INTO error_logs (id,user_id,source,function_name,message,details)
    SELECT $4,b.user_id,'api','adapter-processing','Bound adapter processing failed',
      jsonb_build_object('binding_id',b.id,'error_class',$3::text) FROM ${bindingParents}
    WHERE b.user_id=$1 AND b.id=$2
    ON CONFLICT (id) DO UPDATE SET created_at=now()
    WHERE error_logs.user_id=excluded.user_id AND error_logs.function_name=excluded.function_name
      AND error_logs.details=excluded.details`, [owner, binding, category, key]);
  if (!saved.rowCount) throw new Error("Adapter incident unavailable");
}
