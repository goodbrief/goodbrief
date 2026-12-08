import {describe,it,expect,vi,beforeEach} from 'vitest';
const state=vi.hoisted(()=>({read:vi.fn(),write:vi.fn(),save:vi.fn(),llm:vi.fn(),fetch:vi.fn()}));
vi.mock('../db.js',()=>({query:state.write,getPool:vi.fn()}));
vi.mock('../boundedReadDb.js',()=>({queryRows:state.read}));
vi.mock('../llm.js',()=>({callLLM:state.llm}));
vi.mock('../ssrf.js',()=>({safeFetch:state.fetch}));
vi.mock('../metricObservations.js',async original=>({...await original<typeof import("../db.js")>(),saveMetricObservation:state.save}));
import {collectMetricBatch} from '../metricBatch.js';
import {syncStoryMetrics} from '../storyMetrics.js';
import {observationEligibility,validateObservation} from '../metricObservations.js';
const cfg={title:'Retail share',definition:'Only finalized published domestic retail',unit:'%',valueType:'percentage',frequency:'monthly',dimensions:['BYD','Geely']};
const point={dimension:'BYD',verified:true,found:true,value:15,period:'September 2026',period_date:'2026-09-30',source_index:1,notes:'Domestic retail',confidence:'high',observation_status:'final'};
const story=()=>({id:'story',user_id:'alice',dataset_key:'main',metric_config:cfg,research_config:{sources:'web'},signal:new AbortController().signal,on_metric_call:vi.fn()});
beforeEach(()=>{vi.clearAllMocks();state.read.mockResolvedValue([]);state.save.mockResolvedValue({status:'created'});});
describe('batched sourced charts',()=>{
  it('checks comparable dimensions with two calls, not two calls per dimension',async()=>{
    state.llm.mockResolvedValueOnce({text:'Verified source table',sources:[{url:'https://official.example/final',title:'Final retail table'}]})
      .mockResolvedValueOnce({text:JSON.stringify({points:[point,{...point,dimension:'Geely',value:10}]})});
    const s=story(),r=await collectMetricBatch('gemini-test',s,cfg.dimensions);
    expect(state.llm).toHaveBeenCalledTimes(2);expect(s.on_metric_call.mock.calls).toEqual([[true],[false]]);
    expect(r.BYD.added).toBe(1);expect(r.Geely.valueAdded).toBe(10);expect(state.save).toHaveBeenCalledTimes(2);
    expect(state.save.mock.calls[0][0]).toBe('alice');expect(state.save.mock.calls[0][3]).toHaveProperty('lease');
  });
  it('does not accept preliminary figures even when extraction claims final',async()=>{
    state.llm.mockResolvedValueOnce({text:'Provisional estimate',sources:[{url:'https://official.example/preliminary',title:'Preliminary table'}]})
      .mockResolvedValueOnce({text:JSON.stringify({points:[point]})});
    const r=await collectMetricBatch('gemini-test',story(),cfg.dimensions);
    expect(r.BYD.reason).toBe('finalized observation not verified');expect(r.Geely.reason).toBe('invalid extraction response');expect(state.save).not.toHaveBeenCalled();
  });
  it('retains missing evidence and malformed JSON as gaps, never unchanged',async()=>{
    state.llm.mockResolvedValueOnce({text:'No evidence',sources:[]});
    expect((await collectMetricBatch('gemini-test',story(),cfg.dimensions)).BYD.reason).toBe('no cited search results');
    state.llm.mockResolvedValueOnce({text:'Evidence',sources:[{url:'https://official.example/report'}]}).mockResolvedValueOnce({text:'{broken'});
    expect((await collectMetricBatch('gemini-test',story(),cfg.dimensions)).BYD.reason).toBe('invalid extraction response');expect(state.save).not.toHaveBeenCalled();
  });
  it('requires cited verification even for a no-change assertion',async()=>{
    state.llm.mockResolvedValueOnce({text:'Evidence',sources:[{url:'https://official.example/report'}]})
      .mockResolvedValueOnce({text:JSON.stringify({points:[{...point,found:false,source_index:0}]})});
    expect((await collectMetricBatch('gemini-test',story(),cfg.dimensions)).BYD.reason).toBe('series evidence not verified');
  });
  it('does not treat a retrieved URL with no attributed support as verified',async()=>{
    state.llm.mockResolvedValueOnce({text:'Unrelated claims',sources:[{url:'https://official.example/report',supportText:''}]})
      .mockResolvedValueOnce({text:JSON.stringify({points:[point]})});
    const r=await collectMetricBatch('gemini-test',story(),cfg.dimensions);
    expect(r.BYD.reason).toBe('series evidence not verified');expect(state.save).not.toHaveBeenCalled();
    expect(state.llm.mock.calls[1][0].messages[0].content).toContain('"supportText":""');
  });
  it('uses provider output defaults for a large chart and rejects provider truncation',async()=>{
    const dimensions=Array.from({length:8},(_,i)=>'Company '+i);
    state.llm.mockResolvedValueOnce({text:'Evidence',sources:[{url:'https://official.example/report'}]})
      .mockResolvedValueOnce({text:JSON.stringify({points:[{...point,dimension:dimensions[0]}]}),finishReason:'MAX_TOKENS'});
    const r=await collectMetricBatch('gemini-test',{...story(),metric_config:{...cfg,dimensions}},dimensions);
    expect(state.llm.mock.calls[1][0]).toMatchObject({useProviderOutputLimit:true});
    expect(state.llm.mock.calls[1][0]).not.toHaveProperty('maxTokens');
    expect(Object.values(r).every((v)=>v.reason==='extraction output limit reached')).toBe(true);
    expect(state.save).not.toHaveBeenCalled();expect(state.llm).toHaveBeenCalledTimes(2);
  });
  it('keeps provider output defaults when resuming only the remaining companies',async()=>{
    const dimensions=Array.from({length:8},(_,i)=>'Company '+i);
    state.llm.mockResolvedValueOnce({text:'Evidence',sources:[{url:'https://official.example/report'}]})
      .mockResolvedValueOnce({text:JSON.stringify({points:[]})});
    await collectMetricBatch('gemini-test',{...story(),metric_config:{...cfg,dimensions}},dimensions.slice(0,3));
    for(const [request] of state.llm.mock.calls){
      expect(request.useProviderOutputLimit).toBe(true);
      expect(request).not.toHaveProperty('maxTokens');
    }
    expect(state.llm.mock.calls[1][0]).not.toHaveProperty('geminiThinkingLevel');
  });
  it('does not extract measurements from truncated search output',async()=>{
    state.llm.mockResolvedValueOnce({text:'Partial evidence',sources:[{url:'https://official.example/report'}],finishReason:'MAX_TOKENS'});
    const r=await collectMetricBatch('gemini-test',story(),cfg.dimensions);
    expect(Object.values(r).every((p)=>p.reason==='search output limit reached')).toBe(true);
    expect(state.llm).toHaveBeenCalledTimes(1);expect(state.save).not.toHaveBeenCalled();
  });
  it('resolves only strict grounding redirects in batch and single-series metrics without fetching spoofed URLs',async()=>{
    const cancel=vi.fn();
    state.fetch.mockResolvedValue({url:'https://official.example/final',ok:true,body:{cancel}});
    const groundingRedirect='https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc';
    const spoofedQuery='https://attacker.example/?vertexaisearch.cloud.google.com';
    const spoofedHost='https://vertexaisearch.cloud.google.com.evil.example/grounding-api-redirect/1';
    state.llm.mockResolvedValueOnce({
      text:'Verified source table',
      sources:[{url:spoofedQuery,title:'Spoof 1'},{url:spoofedHost,title:'Spoof 2'},{url:groundingRedirect,title:'Final table'}],
    }).mockResolvedValueOnce({text:JSON.stringify({points:[{...point,source_index:3},{...point,dimension:'Geely',value:10,source_index:3}]})});
    const batchResult=await collectMetricBatch('gemini-test',story(),cfg.dimensions);
    expect(batchResult.BYD.added).toBe(1);
    expect(state.fetch).toHaveBeenCalledTimes(1);
    expect(state.fetch.mock.calls[0][0]).toBe(groundingRedirect);
    expect(state.fetch.mock.calls[0][1]).toMatchObject({method:'HEAD',timeoutMs:4000,maxBytes:65536});

    state.fetch.mockClear();
    state.write.mockResolvedValue({rowCount:1});
    state.llm.mockResolvedValueOnce({
      text:'Single series evidence',
      sources:[{url:spoofedQuery,title:'Spoof 1'},{url:spoofedHost,title:'Spoof 2'},{url:groundingRedirect,title:'Final table'}],
    }).mockResolvedValueOnce({text:JSON.stringify({...point,dimension:undefined,source_index:3})});
    const singleStory={...story(),story_type:'data',metric_config:{...cfg,dimensions:[]}};
    const syncResult=await syncStoryMetrics('gemini-test',singleStory,true);
    expect(syncResult.added).toBe(1);
    expect(state.fetch).toHaveBeenCalledTimes(1);
    expect(state.fetch.mock.calls[0][0]).toBe(groundingRedirect);
  });
});
describe('UI/MCP observation policy',()=>{
  const input={value:15,recorded_at:'2026-09-30',dimension:'BYD',source_url:'https://official.example/report',observation_status:'final'};
  it('shares percentage, date, dimension and finalized-evidence validation',()=>{
    expect(validateObservation(cfg,input).recorded_at).toBe('2026-09-30T00:00:00.000Z');
    for(const patch of [{value:101},{dimension:'Typo'},{recorded_at:'2026-02-30'},{observation_status:'preliminary'},{source_url:'javascript:alert(1)'}])expect(()=>validateObservation(cfg,{...input,...patch})).toThrow();
    expect(observationEligibility(cfg,{source_url:'https://example.test/preliminary'}).eligible_for_chart).toBe(false);
    expect(observationEligibility(cfg,{source_url:'https://example.test/final'}).eligible_for_chart).toBe(true);
  });
});
