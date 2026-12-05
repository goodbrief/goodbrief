import { getPool, query, queryOne, queryRows } from './db.js';
import { safeFetch, SsrfError } from './ssrf.js';
import { fetchPodcastRss } from './podcastRssFetch.js';
import { parseRSSorAtom } from './xml.js';
import { parsePodcastFeed } from './podcastRss.js';
import * as healthReads from './boundedReadDb.js';
import { healthSourceMode, sourceNeedsAttention, feedRecommendation, processingReview, type HealthFeed, type HealthWork } from './sourceHealthPolicy.js';
import { processingFailureReason } from './processingFailures.js';
import { readHealthActions } from './sourceHealthActions.js';

export const HEALTH_REASONS: Record<string,string> = {
 healthy:'Working normally', unavailable:'Source could not be found', credentials:'A key, permission or billing setting needs attention',
 access:'The publisher blocked access', quota:'Provider quota or usage budget reached', format:'The source format could not be processed',
 size:'Source exceeds the download size limit; this is not a format or access failure',
 temporary:'Repeated processing or network failures', unknown:'Not checked yet',
 manual_review:'Manual check failed; no automatic retry is queued', superseded:'A newer episode replaced this item in automatic processing',
};
export function sourceSilence(feed:HealthFeed,now=new Date()) {
 const defaults:Record<string,number>={rss:30,youtube:60,podcast:90,newsletter:45,agent_news:14,publication:180,x:30,crawler:90,polymarket:30};
 const configured=Number(feed.expected_interval_days);
 const mode=healthSourceMode(feed);
 const days=Number.isInteger(configured)&&configured>=1&&configured<=730?configured:['market','tracker','collection'].includes(mode)?null:defaults[feed.feed_type];
 const last=feed.last_arrival||feed.created_at;
 const manualX=feed.feed_type==='x'&&(feed.x_polling_frequency==='manual'||feed.extraction_config?.x_polling?.frequency==='manual');
 const supported=!!days&&!feed.paused&&mode!=='collection'&&!manualX;
 return {expected_days:days||null,quiet:!!(supported&&last&&now.getTime()-new Date(last).getTime()>days*86400000)};
}
export function cadenceMonths(cadence:string):number { return cadence==='quarterly'?3:1; }
export function nextReview(cadence:string, from=new Date()):Date {
 const d=new Date(from);
 if(cadence==='weekly') d.setUTCDate(d.getUTCDate()+7);
 else { const day=d.getUTCDate(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth()+cadenceMonths(cadence)); const last=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate(); d.setUTCDate(Math.min(day,last)); }
 return d;
}
export function canProbe(feed:HealthFeed):boolean {
 return ['rss','podcast','publication'].includes(feed.feed_type) && /^https?:\/\//.test(feed.url||'')
  && !(feed.feed_type==='rss'&&feed.feed_subtype)
  && healthSourceMode(feed)!=='collection' && !feed.extraction_config?.fetch_via && !feed.extraction_config?.fetch_via_firecrawl && !feed.extraction_config?.manual;
}
export function autoStopEligible(work:HealthWork, now=new Date()):boolean {
 return work.kind==='feed' && work.state==='suspended' && work.reason==='unavailable'
  && work.probe_result==='unavailable' && !!work.probe_at && now.getTime()-new Date(work.probe_at).getTime()<86400000
  && now.getTime()>=new Date(work.probe_at).getTime()
  && !!work.auto_apply_at && new Date(work.auto_apply_at)<=now && (!work.keep_until||new Date(work.keep_until)<=now);
}
/** No catch/fail-open: if health state cannot be read, don't spend on automatic work. */
export async function automaticWorkAllowed(userId:string,key:string):Promise<boolean> {
 const row=await queryOne(`SELECT state,next_retry_at FROM source_health_work WHERE user_id=$1 AND work_key=$2`,[userId,key]);
 return !row || (row.state!=='suspended' && (!row.next_retry_at||new Date(row.next_retry_at)<=new Date()));
}

// Preserve the text representation used by health clients for legacy scalar settings.
function scalarSetting(path: string) {
 const value = `f.extraction_config#>'{${path}}'`;
 return `CASE WHEN jsonb_typeof(${value}) IN ('string','number','boolean') THEN f.extraction_config#>>'{${path}}' END`;
}

