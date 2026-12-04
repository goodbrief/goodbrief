import { readerOrigin } from "./publicOrigins.js";
import type { IncidentEvidence } from "./adminAlertPolicy.js";
import { requiredEnv } from "./deploymentEnv.js";
import { acquireBoundedClient } from './boundedReadDb.js';
import { getSecret } from './secrets.js';
import { ADMIN_ALERT_FUNCTION, adminActionable, adminActions } from './adminAlertPolicy.js';
import { escapeHtml } from './html.js';
import type { PoolClient } from 'pg';
import { ADMIN_EVIDENCE_SQL } from './adminIncidentState.js';
import { NOTIFICATION_BACKLOG_SQL } from './notificationHealth.js';

// Reuse the existing durable error-log outbox. No additional scheduler, service,
// dependency, provider call or schema migration. This module never logs through
// logError: delivery trouble must not recursively generate email.
export function adminIncidentEmail(incident:IncidentEvidence & { category: string; operation: string; model: string; latest_log_id: string }) {
  const action=adminActions[incident.category]||adminActions.processing;
  const text=[`GoodBrief needs attention: ${incident.category}`, '',
    `Operation: ${incident.operation}`,`Model: ${incident.model}`,
    `Observed: ${incident.first_seen} to ${incident.last_seen}`,
    `${incident.attempts} independent runs with failures across ${incident.windows} half-hour windows. Retries of the same story run count once.`,
    `Latest log ID: ${incident.latest_log_id}`,'',action,'',
    'This is an actionable investigation, not proof of a permanent fault. Known successful source/job recovery is excluded before sending. Silence alone is not treated as recovery.',
    'This incident will not send hourly or daily reminders. Routine source problems remain in Source Health.',
    `Open protected logs: ${readerOrigin()}/?panel=admin`,'',
    'Maintenance handoff: investigate this operation and log ID; verify the cause, fix confirmed failures, test and deploy through the reviewed release process. Keep BYOK and tenant isolation intact.'].join('\n');
  return {subject:`[GoodBrief] Action needed: ${incident.operation} — ${incident.category}`,text,
    html:`<!doctype html><html lang="en"><head><title>GoodBrief needs attention</title></head><body><pre style="font-family:Arial,sans-serif;white-space:pre-wrap;line-height:1.6">${escapeHtml(text)}</pre></body></html>`};
}

