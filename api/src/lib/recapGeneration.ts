import { randomUUID } from "node:crypto";
import { query, queryOne } from "./db.js";
import { callLLM, type LLMRequest } from "./llm.js";
import { processingErrorDiagnostics } from "./processingDiagnostics.js";
import { RECAP_MODEL_MS, RECAP_WORK_MS, RECAP_LEASE_MS, RECAP_BACKGROUND_WORK_MS, recapModelBudget } from "./recapExecution.js";
import { releaseRecapRecovery, type RecapRecovery } from "./recapRecovery.js";

export { RECAP_MODEL_MS, RECAP_WORK_MS, RECAP_LEASE_MS } from "./recapExecution.js";
export const isDailyRecap = (type: string) => type === "morning" || type === "evening";
export type RecapLease = { userId: string; type: string; token: string; signal: AbortSignal; recovery?:RecapRecovery };
export class RecapGenerationDeadlineError extends Error {
  constructor(kind: "model" | "work",modelMs=RECAP_MODEL_MS,workMs=RECAP_WORK_MS) {
    super(kind === "model" ? `Recap model exceeded its ${modelMs/60_000}-minute processing budget` : `Recap generation exceeded its ${workMs/60_000}-minute work budget`);
    this.name = "RecapGenerationDeadlineError";
  }
}

/** Brief atomic profile-row update, NOT a connection/transaction held while AI
 * runs. Runtime state is a private column, never writable as user preferences.
 * At most two bounded entries per account; expiry recovers crashed workers. */
export async function claimRecapGeneration(userId: string, type: string): Promise<RecapLease | null> {
  if (!isDailyRecap(type)) throw new Error("Unsupported daily recap lease");
  const token = randomUUID();
  const row = await queryOne(`UPDATE profiles SET recap_generation_state = jsonb_set(
      recap_generation_state, ARRAY[$2::text], jsonb_build_object('token',$3::text,'until',now()+$4 * interval '1 millisecond'), true)
    WHERE user_id=$1 AND (recap_generation_state->$2::text IS NULL
      OR (recap_generation_state->$2::text->>'until')::timestamptz <= now()) RETURNING user_id`,
  [userId, type, token, RECAP_LEASE_MS]);
  return row ? { userId, type, token, signal: AbortSignal.timeout(RECAP_WORK_MS) } : null;
}

export async function releaseRecapGeneration(lease: RecapLease) {
  if (lease.recovery) return releaseRecapRecovery(lease);
  await query(`UPDATE profiles SET recap_generation_state=recap_generation_state-$2::text
    WHERE user_id=$1 AND recap_generation_state->$2::text->>'token'=$3`, [lease.userId, lease.type, lease.token]);
}

/** Shared by production generation and private historical replays. Longer
 * transport is independent of paid-research; ordinary recap BYOK stays intact. */
export async function callRecapModel(request: LLMRequest & { userId: string }) {
  const modelMs=recapModelBudget(request.model,request.feature);
  const workMs=modelMs>RECAP_MODEL_MS?RECAP_BACKGROUND_WORK_MS:RECAP_WORK_MS;
  if (request.signal?.aborted) throw new RecapGenerationDeadlineError("work",modelMs,workMs);
  if (request.prepareTextInput) {
    // Selective condensation has its own bounded calls. Do not steal their
    // runtime from the final generation's eight-minute provider budget.
    const workSignal = request.signal || AbortSignal.timeout(workMs);
    try {
      return await callLLM({ ...request, maxRetries:0, longRunning: true, generationTimeoutMs: modelMs, signal: workSignal });
    } catch (error) {
      if (!workSignal.aborted) throw error;
      const safe = processingErrorDiagnostics(error);
      throw Object.assign(new RecapGenerationDeadlineError("work",modelMs,workMs), {
        provider: safe.provider, credentialContext: { keyId: safe.keyId, model: safe.model },
      });
    }
  }
  const signal = AbortSignal.timeout(modelMs);
  try {
    return await callLLM({ ...request, maxRetries:0, longRunning: true,
      signal: request.signal ? AbortSignal.any([signal, request.signal]) : signal });
  } catch (error) {
    if (signal.aborted || request.signal?.aborted) {
      const safe = processingErrorDiagnostics(error);
      throw Object.assign(new RecapGenerationDeadlineError(request.signal?.aborted ? "work" : "model",modelMs,workMs), {
        provider: safe.provider, credentialContext: { keyId: safe.keyId, model: safe.model },
      });
    }
    throw error;
  }
}

type RecapInsert = { userId: string; type: string; content: string; periodStart: string; periodEnd: string; articleCount: number; customPrompt: string | null; isTest?: boolean; modulesSnapshot?: {id:string;version:number}[] };

/** Lock the parent only for this short publication statement. Expired/replaced
 * workers can neither publish nor reach email delivery, nor clear a newer lease. */
export async function publishRecap(input: RecapInsert, lease: RecapLease | null) {
  if (isDailyRecap(input.type) && !lease) throw new Error("Daily recap publication requires a generation lease");
  const values: unknown[] = [input.userId, input.type, input.content, input.periodStart, input.periodEnd, input.articleCount, input.customPrompt, input.isTest === true];
  if (lease && (lease.userId !== input.userId || lease.type !== input.type)) throw new Error("Recap lease ownership mismatch");
  if (lease?.signal.aborted) throw new RecapGenerationDeadlineError("work");
  const fence = lease ? `WITH active AS (SELECT user_id FROM profiles WHERE user_id=$1
    AND recap_generation_state->$2::text->>'token'=$9 AND (recap_generation_state->$2::text->>'until')::timestamptz>now() FOR UPDATE)` : "";
  if (lease) values.push(lease.token);
  const snapshot = input.modulesSnapshot !== undefined;
  if (snapshot) values.push(JSON.stringify(input.modulesSnapshot));
  const extra = snapshot ? `,$${values.length}::jsonb` : "";
  const row = await queryOne(`${fence} INSERT INTO digests
    (user_id,digest_type,content,period_start,period_end,article_count,custom_prompt,is_test${snapshot?",modules_snapshot":""})
    ${lease ? `SELECT $1,$2,$3,$4::timestamptz,$5::timestamptz,$6::integer,$7,$8::boolean${extra} FROM active` : `VALUES ($1,$2,$3,$4,$5,$6,$7,$8${extra})`} RETURNING id`, values);
  if (!row) throw new Error("Recap generation lease expired or was replaced; no recap published");
  if (lease?.recovery) lease.recovery.published=true;
  return row.id as string;
}
