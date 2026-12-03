import type { Context, Next } from "hono";
import { afterEach,beforeEach,describe,it,expect,vi } from 'vitest';
import { readFileSync } from 'node:fs';
const state=vi.hoisted(()=>({one:vi.fn(),query:vi.fn(),stream:vi.fn(),model:vi.fn(),prompt:vi.fn(),record:vi.fn(),log:vi.fn(),resolve:vi.fn(),secret:vi.fn(),fetch:vi.fn()}));
vi.mock('../../middleware/auth.js',()=>({
  requireAuth:async(c:Context,next:Next)=>{const user=c.req.header('Authorization');if(!user)return c.json({error:'Unauthenticated'},401);c.set('userId',user);c.set('isCron',user==='cron');return next();},
  requireCron:async(c:Context)=>c.json({error:'Forbidden'},403),
}));
vi.mock('../../lib/db.js',()=>({queryOne:state.one,query:state.query,queryRows:vi.fn(),getPool:vi.fn()}));
vi.mock('../../lib/gemini.js',()=>({getModelPref:state.model,getYouTubeSummaryPrompt:state.prompt,callGeminiStream:state.stream,getUserPrefs:vi.fn(),callGemini:vi.fn()}));
vi.mock('../../lib/errorLogger.js',()=>({logError:state.log}));
vi.mock('../../lib/secrets.js',()=>({getSecret:state.secret}));
vi.mock('../../lib/processingFailures.js',async original=>({...await original<typeof import('../../lib/processingFailures.js')>(),resolveProcessingFailure:state.resolve}));
vi.mock('../../lib/youtubeSummaryFailure.js',async original=>({...await original<typeof import('../../lib/youtubeSummaryFailure.js')>(),recordYouTubeSummaryFailure:state.record}));
import { LLMProviderError } from '../../lib/llm.js';
import { storiesRoutes } from '../stories.js';
const id='00000000-0000-4000-8000-000000000123';
const article={id,user_id:'alice',title:'Recent livestream',url:'https://www.youtube.com/watch?v=example1234',content_source:'youtube',ai_summary:null};
const request=(body:unknown={article_id:id},user='alice')=>storiesRoutes.request('/summarize-youtube',{method:'POST',headers:{'Content-Type':'application/json',...(user?{Authorization:user}:{})},body:JSON.stringify(body)});
beforeEach(()=>{
  vi.clearAllMocks();state.one.mockResolvedValue(article);state.record.mockResolvedValue({recorded:true,retrying:false});
  state.model.mockResolvedValue('gemini-3.8-flash');state.prompt.mockResolvedValue('Summarize accurately');state.stream.mockResolvedValue('Full watched summary');state.secret.mockResolvedValue('test-secret');
  state.fetch.mockResolvedValue(new Response('{}'));vi.stubGlobal('fetch',state.fetch);
});
afterEach(()=>vi.unstubAllGlobals());
describe('manual YouTube summary failure HTTP boundary',()=>{
  it('disables browser-level replay of this paid operation',()=>{
    const source=readFileSync(new URL('../../../../src/components/ArticleView.tsx',import.meta.url),'utf8');
    expect(source).toMatch(/http\.post<[^>]*>\("\/api\/stories\/summarize-youtube",\s*\{[\s\S]*?\},\s*\{retry:false\}\)/);
  });
  it('requires user auth, validates inputs and resolves only owned YouTube articles',async()=>{
    expect((await request({},'')).status).toBe(401);expect((await request({},'cron')).status).toBe(403);
    expect((await request({article_id:[],regenerate:true})).status).toBe(400);
    expect((await request({article_id:id,regenerate:'true'})).status).toBe(400);
    state.one.mockResolvedValueOnce(null);expect((await request({article_id:id,user_id:'bob'})).status).toBe(404);
    expect(state.one).toHaveBeenCalledWith(expect.stringContaining("a.content_source='youtube'"),[id,'alice']);
    expect(state.stream).not.toHaveBeenCalled();expect(state.record).not.toHaveBeenCalled();
  });
  it('returns a safe 403 and records the owner/article rather than leaking a provider body as 500',async()=>{
    state.stream.mockRejectedValueOnce(new LLMProviderError('gemini',403,'PRIVATE-PAYLOAD https://private/?token=secret',{
      userId:'alice',keySource:'custom',keyId:'own-gemini',model:'gemini-3.8-flash',feature:'story-youtube'},'stream'));
    const response=await request({article_id:id,user_id:'bob'}),body=await response.json();
    expect(response.status).toBe(403);expect(body.code).toBe('youtube_access_denied');expect(body.unavailable).toBeUndefined();
    expect(body.error).toContain('did not identify');expect(JSON.stringify(body)).not.toContain('PRIVATE-PAYLOAD');
    expect(state.record).toHaveBeenCalledWith('alice',id,expect.objectContaining({reason:'access',terminal:true}));
    expect(state.log).toHaveBeenCalledWith(expect.objectContaining({userId:'alice',functionName:'summarize-youtube',level:'warn',
      details:expect.objectContaining({article_id:id,managed_source:true,diagnostics:expect.objectContaining({httpStatus:403,keyId:'own-gemini'})})}));
    expect(JSON.stringify(state.log.mock.calls)).not.toMatch(/PRIVATE-PAYLOAD|token=secret/);
    expect(state.resolve).not.toHaveBeenCalled();expect(state.query).not.toHaveBeenCalled();expect(state.fetch).not.toHaveBeenCalled();
  });
  it('does not fabricate attempts for cached summaries or obvious unavailable placeholders',async()=>{
    state.one.mockResolvedValueOnce({...article,ai_summary:'Cached summary'});
    expect(await (await request()).json()).toEqual({summary:'Cached summary',cached:true});
    state.one.mockResolvedValueOnce({...article,title:'Private video'});
    expect((await request()).status).toBe(422);
    expect(state.stream).not.toHaveBeenCalled();expect(state.record).not.toHaveBeenCalled();expect(state.query).not.toHaveBeenCalled();
  });
  it.each(['','VIDEO_UNAVAILABLE'])('records empty and inaccessible model output without saving a fake summary (%s)',async output=>{
    state.stream.mockResolvedValueOnce(output);const response=await request();
    expect(response.status).toBe(output?422:500);expect(state.record).toHaveBeenCalledOnce();expect(state.query).not.toHaveBeenCalled();
  });
  it('saves success under its authenticated owner and clears stale failure notifications',async()=>{
    const response=await request();expect(response.status).toBe(200);
    expect(state.query).toHaveBeenCalledWith(expect.stringContaining('user_id = $3'),['Full watched summary',id,'alice']);
    expect(state.resolve).toHaveBeenCalledWith('alice',`youtube:${id}`);expect(state.record).not.toHaveBeenCalled();
  });
  it('does not erase an existing valid summary after an explicit regeneration fails',async()=>{
    state.one.mockResolvedValueOnce({...article,ai_summary:'Previous complete summary'});
    state.stream.mockRejectedValueOnce(new LLMProviderError('gemini',403,'PRIVATE-PAYLOAD'));
    state.record.mockResolvedValueOnce({recorded:false,retrying:false});
    expect((await request({article_id:id,regenerate:true})).status).toBe(403);
    expect(state.query).not.toHaveBeenCalled();expect(state.resolve).not.toHaveBeenCalled();
  });
});
