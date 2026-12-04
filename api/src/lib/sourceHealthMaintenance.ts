import { readerOrigin } from "./publicOrigins.js";
import type { HealthFeed, HealthWork } from "./sourceHealthPolicy.js";
import { getPool, query, queryOne, queryRows } from './db.js';
import { applyHealthDecision, canProbe, healthSnapshot, HEALTH_REASONS, nextReview, probeSource } from './sourceHealth.js';
import { getAuth } from './firebase.js';
import { getSecret } from './secrets.js';
import { escapeHtml } from './html.js';
import { logError } from './errorLogger.js';
import {retireSupersededMedia} from './supersededMedia.js';

interface SourceReview {
 days: number;
 feeds: (HealthFeed & { needs_attention?: boolean; expected_days?: number; mail_failed?: number })[];
 work: (HealthWork & { needs_attention?: boolean; published_at?: string | Date; historical?: boolean })[];
 events: { title: string; event: string; actor: string; created_at: string | Date }[];
 usage: { tokens: number | string; audio_seconds?: number }[];
 stats: { articles: number; marked_read: number; recaps: number };
 settings: { auto_apply: boolean };
}

export function reviewEmail(snapshot:SourceReview) {
 const issues=snapshot.feeds.filter((f)=>f.needs_attention??((['suspended','retrying'].includes(f.state)||f.quiet||f.mail_failed>0)&&!f.paused));
 const currentJobs=snapshot.work.filter((w)=>w.needs_attention!==false);
 const jobContext=(w:SourceReview["work"][number])=>`${snapshot.feeds.find((f)=>f.id===w.feed_id)?.title||w.kind} / ${w.title}${w.published_at?` (published ${new Date(w.published_at).toISOString().slice(0,10)})`:''}`;
 const tokens=snapshot.usage.reduce((n:number,r)=>n+Number(r.tokens),0);
 const audio=snapshot.usage.reduce((n:number,r)=>n+Number(r.audio_seconds||0),0)/60;
 const list=issues.map((f)=>`<li><strong>${escapeHtml(f.title)}</strong>: ${f.quiet?`No new content received for over ${f.expected_days} days (not proof of a dead source). `:''}${f.mail_failed?`${f.mail_failed} incoming emails failed processing. `:''}${f.reason?escapeHtml(HEALTH_REASONS[f.reason]||'Needs review'):''}. ${f.state==='suspended'?'Automatic work suspended.':f.state==='retrying'?'Bounded recovery attempts scheduled.':''} ${f.probe_at?`Latest diagnostic: ${escapeHtml(f.probe_result)}.`:'Not rechecked.'}</li>`).join('');
 const stopped=snapshot.feeds.filter((f)=>f.paused).map((f)=>`<li>${escapeHtml(f.title)} — following stopped; history retained.</li>`).join('');
 const changes=snapshot.events.map((e)=>`<li>${escapeHtml(e.title)} — ${escapeHtml(e.event)} (${escapeHtml(e.actor)}), ${escapeHtml(new Date(e.created_at).toISOString().slice(0,10))}</li>`).join('');
 const jobs=snapshot.work.map((w)=>`<li>${escapeHtml(jobContext(w))} — ${escapeHtml(w.diagnostic||HEALTH_REASONS[w.reason]||'Needs review')} (${w.historical?'historical / manual-only':escapeHtml(w.state)})</li>`).join('');
 const reviewUrl = `${readerOrigin()}/?panel=source-health`;
 const auto=snapshot.settings.auto_apply;
 const text=[`Your GoodBrief source review — last ${snapshot.days} days`,
  `${snapshot.stats.articles} articles received; ${snapshot.stats.marked_read} of those marked read; ${snapshot.stats.recaps} recaps; ${tokens} recorded tokens; ${Math.round(audio)} audio minutes.`,
  'SOURCES TO REVIEW',...issues.map((f)=>`${f.title}: ${f.state}. ${f.quiet?`No new arrivals for over ${f.expected_days} days (not proof of a dead source).`:''} ${HEALTH_REASONS[f.reason]||''} ${f.mail_failed?`${f.mail_failed} incoming emails failed processing.`:''}`),
  'STOPPED SOURCES',...snapshot.feeds.filter((f)=>f.paused).map((f)=>`${f.title}: stopped; history retained.`),
  'PROCESSING TASKS',...snapshot.work.map((w)=>`${jobContext(w)}: ${w.historical?'historical / manual-only':w.state}, ${w.diagnostic||HEALTH_REASONS[w.reason]||'Needs review'}`),
  'RECENT CHANGES',...snapshot.events.map((e)=>`${e.title}: ${e.event} (${e.actor})`),
  auto?'Automatic cleanup: repeatedly confirmed missing sources may be stopped after 14 days from this notice, after a fresh check. Silence alone never qualifies. All history is retained.':'Automatic cleanup is off; bounded failure protection remains active.',
  `Review, retry, stop or keep sources, and choose weekly/monthly/quarterly emails: ${reviewUrl}`,
  'Opening the link does not change anything. Usage is recorded telemetry, not a provider invoice.'].join('\n');
 const result={subject:`Your GoodBrief review: ${issues.length} sources need attention`,
  text,
  html:`<!doctype html><html lang="en"><head><title>Your GoodBrief review</title></head><body style="font-family:Arial,sans-serif;line-height:1.6;color:#202020"><main style="max-width:640px;margin:auto;padding:24px"><h1>Your GoodBrief review</h1><p>Your last ${snapshot.days} days, and the current state of your sources.</p><p>${snapshot.stats.articles} articles received · ${snapshot.stats.marked_read} of those marked read · ${snapshot.stats.recaps} recaps generated.</p><p>${tokens.toLocaleString('en')} recorded tokens · ${Math.round(audio)} transcription audio minutes. Recorded usage is not a provider invoice.</p><h2>${issues.length?'Sources to review':'No current source-fetch issues'}</h2><ul>${list}</ul><p>${currentJobs.length} current processing tasks need review; ${snapshot.work.length-currentJobs.length} historical or manual-only failures remain available below. ${snapshot.events.length} recent lifecycle events are available in your review.</p><p>${auto?'Automatic cleanup is enabled. Sources repeatedly confirmed missing may be stopped after 14 days from this notice, preserving all history. The review page shows exact deadlines; recovered sources and sources you keep are excluded.':'Automatic cleanup is off. Failed work is still suspended to prevent endless retries.'}</p><p><a style="display:inline-block;padding:14px 22px;background:#171717;color:white;border-radius:8px" href="${reviewUrl}">Review sources and choose actions</a></p><p>Opening this email or link never changes your account. You can change weekly, monthly or quarterly delivery and automatic cleanup on that page. Historical rate and reading statistics cover only the period measured since this feature was enabled.</p></main></body></html>`};
 return {...result,html:result.html.replace('<p><a style=',`<h2>Stopped sources</h2>${stopped?`<ul>${stopped}</ul>`:'<p>None.</p>'}<h2>Processing tasks</h2>${jobs?`<ul>${jobs}</ul>`:'<p>None need attention.</p>'}<h2>Recent changes</h2>${changes?`<ul>${changes}</ul>`:'<p>No recorded changes.</p>'}<p><a style=`)};
}

