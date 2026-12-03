import type { Context, Next } from "hono";
import {beforeEach,describe,it,expect,vi} from 'vitest';
const state=vi.hoisted(()=>({draft:vi.fn(),save:vi.fn()}));
vi.mock('../../lib/storyChatControl.js',()=>({proposeStoryDraft:state.draft,proposeStoryChange:vi.fn()}));
vi.mock('../../lib/storyService.js',()=>({saveStory:state.save,listStoryRuns:vi.fn()}));
vi.mock('../../middleware/auth.js',()=>({
  requireAuth:async(c:Context,next:Next)=>{const user=c.req.header('Authorization');if(!user)return c.json({error:'Unauthenticated'},401);c.set('userId',user==='cron'?'':user);c.set('isCron',user==='cron');return next();},
  requireCron:async(c:Context)=>c.json({error:'Forbidden'},403),
}));
vi.mock('../../lib/llmErrors.js',()=>({asLLMErrorResponse:()=>null}));
import {storiesRoutes} from '../stories.js';
const request=(path:string,body:unknown,authorization?:string)=>storiesRoutes.request(path,{method:'POST',headers:{'Content-Type':'application/json',...(authorization?{Authorization:authorization}:{})},body:JSON.stringify(body)});
beforeEach(()=>{vi.clearAllMocks();state.draft.mockResolvedValue({action:'none',explanation:'Which country?',suggestions:['Switzerland']});state.save.mockResolvedValue({id:'created'});});
describe('Story setup HTTP boundary',()=>{
  it('requires an approved user auth path and rejects internal cron principals',async()=>{
    expect((await request('/draft/propose',{})).status).toBe(401);
    expect((await request('/draft/propose',{},'cron')).status).toBe(403);
    expect(state.draft).not.toHaveBeenCalled();
  });
  it('uses the authenticated owner and never creates while proposing',async()=>{
    const response=await request('/draft/propose',{draft:{name:'Watch'},request:'Help',messages:[],user_id:'bob'},'alice');
    expect(response.status).toBe(200);expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(state.draft).toHaveBeenCalledWith('alice',{name:'Watch'},'Help',[]);
    expect(state.save).not.toHaveBeenCalled();
  });
  it('forwards reviewed configuration and bounded conversation to the shared atomic save',async()=>{
    const messages=[{role:'user',content:'Switzerland'}];
    expect((await request('/',{name:'Watch',description:'Exact prompt',setup_messages:messages},'alice')).status).toBe(201);
    expect(state.save).toHaveBeenCalledWith('alice',{name:'Watch',description:'Exact prompt'},undefined,false,messages);
  });
});
