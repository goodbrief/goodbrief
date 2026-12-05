/** Safe current outcomes for the latest decision on each owned work item.
 * This is not a reconstructed history of every attempt; lifecycle events remain separate. */
interface HealthActionRow extends Record<string, unknown> {
 kind: string;
 target_id: string;
 title: string;
 feed_id: string | null;
 source_title: string;
 result_article_id: string;
 created_at: string | Date;
 event: string;
 last_attempt_at?: string | Date;
 last_success_at?: string | Date;
 probe_at?: string | Date;
 probe_result?: string;
 processing_status?: string;
 processing_started_at: string | Date | null;
 processing_finished_at: string | Date | null;
}

export function healthActionOutcome(row:Partial<HealthActionRow>) {
 const after=(value:string | Date)=>!!value&&new Date(value)>=new Date(row.created_at);
 if(!row.target_exists)return {status:'removed',label:'Item no longer exists',pending:false};
 if(row.event==='stop')return {status:'applied',label:row.paused?'Following stopped; history retained':'Stop applied; source since resumed',pending:false};
 if(row.event==='keep')return {status:'applied',label:'Kept for now; failure protection remains active',pending:false};
 if(row.event==='check') {
  if(row.kind==='feed'&&after(row.last_success_at))return {status:'completed',label:'Availability confirmed by successful feed sync',pending:false,finished_at:row.last_success_at};
  if(after(row.probe_at)&&row.probe_result&&row.probe_result!=='not_checked')return {
   status:row.probe_result==='reachable'?'completed':'failed',
   label:({reachable:'Availability confirmed; not a processing result',unavailable:'Source missing (404/410)',access:'Publisher blocked the check',size:'Source exceeds the download size limit; not a format failure',format:'Unexpected source format',temporary:'Availability check failed'} as Record<string, string>)[row.probe_result]||'Check finished',
   pending:false,finished_at:row.probe_at};
  return {status:'queued',label:'Availability check queued for daily maintenance',pending:true};
 }
 if(row.kind==='newsletter') {
  if(row.processing_status==='done'||row.processing_status==='skipped')return {
   status:'completed',label:row.processing_status==='skipped'?'Already imported; duplicate skipped':Number(row.listing_count)>0?`Recovered · ${row.listing_count} ${Number(row.listing_count)===1?'listing':'listings'}`:'Processed; no property listings extracted',
   pending:false,finished_at:row.processing_finished_at||row.last_success_at};
  if(row.processing_status==='processing')return {status:'processing',label:'In processing batch',pending:true,started_at:row.processing_started_at};
 }
 if(after(row.last_success_at))return {status:'completed',label:'Recovered successfully',pending:false,finished_at:row.last_success_at};
 if(['processing','transcribing','identifying','summarizing','mapping','mapping_speakers'].includes(row.processing_status))
  return {status:'processing',label:'Processing',pending:true};
 if(after(row.last_attempt_at)&&row.state==='suspended')return {status:'failed',label:'Retry failed; automatic work stopped',pending:false,finished_at:row.last_attempt_at};
 if(row.paused)return {status:'blocked',label:'Waiting: following is stopped',pending:false};
 return {status:'queued',label:after(row.last_attempt_at)?'Attempt failed; bounded recovery pending':'Retry queued for the next eligible worker run',pending:true};
}

export async function readHealthActions(userId:string,since:string,queryRows:(sql:string,params:unknown[])=>Promise<HealthActionRow[]>) {
 const rows=await queryRows(`WITH latest AS MATERIALIZED (
   SELECT DISTINCT ON (kind,target_id) id,kind,target_id,event,created_at
   FROM source_health_events WHERE user_id=$1 AND created_at >= $2
    AND actor='user' AND event IN ('retry','check','stop','keep')
   ORDER BY kind,target_id,created_at DESC,id DESC
 ), page AS (SELECT * FROM latest ORDER BY created_at DESC,id DESC LIMIT 201)
 SELECT e.*,coalesce(n.subject,a.title,s.name,f.title,'Removed item') title,
   coalesce(f.id,p.id) feed_id,coalesce(f.title,p.title,s.name,'Removed source') source_title,
   coalesce(f.feed_type,p.feed_type,CASE WHEN e.kind='story' THEN 'story' END,e.kind) source_type,
   coalesce(a.published_at,n.email_date) published_at,
   coalesce(f.extraction_config->>'paused',p.extraction_config->>'paused','false')='true' OR coalesce(s.archived,false) AS paused,
   (a.id IS NOT NULL OR n.id IS NOT NULL OR s.id IS NOT NULL OR f.id IS NOT NULL) target_exists,
   h.state,h.reason,h.last_attempt_at,h.last_success_at,h.next_retry_at,h.probe_at,h.probe_result,
   coalesce(n.status,pt.status,pi.status) processing_status,n.processing_started_at,n.processing_finished_at,n.listing_count,
   coalesce(a.id,result.id) result_article_id
 FROM page e LEFT JOIN source_health_work h ON h.user_id=$1 AND h.kind=e.kind AND h.target_id=e.target_id
 LEFT JOIN articles a ON e.kind IN ('podcast','youtube','publication') AND a.id=e.target_id AND a.user_id=$1
 LEFT JOIN newsletter_raw_emails n ON e.kind='newsletter' AND n.id=e.target_id AND n.user_id=$1
 LEFT JOIN articles result ON result.id=n.article_id AND result.user_id=$1
 LEFT JOIN stories s ON e.kind='story' AND s.id=e.target_id AND s.user_id=$1
 LEFT JOIN feeds f ON e.kind='feed' AND f.id=e.target_id AND f.user_id=$1
 LEFT JOIN feeds p ON p.id=coalesce(a.feed_id,n.feed_id) AND p.user_id=$1
 LEFT JOIN podcast_transcripts pt ON e.kind='podcast' AND pt.article_id=e.target_id AND pt.user_id=$1
 LEFT JOIN publication_issues pi ON e.kind='publication' AND pi.article_id=e.target_id AND pi.user_id=$1
 ORDER BY e.created_at DESC,e.id DESC`,[userId,since]);
 return {actions:rows.slice(0,200).map(row=>({...row,outcome:healthActionOutcome(row)})),actions_truncated:rows.length>200};
}
