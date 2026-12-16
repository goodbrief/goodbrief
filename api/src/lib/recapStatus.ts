type Reader=(sql:string,args:unknown[])=>Promise<Record<string, unknown>[]>;
/** Explicit allowlist: never return runtime tokens, job bodies, checkpoint
 * hashes/content, credentials or another account's progress. */
export async function readRecapStatus(userId:string,read:Reader) {
  const runs=await read(`SELECT key AS digest_type,value->>'slot' AS scheduled_period_end,
    CASE WHEN value->>'status'='stopped' THEN 'stopped'
      WHEN (value->>'until')::timestamptz>now() THEN coalesce(value->>'dispatch','running')
      WHEN value->>'status'='running' THEN 'interrupted' ELSE coalesce(value->>'status','idle') END AS status,
    coalesce((value->>'attempt')::int,0) AS attempt,3 AS max_automatic_attempts,
    value->>'nextRetryAt' AS next_retry_at,
    CASE WHEN (value->>'until')::timestamptz>now() THEN value->>'until' ELSE NULL END AS lease_until,
    value->>'status'='stopped' AND EXISTS(SELECT 1 FROM jsonb_each(coalesce(value->'checkpoint','{}')) c
      WHERE c.value->>'state'='pending') AS provider_usage_uncertain
    FROM profiles p CROSS JOIN LATERAL jsonb_each(p.recap_generation_state)
    WHERE p.user_id=$1 AND key NOT LIKE '_audio_%' ORDER BY key LIMIT 64`,[userId]);
  return {runs,note:'Queued/running is not a published recap. Check list_recaps for completion. Uncertain provider usage is not zero cost. Stopped work needs explicit user-approved scheduled retryFailed; force cannot bypass a completed slot.'};
}
