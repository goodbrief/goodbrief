import type { Context, Next } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
const mocks=vi.hoisted(()=>({read:vi.fn(),log:vi.fn()}));
vi.mock('../../lib/cancellableReadDb.js',()=>({cancellableReadRows:mocks.read}));
vi.mock('../../lib/db.js',()=>({query:vi.fn(),queryOne:vi.fn(),queryRows:vi.fn(),getPool:vi.fn()}));
vi.mock('../../lib/errorLogger.js',()=>({logError:mocks.log}));
vi.mock('../../middleware/auth.js',()=>({requireAuth:async(c:Context,next:Next)=>{
  if(!c.req.header('Authorization'))return c.json({error:'Unauthenticated'},401);
  c.set('userId','alice');await next();
},requireCron:async(_c:Context,next:Next)=>next()}));
import { articlesRoutes } from '../articles.js';
import { ReadBudgetError,ReadAbortedError } from '../../lib/boundedReadDb.js';
import { lightChronologicalSearchSql,chronologicalSearchSql,searchMatchesSql } from '../../lib/articleSearch.js';
const app=new Hono().route('/api/articles',articlesRoutes);
const id='00000000-0000-4000-8000-000000000001';
function request(path:string,body:unknown,auth=true){return app.request('/api/articles'+path,{method:'POST',headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer test'}:{})},body:JSON.stringify(body)});}
beforeEach(()=>{vi.resetAllMocks();mocks.read.mockResolvedValue([]);vi.spyOn(console,'info').mockImplementation(()=>{});});
afterEach(()=>vi.restoreAllMocks());
describe('progressive article search API',()=>{
  it('logs only fixed numeric stage fields, never queries, IDs, credentials or extra observer fields',async()=>{
    mocks.read.mockImplementationOnce(async(_sql,_params,_signal,observe)=>{
      observe({acquire_ms:7,begin_ms:2,setup_ms:3,sql_ms:20,commit_ms:4,rollback_ms:0,total_ms:36,
        pool_total_start:1,pool_idle_start:1,pool_waiting_start:0,pool_total_end:1,pool_idle_end:1,pool_waiting_end:0,
        query:'private-query',user_id:'private-user',password:'private-password'});
      return [];
    });
    const response=await request('/search',{query:'private-query',light:true,defer_matches:true});
    expect(response.status).toBe(200);
    const log=JSON.parse(vi.mocked(console.info).mock.calls[0][0]);
    expect(log).toMatchObject({event:'article_search_phase',phase:'results',outcome:'ok',result_count:0,read_timings:{acquire_ms:7,sql_ms:20}});
    expect(JSON.stringify(log)).not.toMatch(/private-|password|user_id|query/);
    expect(await response.json()).toEqual([]); // Diagnostics never enter the API DTO.
  });
  it('requires auth and validates both endpoints before SQL',async()=>{
    for(const path of ['/search','/search/matches'])expect((await request(path,{query:'needle'},false)).status).toBe(401);
    for(const body of [{query:''},{query:'x'.repeat(501)},{}])expect((await request('/search',body)).status).toBe(400);
    for(const article_ids of [[],[id,...Array(10).fill(id)],['not-uuid'],null])expect((await request('/search/matches',{query:'needle',article_ids})).status).toBe(400);
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it('returns the light list without loading previews and uses the authenticated owner, not the body',async()=>{
    mocks.read.mockResolvedValueOnce([{id,title:'Result',excerpt:'text',has_ai_summary:true}]);
    const response=await request('/search',{query:' needle ',user_id:'bob',limit:500,light:true,defer_matches:true});
    expect(response.status).toBe(200);expect(mocks.read).toHaveBeenCalledExactlyOnceWith(lightChronologicalSearchSql,['alice','needle',200],expect.any(AbortSignal),expect.any(Function));
    expect((await response.json())[0]).not.toHaveProperty('content');
    expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain('needle');
  });
  it('preserves rich single-response compatibility for old clients',async()=>{
    mocks.read.mockResolvedValueOnce([{id,title:'Result',content:'body'}]).mockResolvedValueOnce([{article_id:id,kind:'chat',message_id:id,role:'assistant',headline:'<mark>needle</mark>'}]);
    const response=await request('/search',{query:'needle'});const rows=await response.json();
    expect(mocks.read.mock.calls[0][0]).toBe(chronologicalSearchSql);expect(mocks.read.mock.calls[1][0]).toBe(searchMatchesSql);
    expect(rows[0].content).toBe('body');expect(rows[0].chat_match.messageId).toBe(id);expect(rows[0].search_matches[0].parts).toEqual([{text:'needle',match:true}]);
  });
  it('deduplicates preview IDs and returns only owned evidence, not caller-supplied foreign IDs',async()=>{
    mocks.read.mockResolvedValueOnce([{article_id:id,kind:'title',headline:'<mark>needle</mark> <img src=x>'}]);
    const foreign='00000000-0000-4000-8000-000000000002';
    const response=await request('/search/matches',{query:'needle',article_ids:[id,id,foreign],user_id:'bob'});const rows=await response.json();
    expect(mocks.read).toHaveBeenCalledWith(searchMatchesSql,['alice','needle',[id,foreign]],expect.any(AbortSignal),expect.any(Function));
    expect(rows.map((r)=>r.id)).toEqual([id]);expect(rows[0].search_matches[0].parts[1].text).toBe(' <img src=x>');
  });
  it('reports expected cancellation/deadlines without treating them as server failures',async()=>{
    for(const error of [new ReadAbortedError(),new ReadBudgetError('timeout'),new ReadBudgetError('busy')]){
      mocks.read.mockRejectedValueOnce(error);expect((await request('/search',{query:'needle'})).status).toBe(408);
    }
    expect(mocks.log).not.toHaveBeenCalled();
  });
});