export async function evaluateAdminAlerts():Promise<void> {
  let client:PoolClient;
  try {client=await acquireBoundedClient();}
  catch {console.error('Admin action alert database unavailable');return;}
  let locked=false;
  try {
    await client.query("SET statement_timeout='8s'");
    locked=(await client.query("SELECT pg_try_advisory_lock(hashtext('admin-action-alerts')) AS acquired")).rows[0].acquired;
    if(!locked)return;
    // Only post-rollout, policy-classified server evidence is considered. Never
    // replay months of old errors or count notification rows as fresh failures.
    const rows=(await client.query(ADMIN_EVIDENCE_SQL)).rows;
    for(const r of rows.filter(adminActionable)) {
      const previous=(await client.query(`SELECT id,details FROM error_logs WHERE function_name=$1
        AND details->>'fingerprint'=$2 ORDER BY created_at DESC LIMIT 1`,[ADMIN_ALERT_FUNCTION,r.fingerprint])).rows[0];
      if(previous) {
        // Seven days with NO new evidence starts a new incident; not a claim of
        // successful recovery. Continuously failing incidents never send reminders.
        const last=new Date(previous.details.last_observed).getTime();
        if(new Date(r.first_seen).getTime()-last<7*86400000) {
          await client.query(`UPDATE error_logs SET details=details||jsonb_build_object('last_observed',$2::text) WHERE id=$1`,[previous.id,new Date(r.last_seen).toISOString()]);
          continue;
        }
      }
      await client.query(`INSERT INTO error_logs(source,function_name,level,message,is_critical,details)
        VALUES('cron',$1,'error','A persistent system problem needs administrator attention',true,$2::jsonb)`,
        [ADMIN_ALERT_FUNCTION,JSON.stringify({fingerprint:r.fingerprint,last_observed:new Date(r.last_seen).toISOString(),
          delivery:'pending',attempts:0,incident:r})]);
    }
    await client.query(`UPDATE error_logs SET details=details||'{"delivery":"uncertain"}'::jsonb
      WHERE function_name=$1 AND details->>'delivery'='pending' AND details ? 'first_send_at'
      AND (details->>'first_send_at')::timestamptz<now()-interval '23 hours'`,[ADMIN_ALERT_FUNCTION]);
    const pending=(await client.query(`SELECT id,details FROM error_logs WHERE function_name=$1
      AND details->>'delivery'='pending' AND coalesce((details->>'attempts')::int,0)<3
      AND (NOT(details ? 'last_send_at') OR (details->>'last_send_at')::timestamptz<now()-interval '1 hour')
      ORDER BY created_at LIMIT 5`,[ADMIN_ALERT_FUNCTION])).rows;
    for(const row of pending) {
      // Recheck current eligibility before each delivery attempt, including
      // cancellation of queued mail after confirmed job recovery.
      if(!rows.some(r=>r.fingerprint===row.details.fingerprint && adminActionable(r))) {
        await client.query(`UPDATE error_logs SET details=details||'{"delivery":"superseded"}'::jsonb WHERE id=$1`,[row.id]);
        continue;
      }
      const key=await getSecret('RESEND_API_KEY');
      if(!key)throw new Error('Admin alert delivery credential unavailable');
      // Freeze the exact payload before the first attempt. Provider idempotency
      // requires identical bytes on retry even as new failures arrive.
      const body=row.details.body||JSON.stringify({from:'GoodBrief Alerts <alerts@example.com>',
        to:[requiredEnv("ADMIN_ALERT_EMAIL")],...adminIncidentEmail(row.details.incident)});
      await client.query(`UPDATE error_logs SET details=details||jsonb_build_object('body',$2::text,
        'first_send_at',coalesce(details->>'first_send_at',now()::text),'last_send_at',now()::text,
        'attempts',coalesce((details->>'attempts')::int,0)+1) WHERE id=$1`,[row.id,body]);
      let response:Response;
      try {response=await fetch('https://api.resend.com/emails',{method:'POST',signal:AbortSignal.timeout(15000),
        headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json','Idempotency-Key':`admin-incident-${row.id}`},body});}
      catch {console.error('Admin action email delivery deferred',{notificationId:row.id});continue;}
      const data=response.ok?await response.json().catch(()=>null) as { id?: string }:null;
      const sent=response.ok&&typeof data?.id==='string';
      const terminal=!response.ok&&response.status<500&&response.status!==429;
      await response.body?.cancel().catch(()=>undefined);
      await client.query(`UPDATE error_logs SET alert_sent_at=CASE WHEN $2 THEN now() ELSE alert_sent_at END,
        details=details||jsonb_build_object('delivery',CASE WHEN $2 THEN 'sent' WHEN $3 OR (details->>'attempts')::int>=3 THEN 'uncertain' ELSE 'pending' END)
        WHERE id=$1`,[row.id,sent,terminal]);
      if(!sent)console.error('Admin action email delivery unconfirmed',{notificationId:row.id,status:response.status});
    }
    const blocked=Number((await client.query(NOTIFICATION_BACKLOG_SQL)).rows[0]?.blocked||0);
    // Native Google monitoring consumes these fixed fields, independently of
    // Resend and application email. No secrets, IDs or private data in telemetry.
    console.log(JSON.stringify({goodbrief_notification_pipeline:'evaluated',delivery_blocked:blocked>0}));
  } catch {console.error('Admin action alert evaluation or delivery unavailable');}
  finally {
    let damaged=false;
    if(locked)await client.query("SELECT pg_advisory_unlock(hashtext('admin-action-alerts'))").catch(()=>{damaged=true;});
    await client.query('RESET statement_timeout').catch(()=>{damaged=true;});
    client.release(damaged); // Never return an uncertain session lock to the pool.
  }
}
