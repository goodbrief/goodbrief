import {afterEach,beforeEach,describe,it,expect,vi} from 'vitest';
import {readFileSync} from 'node:fs';
const state=vi.hoisted(()=>({request:vi.fn()}));
vi.mock('google-auth-library',()=>({GoogleAuth:class{async getClient(){return{request:state.request};}}}));
import {dispatchRecapJob, isRecapJob} from '../recapJobs.js';
const lease={userId:'alice',type:'sample_weekly',token:'00000000-0000-4000-8000-000000000001',signal:AbortSignal.timeout(1000)};
beforeEach(()=>{state.request.mockReset();});
afterEach(()=>{vi.unstubAllEnvs();vi.restoreAllMocks();});
describe('managed recap background delivery',()=>{
  it('dispatches to the original recap job resource by default',async()=>{
    for (const unset of [undefined, '']) {
      vi.stubEnv('GCP_REGION', unset);
      vi.stubEnv('RECAP_JOB_NAME', unset);
      expect(await dispatchRecapJob(lease)).toBe(true);
      expect(state.request.mock.lastCall[0].url).toBe('https://run.googleapis.com/v2/projects/example-project/locations/europe-west6/jobs/goodbrief-recap-worker:run');
    }
    const call=state.request.mock.lastCall[0];
    expect(call.retry).toBe(false);
    expect(call.data.overrides.containerOverrides[0].env.map((e)=>e.name)).toEqual(['RECAP_JOB_USER','RECAP_JOB_TYPE','RECAP_JOB_TOKEN']);
    expect(JSON.stringify(call.data)).not.toContain('customPrompt');
  });
  it('recognizes only the original CLOUD_RUN_JOB by default', () => {
    for (const unset of [undefined, '']) {
      vi.stubEnv('RECAP_JOB_NAME', unset);
      vi.stubEnv('CLOUD_RUN_JOB', 'goodbrief-recap-worker');
      expect(isRecapJob()).toBe(true);
      vi.stubEnv('CLOUD_RUN_JOB', 'goodbrief-recap-worker-extra');
      expect(isRecapJob()).toBe(false);
      vi.stubEnv('CLOUD_RUN_JOB', undefined);
      expect(isRecapJob()).toBe(false);
    }
  });

  it('uses the configured name for both submission and worker recognition', async () => {
    vi.stubEnv('GCP_REGION', 'us-central1');
    vi.stubEnv('RECAP_JOB_NAME', 'example-recap');
    expect(await dispatchRecapJob(lease)).toBe(true);
    expect(state.request.mock.lastCall[0].url).toBe('https://run.googleapis.com/v2/projects/example-project/locations/us-central1/jobs/example-recap:run');
    vi.stubEnv('CLOUD_RUN_JOB', 'goodbrief-recap-worker');
    expect(isRecapJob()).toBe(false);
    vi.stubEnv('CLOUD_RUN_JOB', 'example-recap');
    expect(isRecapJob()).toBe(true);
  });

  it('rejects an invalid job name even when CLOUD_RUN_JOB matches it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv('RECAP_JOB_NAME', 'invalid-');
    vi.stubEnv('CLOUD_RUN_JOB', 'invalid-');
    expect(() => isRecapJob()).toThrow(/RECAP_JOB_NAME: expected \^/);
    expect(await dispatchRecapJob(lease)).toBe(false);
    expect(state.request).not.toHaveBeenCalled();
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
