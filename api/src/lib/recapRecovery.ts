import { createHash, randomUUID } from "node:crypto";
import { queryOne } from "./db.js";
import { processingErrorDiagnostics } from "./processingDiagnostics.js";
import { RECAP_LEASE_MS, RECAP_WORK_MS, RECAP_BACKGROUND_LEASE_MS, RECAP_BACKGROUND_WORK_MS } from "./recapExecution.js";
import type { RecapLease } from "./recapGeneration.js";

export const RECAP_MAX_ATTEMPTS = 3;
export const RECAP_CHECKPOINT_BYTES = 512 * 1024;
type Checkpoint = Record<string, { state: "pending" | "done"; value?: unknown }>;
export type RecapRecovery = { slot: string | null; config: string; attempt: number; checkpoint: Checkpoint;
  startedAt: number; published?: boolean; failed?: boolean; stopped?: boolean; nextRetryAt?: string };
export class RecapCheckpointError extends Error {
  constructor() { super("Recap progress could not be safely saved; automatic retries stopped to avoid repeating paid work"); this.name = "RecapCheckpointError"; }
}
export class RecapUncertainStepError extends Error {
  constructor() { super("An earlier recap model attempt has an uncertain outcome; automatic retries stopped to avoid duplicate charges"); this.name = "RecapUncertainStepError"; }
}
export const recapFingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Existing private profile runtime column; never preferences/API/MCP content.
 * One entry per named recap, capped at64 and4MiB across the account. Manual
 * tests share admission but neither consume nor reset the scheduled attempt cap. */
export async function claimRecapRecovery(userId: string, type: string, slot: string | null, config: string, retryFailed = false, background=false) {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(type)) throw new Error("Invalid recap identifier");
  const token = randomUUID();
  const row = await queryOne(`UPDATE profiles SET recap_generation_state=jsonb_set(recap_generation_state,ARRAY[$2::text],
    (CASE WHEN $3::text IS NULL THEN coalesce(recap_generation_state->$2,'{}'::jsonb)
      ELSE jsonb_build_object('slot',$3::text,'config',$4::text,'status','running',
        'attempt',CASE WHEN recap_generation_state->$2->>'slot'=$3 AND recap_generation_state->$2->>'config'=$4 AND NOT $7::boolean
          THEN coalesce((recap_generation_state->$2->>'attempt')::int,0)+1 ELSE 1 END,
        'checkpoint',CASE WHEN recap_generation_state->$2->>'slot'=$3 AND recap_generation_state->$2->>'config'=$4
          AND (recap_generation_state->$2->>'checkpointUntil')::timestamptz>now()
          THEN coalesce(recap_generation_state->$2->'checkpoint','{}'::jsonb) ELSE '{}'::jsonb END,
        'checkpointUntil',now()+interval '48 hours') END)
      ||jsonb_build_object('token',$5::text,'until',now()+$6*interval '1 millisecond'),true)
    WHERE user_id=$1 AND (recap_generation_state->$2->>'until' IS NULL OR (recap_generation_state->$2->>'until')::timestamptz<=now())
      AND (recap_generation_state ? $2 OR (SELECT count(*) FROM jsonb_object_keys(recap_generation_state))<64)
      AND ($3::text IS NULL OR $7::boolean OR recap_generation_state->$2->>'slot' IS DISTINCT FROM $3
        OR recap_generation_state->$2->>'config' IS DISTINCT FROM $4
        OR (coalesce((recap_generation_state->$2->>'attempt')::int,0)<3
          AND coalesce(recap_generation_state->$2->>'status','') NOT IN ('stopped','completed')
          AND (recap_generation_state->$2->>'nextRetryAt' IS NULL OR (recap_generation_state->$2->>'nextRetryAt')::timestamptz<=now())))
    RETURNING recap_generation_state->$2 AS state`, [userId,type,slot,config,token,background?RECAP_BACKGROUND_LEASE_MS:RECAP_LEASE_MS,retryFailed]);
  if (!row) {
    const existing = await queryOne(`SELECT recap_generation_state->$2 AS state FROM profiles WHERE user_id=$1`,[userId,type]);
    const state = existing?.state || {};
    return { lease: null, stopped: state.status === "stopped" || Number(state.attempt)>=RECAP_MAX_ATTEMPTS,
      nextRetryAt: state.nextRetryAt as string | undefined,inProgress:Date.parse(state.until||'')>Date.now() };
  }
  const state = row.state;
  const checkpoint: Checkpoint = slot ? state.checkpoint || {} : {};
  // An explicit, authenticated scheduled retry acknowledges uncertainty. Reuse
  // finished steps but never pretend an interrupted provider result was saved.
  if (retryFailed) for (const [key,value] of Object.entries(checkpoint)) if (value.state === "pending") delete checkpoint[key];
  const lease: RecapLease = { userId,type,token,signal:AbortSignal.timeout(background?RECAP_BACKGROUND_WORK_MS:RECAP_WORK_MS),recovery:{
    slot, config, attempt:slot ? Number(state.attempt) : 0, checkpoint, startedAt:Date.now(),
  } };
  return { lease, stopped:false, nextRetryAt:undefined,inProgress:false };
}