export async function healthSnapshot(userId:string, days=90, reads:Pick<typeof healthReads,'queryOne'|'queryRows'>=healthReads) {
 const {queryOne,queryRows}=reads;
 const since=new Date(Date.now()-days*86400000).toISOString();
 const settings=await queryOne(`SELECT cadence,auto_apply,next_report_at,last_report_at FROM source_health_settings WHERE user_id=$1`,[userId])||{cadence:'quarterly',auto_apply:true,next_report_at:null,last_report_at:null};
 const feeds=await queryRows<HealthFeed & {id:string;total_items:number;summarized_items:number}>(`SELECT f.id,f.title,f.url,f.feed_type,f.feed_subtype,f.created_at,
   coalesce(f.extraction_config->>'manual','false')='true' AS manual,
   coalesce(f.extraction_config->>'paused','false')='true' AS paused,
   ${scalarSetting('frequency')} AS frequency,
   ${scalarSetting('x_polling,frequency')} AS x_polling_frequency,
   coalesce(f.extraction_config->>'auto_transcribe','false')='true' AS auto_transcribe,
   coalesce(f.extraction_config->>'ai_summary_enabled','false')='true' AS ai_summary_enabled,
   coalesce(f.extraction_config->>'auto_process','false')='true' AS auto_process,
   coalesce(f.extraction_config->>'fetch_via','')<>'' OR coalesce(f.extraction_config->>'fetch_via_firecrawl','false')='true' AS paid_fetch,
   ${scalarSetting('expected_interval_days')} AS expected_interval_days,
   ${scalarSetting('hydrate_content')} AS hydrate_content,
   ${scalarSetting('hydration_policy_reason')} AS hydration_policy_reason,
   s.last_success_at,s.last_error_at,s.consecutive_errors,
   h.work_key,h.state,h.reason,h.failures,h.version,h.next_retry_at,h.suspended_at,h.keep_until,
   h.probe_at,h.probe_result,h.probe_requested,h.auto_apply_at,h.auto_applied_at,
   a.last_arrival,a.last_published,latest.id AS latest_episode_id,
   totals.total_items,summarized.total_items AS summarized_items,
   coalesce(d.attempts,0)::int AS attempts,coalesce(d.errors,0)::int AS errors
   FROM feeds f LEFT JOIN feed_sync_status s ON s.feed_id=f.id
   LEFT JOIN source_health_work h ON h.user_id=f.user_id AND h.work_key='sync:'||f.id
   LEFT JOIN LATERAL (SELECT created_at AS last_arrival,published_at AS last_published FROM articles WHERE user_id=f.user_id AND feed_id=f.id ORDER BY created_at DESC,id DESC LIMIT 1) a ON true
   LEFT JOIN (SELECT work_key,sum(attempts) attempts,sum(failures) errors FROM source_health_daily WHERE user_id=$1 AND day >= $2::date GROUP BY work_key) d ON d.work_key='sync:'||f.id
   LEFT JOIN LATERAL (SELECT id FROM articles WHERE user_id=f.user_id AND feed_id=f.id
      AND content_source=f.feed_type AND f.feed_type IN ('podcast','youtube')
      ORDER BY published_at DESC,id DESC LIMIT 1) latest ON true
   LEFT JOIN LATERAL (SELECT count(*)::int total_items
      FROM articles WHERE user_id=f.user_id AND feed_id=f.id AND f.feed_type IN ('podcast','youtube','publication')) totals ON true
   LEFT JOIN LATERAL (SELECT count(*)::int total_items
      FROM articles WHERE user_id=f.user_id AND feed_id=f.id AND f.feed_type IN ('podcast','youtube','publication')
      AND content_source IN ('podcast','youtube','publication') AND ai_summary IS NOT NULL) summarized ON true
   WHERE f.user_id=$1 ORDER BY CASE h.state WHEN 'suspended' THEN 0 WHEN 'retrying' THEN 1 ELSE 2 END,f.title`,[userId,since]);
 const rawWork=await queryRows<HealthWork & {target_id:string;kind:string;work_key:string;version:number;recorded_failures:number;transcript_saved:boolean;published_at:string}>(`SELECT h.*,coalesce(a.title,st.name,mail.subject,'Processing task') AS title,coalesce(a.feed_id,mail.feed_id) feed_id,
   coalesce(a.published_at,mail.email_date) AS published_at,coalesce(a.created_at,mail.created_at) AS received_at,
   coalesce(h.last_attempt_at,a.ai_summary_last_attempt_at) AS attempted_at,
   st.archived AS story_archived,st.auto_enrich_schedule AS story_schedule,
   coalesce(mail.status,pt.status,pi.status) AS processing_status,pt.transcript_text IS NOT NULL AS transcript_saved,
   CASE WHEN h.kind='youtube' THEN h.failures ELSE coalesce(mail.ai_attempts,pt.attempts,a.ai_summary_attempts,h.failures) END AS recorded_failures,
   coalesce(pt.error,pi.error,mail.error) AS private_error,
   a.ai_summary IS NOT NULL AS summary_saved
   FROM source_health_work h LEFT JOIN articles a ON a.id=h.target_id AND a.user_id=h.user_id
   LEFT JOIN stories st ON st.id=h.target_id AND st.user_id=h.user_id
   LEFT JOIN newsletter_raw_emails mail ON h.kind='newsletter' AND mail.id=h.target_id AND mail.user_id=h.user_id
   LEFT JOIN podcast_transcripts pt ON h.kind='podcast' AND pt.article_id=h.target_id AND pt.user_id=h.user_id
   LEFT JOIN publication_issues pi ON h.kind='publication' AND pi.article_id=h.target_id AND pi.user_id=h.user_id
   WHERE h.user_id=$1 AND h.kind<>'feed' AND h.state<>'healthy'
   AND (a.id IS NOT NULL OR st.id IS NOT NULL OR mail.id IS NOT NULL)
   AND (a.id IS NULL OR a.ai_summary IS NULL)
   AND (mail.id IS NULL OR mail.status NOT IN ('done','skipped'))
   ORDER BY coalesce(a.published_at,mail.email_date) DESC NULLS LAST,h.updated_at DESC,h.work_key LIMIT 201`,[userId]);
 const profile=await queryOne(`SELECT coalesce((preferences->'podcast_episode_recap'->>'enabled')::boolean,true) AS podcast_enabled FROM profiles WHERE user_id=$1`,[userId]);
 const workCounts=await queryRows(`SELECT coalesce(a.feed_id,n.feed_id)::text AS feed_id,h.kind,count(*)::int AS failures,
   count(*) FILTER(WHERE coalesce(f.extraction_config->>'paused','false')<>'true' AND
    (h.kind='newsletter' AND n.status='failed' OR h.kind='publication' AND f.extraction_config->>'auto_process'='true'
     OR h.kind IN ('podcast','youtube') AND a.id=latest.id
      AND (h.kind='podcast' AND f.extraction_config->>'auto_transcribe'='true' AND $2::boolean
       OR h.kind='youtube' AND f.extraction_config->>'ai_summary_enabled'='true'
        AND lower(btrim(a.title)) NOT IN ('private video','deleted video','unavailable video'))))::int current_failures
   FROM source_health_work h LEFT JOIN articles a ON a.id=h.target_id AND a.user_id=h.user_id
   LEFT JOIN newsletter_raw_emails n ON h.kind='newsletter' AND n.id=h.target_id AND n.user_id=h.user_id
   LEFT JOIN feeds f ON f.id=coalesce(a.feed_id,n.feed_id) AND f.user_id=h.user_id
   LEFT JOIN LATERAL (SELECT id FROM articles WHERE user_id=h.user_id AND feed_id=a.feed_id
     AND content_source=h.kind AND h.kind IN ('podcast','youtube') ORDER BY published_at DESC,id DESC LIMIT 1) latest ON true
   WHERE h.user_id=$1 AND h.kind<>'feed' AND h.state<>'healthy' AND (a.id IS NOT NULL OR n.id IS NOT NULL)
   AND (a.id IS NULL OR a.ai_summary IS NULL) AND (n.id IS NULL OR n.status NOT IN ('done','skipped')) GROUP BY 1,2`,[userId,profile?.podcast_enabled!==false]);
 const feedById=new Map(feeds.map(f=>[f.id,f]));
 const work=rawWork.slice(0,200).map(({private_error,...w})=>processingReview({
   ...w,diagnostic:private_error?processingFailureReason(new Error(private_error)):null
 },feedById.get(w.feed_id),profile?.podcast_enabled!==false));
 const events=await queryRows(`SELECT e.id,e.kind,e.event,e.actor,e.reason,e.created_at,e.target_id,coalesce(f.title,a.title,s.name,n.subject,'Removed item') title
   FROM source_health_events e LEFT JOIN feeds f ON e.kind='feed' AND f.id=e.target_id AND f.user_id=e.user_id
   LEFT JOIN articles a ON a.id=e.target_id AND a.user_id=e.user_id LEFT JOIN stories s ON s.id=e.target_id AND s.user_id=e.user_id
   LEFT JOIN newsletter_raw_emails n ON e.kind='newsletter' AND n.id=e.target_id AND n.user_id=e.user_id
   WHERE e.user_id=$1 AND e.created_at >= $2 ORDER BY e.created_at DESC,e.id DESC LIMIT 200`,[userId,since]);
 const actionHistory=await readHealthActions(userId,since,queryRows);
 const stats=await queryOne(`SELECT count(*)::int AS articles,count(*) FILTER(WHERE is_read)::int AS marked_read,
   count(*) FILTER(WHERE is_starred)::int AS starred FROM articles WHERE user_id=$1 AND created_at >= $2`,[userId,since]);
 const reading=await queryOne(`SELECT count(*)::int AS first_marked_read FROM articles WHERE user_id=$1 AND first_marked_read_at >= $2`,[userId,since]);
 const recaps=await queryOne(`SELECT count(*)::int AS generated FROM digests WHERE user_id=$1 AND created_at >= $2`,[userId,since]);
 const usage=await queryRows(`SELECT feature,provider,model,key_id,sum(prompt_tokens)::bigint input_tokens,
   sum(completion_tokens)::bigint output_tokens,sum(total_tokens)::bigint tokens,count(*)::int calls,sum(audio_seconds)::double precision audio_seconds
   FROM llm_usage WHERE user_id=$1 AND created_at >= $2 AND feature NOT LIKE '__reservation__:%'
   GROUP BY feature,provider,model,key_id ORDER BY sum(total_tokens) DESC`,[userId,since]);
 const stories=await queryRows(`SELECT id,name,story_type,archived,last_enriched_at,auto_enrich_schedule,metric_config->'lastSync' AS last_sync FROM stories WHERE user_id=$1 ORDER BY name`,[userId]);
 const reports=await queryRows(`SELECT id,period_end,status,sent_at,created_at FROM source_health_reports WHERE user_id=$1 AND report_kind='source' ORDER BY created_at DESC LIMIT 8`,[userId]);
 const coverage=await queryOne(`SELECT min(day) AS health_since FROM source_health_daily WHERE user_id=$1`,[userId]);
 const mail=await queryRows(`SELECT feed_id,max(created_at) AS last_received,count(*) FILTER(WHERE status='failed')::int AS failed,count(*) FILTER(WHERE status IN ('pending','processing'))::int AS pending FROM newsletter_raw_emails WHERE user_id=$1 GROUP BY feed_id`,[userId]);
 const mailByFeed=new Map(mail.map(m=>[m.feed_id,m]));
 return {settings,feeds:feeds.map(f=>{const m=mailByFeed.get(f.id);const last=[m?.last_received,f.last_arrival].filter(Boolean).sort((a,b)=>new Date(b).getTime()-new Date(a).getTime())[0]||null;const source={...f,last_arrival:last};
  const review={...source,...sourceSilence(source),review_mode:healthSourceMode(source),
   can_probe:canProbe({...f,extraction_config:{manual:f.manual,fetch_via:f.paid_fetch?'paid':undefined}}),
   can_retry:!f.paused&&!f.manual&&healthSourceMode(f)!=='collection'&&!['newsletter','agent_news'].includes(f.feed_type),
   processing_failures:workCounts.filter(w=>w.feed_id===f.id).reduce((n,w)=>n+Number(w.failures),0),
   current_processing_failures:workCounts.filter(w=>w.feed_id===f.id).reduce((n,w)=>n+Number(w.current_failures),0),
   mail_failed:m?.failed||0,mail_pending:m?.pending||0};
  return {...review,needs_attention:sourceNeedsAttention(review),recommendation:feedRecommendation(review)};
 }),work,work_truncated:rawWork.length>200,events,...actionHistory,stats:{...stats,...reading,recaps:recaps?.generated||0},usage,stories,reports,coverage,since,days};
}

