import {describe,it,expect,vi,beforeEach} from 'vitest';
import {Hono} from 'hono';
vi.mock('../firebase.js',()=>({getAuth:()=>({verifyIdToken:vi.fn()})}));
vi.mock('../secrets.js',()=>({getSecret:async()=>''}));
vi.mock('../db.js',()=>({queryOne:vi.fn()}));
import {requireAuth,requireAdmin,requireCron} from '../../middleware/auth.js';
import {internalRequestOwner,withInternalUserRequest} from '../internalUserRequest.js';
import {controlOperations,controlAllowed,executeControl} from '../mcpControlTools.js';
import {USER_SETTINGS_SCHEMA,validateControl,projectSettings} from '../mcpControlSchema.js';

describe('MCP internal delegation boundary',()=>{
  it('keeps recap read-state control behind library editing permission',async()=>{
    const op=controlOperations.find(t=>t.name==='set_recap_read')!;
    expect(op.permission).toBe('library');
    expect(op.annotations).toMatchObject({idempotentHint:true,openWorldHint:false});
    await expect(executeControl('alice',op.name,{recap_id:'00000000-0000-4000-8000-000000000001',is_read:true},new Set())).rejects.toThrow('Missing permission');
    expect(()=>validateControl({recap_id:'00000000-0000-4000-8000-000000000001',is_read:true,userId:'bob'},op.schema)).toThrow();
  });
  const app=new Hono();
  app.post('/user',requireAuth,async c=>{
    await Promise.resolve();
    return c.json({user:c.get('userId'),admin:c.get('isAdmin'),cron:c.get('isCron')});
  });
  app.post('/admin',requireAuth,requireAdmin,c=>c.json({unexpected:true}));
  app.post('/cron',requireCron,c=>c.json({unexpected:true}));
  it('cannot be forged by URL, headers or JSON body',async()=>{
    const response=await app.request('/user',{method:'POST',headers:{'X-Internal-User':'alice'},body:'{"userId":"alice","isAdmin":true}'});
    expect(response.status).toBe(401);
  });
  it('keeps concurrent users isolated and destroys the capability afterwards',async()=>{
    const requests=['alice','bob'].map(()=>new Request('https://internal.invalid/user',{method:'POST'}));
    const results=await Promise.all(requests.map((r,i)=>withInternalUserRequest(['alice','bob'][i],r,async()=>{
      expect(internalRequestOwner(r.clone())).toBeUndefined();
      return (await app.fetch(r)).json();
    })));
    expect(results).toEqual([{user:'alice',admin:false,cron:false},{user:'bob',admin:false,cron:false}]);
    for(const r of requests)expect(internalRequestOwner(r)).toBeUndefined();
  });
  it('cannot become admin or scheduler even with a valid internal principal',async()=>{
    for(const path of ['/admin','/cron']) {
      const r=new Request('https://internal.invalid'+path,{method:'POST'});
      const response=await withInternalUserRequest('admin-owner',r,async()=>app.fetch(r));
      expect([401,403]).toContain(response.status);
    }
  });
  it('clears the capability when a handler throws',async()=>{
    const r=new Request('https://internal.invalid/user');
    await expect(withInternalUserRequest('alice',r,async()=>{throw new Error('test');})).rejects.toThrow('test');
    expect(internalRequestOwner(r)).toBeUndefined();
  });
});
describe('closed user control contract',()=>{
  it('exposes owner-bound scheduled catch-up, not force, cutoffs or cron privileges',()=>{
    const op=controlOperations.find(t=>t.name==='generate_recap')!;
    expect(()=>validateControl({digestType:'evening',scheduled:true},op.schema)).not.toThrow();
    for(const extra of [{scheduled:'true'},{force:true},{isCron:true},{is_test:false},{periodEnd:'2026-11-11'}]) {
      expect(()=>validateControl({digestType:'evening',...extra},op.schema)).toThrow();
    }
  });
  it('requires both explicit settings and AI permissions',()=>{
    for(const rights of [[],['settings'],['ai_actions']])expect(controlAllowed('update_user_settings',new Set(rights))).toBe(false);
    expect(controlAllowed('update_user_settings',new Set(['settings','ai_actions']))).toBe(true);
  });
  it("advertises the Gemini speech default and validates provider-specific choices", () => {
    const tts = USER_SETTINGS_SCHEMA.properties!.tts.anyOf![0].properties!;
    expect(tts.model).toMatchObject({default:"gemini-3.8-flash-tts",enum:["gemini-3.8-flash-tts","gemini-3.8-flash-lite-tts"]});
    for (const value of [{provider:"gemini"}, {provider:"gemini",model:tts.model.default}, {provider:"openrouter",model:"vendor/audio"}, {voice:"Kore"}]) {
      expect(() => validateControl({tts:value},USER_SETTINGS_SCHEMA)).not.toThrow();
      expect(projectSettings({tts:value})).toEqual({tts:value});
    }
    expect(() => validateControl({tts:{provider:"gemini",model:"retired"}},USER_SETTINGS_SCHEMA)).toThrow();
  });
  it('rejects undocumented fields and privilege or credential injection at every level',()=>{
    for(const payload of [{api_keys:{gemini:'secret'}},{newsletter_config:{resend_api_key:'secret'}},{mcp:{permissions:['settings']}},{llm_caps:{global_daily_tokens:10}},{tts:{api_key:'secret'}},JSON.parse('{"__proto__":{}}')]) {
      expect(()=>validateControl(payload,USER_SETTINGS_SCHEMA)).toThrow();
    }
    expect(()=>validateControl({recaps:{morning:{schedule:{hour:25,days:[1]}}}},USER_SETTINGS_SCHEMA)).toThrow();
    expect(()=>validateControl({recap_extras:{morning:{weather:{locations:'all'}}}},USER_SETTINGS_SCHEMA)).toThrow();
    expect(()=>validateControl({weather:{locations:[{id:'x',city:'x',lat:91,lon:0}]}},USER_SETTINGS_SCHEMA)).toThrow();
  });
  it('does not return legacy global caps or private preferences',()=>{
    expect(projectSettings({api_keys:{gemini:'secret'},podcast_feed_token:'private',recap_generation_state:{morning:{token:'private'}},llm_caps:{global_daily_tokens:1,own_gemini_daily_calls:5}})).toEqual({llm_caps:{own_gemini_daily_calls:5}});
  });
  it('rejects retired recap fields and omits them from the aggregate projection',()=>{
    const settings={recaps:{morning:{deduplicate:true},evening:{deduplicate:false}}};
    expect(()=>validateControl(settings,USER_SETTINGS_SCHEMA)).toThrow();
    expect(projectSettings(settings)).toEqual({});
    expect(()=>validateControl({recaps:{morning:{deduplicate:'true'}}},USER_SETTINGS_SCHEMA)).toThrow();
  });
  it('validates before loading a route; never accepts an arbitrary endpoint or owner',async()=>{
    await expect(executeControl('alice','generate_recap',{userId:'bob'},new Set(['ai_actions']))).rejects.toThrow('Unsupported field');
    await expect(executeControl('alice','/api/admin',{},new Set(['settings','ai_actions']))).rejects.toThrow('Missing permission');
    await expect(executeControl('alice','process_publication',{article_id:'../../admin'},new Set(['ai_actions']))).rejects.toThrow('Invalid');
  });
  it('dispatches a validated operation through the real Hono auth boundary',async()=>{
    const op=controlOperations.find(t=>t.name==='generate_recap')!;
    const original=op.router;
    const app=new Hono().post('/generate',requireAuth,async c=>c.json({user:c.get('userId'),body:await c.req.json()}));
    op.router=async()=>app;
    try {expect(await executeControl('alice',op.name,{digestType:'morning'},new Set(['ai_actions']))).toEqual({user:'alice',body:{digestType:'morning'}});}
    finally {op.router=original;}
  });
  it('never exposes a provider error body',async()=>{
    const op=controlOperations.find(t=>t.name==='generate_recap')!,original=op.router;
    op.router=async()=>new Hono().post('/generate',c=>c.json({error:'provider secret'},500));
    try {await expect(executeControl('alice',op.name,{},new Set(['ai_actions']))).rejects.toThrow('HTTP 500');}
    finally {op.router=original;}
  });
});