export async function queueRecapLease(lease:RecapLease,request:Record<string,unknown>) {
  if(Buffer.byteLength(JSON.stringify(request))>100_000)throw new RecapCheckpointError();
  const row=await queryOne(`UPDATE profiles SET recap_generation_state=jsonb_set(recap_generation_state,ARRAY[$2::text],
      (recap_generation_state->$2)||jsonb_build_object('dispatch','queued','jobRequest',$4::jsonb))
    WHERE user_id=$1 AND recap_generation_state->$2->>'token'=$3
      AND octet_length((recap_generation_state||jsonb_build_object($2::text,(recap_generation_state->$2)||jsonb_build_object('dispatch','queued','jobRequest',$4::jsonb)))::text)<=4194304
    RETURNING user_id`,[lease.userId,lease.type,lease.token,JSON.stringify(request)]);
  if(!row)throw new RecapCheckpointError();
}
/** A Cloud Run execution attaches ONCE. Even duplicate job submissions cannot
 * both spend provider quota using the same queued lease. */
export async function attachRecapLease(userId:string,type:string,token:string,slot:string|null,config:string) {
  const row=await queryOne(`UPDATE profiles SET recap_generation_state=jsonb_set(recap_generation_state,ARRAY[$2::text],
      (recap_generation_state->$2)||jsonb_build_object('dispatch','running','until',now()+interval '75 minutes'))
    WHERE user_id=$1 AND recap_generation_state->$2->>'token'=$3 AND recap_generation_state->$2->>'dispatch'='queued'
      AND (recap_generation_state->$2->>'until')::timestamptz>now()
      AND ($4::text IS NULL OR (recap_generation_state->$2->>'slot'=$4 AND recap_generation_state->$2->>'config'=$5))
    RETURNING recap_generation_state->$2 AS state`,[userId,type,token,slot,config]);
  if(!row)return null;
  const state=row.state;
  const lease:RecapLease={userId,type,token,signal:AbortSignal.timeout(RECAP_BACKGROUND_WORK_MS),recovery:{slot,config,
    attempt:slot?Number(state.attempt):0,checkpoint:slot?state.checkpoint||{}:{},startedAt:Date.now()}};
  return lease;
}

/** Remove deleted recap definitions and expired evidence using the existing
 * scheduler tick; no extra cleanup job or unbounded tombstone collection. */
export async function pruneRecapRecovery(userId:string,types:string[]) {
  await queryOne(`WITH cleaned AS (SELECT user_id,coalesce((SELECT jsonb_object_agg(key,
      (CASE WHEN (value->>'checkpointUntil')::timestamptz<=now() THEN value-'checkpoint' ELSE value END)
        ||CASE WHEN value->>'dispatch'='running' AND (value->>'until')::timestamptz<=now() AND value->>'status'='running'
          THEN '{"status":"stopped"}'::jsonb ELSE '{}'::jsonb END)
    FROM jsonb_each(recap_generation_state) WHERE key=ANY($2::text[]) OR (value->>'until')::timestamptz>now()),'{}'::jsonb) AS value
    FROM profiles WHERE user_id=$1)
    UPDATE profiles p SET recap_generation_state=c.value FROM cleaned c
    WHERE p.user_id=c.user_id AND p.recap_generation_state IS DISTINCT FROM c.value RETURNING p.user_id`,[userId,types]);
}

async function saveCheckpoint(lease: RecapLease) {
  if (!lease.recovery?.slot) return;
  lease.signal.throwIfAborted();
  const text = JSON.stringify(lease.recovery.checkpoint);
  if (Buffer.byteLength(text)>RECAP_CHECKPOINT_BYTES) throw new RecapCheckpointError();
  const row=await queryOne(`UPDATE profiles SET recap_generation_state=jsonb_set(recap_generation_state,ARRAY[$2::text,'checkpoint'],$4::jsonb)
    WHERE user_id=$1 AND recap_generation_state->$2->>'token'=$3
      AND (recap_generation_state->$2->>'until')::timestamptz>now()
      AND octet_length((recap_generation_state||jsonb_build_object($2::text,(recap_generation_state->$2)||jsonb_build_object('checkpoint',$4::jsonb)))::text)<=4194304
    RETURNING user_id`,[lease.userId,lease.type,lease.token,text]);
  if (!row) throw new RecapCheckpointError();
}

const RETRYABLE_RECAP_TRANSPORT_CODES = new Set([
  "ECONNRESET",
  "EPIPE",
  "ETIMEDOUT",
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
]);

const NON_RETRYABLE_RECAP_ERROR_NAMES = new Set([
  "RecapGenerationDeadlineError",
  "RecapCheckpointError",
  "RecapUncertainStepError",
  "AbortError",
  "TimeoutError",
]);

function hasNonRetryableRecapErrorName(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current = error;
  for (let depth = 0; depth < 8 && current && typeof current === "object" && !seen.has(current); depth++) {
    seen.add(current);
    if (current instanceof RecapCheckpointError || current instanceof RecapUncertainStepError) return true;
    const e = current as { name?: unknown; cause?: unknown };
    if (typeof e.name === "string" && NON_RETRYABLE_RECAP_ERROR_NAMES.has(e.name)) return true;
    current = e.cause;
  }
  return false;
}