/** A diagnostic only: never ingests content, runs a model, calls a paid proxy,
 * resets last_success_at or resumes a user-stopped subscription. */
export async function probeSource(userId:string,feedId:string) {
 const client=await getPool().connect();let claim:{version:number};
 try {
  await client.query('BEGIN');await client.query("SET LOCAL statement_timeout='5s'");
  const locked=(await client.query(`SELECT pg_try_advisory_xact_lock(hashtext('health-probe:'||$1)) acquired`,[userId])).rows[0]?.acquired;
  if(!locked){await client.query('ROLLBACK');return 'recent_or_running';}
  claim=(await client.query<{version:number}>(`UPDATE source_health_work SET probe_lease_until=now()+interval '2 minutes',probe_requested=false
   WHERE user_id=$1 AND work_key='sync:'||$2 AND (probe_lease_until IS NULL OR probe_lease_until<now())
    AND (probe_at IS NULL OR probe_at<now()-interval '15 minutes')
    AND (SELECT count(*) FROM source_health_work WHERE user_id=$1 AND (probe_at>now()-interval '15 minutes' OR probe_lease_until>now()))<12
    AND (SELECT count(*) FROM source_health_work WHERE user_id=$1 AND probe_lease_until>now())<2
    RETURNING *`,[userId,feedId])).rows[0];
  await client.query('COMMIT');
 }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
 if(!claim) return 'recent_or_running';
 const feed=await queryOne(`SELECT id,url,feed_type,feed_subtype,extraction_config FROM feeds WHERE id=$1 AND user_id=$2`,[feedId,userId]);
 let result='not_checked';
 if(feed && canProbe(feed)) {
  try {
   {
    const res=feed.feed_type==='podcast' ? await fetchPodcastRss(feed.url)
      : await safeFetch(feed.url,{timeoutMs:10000,maxBytes:2*1024*1024,headers:{'User-Agent':'GoodBrief source health/1.0'}});
    if([404,410].includes(res.status)) result='unavailable';
    else if(!res.ok) result=[401,403].includes(res.status)?'access':'temporary';
    else { const body=await res.text(); result=feed.feed_type==='publication'?(body.includes('.pdf')?'reachable':'format'):feed.feed_type==='podcast' ? (parsePodcastFeed(body).episodes.length?'reachable':'format') : (parseRSSorAtom(body).length?'reachable':'format'); }
   }
  } catch (error) { result=error instanceof SsrfError && error.code==='size' ? 'size' : 'temporary'; }
 }
 // A config edit or real sync during the network request invalidates this probe.
 await query(`UPDATE source_health_work h SET probe_at=now(),probe_result=$3,probe_lease_until=NULL,updated_at=now(),
   state=CASE WHEN $3='reachable' AND state<>'healthy' THEN 'retrying' ELSE state END,
   failures=CASE WHEN $3='reachable' AND state<>'healthy' THEN 5 ELSE failures END,
   version=version+1,
   next_retry_at=CASE WHEN $3='reachable' THEN now() ELSE next_retry_at END,
   auto_apply_at=CASE WHEN $3='reachable' THEN NULL ELSE auto_apply_at END
   WHERE user_id=$1 AND work_key='sync:'||$2 AND version=$4
    AND EXISTS(SELECT 1 FROM feeds f WHERE f.id=$2::uuid AND f.user_id=$1 AND f.url=$5 AND f.extraction_config IS NOT DISTINCT FROM $6::jsonb)`,
  [userId,feedId,result,claim.version,feed?.url||'',JSON.stringify(feed?.extraction_config??null)]);
 return result;
}

