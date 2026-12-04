import type { PoolClient } from "pg";
import { transaction } from "../persistence.js";
import { appendAudit } from "../store.js";
import { AuthoringError } from "./input.js";
import { takeSlot } from "./rate.js";

export const dailyTokens = 262144;
export async function reserveModel(c: PoolClient, owner: string, definitionId: string, tokens: number) {
  if (!Number.isSafeInteger(tokens) || tokens < 1 || tokens > dailyTokens) throw new AuthoringError(429, "Unreservable model cost");
  await takeSlot(c, "model", owner, 4);
  const budget = await c.query(`INSERT INTO adapter_model_budgets AS b(user_id,day,charged)
    VALUES ($1,(clock_timestamp() AT TIME ZONE 'UTC')::date,$2)
    ON CONFLICT (user_id,day) DO UPDATE SET charged=b.charged+excluded.charged
    WHERE NOT b.blocked AND b.charged+excluded.charged <= $3 RETURNING day::text`, [owner, tokens, dailyTokens]);
  if (!budget.rowCount) throw new AuthoringError(429, "Daily model budget exhausted");
  const { rows: [r] } = await c.query(`INSERT INTO adapter_model_reservations(user_id,day,definition_id,units)
    VALUES ($1,$2,$3,$4) RETURNING id`, [owner, budget.rows[0].day, definitionId, tokens]);
  await appendAudit(c, owner, definitionId, "model_reserved", null);
  return r.id as string;
}

// The committed debit survives crashes, midnight and ambiguous provider failures.
export function settleModel(owner: string, id: string, actual: number | null) {
  return transaction(async c => {
    const { rows: [r] } = await c.query(`DELETE FROM adapter_model_reservations WHERE user_id=$1 AND id=$2
      RETURNING units,day::text,definition_id`, [owner, id]);
    if (!r) throw new AuthoringError(409, "Model reservation unavailable");
    const known = Number.isSafeInteger(actual) && actual !== null && actual >= 0 && actual <= r.units;
    if (known) await c.query(`UPDATE adapter_model_budgets SET charged=charged-$3
      WHERE user_id=$1 AND day=$2`, [owner, r.day, r.units - actual]);
    // A higher meter reading invalidates the upper bound for subsequent calls.
    if (actual !== null && actual > r.units) await c.query(`UPDATE adapter_model_budgets SET blocked=true
      WHERE user_id=$1 AND day=$2`, [owner, r.day]);
    await appendAudit(c, owner, r.definition_id, known ? (actual === 0 ? "model_released" : "model_charged") : "model_cost_unknown", null);
    return known;
  });
}