/** True only for allowlisted transient network drops with no HTTP status and
 * no local deadline/abort/checkpoint error. ABORT_ERR is intentionally excluded. */
export function isRetryableRecapTransportError(
  error: unknown,
  diagnostic = processingErrorDiagnostics(error),
): boolean {
  if (diagnostic.httpStatus) return false;
  if (!diagnostic.transportCode || !RETRYABLE_RECAP_TRANSPORT_CODES.has(diagnostic.transportCode)) return false;
  if (hasNonRetryableRecapErrorName(error)) return false;
  return true;
}

/** Fingerprint only caller-supplied NON-credential inputs. Never share cached
 * user text across owners, settings, source snapshots or scheduled slots. */
export async function recapStep<T>(lease: RecapLease | null, name: string, input: unknown, work:()=>Promise<T>):Promise<T> {
  if (!lease?.recovery?.slot) return work();
  const key=recapFingerprint([1,name,input]);
  const cached=lease.recovery.checkpoint[key];
  if (cached?.state === "done") return cached.value as T;
  if (cached?.state === "pending") throw new RecapUncertainStepError();
  lease.recovery.checkpoint[key]={state:"pending"};
  await saveCheckpoint(lease); // Fence and save intent BEFORE consuming paid work.
  let value:T;
  try { value=await work(); }
  catch(error) {
    const diagnostic=processingErrorDiagnostics(error);
    // Definite provider rejections and allowlisted transient transport drops
    // clear the pending checkpoint so bounded retries can re-run the step.
    if ((diagnostic.httpStatus && [400,401,402,403,404,409,422,429,503].includes(diagnostic.httpStatus))
      || isRetryableRecapTransportError(error, diagnostic)) {
      delete lease.recovery.checkpoint[key];
      await saveCheckpoint(lease);
    }
    throw error;
  }
  lease.recovery.checkpoint[key]={state:"done",value};
  await saveCheckpoint(lease);
  return value;
}

export function recapRetryAllowed(error: unknown): boolean {
  const d=processingErrorDiagnostics(error);
  // Caller deadlines and HTTP 500/502/504 remain non-retryable. Retry definite
  // 429/503 rejections and allowlisted transient transport drops, bounded per slot.
  return d.httpStatus===429 || d.httpStatus===503 || isRetryableRecapTransportError(error, d);
}

/** Eligibility is checked by the existing hourly scheduler at :05. Snap the
 * deadline down by less than five minutes, not to a full previous hour. A
 * rejection seconds after the check won't miss the corresponding future tick,
 * and a much later failure still gets essentially the full backoff. */
export function recapRetryEligibility(failedAtMs: number, attempt: number): string {
  const cadence = 5 * 60_000;
  const backoff = (attempt === 1 ? 1 : 4) * 3_600_000;
  return new Date(Math.floor((failedAtMs + backoff) / cadence) * cadence).toISOString();
}

export async function failRecapRecovery(lease: RecapLease | null,error:unknown) {
  const r=lease?.recovery;
  if (!lease || !r?.slot || r.published) return;
  r.failed=true;
  r.stopped=!recapRetryAllowed(error) || r.attempt>=RECAP_MAX_ATTEMPTS;
  r.nextRetryAt=r.stopped ? undefined : recapRetryEligibility(Date.now(),r.attempt);
  await queryOne(`UPDATE profiles SET recap_generation_state=jsonb_set(recap_generation_state,ARRAY[$2::text],
      (recap_generation_state->$2)||jsonb_build_object('status',$4::text,'nextRetryAt',$5::text))
    WHERE user_id=$1 AND recap_generation_state->$2->>'token'=$3 RETURNING user_id`,
  [lease.userId,lease.type,lease.token,r.stopped?'stopped':'retrying',r.nextRetryAt||null]);
}

export async function releaseRecapRecovery(lease: RecapLease) {
  const r=lease.recovery!;
  // Failure before reportFailure (crash/publication failure) stays stopped. A
  // later owner retry may recover completed paid steps without an automatic loop.
  const state=r.slot ? {status:r.published?'completed':r.failed?(r.stopped?'stopped':'retrying'):'stopped',
    ...(r.published ? {checkpoint:{},nextRetryAt:null}:{} )} : {};
  await queryOne(`UPDATE profiles SET recap_generation_state=CASE
      WHEN (((recap_generation_state->$2) - 'token' - 'until' - 'dispatch' - 'jobRequest')||$4::jsonb)='{}'::jsonb THEN recap_generation_state-$2::text
      ELSE jsonb_set(recap_generation_state,ARRAY[$2::text],((recap_generation_state->$2) - 'token' - 'until' - 'dispatch' - 'jobRequest')||$4::jsonb) END
    WHERE user_id=$1 AND recap_generation_state->$2->>'token'=$3 RETURNING user_id`,[lease.userId,lease.type,lease.token,JSON.stringify(state)]);
}