export async function saveHealthSettings(userId:string,input:Record<string,unknown>,cadenceOnly=false) {
 if(!['weekly','monthly','quarterly'].includes(String(input.cadence))||(!cadenceOnly && typeof input.auto_apply!=='boolean'))throw new Error('Invalid review settings');
 await query(`INSERT INTO source_health_settings(user_id,cadence,auto_apply,next_report_at) VALUES($1,$2,$3,$4)
 ON CONFLICT(user_id) DO UPDATE SET cadence=EXCLUDED.cadence,auto_apply=CASE WHEN $5 THEN source_health_settings.auto_apply ELSE EXCLUDED.auto_apply END,
 next_report_at=CASE WHEN source_health_settings.cadence<>EXCLUDED.cadence THEN EXCLUDED.next_report_at ELSE source_health_settings.next_report_at END`,[userId,input.cadence,cadenceOnly ? true : input.auto_apply,nextReview(String(input.cadence)),cadenceOnly]);
 // Switching off is also checked under lock immediately before every action.
 if(!cadenceOnly && !input.auto_apply)await query(`UPDATE source_health_work SET auto_apply_at=NULL WHERE user_id=$1`,[userId]);
 return {ok:true};
}

export function validateHealthDecisions(input:Record<string,unknown>) {
 if(!input||typeof input!=='object')throw new Error('Invalid decisions');
 const decisions=input.decisions;
 if(!Array.isArray(decisions)||!decisions.length||decisions.length>100||decisions.some(d=>!d||typeof d.key!=='string'||d.key.length>100||!Number.isSafeInteger(d.version)||d.version<0||!['stop','keep','check','retry'].includes(d.action)))throw new Error('Invalid decisions');
 if(decisions.some(d=>d.action==='retry')&&input.confirm_paid_retry!==true)throw new Error('Confirm that explicit retries may use your provider quota');
 return decisions as {key:string;version:number;action:string}[];
}

