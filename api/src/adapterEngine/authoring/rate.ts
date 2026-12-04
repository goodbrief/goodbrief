import type { PoolClient } from "pg";
import { digestParts } from "../budget.js";
import { AuthoringError } from "./input.js";

// Separate counters keep draft work from consuming ingestion capacity.
export async function takeSlot(c: PoolClient, scope: "model" | "owner" | "definition", id: string, limit: number) {
  const key = digestParts("authoring", scope, id);
  const result = await c.query(`INSERT INTO adapter_rate_limits AS b(scope_key,window_start,used)
    VALUES ($1,date_trunc('minute',statement_timestamp()),1)
    ON CONFLICT (scope_key) DO UPDATE SET window_start=greatest(b.window_start,excluded.window_start),
      used=CASE WHEN b.window_start<excluded.window_start THEN 1 ELSE b.used+1 END
    WHERE b.window_start<excluded.window_start OR b.used<$2`, [key, limit]);
  if (!result.rowCount) throw new AuthoringError(429, "Authoring request rate limit reached");
}

export async function debitDraft(c: PoolClient, owner: string, definitionId: string) {
  await takeSlot(c, "owner", owner, 120);
  await takeSlot(c, "definition", definitionId, 30);
}