/** Daily, leased and bounded. Source protection itself is enforced at execution,
 * not by email cadence. No AI generation or paid proxy is used for this review. */
export async function runSourceHealthMaintenance() {
 const lock=await getPool().connect();
 const acquired=(await lock.query("SELECT pg_try_advisory_lock(hashtext('source-health-maintenance')) AS acquired")).rows[0].acquired;
 if(!acquired){lock.release();return {busy:true};}
 let checked=0,sent=0,applied=0;
 const deadline=Date.now()+240000;
 try {
  await retireSupersededMedia();
  // Expire private terminal resume metadata, never observations/run outcomes.
  await query(`UPDATE story_runs SET checkpoint=checkpoint-'metric_progress' WHERE id IN
    (SELECT id FROM story_runs WHERE status='error' AND retry_at IS NULL
     AND created_at<now()-interval '24 hours' AND checkpoint ? 'metric_progress' LIMIT 100)`);
  await query(`INSERT INTO source_health_settings(user_id) SELECT user_id FROM profiles WHERE approved=true ON CONFLICT DO NOTHING`);
  // Bounded detailed history; compact daily counters support annual comparison.
  await query(`DELETE FROM source_health_events WHERE created_at<now()-interval '400 days'`);
  await query(`DELETE FROM source_health_daily WHERE day<current_date-400`);
  await query(`DELETE FROM source_health_reports WHERE created_at<now()-interval '400 days' AND status NOT IN ('pending','sending')`);
  await query(`DELETE FROM source_health_work h WHERE h.kind<>'feed' AND
    ((h.state='healthy' AND h.updated_at<now()-interval '90 days') OR
    (h.kind IN ('podcast','youtube','publication') AND NOT EXISTS(SELECT 1 FROM articles a WHERE a.id=h.target_id AND a.user_id=h.user_id)) OR
    (h.kind='story' AND NOT EXISTS(SELECT 1 FROM stories s WHERE s.id=h.target_id AND s.user_id=h.user_id)) OR
    (h.kind='newsletter' AND NOT EXISTS(SELECT 1 FROM newsletter_raw_emails n WHERE n.id=h.target_id AND n.user_id=h.user_id)))`);
  // Admin system reports are now on demand; incident mail is action-driven.
  // Retain old report audit rows but never deliver a queued routine review.
  await query(`UPDATE source_health_reports SET status='failed',lease_until=NULL WHERE report_kind='system' AND status IN ('pending','sending')`);
  const requested=await queryRows(`SELECT user_id,target_id FROM source_health_work WHERE kind='feed' AND probe_requested AND (probe_at IS NULL OR probe_at<now()-interval '15 minutes') ORDER BY updated_at LIMIT 12`);
  for(const r of requested){if(Date.now()>deadline)break;await probeSource(r.user_id,r.target_id);checked++;}
  const due=await queryRows(`SELECT s.* FROM source_health_settings s JOIN profiles p ON p.user_id=s.user_id WHERE p.approved=true AND s.next_report_at<=now() ORDER BY s.next_report_at LIMIT 10`);
  for(const s of due) {
   if(Date.now()>deadline)break;
   const sources=await queryRows(`SELECT f.id,f.url,f.feed_type,f.feed_subtype,f.extraction_config FROM feeds f JOIN source_health_work h ON h.user_id=f.user_id AND h.work_key='sync:'||f.id WHERE f.user_id=$1 AND h.state<>'healthy' AND coalesce(f.extraction_config->>'paused','false')<>'true' ORDER BY h.probe_at NULLS FIRST,h.last_attempt_at NULLS FIRST`,[s.user_id]);
   for(const f of sources) if(checked<20&&Date.now()<deadline&&canProbe(f)){await probeSource(s.user_id,f.id);checked++;}
   const days=s.cadence==='weekly'?7:s.cadence==='monthly'?30:90;
   const snapshot=await healthSnapshot(s.user_id,days);
   await query(`INSERT INTO source_health_reports(user_id,period_end,snapshot) VALUES($1,current_date,$2) ON CONFLICT DO NOTHING`,[s.user_id,JSON.stringify(snapshot)]);
   await query(`UPDATE source_health_settings SET next_report_at=$2,last_report_at=now() WHERE user_id=$1`,[s.user_id,nextReview(s.cadence)]);
  }
  // Retrying an ambiguous send after Resend's idempotency window could duplicate
  // a report: park it visibly instead. Never start an auto-action timer on doubt.
  await query(`UPDATE source_health_reports SET status='uncertain' WHERE status IN ('pending','sending') AND first_send_at<now()-interval '23 hours'`);
  const pending=await queryRows(`SELECT r.id FROM source_health_reports r JOIN profiles p ON p.user_id=r.user_id WHERE p.approved=true AND r.report_kind='source' AND r.status IN ('pending','sending') AND r.attempts<3 AND (r.lease_until IS NULL OR r.lease_until<now()) ORDER BY r.created_at LIMIT 10`);
  for(const p of pending) {
   if(Date.now()>deadline)break;
   const r=await queryOne(`UPDATE source_health_reports SET status='sending',attempts=attempts+1,first_send_at=coalesce(first_send_at,now()),lease_until=now()+interval '5 minutes' WHERE id=$1 AND status IN ('pending','sending') AND (lease_until IS NULL OR lease_until<now()) RETURNING *`,[p.id]);
   if(!r)continue;
   try {
    const user=await getAuth().getUser(r.user_id);
    if(user.disabled||!user.emailVerified||!user.email)throw new Error('INELIGIBLE');
    if(r.report_kind==='system'&&user.customClaims?.admin!==true&&!await queryOne(`SELECT 1 FROM user_roles WHERE user_id=$1 AND role='admin'`,[r.user_id]))throw new Error('NOT_ADMIN');
    const key=await getSecret('RESEND_API_KEY'); if(!key)throw new Error('MAIL_KEY');
    let response:{id?:string}|undefined;
    const body=JSON.stringify({from:'GoodBrief <alerts@example.com>',to:[user.email],...reviewEmail(r.snapshot)});
    for(let attempt=0;attempt<3&&!response&&Date.now()<deadline;attempt++) {
     try {
      const res=await fetch('https://api.resend.com/emails',{method:'POST',signal:AbortSignal.timeout(15000),headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json','Idempotency-Key':`source-review-${r.id}`},body});
      if(res.ok){const sent=await res.json() as {id?:string};if(sent.id)response=sent;}
     }catch{/* Same key and exact bytes: bounded retries within the provider window. */}
    }
    if(!response)throw new Error('SEND_UNCONFIRMED');
    const delivery=await getPool().connect();
    try { await delivery.query('BEGIN');await delivery.query("SET LOCAL statement_timeout='5s'");
    await delivery.query(`UPDATE source_health_reports SET status='sent',sent_at=now(),provider_id=$2,lease_until=NULL WHERE id=$1`,[r.id,response.id||null]);
    // Timer only for exactly the issues the user was notified about; never roll
    // it forward when weekly reports repeat the same outstanding issue.
    for(const f of (r.report_kind==='system'||!r.snapshot.settings.auto_apply?[]:r.snapshot.feeds).filter((f)=>f.reason==='unavailable'&&f.state==='suspended'&&!f.paused)) {
     await delivery.query(`UPDATE source_health_work SET auto_apply_at=coalesce(auto_apply_at,now()+interval '14 days') WHERE user_id=$1 AND work_key=$2 AND version=$3 AND state='suspended' AND reason='unavailable' AND (keep_until IS NULL OR keep_until<now()) AND EXISTS(SELECT 1 FROM source_health_settings s WHERE s.user_id=$1 AND s.auto_apply)`,[r.user_id,f.work_key,f.version]);
    }
    await delivery.query('COMMIT');
    }catch(e){await delivery.query('ROLLBACK');throw e;}finally{delivery.release();}
    sent++;
   } catch { await query(`UPDATE source_health_reports SET status='uncertain',lease_until=NULL WHERE id=$1`,[r.id]);
    await logError({functionName:'source-health-email',source:'cron',userId:r.user_id,message:'Housekeeping email could not be confirmed after bounded attempts; no new cleanup deadline was started.',details:{report_id:r.id}});
   }
  }
  const actions=await queryRows(`SELECT h.* FROM source_health_work h JOIN source_health_settings s USING(user_id) JOIN profiles p USING(user_id) WHERE p.approved=true AND s.auto_apply AND h.auto_apply_at<=now() AND h.state='suspended' AND h.reason='unavailable' AND (h.keep_until IS NULL OR h.keep_until<now()) ORDER BY h.auto_apply_at LIMIT 10`);
  for(const a of actions) {
   if(checked>=30||Date.now()>deadline)break;
   await probeSource(a.user_id,a.target_id);checked++;
   const fresh=await queryOne(`SELECT * FROM source_health_work WHERE user_id=$1 AND work_key=$2`,[a.user_id,a.work_key]);
   if(fresh) { const result=await applyHealthDecision(a.user_id,{key:a.work_key,version:fresh.version,action:'stop'},true);if(result.status==='applied')applied++;
    else await query(`UPDATE source_health_work SET auto_apply_at=NULL WHERE user_id=$1 AND work_key=$2 AND version=$3`,[a.user_id,a.work_key,fresh.version]);
   }
  }
  return {checked,sent,applied};
 } finally {await lock.query("SELECT pg_advisory_unlock(hashtext('source-health-maintenance'))").catch(()=>undefined);lock.release();}
}
