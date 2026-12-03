import type { Pool } from "pg";
import { beforeAll,afterEach,describe,it,expect,vi } from 'vitest';
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
const databaseUrl=process.env.MCP_TEST_DATABASE_URL;
const state=vi.hoisted(()=>({pool:null as Pool | null,fetch:vi.fn()}));
vi.mock('../ssrf.js',async importOriginal=>({...await importOriginal<typeof import('../ssrf.js')>(),safeFetch:state.fetch}));
vi.mock('../db.js',()=>({getPool:()=>state.pool,query:(s:string,p:unknown[])=>state.pool.query(s,p),queryOne:async(s:string,p:unknown[])=>(await state.pool.query(s,p)).rows[0]||null,queryRows:async(s:string,p:unknown[])=>(await state.pool.query(s,p)).rows}));
import { applyHealthDecision,automaticWorkAllowed,healthSnapshot,saveHealthSettings,probeSource } from '../sourceHealth.js';
import { adminHealthSnapshot } from '../adminHealthReport.js';
import { adminSignal } from '../adminAlertPolicy.js';
import { SsrfError } from '../ssrf.js';
import { PODCAST_RSS_MAX_BYTES } from '../podcastRssFetch.js';
import {SUPERSEDED_MEDIA_SQL} from '../supersededMedia.js';
import { recordYouTubeSummaryFailure,youtubeSummaryFailure } from '../youtubeSummaryFailure.js';
import { LLMProviderError,LLMRateLimitError } from '../llm.js';
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
describe.skipIf(!databaseUrl)('Source health real PostgreSQL isolation and state machine',()=>{
  useBaselineDatabase(databaseUrl, db => { state.pool = db; });
 beforeAll(async()=>{
    await state.pool.query("INSERT INTO profiles(user_id,approved) VALUES ('alice',true), ('bob',true)");
  await state.pool.query(`INSERT INTO feeds(id,user_id,title,url,feed_type,feed_subtype,extraction_config,created_at) VALUES($1,'alice','Alice newsletter','https://example.com/a','newsletter',null,'{}',now()-interval '100 days'),($2,'bob','PRIVATE BOB','https://example.com/b','rss',null,'{}',now())`,[id(1),id(2)]);
 });
 afterEach(async()=>{
  const targets=[9200,9210,9220,9230,9232].map(id);
  await state.pool.query('DELETE FROM source_health_daily WHERE work_key=ANY($1::text[])',[targets.map(t=>`youtube:${t}`)]);
  for(const table of ['source_health_work','source_health_events'])await state.pool.query(`DELETE FROM ${table} WHERE target_id=ANY($1::uuid[])`,[targets]);
  await state.pool.query('DELETE FROM articles WHERE id=ANY($1::uuid[])',[targets]);
  await state.pool.query('DELETE FROM feeds WHERE id=ANY($1::uuid[])',[[9201,9211,9221,9231].map(id)]);
 });
 const row=async(n:number)=>(await state.pool.query('SELECT * FROM source_health_work WHERE target_id=$1',[id(n)])).rows[0];
 const fail=async(n:number,reason='unavailable')=>state.pool.query(`SELECT source_health_record('alice','sync:'||$1::text,'feed',$1::uuid,false,$2)`,[id(n),reason]);
 const youtubeFixture=async(n:number,enabled=false)=>{
  await state.pool.query(`INSERT INTO feeds(id,user_id,title,url,feed_type,extraction_config)
   VALUES($1,'alice','Manual video show','youtube://channel','youtube',$2)`,[id(n+1),JSON.stringify({ai_summary_enabled:enabled})]);
  await state.pool.query(`INSERT INTO articles(id,user_id,feed_id,url,title,content_source,published_at,ai_summary_attempts)
   VALUES($1,'alice',$2,gen_random_uuid()::text,'A real video','youtube',now(),0)`,[id(n),id(n+1)]);
  return id(n);
 };
 it('records a manual YouTube access denial once, without inventing four attempts or an automatic retry',async()=>{
  const article=await youtubeFixture(9200);
  const failure=youtubeSummaryFailure(new LLMProviderError('gemini',403,'PRIVATE-PAYLOAD',{
   userId:'alice',keySource:'custom',keyId:'own-gemini',model:'gemini-3.8-flash'}));
  expect(await recordYouTubeSummaryFailure('alice',article,failure)).toEqual({recorded:true,retrying:false});
  expect(await row(9200)).toMatchObject({kind:'youtube',state:'suspended',reason:'access',failures:1,next_retry_at:null});
  expect((await state.pool.query('SELECT ai_summary_attempts,ai_summary_last_attempt_at FROM articles WHERE id=$1',[article])).rows[0])
   .toMatchObject({ai_summary_attempts:1,ai_summary_last_attempt_at:expect.any(Date)});
  expect((await state.pool.query('SELECT attempts,failures FROM source_health_daily WHERE work_key=$1',[`youtube:${article}`])).rows).toEqual([{attempts:1,failures:1}]);
  const snapshot=await healthSnapshot('alice'),work=snapshot.work.find(w=>w.target_id===article)!;
  expect(work.recorded_failures).toBe(1);expect(work.can_retry).toBe(false);expect(work.diagnostic).toContain('did not identify');
  expect(JSON.stringify(snapshot)).not.toContain('PRIVATE-PAYLOAD');
  expect((await healthSnapshot('bob')).work.some(w=>w.target_id===article)).toBe(false);
 });
 it('does not let another owner record a failure or let a late failure overwrite a successful summary',async()=>{
  const article=await youtubeFixture(9210);
  const failure=youtubeSummaryFailure(new Error('Empty YouTube summary'));
  expect(await recordYouTubeSummaryFailure('bob',article,failure)).toEqual({recorded:false,retrying:false});
  expect(await row(9210)).toBeUndefined();
  await recordYouTubeSummaryFailure('alice',article,failure);
  expect(await row(9210)).toMatchObject({state:'suspended',reason:'manual_review',next_retry_at:null,failures:1});
  await state.pool.query("UPDATE articles SET ai_summary='A complete watched summary' WHERE id=$1 AND user_id='alice'",[article]);
  const before=await row(9210);
  expect(before).toMatchObject({state:'healthy',failures:0});
  expect(await recordYouTubeSummaryFailure('alice',article,failure)).toEqual({recorded:false,retrying:false});
  expect(await row(9210)).toEqual(before);
 });
 it('keeps capacity failures bounded and counts real failures separately from the content retry budget',async()=>{
  const article=await youtubeFixture(9220,true);
  const failure=youtubeSummaryFailure(new LLMRateLimitError('gemini','PRIVATE-PAYLOAD'));
  for(let n=1;n<=4;n++) {
   expect((await recordYouTubeSummaryFailure('alice',article,failure)).retrying).toBe(n<4);
  }
  expect(await row(9220)).toMatchObject({state:'suspended',reason:'quota',failures:4,next_retry_at:null});
  expect((await state.pool.query('SELECT ai_summary_attempts FROM articles WHERE id=$1',[article])).rows[0].ai_summary_attempts).toBe(0);
  expect((await healthSnapshot('alice')).work.find(w=>w.target_id===article)?.recorded_failures).toBe(4);
 });
 it('never queues a worker retry for a paused or superseded video',async()=>{
  const article=await youtubeFixture(9230,true);
  await state.pool.query(`UPDATE feeds SET extraction_config=extraction_config||'{"paused":true}' WHERE id=$1`,[id(9231)]);
  expect((await recordYouTubeSummaryFailure('alice',article,youtubeSummaryFailure(new Error('Empty YouTube summary')))).retrying).toBe(false);
  expect(await row(9230)).toMatchObject({next_retry_at:null});
  await state.pool.query(`UPDATE feeds SET extraction_config=extraction_config||'{"paused":false}' WHERE id=$1`,[id(9231)]);
  await state.pool.query(`INSERT INTO articles(id,user_id,feed_id,url,title,content_source,published_at)
   VALUES($1,'alice',$2,gen_random_uuid()::text,'Newer video','youtube',now()+interval '1 day')`,[id(9232),id(9231)]);
  expect((await recordYouTubeSummaryFailure('alice',article,youtubeSummaryFailure(new Error('Empty YouTube summary')))).retrying).toBe(false);
 });
 const seedMediaArticle = (n:number) => state.pool.query(
  "INSERT INTO articles(id,user_id,feed_id,title,url) VALUES($1,'alice',$2,'Episode',$3)",
  [id(n),id(1),`https://example.test/media/${n}`]);
 const removeProcessingFixture=async(n:number)=>{
  await state.pool.query("DELETE FROM articles WHERE id=$1",[id(n)]);
  for(const table of ['source_health_work','source_health_events'])await state.pool.query(`DELETE FROM ${table} WHERE target_id=$1`,[id(n)]);
  await state.pool.query('DELETE FROM source_health_daily WHERE work_key IN ($1,$2)',[`podcast:${id(n)}`,`publication:${id(n)}`]);
 };
 it('terminal podcast validation stops the health clock without inventing four failed calls',async()=>{
  const target=id(9111);
  await seedMediaArticle(9111);
  await state.pool.query(`INSERT INTO podcast_transcripts(article_id,feed_id,audio_url,user_id,status,attempts,error,metadata)
   VALUES($1,(SELECT feed_id FROM articles WHERE id=$1),'https://example.test/audio','alice','failed',4,'Invalid transcript timestamps','{"last_processing_failure":{"code":"transcript_timing_invalid"}}')`,[target]);
  expect(await row(9111)).toMatchObject({state:'suspended',reason:'format',failures:1,next_retry_at:null});
  const before=(await state.pool.query('SELECT * FROM source_health_daily WHERE work_key=$1',[`podcast:${target}`])).rows;
  await state.pool.query('UPDATE podcast_transcripts SET updated_at=now() WHERE article_id=$1',[target]);
  expect((await state.pool.query('SELECT * FROM source_health_daily WHERE work_key=$1',[`podcast:${target}`])).rows).toEqual(before);
  await state.pool.query('UPDATE podcast_transcripts SET attempts=0 WHERE article_id=$1',[target]);
  expect((await row(9111)).failures).toBe(1);
  await state.pool.query("UPDATE podcast_transcripts SET status='transcribing',attempts=1,error=NULL WHERE article_id=$1",[target]);
  await state.pool.query("UPDATE podcast_transcripts SET status='complete' WHERE article_id=$1",[target]);
  expect(await row(9111)).toMatchObject({state:'healthy',failures:0,next_retry_at:null});
  await removeProcessingFixture(9111);
 });
 it('leaves an eligible podcast failure retrying and publication processing unchanged',async()=>{
  await seedMediaArticle(9112);
  await state.pool.query("INSERT INTO podcast_transcripts(article_id,feed_id,audio_url,user_id,status,attempts,error) VALUES($1,(SELECT feed_id FROM articles WHERE id=$1),'https://example.test/audio','alice','failed',1,'Temporary failure')",[id(9112)]);
  expect(await row(9112)).toMatchObject({state:'retrying',failures:1});
  await seedMediaArticle(9113);
  await state.pool.query("INSERT INTO publication_issues(article_id,user_id,feed_id,file_name,source_url,storage_path,status,error) VALUES($1,'alice',(SELECT feed_id FROM articles WHERE id=$1),'issue.pdf','https://example.test/issue','fixture','failed','Temporary failure')",[id(9113)]);
  expect(await row(9113)).toMatchObject({state:'retrying',failures:1});
  await removeProcessingFixture(9112);await removeProcessingFixture(9113);
 });
 it('repairs an existing terminal mismatch idempotently without counting RSS metadata as an attempt',async()=>{
  const target=id(9114),key=`podcast:${target}`;
  await seedMediaArticle(9114);
  await state.pool.query(`INSERT INTO podcast_transcripts(article_id,feed_id,audio_url,user_id,status,attempts,error,metadata,updated_at)
   VALUES($1,(SELECT feed_id FROM articles WHERE id=$1),'https://example.test/audio','alice','failed',4,'Invalid timestamps','{"last_processing_failure":{"code":"transcript_timing_invalid"}}','2026-11-10')`,[target]);
  await state.pool.query("UPDATE source_health_work SET state='retrying',reason='temporary',next_retry_at=now(),suspended_at=NULL,last_attempt_at='2026-11-09' WHERE work_key=$1",[key]);
  const before=(await state.pool.query('SELECT * FROM source_health_daily WHERE work_key=$1',[key])).rows;
  await state.pool.query("UPDATE podcast_transcripts SET updated_at=now() WHERE article_id=$1",[target]);
  const fixed=await row(9114);
  expect(fixed).toMatchObject({state:'suspended',reason:'format',next_retry_at:null,failures:1,suspended_at:expect.any(Date)});
  await state.pool.query("UPDATE podcast_transcripts SET updated_at=now() WHERE article_id=$1",[target]);
  expect((await row(9114)).version).toBe(fixed.version);
  expect((await state.pool.query('SELECT * FROM source_health_daily WHERE work_key=$1',[key])).rows).toEqual(before);
  expect((await state.pool.query('SELECT attempts FROM podcast_transcripts WHERE article_id=$1',[target])).rows[0].attempts).toBe(4);
  await removeProcessingFixture(9114);
 });
 it('never invents a scheduled retry or pauses future schedules after a manual story failure',async()=>{
  const story=id(9097);
  await state.pool.query("INSERT INTO stories(id,user_id,name,archived,auto_enrich_schedule) VALUES($1,'alice','Recovery',false,'daily')",[story]);
  await state.pool.query("INSERT INTO story_runs(user_id,story_id,config_version,run_key,finished_at,status,trigger) VALUES('alice',$1,1,'fixture',now(),'error','manual')",[story]);
  for(let i=0;i<7;i++)await state.pool.query("SELECT source_health_record('alice',$1,'story',$2,false,'temporary')",[`story:${story}`,story]);
  expect(await row(9097)).toMatchObject({state:'retrying',reason:'manual_review',next_retry_at:null,suspended_at:null});
  await state.pool.query('DELETE FROM source_health_work WHERE target_id=$1',[story]);
  await state.pool.query('DELETE FROM source_health_daily WHERE work_key=$1',[`story:${story}`]);
  await state.pool.query('DELETE FROM source_health_events WHERE target_id=$1',[story]);
  await state.pool.query('DELETE FROM story_runs WHERE story_id=$1',[story]);
 });
 it('still suspends a confirmed credential failure even when the failed check was manual',async()=>{
  const story=id(9096);
  await state.pool.query("INSERT INTO stories(id,user_id,name,archived,auto_enrich_schedule) VALUES($1,'alice','Recovery',false,'daily')",[story]);
  await state.pool.query("INSERT INTO story_runs(user_id,story_id,config_version,run_key,finished_at,status,trigger) VALUES('alice',$1,1,'fixture',now(),'error','manual')",[story]);
  await state.pool.query("SELECT source_health_record('alice',$1,'story',$2,false,'credentials')",[`story:${story}`,story]);
  expect(await row(9096)).toMatchObject({state:'suspended',reason:'credentials',next_retry_at:null});
  await state.pool.query('DELETE FROM source_health_work WHERE target_id=$1',[story]);
  await state.pool.query('DELETE FROM source_health_daily WHERE work_key=$1',[`story:${story}`]);
  await state.pool.query('DELETE FROM source_health_events WHERE target_id=$1',[story]);
  await state.pool.query('DELETE FROM story_runs WHERE story_id=$1',[story]);
 });
 it('story run retry clock overrides health backoff; terminal runs suspend and success recovers',async()=>{
  const story=id(98),retry=new Date(Date.now()+7200000);
  await state.pool.query("INSERT INTO stories(id,user_id,name,archived,auto_enrich_schedule) VALUES($1,'alice','Recovery',false,'daily')",[story]);
  await state.pool.query("INSERT INTO story_runs(user_id,story_id,config_version,run_key,finished_at,status,trigger,retry_at) VALUES('alice',$1,1,'fixture',now(),'error','scheduled',$2)",[story,retry]);
  for(let i=0;i<7;i++)await state.pool.query("SELECT source_health_record('alice',$1,'story',$2,false,'temporary')",[`story:${story}`,story]);
  expect(await row(98)).toMatchObject({state:'retrying',failures:7,next_retry_at:retry});
  await state.pool.query('UPDATE story_runs SET retry_at=NULL WHERE story_id=$1',[story]);
  await state.pool.query("SELECT source_health_record('alice',$1,'story',$2,false,'temporary')",[`story:${story}`,story]);
  expect(await row(98)).toMatchObject({state:'suspended',next_retry_at:null});
  expect((await applyHealthDecision('alice',{key:`story:${story}`,version:(await row(98)).version,action:'retry'})).status).toBe('applied');
  expect((await state.pool.query("SELECT trigger,config_version FROM story_runs WHERE story_id=$1 AND status='queued'",[story])).rows).toEqual([{trigger:'manual',config_version:1}]);
  expect((await applyHealthDecision('alice',{key:`story:${story}`,version:(await row(98)).version,action:'retry'})).status).toBe('ineligible');
  await state.pool.query("SELECT source_health_record('alice',$1,'story',$2,true,'')",[`story:${story}`,story]);
  expect(await row(98)).toMatchObject({state:'healthy',failures:0,next_retry_at:null});
  expect((await state.pool.query("SELECT source_health_reason('ReadBudgetError: Read exceeded the database time budget') reason")).rows[0].reason).toBe('temporary');
  expect((await state.pool.query("SELECT source_health_reason('429 quota exceeded') reason")).rows[0].reason).toBe('quota');
  await state.pool.query('DELETE FROM source_health_work WHERE target_id=$1',[story]);
  await state.pool.query('DELETE FROM source_health_daily WHERE work_key=$1',[`story:${story}`]);
  await state.pool.query('DELETE FROM source_health_events WHERE target_id=$1',[story]);
  await state.pool.query('DELETE FROM story_runs WHERE story_id=$1',[story]);
  await state.pool.query('DELETE FROM stories WHERE id=$1',[story]);
 });
 it('podcast diagnostics use the sync cap and retain size errors without declaring a dead source',async()=>{
  await state.pool.query(`INSERT INTO feeds(id,user_id,title,url,feed_type,feed_subtype,extraction_config,created_at) VALUES($1,'alice','Archive podcast','https://example.com/large','podcast',null,'{}',now())`,[id(96)]);
  await fail(96,'size');
  state.fetch.mockRejectedValueOnce(new SsrfError('Response exceeds download limit','size'));
  expect(await probeSource('alice',id(96))).toBe('size');
  expect(state.fetch).toHaveBeenLastCalledWith('https://example.com/large',expect.objectContaining({maxBytes:PODCAST_RSS_MAX_BYTES,timeoutMs:20000}));
  expect((await state.pool.query("SELECT source_health_reason('Podcast RSS exceeds the 32 MiB download size limit') reason")).rows[0].reason).toBe('size');
  expect((await healthSnapshot('alice')).feeds.find(f=>f.id===id(96)).recommendation.label).toBe('Review feed size limit');
  await state.pool.query('UPDATE source_health_work SET probe_requested=true WHERE target_id=$1',[id(96)]);
  await state.pool.query('INSERT INTO feed_sync_status(feed_id,last_attempt_at,last_success_at,consecutive_errors) VALUES($1,now(),now(),0)',[id(96)]);
  expect(await row(96)).toMatchObject({state:'healthy',probe_requested:false,probe_result:null,probe_at:null});
  await state.pool.query('DELETE FROM feed_sync_status WHERE feed_id=$1',[id(96)]);
  await state.pool.query('DELETE FROM source_health_work WHERE target_id=$1',[id(96)]);
  await state.pool.query('DELETE FROM source_health_daily WHERE work_key=$1',[`sync:${id(96)}`]);
  await state.pool.query('DELETE FROM source_health_events WHERE target_id=$1',[id(96)]);
  await state.pool.query('DELETE FROM feeds WHERE id=$1',[id(96)]);
  state.fetch.mockReset();
 });
 it('read snapshot exposes silent newsletters, no other owner data, and does not write',async()=>{
  const before=await state.pool.query('SELECT count(*) FROM source_health_events');
  const s=await healthSnapshot('alice');expect(s.feeds).toHaveLength(1);expect(s.feeds[0].quiet).toBe(true);
  expect(JSON.stringify(s)).not.toContain('PRIVATE BOB');
  expect((await state.pool.query('SELECT count(*) FROM source_health_events')).rows).toEqual(before.rows);
 });
 it('has usable index-only paths for period counts and sparse first-read events',async()=>{
  const client=await state.pool.connect();
  try {
   // An empty fixture makes any tiny index equally cheap; give the planner
   // representative history and a sparse first-read population.
   await client.query(`INSERT INTO articles(id,feed_id,url,user_id,title,created_at,first_marked_read_at)
    SELECT gen_random_uuid(),$1,'fixture:history/'||n,'alice','Fixture history',now()-n*interval '1 day',CASE WHEN n=1 THEN now() END FROM generate_series(1,3000) n`,[id(1)]);
   await client.query('VACUUM ANALYZE articles');
   await client.query('BEGIN');
   await client.query('SET LOCAL enable_seqscan=off');await client.query('SET LOCAL enable_bitmapscan=off');
   const period=await client.query(`EXPLAIN (FORMAT JSON) SELECT count(*),count(*) FILTER(WHERE is_read),count(*) FILTER(WHERE is_starred) FROM articles WHERE user_id='alice' AND created_at>=now()-interval '90 days'`);
   const reads=await client.query(`EXPLAIN (FORMAT JSON) SELECT count(*) FROM articles WHERE user_id='alice' AND first_marked_read_at>=now()-interval '90 days'`);
   expect(JSON.stringify(period.rows)).toContain('articles_owner_arrival_health_stats');
   expect(JSON.stringify(period.rows)).toContain('Index Only Scan');
   expect(JSON.stringify(reads.rows)).toContain('articles_first_read_health_stats');
  }finally{
   await client.query('ROLLBACK');
   await client.query("DELETE FROM articles WHERE url LIKE 'fixture:history/%'");
   client.release();
  }
 });
 it('suspends missing feeds after three real failures, skips do not count, success recovers',async()=>{
  await fail(1);expect((await row(1)).state).toBe('retrying');expect(await automaticWorkAllowed('alice',`sync:${id(1)}`)).toBe(false);
  await fail(1);await fail(1);expect((await row(1)).state).toBe('suspended');
  await state.pool.query(`SELECT source_health_record('alice','sync:'||$1::text,'feed',$1::uuid,true,'healthy')`,[id(1)]);
  expect(await automaticWorkAllowed('alice',`sync:${id(1)}`)).toBe(true);
  expect((await state.pool.query("SELECT sum(attempts)::int n FROM source_health_daily WHERE user_id='alice'")).rows[0].n).toBe(4);
 });
 it('immediately suspends credentials and refuses foreign or stale decisions',async()=>{
  await fail(1,'credentials');const w=await row(1);expect(w.state).toBe('suspended');
  expect((await applyHealthDecision('bob',{key:w.work_key,version:w.version,action:'stop'})).status).toBe('stale');
  expect((await applyHealthDecision('alice',{key:w.work_key,version:w.version-1,action:'stop'})).status).toBe('stale');
 });
 it('requires notification deadline and current opt-in for automatic stopping; retains articles',async()=>{
  await state.pool.query(`INSERT INTO articles(id,user_id,feed_id,url,title) VALUES($1,'alice',$2,gen_random_uuid()::text,'Historical article')`,[id(3),id(1)]);
  await state.pool.query(`UPDATE source_health_work SET state='suspended',reason='unavailable',probe_result='unavailable',probe_at=now(),auto_apply_at=now()+interval '14 days' WHERE target_id=$1`,[id(1)]);
  const w=await row(1);const decision={key:w.work_key,version:w.version,action:'stop'};
  expect((await applyHealthDecision('alice',decision,true)).status).toBe('stale');
  await saveHealthSettings('alice',{cadence:'weekly',auto_apply:false});
  await state.pool.query(`UPDATE source_health_work SET auto_apply_at=now()-interval '1 second' WHERE target_id=$1`,[id(1)]);
  expect((await applyHealthDecision('alice',decision,true)).status).toBe('stale');
  await saveHealthSettings('alice',{cadence:'weekly',auto_apply:true});
  expect((await applyHealthDecision('alice',decision,true)).status).toBe('applied');
  expect((await state.pool.query('SELECT extraction_config FROM feeds WHERE id=$1',[id(1)])).rows[0].extraction_config.paused).toBe(true);
  expect((await state.pool.query('SELECT count(*)::int n FROM articles')).rows[0].n).toBe(1);
  expect((await applyHealthDecision('alice',decision,true)).status).toBe('stale');
 });
 it('changing silence expectations never restarts suspended work',async()=>{
  await state.pool.query(`UPDATE feeds SET extraction_config=extraction_config||'{"expected_interval_days":120}' WHERE id=$1`,[id(1)]);
  expect((await row(1)).state).toBe('suspended');
 });
 it('refreshing failed episode metadata is not another processing attempt',async()=>{
  await seedMediaArticle(4);
  await state.pool.query(`INSERT INTO podcast_transcripts(article_id,feed_id,audio_url,user_id,status,error,attempts) VALUES($1,(SELECT feed_id FROM articles WHERE id=$1),'https://example.test/audio','alice','failed','Network failed',1)`,[id(4)]);
  const before=await row(4);
  await state.pool.query(`UPDATE podcast_transcripts SET updated_at=now()+interval '1 hour' WHERE article_id=$1`,[id(4)]);
  expect((await row(4)).failures).toBe(before.failures);expect((await row(4)).version).toBe(before.version);
 });
 it('internal feed metadata refreshes do not undo suspension',async()=>{
  await state.pool.query(`UPDATE feeds SET extraction_config=extraction_config||'{"last_synced_at":"2026-10-22","author":"Updated author"}' WHERE id=$1`,[id(1)]);
  expect((await row(1)).state).toBe('suspended');
 });
 it('failed newsletter processing without a retry date is suspended and can be explicitly retried once',async()=>{
  await state.pool.query(`UPDATE feeds SET extraction_config=extraction_config||'{"paused":false}' WHERE id=$1`,[id(1)]);
  await state.pool.query(`INSERT INTO newsletter_raw_emails(id,user_id,feed_id,status,error,subject) VALUES($1,'alice',$2,'failed','Missing API key','Newsletter failure')`,[id(5),id(1)]);
  const w=await row(5);expect(w.state).toBe('suspended');
  expect((await applyHealthDecision('alice',{key:w.work_key,version:w.version,action:'retry'})).status).toBe('applied');
  expect((await state.pool.query('SELECT next_attempt_at FROM newsletter_raw_emails WHERE id=$1',[id(5)])).rows[0].next_attempt_at).not.toBeNull();
  await state.pool.query(`UPDATE newsletter_raw_emails SET status='processing' WHERE id=$1`,[id(5)]);
  await state.pool.query(`UPDATE newsletter_raw_emails SET status='failed',ai_attempts=ai_attempts+1 WHERE id=$1`,[id(5)]);
  expect((await row(5)).state).toBe('suspended');
 });
 it('retains recovered newsletter actions, names, timestamps and owned result links',async()=>{
  await state.pool.query(`INSERT INTO newsletter_raw_emails(id,user_id,feed_id,status,error,subject,email_date) VALUES($1,'alice',$2,'failed','Extraction failed','A real property alert',now()-interval '2 months')`,[id(90),id(1)]);
  const w=await row(90);
  await applyHealthDecision('alice',{key:w.work_key,version:w.version,action:'retry'});
  let snapshot=await healthSnapshot('alice');
  expect(snapshot.actions.find(a=>a.target_id===id(90))?.outcome.status).toBe('queued');
  await state.pool.query(`UPDATE newsletter_raw_emails SET status='processing' WHERE id=$1`,[id(90)]);
  snapshot=await healthSnapshot('alice');
  expect(snapshot.actions.find(a=>a.target_id===id(90))?.outcome.status).toBe('processing');
  expect(snapshot.work.find(a=>a.target_id===id(90))?.can_retry).toBe(false);
  await state.pool.query(`INSERT INTO articles(id,user_id,feed_id,url,title) VALUES($1,'alice',$2,gen_random_uuid()::text,'Recovered article')`,[id(91),id(1)]);
  await state.pool.query(`UPDATE newsletter_raw_emails SET status='done',listing_count=2,article_id=$2 WHERE id=$1`,[id(90),id(91)]);
  snapshot=await healthSnapshot('alice');
  const action=snapshot.actions.find(a=>a.target_id===id(90))!;
  expect(action.title).toBe('A real property alert');expect(action.source_title).toBe('Alice newsletter');
  expect(action.outcome.status).toBe('completed');expect(action.outcome.label).toContain('2 listings');
  expect(action.processing_started_at).toBeTruthy();expect(action.processing_finished_at).toBeTruthy();
  expect(action.result_article_id).toBe(id(91));expect(snapshot.work.some(a=>a.target_id===id(90))).toBe(false);
  expect(snapshot.events.find(e=>e.target_id===id(90))?.title).toBe('A real property alert');
  expect((await healthSnapshot('bob')).actions).toHaveLength(0);
 });
 it('deduplicated email recovery clears the failed-work state without fabricating listings',async()=>{
  await state.pool.query(`INSERT INTO newsletter_raw_emails(id,user_id,feed_id,status,error,subject) VALUES($1,'alice',$2,'failed','Extraction failed','Duplicate alert')`,[id(92),id(1)]);
  const w=await row(92);await applyHealthDecision('alice',{key:w.work_key,version:w.version,action:'retry'});
  await state.pool.query(`UPDATE newsletter_raw_emails SET status='processing' WHERE id=$1`,[id(92)]);
  await state.pool.query(`UPDATE newsletter_raw_emails SET status='skipped',article_id=$2 WHERE id=$1`,[id(92),id(91)]);
  expect((await row(92)).state).toBe('healthy');
  const result=(await healthSnapshot('alice')).actions.find(a=>a.target_id===id(92))!;
  expect(result.outcome.label).toContain('duplicate skipped');expect(result.result_article_id).toBe(id(91));
 });
 it('admin report groups recent contract failures without exporting private log text',async()=>{
  await state.pool.query(`INSERT INTO error_logs(id,source,user_id,level,message,function_name,details) VALUES($1,'api','alice','error','syntax error near PRIVATE-PAYLOAD','fetch-feed',$2)`,[id(50),JSON.stringify({admin_signal:adminSignal({functionName:'fetch-feed',message:'syntax error near PRIVATE-PAYLOAD'})})]);
  const report=await adminHealthSnapshot();expect(report.issues).toHaveLength(1);expect(report.issues[0].category).toBe('database_contract');expect(JSON.stringify(report)).not.toContain('PRIVATE-PAYLOAD');expect(report.text).toContain('fetch-feed');
 });
 it('only probes owned sources and rate-limits repeated checks',async()=>{
  await state.pool.query(`INSERT INTO feeds(id,user_id,title,url,feed_type,extraction_config) VALUES($1,'alice','Missing RSS','https://example.com/rss','rss','{}')`,[id(6)]);
  await fail(6);await fail(6);await fail(6);
  state.fetch.mockResolvedValue(new Response('',{status:404}));
  expect(await probeSource('bob',id(6))).toBe('recent_or_running');expect(state.fetch).not.toHaveBeenCalled();
  expect(await probeSource('alice',id(6))).toBe('unavailable');
  expect(await probeSource('alice',id(6))).toBe('recent_or_running');expect(state.fetch).toHaveBeenCalledOnce();
  expect((await row(6)).state).toBe('suspended');
 });
 it('returns dated episode failures under their owner source with exact denominators and no raw provider payloads',async()=>{
  await state.pool.query(`INSERT INTO feeds(id,user_id,title,url,feed_type,extraction_config) VALUES($1,'alice','Episode show','https://example.com/podcast','podcast','{"auto_transcribe":true}')`,[id(60)]);
  await state.pool.query(`INSERT INTO articles(id,user_id,feed_id,url,title,content_source,published_at,ai_summary) VALUES
   ($1,'alice',$4,gen_random_uuid()::text,'Old failed episode','podcast',now()-interval '100 days',NULL),
   ($2,'alice',$4,gen_random_uuid()::text,'Latest episode','podcast',now(),NULL),
   ($3,'alice',$4,gen_random_uuid()::text,'Completed episode','podcast',now()-interval '1 day','summary')`,[id(61),id(62),id(63),id(60)]);
  await state.pool.query(`INSERT INTO podcast_transcripts(article_id,feed_id,audio_url,user_id,status,error,attempts,transcript_text)
   VALUES($1,(SELECT feed_id FROM articles WHERE id=$1),'https://example.test/audio','alice','failed','Quota exceeded SECRET-KEY',4,NULL),($2,(SELECT feed_id FROM articles WHERE id=$2),'https://example.test/audio','alice','failed','Invalid structured JSON PRIVATE-PAYLOAD',4,'PRIVATE TRANSCRIPT')`,[id(61),id(62)]);
  const snapshot=await healthSnapshot('alice');
  const show=snapshot.feeds.find(f=>f.id===id(60))!;
  expect(show.total_items).toBe(3);expect(show.summarized_items).toBe(1);
  expect(show.processing_failures).toBe(2);expect(show.current_processing_failures).toBe(1);expect(show.needs_attention).toBe(true);
  const old=snapshot.work.find(w=>w.target_id===id(61))!,latest=snapshot.work.find(w=>w.target_id===id(62))!;
  expect(old.historical).toBe(true);expect(old.can_retry).toBe(false);
  expect(latest.can_retry).toBe(true);expect(latest.transcript_saved).toBe(true);expect(latest.published_at).toBeTruthy();
  expect(JSON.stringify(snapshot)).not.toMatch(/SECRET-KEY|PRIVATE-PAYLOAD|PRIVATE TRANSCRIPT|private_error/);
  expect((await applyHealthDecision('alice',{key:old.work_key,version:old.version,action:'retry'})).status).toBe('ineligible');
  expect((await applyHealthDecision('alice',{key:latest.work_key,version:latest.version,action:'retry'})).status).toBe('applied');
 });
 it('rejects free checks for incoming/manual sources without queueing a no-op',async()=>{
  const w=await row(1);
  expect((await applyHealthDecision('alice',{key:w.work_key,version:w.version,action:'check'})).status).toBe('invalid');
  expect((await row(1)).probe_requested).toBe(false);
 });
 it('ignores a diagnostic result when the source URL changed during its request',async()=>{
  await state.pool.query(`UPDATE source_health_work SET probe_at=NULL WHERE target_id=$1`,[id(6)]);
  state.fetch.mockImplementationOnce(async()=>{
   await state.pool.query(`UPDATE feeds SET url='https://example.com/corrected' WHERE id=$1`,[id(6)]);
   return new Response('',{status:404});
  });
  await probeSource('alice',id(6));const w=await row(6);
  expect(w.probe_result).toBeNull();expect(w.state).toBe('retrying');expect(w.auto_apply_at).toBeNull();
 });
 it('retires obsolete media retry clocks without deleting content, touching another owner or retiring the latest item',async()=>{
  await state.pool.query("INSERT INTO feeds(id,user_id,url,title,feed_type,extraction_config) VALUES($1,'alice','https://example.test/video','Video channel','youtube','{}')",[id(9001)]);
  await state.pool.query("INSERT INTO articles(id,user_id,feed_id,url,title,published_at,content_source) VALUES($1,'alice',$3,gen_random_uuid()::text,'Old episode',now()-interval '2 days','youtube'),($2,'alice',$3,gen_random_uuid()::text,'Latest episode',now(),'youtube')",[id(9002),id(9003),id(9001)]);
  for(const target of [9002,9003])await state.pool.query("SELECT source_health_record('alice',$1,'youtube',$2,false,'temporary')",[`youtube:${id(target)}`,id(target)]);
  await state.pool.query("SELECT source_health_record('bob',$1,'youtube',$2,false,'temporary')",[`youtube:${id(9002)}`,id(9002)]);
  expect((await state.pool.query(SUPERSEDED_MEDIA_SQL)).rowCount).toBeGreaterThanOrEqual(1);
  expect((await state.pool.query("SELECT state,reason,next_retry_at FROM source_health_work WHERE user_id='alice' AND target_id=$1",[id(9002)])).rows[0]).toEqual({state:'suspended',reason:'superseded',next_retry_at:null});
  expect((await state.pool.query("SELECT state FROM source_health_work WHERE user_id='bob' AND target_id=$1",[id(9002)])).rows[0].state).toBe('retrying');
  expect((await row(9003)).state).toBe('retrying');
  expect((await state.pool.query('SELECT id FROM articles WHERE feed_id=$1',[id(9001)])).rows).toHaveLength(2);
  expect((await state.pool.query(SUPERSEDED_MEDIA_SQL)).rowCount).toBe(0);
 });
});
