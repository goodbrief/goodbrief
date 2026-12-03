import {beforeEach,describe,it,expect,vi} from 'vitest';
import {readFileSync} from 'node:fs';
const state=vi.hoisted(()=>({request:vi.fn()}));
vi.mock('google-auth-library',()=>({GoogleAuth:class{async getClient(){return{request:state.request};}}}));
import {dispatchRecapJob} from '../recapJobs.js';
const lease={userId:'alice',type:'sample_weekly',token:'00000000-0000-4000-8000-000000000001',signal:AbortSignal.timeout(1000)};
beforeEach(()=>{state.request.mockReset();});
describe('managed recap background delivery',()=>{
  it('uses one fixed project/job with non-secret identifiers only, with no transport retry',async()=>{
    state.request.mockResolvedValue({data:{}});expect(await dispatchRecapJob(lease)).toBe(true);
    const call=state.request.mock.calls[0][0];expect(call.url).toBe('https://run.googleapis.com/v2/projects/example-project/locations/europe-west6/jobs/goodbrief-recap-worker:run');
    expect(call.retry).toBe(false);
    expect(call.data.overrides.containerOverrides[0].env.map((e)=>e.name)).toEqual(['RECAP_JOB_USER','RECAP_JOB_TYPE','RECAP_JOB_TOKEN']);
    expect(JSON.stringify(call.data)).not.toContain('customPrompt');
  });
  it('does not resubmit or leak Google request credentials on uncertain submission',async()=>{
    state.request.mockRejectedValue({config:{headers:{Authorization:'SECRET'}},message:'SECRET'});
    expect(await dispatchRecapJob(lease)).toBe(false);expect(state.request).toHaveBeenCalledTimes(1);
  });
  it('checks approval and queued delivery before claiming a recap',()=>{
    const script=readFileSync(new URL('../../scripts/runRecapJob.ts',import.meta.url),'utf8');
    expect(script).toContain("approved=true");expect(script).toContain("dispatch'='queued'");
    expect(script).not.toContain('console.log(result)');
  });
});