export async function applyHealthDecision(userId:string,input:{key:string;version:number;action:string},automatic=false) {
 const client=await getPool().connect();
 try {
  await client.query('BEGIN');
  await client.query("SET LOCAL statement_timeout='5s'");
  await client.query("SELECT set_config('goodbrief.health_actor',$1,true)",[automatic?'automatic_cleanup':'user']);
  const work=(await client.query(`SELECT * FROM source_health_work WHERE user_id=$1 AND work_key=$2 FOR UPDATE`,[userId,input.key])).rows[0];
  if(!work||work.version!==input.version) throw new Error('STALE');
  if(automatic) {
   const settings=(await client.query(`SELECT auto_apply FROM source_health_settings WHERE user_id=$1 FOR UPDATE`,[userId])).rows[0];
   if(!settings?.auto_apply||!autoStopEligible(work)) throw new Error('STALE');
  }
  if(input.action==='stop') {
   if(work.kind!=='feed') throw new Error('INVALID');
   await client.query(`UPDATE feeds SET extraction_config=jsonb_set(coalesce(extraction_config,'{}'::jsonb),'{paused}','true') WHERE id=$1 AND user_id=$2`,[work.target_id,userId]);
   await client.query(`UPDATE source_health_work SET auto_apply_at=NULL,auto_applied_at=CASE WHEN $3 THEN now() ELSE auto_applied_at END,version=version+1 WHERE user_id=$1 AND work_key=$2`,[userId,input.key,automatic]);
  } else if(input.action==='keep') {
   await client.query(`UPDATE source_health_work SET keep_until=now()+interval '90 days',auto_apply_at=NULL,version=version+1 WHERE user_id=$1 AND work_key=$2`,[userId,input.key]);
  } else if(input.action==='check') {
   if(work.kind!=='feed') throw new Error('INVALID');
   const feed=(await client.query(`SELECT feed_type,feed_subtype,url,extraction_config FROM feeds WHERE id=$1 AND user_id=$2 FOR UPDATE`,[work.target_id,userId])).rows[0];
   if(!feed||!canProbe(feed))throw new Error('INVALID');
   await client.query(`UPDATE source_health_work SET probe_requested=true,version=version+1 WHERE user_id=$1 AND work_key=$2`,[userId,input.key]);
  } else if(input.action==='retry') {
   // Do not acknowledge a retry that the actual latest-only workers will never pick up.
   if(work.kind==='feed') {
    const feed=(await client.query(`SELECT feed_type,url,extraction_config FROM feeds WHERE id=$1 AND user_id=$2 FOR UPDATE`,[work.target_id,userId])).rows[0];
    if(!feed||feed.extraction_config?.paused||feed.extraction_config?.manual||healthSourceMode(feed)==='collection'||['newsletter','agent_news'].includes(feed.feed_type))throw new Error('INELIGIBLE');
   } else if(['podcast','youtube','publication'].includes(work.kind)) {
    const item=(await client.query(`SELECT a.title,f.extraction_config,
      a.id=(SELECT id FROM articles WHERE user_id=a.user_id AND feed_id=a.feed_id AND content_source=a.content_source ORDER BY published_at DESC,id DESC LIMIT 1) AS latest,
      coalesce((p.preferences->'podcast_episode_recap'->>'enabled')::boolean,true) AS podcast_enabled
      FROM articles a JOIN feeds f ON f.id=a.feed_id AND f.user_id=a.user_id JOIN profiles p ON p.user_id=a.user_id
      WHERE a.id=$1 AND a.user_id=$2 FOR UPDATE OF a,f`,[work.target_id,userId])).rows[0];
    const cfg=item?.extraction_config||{};
    if(!item||cfg.paused||work.kind==='podcast'&&(!item.latest||!cfg.auto_transcribe||!item.podcast_enabled)
      ||work.kind==='youtube'&&(!item.latest||!cfg.ai_summary_enabled||/^(private|deleted|unavailable) video$/i.test(item.title.trim()))
      ||work.kind==='publication'&&!cfg.auto_process)throw new Error('INELIGIBLE');
   } else if(work.kind==='story') {
    const story=(await client.query(`SELECT archived,auto_enrich_schedule,config_version FROM stories WHERE id=$1 AND user_id=$2 FOR UPDATE`,[work.target_id,userId])).rows[0];
    if(!story||story.archived||!story.auto_enrich_schedule)throw new Error('INELIGIBLE');
    const active=await client.query(`SELECT id FROM story_runs WHERE story_id=$1 AND user_id=$2
      AND (status IN ('queued','running') OR (status='error' AND retry_at IS NOT NULL)) LIMIT 1`,[work.target_id,userId]);
    if(active.rowCount)throw new Error('INELIGIBLE');
    // A fresh explicit check must not reuse the exhausted automatic slot's key.
    // Manual trigger gives exactly the one consented attempt, not three more.
    await client.query(`INSERT INTO story_runs(story_id,user_id,run_key,config_version,trigger)
      VALUES($1,$2,$3,$4,'manual')`,[work.target_id,userId,`manual:source-health:${work.version}`,story.config_version]);
   } else if(work.kind==='newsletter') {
    const mail=(await client.query(`SELECT n.status,coalesce(f.extraction_config->>'paused','false')='true' AS paused
      FROM newsletter_raw_emails n LEFT JOIN feeds f ON f.id=n.feed_id AND f.user_id=n.user_id
      WHERE n.id=$1 AND n.user_id=$2 FOR UPDATE OF n`,[work.target_id,userId])).rows[0];
    if(!mail||mail.status!=='failed'||mail.paused)throw new Error('INELIGIBLE');
   }
   // Explicit consent to one recovery, not a backlog or a reset of the full budget.
   await client.query(`UPDATE source_health_work SET state='retrying',failures=5,next_retry_at=now(),auto_apply_at=NULL,version=version+1 WHERE user_id=$1 AND work_key=$2`,[userId,input.key]);
   if(work.kind==='podcast') await client.query(`UPDATE podcast_transcripts SET attempts=0 WHERE article_id=$1 AND user_id=$2`,[work.target_id,userId]);
   if(work.kind==='youtube') await client.query(`UPDATE articles SET ai_summary_attempts=0 WHERE id=$1 AND user_id=$2`,[work.target_id,userId]);
   if(work.kind==='newsletter')await client.query(`UPDATE newsletter_raw_emails SET next_attempt_at=now() WHERE id=$1 AND user_id=$2 AND status='failed'`,[work.target_id,userId]);
  } else throw new Error('INVALID');
  await client.query(`INSERT INTO source_health_events(user_id,target_id,kind,event,actor,reason) VALUES($1,$2,$3,$4,$5,$6)`,[userId,work.target_id,work.kind,input.action,automatic?'automatic_cleanup':'user',work.reason]);
  await client.query('COMMIT'); return {key:input.key,status:'applied'};
 } catch(e) { await client.query('ROLLBACK'); if(['STALE','INVALID','INELIGIBLE'].includes((e as Error).message)) return {key:input.key,status:(e as Error).message.toLowerCase()}; throw e; }
 finally {client.release();}
}
