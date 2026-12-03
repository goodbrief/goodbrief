import * as reads from './boundedReadDb.js';
import { ADMIN_ALERT_FUNCTION,adminActionable,adminActions, type IncidentEvidence } from './adminAlertPolicy.js';

// Canonical evidence projection for BOTH dashboard and mail. GET is read-only:
// opening the dashboard never queues/sends an alert or marks a problem resolved.
export const ADMIN_EVIDENCE_SQL=`WITH evidence AS (
  SELECT e.*,e.details->'admin_signal' s,
    CASE WHEN e.function_name='story-research' AND e.user_id IS NOT NULL
      AND e.details->>'run_id' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      THEN 'story-run:'||e.user_id||':'||lower(e.details->>'run_id')
      ELSE coalesce(e.details->>'admin_execution',e.id::text) END execution_key
  FROM error_logs e
  WHERE e.created_at>now()-interval '72 hours' AND e.level='error' AND e.details ? 'admin_signal'
  AND NOT EXISTS(SELECT 1 FROM source_health_work h WHERE h.user_id=e.user_id
    AND h.work_key=e.details->'admin_signal'->>'work_key' AND h.last_success_at>=e.created_at)
), executions AS (
  SELECT *,min(created_at) OVER(PARTITION BY s->>'fingerprint',execution_key) execution_first_seen FROM evidence
) SELECT s->>'fingerprint' fingerprint,s->>'category' category,s->>'operation' operation,s->>'model' model,
  bool_or((s->>'urgent')::boolean) urgent,min(created_at) first_seen,max(created_at) last_seen,
  count(DISTINCT execution_key)::int attempts,
  count(DISTINCT floor(extract(epoch FROM execution_first_seen)/1800))::int windows,
  max(execution_first_seen) last_execution_seen,
  count(DISTINCT user_id)::int affected_users,
  count(DISTINCT (created_at AT TIME ZONE 'UTC')::date)::int failure_days,
  (array_agg(id ORDER BY created_at DESC,id DESC))[1] latest_log_id
  FROM executions GROUP BY 1,2,3,4 HAVING max(created_at)>now()-interval '26 hours'
  ORDER BY bool_or((s->>'urgent')::boolean) DESC,max(created_at) DESC`;

export async function adminIncidentState(reader:Pick<typeof reads,'queryRows'>=reads) {
  const evidence=await reader.queryRows<IncidentEvidence & { operation: string; model: string; category: string; attempts: number; fingerprint: string; affected_users: number; failure_days: number; latest_log_id: string }>(ADMIN_EVIDENCE_SQL);
  const deliveries=await reader.queryRows(`SELECT DISTINCT ON(details->>'fingerprint')
    details->>'fingerprint' fingerprint,details->>'delivery' delivery,alert_sent_at
    FROM error_logs WHERE function_name=$1 ORDER BY details->>'fingerprint',created_at DESC`,[ADMIN_ALERT_FUNCTION]);
  const byKey=new Map(deliveries.map(r=>[r.fingerprint,r]));
  return evidence.map(r=>({...r,status:adminActionable(r)?'action_required':'monitoring',
    action:adminActions[r.category]||adminActions.processing,
    email_status:byKey.get(r.fingerprint)?.delivery||'not_queued',
    emailed_at:byKey.get(r.fingerprint)?.alert_sent_at||null}));
}
