import { readerOrigin } from "./publicOrigins.js";
import { queryOne,queryRows } from './boundedReadDb.js';
import { escapeHtml } from './html.js';
import { adminIncidentState } from './adminIncidentState.js';
import { adminActions } from './adminAlertPolicy.js';

export function safeHealthLabel(value:unknown) {
 const s=String(value||'');
 return /^[a-z0-9][a-z0-9_.:/ -]{0,99}$/i.test(s)&&!/(?:sk-|AIza|Bearer|token|secret|password)/i.test(s)?s:'unattributed';
}
export function adminReportText(report: { generated_at: string; since: string; totals: Record<string, unknown>; usage: Record<string, unknown>[]; issues: Array<Record<string, unknown> & { category?: string }>; blockers?: Record<string, unknown>[]; coverage: Record<string, unknown> }):string {
 const n=(x:unknown)=>Number(x||0).toLocaleString('en');
 const lines=[`GoodBrief on-demand system review — ${report.generated_at}`,`Window: ${report.since} to ${report.generated_at}`,'',
  `Users: ${n(report.totals.users)} approved; ${n(report.totals.active_users)} with recorded reads in the period.`,
  `Sources: ${n(report.totals.sources)} total; ${n(report.totals.stopped)} stopped; ${n(report.totals.suspended)} automatically suspended.`,
  `Articles: ${n(report.totals.articles)} retained; ${n(report.totals.new_articles)} received; ${n(report.totals.read_events)} first marked-read events.`,
  `Recaps: ${n(report.totals.recaps)} generated. Database: ${n(report.totals.database_bytes)} bytes (not a storage-capacity or billing forecast).`,
  `Automation attempts: ${n(report.totals.attempts)}; failures: ${n(report.totals.failures)}. Missing earlier measurements are not zero activity.`,
  `Managed source problems: ${n(report.totals.managed_logs)} log entries, kept separate from system issues.`,
  '', 'RECORDED AI USAGE (not an invoice)'];
 for(const u of report.usage)lines.push(`- ${safeHealthLabel(u.provider)} / ${safeHealthLabel(u.model)} / ${safeHealthLabel(u.feature)}: ${n(u.calls)} calls; ${n(u.input_tokens)} input + ${n(u.output_tokens)} output = ${n(u.tokens)} recorded tokens; ${n(Math.round(Number(u.audio_seconds||0)/60))} audio min.`);
 lines.push('',`ACTIONABLE INVESTIGATION CANDIDATES (${report.issues.length})`,
  'These are recent recurring failures, or recent database/provider contract failures, not proof of an unresolved permanent fault. Investigate before changing anything. Expected auto-managed source failures are excluded.');
 for(const [index,r] of report.issues.entries())lines.push('',`${index+1}. ${r.category} — ${safeHealthLabel(r.function_name)} (${safeHealthLabel(r.model)})`,
  `   ${n(r.errors)} recorded executions across ${n(r.failure_days)} UTC days and ${n(r.affected_users)} users; first ${r.first_seen}; last ${r.last_seen}. Latest log ID: ${r.latest_log_id}.`,
  `   Next step: ${adminActions[r.category]||adminActions.processing}`);
 lines.push('','CURRENT SUSPENDED PROCESSING (including older unresolved items)');
 for(const r of report.blockers||[])lines.push(`- ${safeHealthLabel(r.kind)} / ${safeHealthLabel(r.reason)}: ${n(r.items)} suspended items across ${n(r.affected_users)} users. Last attempt: ${r.last_attempt||'not recorded'}. Review owner Source Health and protected logs before retrying.`);
 lines.push('','PASTE-IN HANDOFF',
  'Please investigate the candidates above in the GoodBrief repository and authenticated admin logs. Verify whether each still reproduces, identify the affected API/model/schema, fix confirmed causes, and add regression tests. Keep tenant boundaries and BYOK intact; never include credential values in output. Do not re-enable suspended work indiscriminately.',
  '',`Measurement coverage: source-health counters since ${report.coverage.health_since||'not measured yet'}; first-read tracking began with this feature. Error retention may be shorter than this report window. Raw log entries may contain multiple records for one failed job.`,
  `Full detail and refresh: ${readerOrigin()}/?panel=admin`);
 return lines.join('\n');
}
export async function adminHealthSnapshot() {
 const now=new Date(),since=new Date(now.getTime()-90*86400000).toISOString();
 const totals=await queryOne(`SELECT
  (SELECT count(*) FROM profiles WHERE approved=true) users,
  (SELECT count(DISTINCT user_id) FROM articles WHERE first_marked_read_at >= $1) active_users,
  (SELECT count(*) FROM feeds) sources,
  (SELECT count(*) FROM feeds WHERE extraction_config->>'paused'='true') stopped,
  (SELECT count(*) FROM source_health_work WHERE kind='feed' AND state='suspended') suspended,
  (SELECT count(*) FROM articles) articles,
  (SELECT count(*) FROM articles WHERE created_at >= $1) new_articles,
  (SELECT count(*) FROM articles WHERE first_marked_read_at >= $1) read_events,
  (SELECT count(*) FROM digests WHERE created_at >= $1) recaps,
  pg_database_size(current_database()) database_bytes,
  (SELECT sum(attempts) FROM source_health_daily WHERE day >= $1::date) attempts,
  (SELECT sum(failures) FROM source_health_daily WHERE day >= $1::date) failures,
  (SELECT count(*) FROM error_logs WHERE created_at >= $1 AND details->>'managed_source'='true') managed_logs`,[since]);
 const usage=await queryRows(`SELECT provider,model,feature,count(*)::int calls,sum(prompt_tokens)::bigint input_tokens,
  sum(completion_tokens)::bigint output_tokens,sum(total_tokens)::bigint tokens,sum(audio_seconds)::float8 audio_seconds
  FROM llm_usage WHERE created_at >= $1 AND feature NOT LIKE '__reservation__:%' GROUP BY provider,model,feature ORDER BY sum(total_tokens) DESC`,[since]);
 const issues=(await adminIncidentState()).filter(r=>r.status==='action_required')
   .map(r=>({...r,function_name:r.operation,errors:r.attempts}));
 const coverage=await queryOne(`SELECT min(day) health_since FROM source_health_daily`);
 const blockers=await queryRows(`SELECT kind,reason,count(*)::int items,count(DISTINCT user_id)::int affected_users,max(last_attempt_at) last_attempt
  FROM source_health_work WHERE kind<>'feed' AND state='suspended' AND reason<>'superseded' GROUP BY kind,reason ORDER BY count(*) DESC`);
 const report={generated_at:now.toISOString(),since,totals,usage:usage.map(r=>({...r,provider:safeHealthLabel(r.provider),model:safeHealthLabel(r.model),feature:safeHealthLabel(r.feature)})),issues:issues.map(r=>({...r,function_name:safeHealthLabel(r.function_name),model:safeHealthLabel(r.model)})),blockers,coverage};
 return {...report,text:adminReportText(report)};
}
export function adminHealthEmail(snapshot:{ text: string }) {
 return {subject:'GoodBrief quarterly admin review — system health and action list',text:snapshot.text,
  html:`<!doctype html><html lang="en"><head><title>GoodBrief system review</title></head><body style="font-family:Arial,sans-serif;line-height:1.6"><h1>Quarterly system review</h1><p>Copy the briefing below into a maintenance session, or open the <a href="${readerOrigin()}/?panel=admin">admin dashboard</a>.</p><pre style="white-space:pre-wrap;overflow-wrap:anywhere;font-family:inherit">${escapeHtml(snapshot.text)}</pre></body></html>`};
}
