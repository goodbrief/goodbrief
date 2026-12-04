import {afterEach,beforeEach,describe,it,expect,vi} from 'vitest';
const state=vi.hoisted(()=>({request:vi.fn(),secret:vi.fn()}));
vi.mock('google-auth-library',()=>({GoogleAuth:class {async getClient(){return {request:state.request};}}}));
vi.mock('../secrets.js',()=>({getSecret:state.secret}));
import {dispatchStoryRun,needsStoryDeliveryUpgrade} from '../storyDispatch.js';
const id='00000000-0000-4000-8000-000000000001';
describe('Story task delivery',()=>{
  beforeEach(()=>{state.request.mockReset().mockResolvedValue({});state.secret.mockReset().mockResolvedValue('test-worker-auth');});
  afterEach(()=>{vi.unstubAllEnvs();vi.restoreAllMocks();});

  it('uses the original Cloud Tasks parent by default', async () => {
    const parent = 'projects/example-project/locations/europe-west6/queues/goodbrief-stories';
    for (const unset of [undefined, '']) {
      vi.stubEnv('GCP_REGION', unset);
      vi.stubEnv('STORY_TASKS_QUEUE', unset);
      await dispatchStoryRun(id);
      const request = state.request.mock.lastCall[0];
      expect(request.url).toBe(`https://cloudtasks.googleapis.com/v2/${parent}/tasks`);
      expect(request.data.task.name.split('/tasks/')[0]).toBe(parent);
    }
  });

  it('addresses the configured region and queue in both task paths', async () => {
    vi.stubEnv('GCP_REGION', 'us-central1');
    vi.stubEnv('STORY_TASKS_QUEUE', 'Example-Stories-2');
    await dispatchStoryRun(id);
    const parent = 'projects/example-project/locations/us-central1/queues/Example-Stories-2';
    const request = state.request.mock.lastCall[0];
    expect(request.url).toBe(`https://cloudtasks.googleapis.com/v2/${parent}/tasks`);
    expect(request.data.task.name.split('/tasks/')[0]).toBe(parent);
  });

  it.each([['GCP_REGION', ' us-central1'], ['STORY_TASKS_QUEUE', 'bad/queue']])(
    'delays delivery before transport for invalid %s', async (name, value) => {
      const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.stubEnv(name, value);
      await expect(dispatchStoryRun(id)).rejects.toThrow('worker delivery is delayed');
      expect(diagnostic).toHaveBeenCalledWith(expect.stringContaining(`${name}: expected ^`));
      expect(diagnostic.mock.calls.flat().join(' ')).not.toContain(value);
      expect(state.request).not.toHaveBeenCalled();
    },
  );

  it('keeps authenticated delivery open for the full research execution',async()=>{
    await dispatchStoryRun(id,1);
    const task=state.request.mock.calls[0][0].data.task;
    expect(task.name).toMatch(new RegExp(id+'-v2-1-[0-9]+$'));
    expect(task.scheduleTime).toBeUndefined();expect(task.dispatchDeadline).toBe('1800s');
    expect(task.httpRequest.headers.Authorization).toBe('Bearer test-worker-auth');
  });
  it('schedules the saved retry timestamp with a stable attempt-specific task identity',async()=>{
    const due='2026-10-23T07:05:32.023Z';
    await dispatchStoryRun(id,1,due);await dispatchStoryRun(id,1,new Date(due));
    const first=state.request.mock.calls[0][0].data.task,second=state.request.mock.calls[1][0].data.task;
    expect(first.name).toBe(second.name);expect(first.scheduleTime).toBe(due);
    expect(JSON.parse(Buffer.from(first.httpRequest.body,'base64').toString())).toEqual({run_id:id,delivery_version:2});
    expect(first.httpRequest.url).toBe('https://origin.example.com/api/stories/worker');
  });
  it('hands off legacy pending deliveries without restarting live or terminal work',()=>{
    const now=Date.parse('2026-10-24T10:00:00Z');
    expect(needsStoryDeliveryUpgrade({status:'queued',attempt:0},undefined,now)).toBe(true);
    expect(needsStoryDeliveryUpgrade({status:'error',attempt:2},undefined,now)).toBe(true);
    expect(needsStoryDeliveryUpgrade({status:'queued',attempt:0},2,now)).toBe(false);
    expect(needsStoryDeliveryUpgrade({status:'error',attempt:3},undefined,now)).toBe(false);
    expect(needsStoryDeliveryUpgrade({status:'running',attempt:1,lease_until:'2026-10-24T10:20:00Z'},undefined,now)).toBe(false);
    expect(needsStoryDeliveryUpgrade({status:'running',attempt:1,lease_until:'2026-10-24T09:20:00Z'},undefined,now)).toBe(true);
    for(const status of ['quiet','updated','published','cancelled'])expect(needsStoryDeliveryUpgrade({status,attempt:1},undefined,now)).toBe(false);
  });
  it('treats duplicate tasks as success and never leaks request secrets on failure',async()=>{
    state.request.mockRejectedValueOnce({response:{status:409}});await expect(dispatchStoryRun(id,1)).resolves.toBeUndefined();
    state.request.mockRejectedValue({message:'secret-token',config:{Authorization:'private'}});
    await expect(dispatchStoryRun(id,1)).rejects.toThrow('delivery is delayed');
  });
  it('rejects invalid run IDs and dates before transport',async()=>{
    await expect(dispatchStoryRun('../bad',1)).rejects.toThrow('Invalid');
    await expect(dispatchStoryRun(id,1,'invalid')).rejects.toThrow('Invalid');
    await expect(dispatchStoryRun(id,4)).rejects.toThrow('Invalid');
    state.secret.mockResolvedValue('');await expect(dispatchStoryRun(id)).rejects.toThrow('authentication');
    expect(state.request).not.toHaveBeenCalled();
  });
});
