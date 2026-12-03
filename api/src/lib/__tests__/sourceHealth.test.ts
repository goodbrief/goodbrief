import { describe,it,expect,vi,beforeEach } from 'vitest';
vi.mock('../db.js',()=>({query:vi.fn(),queryOne:vi.fn(),queryRows:vi.fn(),getPool:vi.fn()}));
import { sourceSilence,nextReview,autoStopEligible,canProbe,validateHealthDecisions } from '../sourceHealth.js';
import { healthSourceMode,sourceNeedsAttention,processingReview,feedRecommendation } from '../sourceHealthPolicy.js';
import { executeMcpTool,listMcpTools } from '../mcpTools.js';

describe('Source health policy and MCP permissions',()=>{
 beforeEach(()=>vi.clearAllMocks());
 it('flags silent newsletters and Agent News without calling them unavailable',()=>{
  const now=new Date('2026-10-22T12:00:00Z');
  expect(sourceSilence({feed_type:'newsletter',last_arrival:'2026-08-01'},now)).toEqual({expected_days:45,quiet:true});
  expect(sourceSilence({feed_type:'agent_news',last_arrival:'2026-10-01'},now).quiet).toBe(true);
  expect(sourceSilence({feed_type:'newsletter',expected_interval_days:90,last_arrival:'2026-08-01'},now).quiet).toBe(false);
  expect(sourceSilence({feed_type:'publication',created_at:'2026-08-01'},now).quiet).toBe(false);
  expect(sourceSilence({feed_type:'newsletter',paused:true,created_at:'2025-01-01'},now).quiet).toBe(false);
  expect(sourceSilence({feed_type:'notes',created_at:'2025-01-01'},now).quiet).toBe(false);
  expect(sourceSilence({feed_type:'x',x_polling_frequency:'manual',created_at:'2025-01-01'},now).quiet).toBe(false);
  expect(sourceSilence({feed_type:'x',extraction_config:{x_polling:{frequency:'manual'}},created_at:'2025-01-01'},now).quiet).toBe(false);
 });
 it('excludes manual collections, irregular ticker news and unchanged markets from arrival alarms',()=>{
  const now=new Date('2026-10-22');
  for(const f of [{feed_type:'rss',url:'bookmarks://feedly'},{feed_type:'rss',url:'https://feeds.finance.yahoo.com/rss/2.0/headline?s=CHFUSD%3DX'},{feed_type:'polymarket',url:'https://polymarket.com/event/example'}]) {
   expect(sourceSilence({...f,created_at:'2020-01-01'},now).quiet).toBe(false);
  }
  expect(healthSourceMode({feed_type:'rss',url:'bookmarks://local'})).toBe('collection');
  expect(sourceSilence({feed_type:'rss',url:'https://feeds.finance.yahoo.com/rss/2.0/headline?s=X',expected_interval_days:30,created_at:'2020-01-01'},now).quiet).toBe(true);
  expect(sourceNeedsAttention({state:'retrying',failures:0,review_mode:'subscription'})).toBe(false);
  expect(sourceNeedsAttention({state:'healthy',quiet:true,keep_until:'2026-11-01'},now)).toBe(false);
  expect(sourceNeedsAttention({state:'suspended',reason:'credentials',keep_until:'2026-11-01'},now)).toBe(true);
 });
 it('separates historical/private episodes from current recoverable failures',()=>{
  const feed={latest_episode_id:'latest',ai_summary_enabled:true,auto_transcribe:true};
  const old=processingReview({kind:'youtube',target_id:'old',title:'Old episode',state:'suspended'},feed);
  expect(old.can_retry).toBe(false);expect(old.historical).toBe(true);expect(old.retry_blocked_reason).toContain('Older episode');
  const current=processingReview({kind:'podcast',target_id:'latest',title:'Current episode',state:'suspended'},feed);
  expect(current.needs_attention).toBe(true);expect(current.recommendation.action).toBe('retry');
  const invalid=processingReview({kind:'podcast',target_id:'latest',state:'suspended',reason:'format'},feed);
  expect(invalid.recommendation).toMatchObject({action:null,label:'Review transcription model'});
  expect(processingReview({kind:'podcast',target_id:'latest',processing_status:'mapping'},feed).can_retry).toBe(false);
  expect(processingReview({kind:'youtube',target_id:'latest',title:'Private video'},feed).diagnostic).toContain('private');
  expect(processingReview({kind:'podcast',target_id:'latest',title:'Current'},feed,false).can_retry).toBe(false);
  expect(processingReview({kind:'story',title:'Watch'},undefined).can_retry).toBe(false);
 });
 it('makes conservative recommendations without offering unsupported or repeated paid work',()=>{
  const manual=processingReview({kind:'story',reason:'manual_review',state:'retrying',story_schedule:'weekly'},null);
  expect(manual.state).toBe('review');expect(manual.diagnostic).toContain('No automatic retry is queued');
  expect(manual.recommendation.label).not.toContain('Wait');
  const video=processingReview({kind:'youtube',target_id:'latest',reason:'access',state:'suspended'},
    {latest_episode_id:'latest',ai_summary_enabled:true});
  expect(video.diagnostic).toContain('did not identify');
  expect(video.recommendation).toMatchObject({action:null,label:'Review video access and AI settings'});
  const manualVideo=processingReview({kind:'youtube',target_id:'latest',reason:'manual_review',state:'suspended'},
    {latest_episode_id:'latest',ai_summary_enabled:false});
  expect(manualVideo.state).toBe('review');expect(manualVideo.diagnostic).toContain('No automatic retry is queued');
  expect(manualVideo.recommendation.label).not.toContain('Wait');
  expect(feedRecommendation({quiet:true,can_probe:true}).action).toBe('check');
  expect(feedRecommendation({quiet:true,feed_type:'newsletter'}).action).toBe('keep');
  expect(feedRecommendation({state:'suspended',reason:'credentials',can_probe:true}).action).toBeNull();
  expect(feedRecommendation({state:'retrying',failures:2}).action).toBeNull();
  expect(feedRecommendation({state:'suspended',reason:'access',can_probe:false}).label).toBe('Review source settings');
  expect(feedRecommendation({state:'suspended',reason:'unavailable',probe_result:'unavailable',probe_at:new Date(Date.now()+86400000).toISOString()}).action).not.toBe('stop');
  expect(feedRecommendation({state:'suspended',reason:'unavailable',probe_result:'unavailable',probe_at:new Date().toISOString()}).action).toBe('stop');
 });
 it('clamps monthly/quarterly dates rather than skipping a month',()=>{
  expect(nextReview('monthly',new Date('2026-01-31T12:00:00Z')).toISOString()).toBe('2026-02-28T12:00:00.000Z');
  expect(nextReview('quarterly',new Date('2026-08-31T12:00:00Z')).toISOString()).toBe('2026-11-30T12:00:00.000Z');
  expect(nextReview('weekly',new Date('2026-10-22T12:00:00Z')).toISOString()).toBe('2026-10-29T12:00:00.000Z');
 });
 it('only auto-stops freshly confirmed missing feeds after the notice deadline',()=>{
  const now=new Date('2026-10-22T12:00:00Z');
  const w={kind:'feed',state:'suspended',reason:'unavailable',probe_result:'unavailable',probe_at:'2026-10-22T11:00:00Z',auto_apply_at:'2026-10-22T10:00:00Z'};
  expect(autoStopEligible(w,now)).toBe(true);
  for(const patch of [{reason:'temporary'},{probe_result:'reachable'},{probe_at:'2026-10-20'},{probe_at:'2026-10-23'},{keep_until:'2026-11-01'},{auto_apply_at:'2026-10-23'},{kind:'podcast'}])expect(autoStopEligible({...w,...patch},now)).toBe(false);
 });
 it('never probes paid providers or manually uploaded publications',()=>{
  const f={feed_type:'rss',url:'https://example.com/feed'};
  expect(canProbe(f)).toBe(true);
  for(const patch of [{feed_type:'x'},{feed_type:'newsletter'},{extraction_config:{fetch_via:'brightdata'}},{extraction_config:{manual:true}}])expect(canProbe({...f,...patch})).toBe(false);
 });
 it('validates batches and requires explicit retry quota consent',()=>{
  expect(()=>validateHealthDecisions({decisions:[null]})).toThrow('Invalid decisions');
  expect(()=>validateHealthDecisions({decisions:[{key:'x',version:-1,action:'stop'}]})).toThrow();
  expect(()=>validateHealthDecisions({decisions:[{key:'x',version:1,action:'retry'}]})).toThrow('Confirm');
 });
 it('advertises read status separately from cleanup write capability',async()=>{
  expect(listMcpTools(new Set(['articles:read'])).map(t=>t.name)).toContain('get_source_health');
  expect(listMcpTools(new Set(['articles:read'])).map(t=>t.name)).not.toContain('apply_source_health_decisions');
  expect(listMcpTools(new Set(),new Set(['sources'])).map(t=>t.name)).toContain('update_source_health_settings');
  await expect(executeMcpTool('alice',new Set(),'get_source_health',{})).rejects.toThrow('articles:read');
  await expect(executeMcpTool('alice',new Set(),'apply_source_health_decisions',{})).rejects.toThrow('sources');
 });
 it('preflights the whole batch before any edits and gates AI/story retries',async()=>{
  const id='00000000-0000-4000-8000-000000000001';
  const args={decisions:[{key:`sync:${id}`,version:0,action:'stop'},{key:`podcast:${id}`,version:0,action:'retry'}],confirm_paid_retry:true};
  await expect(executeMcpTool('alice',new Set(),'apply_source_health_decisions',args,new Set(['sources']))).rejects.toThrow('ai_actions');
  await expect(executeMcpTool('alice',new Set(),'apply_source_health_decisions',{...args,decisions:[{key:`story:${id}`,version:0,action:'keep'}]},new Set(['sources']))).rejects.toThrow('stories');
  const {getPool}=await import('../db.js');expect(getPool).not.toHaveBeenCalled();
 });
});
