import {afterEach,describe,expect,it,vi} from 'vitest';
import {storyExecutionBudget,StoryDeadlineError,STORY_RUN_MS,STORY_CALL_MS,STORY_REPORT_RESERVE_MS,STORY_LEASE_MS,STORY_TASK_DEADLINE_SECONDS} from '../storyExecution.js';

describe('long-running story execution budgets',()=>{
  afterEach(()=>vi.useRealTimers());
  it('keeps the run inside its lease and Cloud Tasks/Cloud Run deadline',()=>{
    expect(STORY_RUN_MS).toBeGreaterThan(20*60_000);
    expect(STORY_RUN_MS).toBeLessThan(STORY_LEASE_MS);
    expect(STORY_LEASE_MS).toBeLessThan(STORY_TASK_DEADLINE_SECONDS*1000);
    expect(STORY_TASK_DEADLINE_SECONDS).toBeLessThanOrEqual(1800);
    expect(STORY_REPORT_RESERVE_MS).toBeGreaterThanOrEqual(STORY_CALL_MS);
  });
  it('permits a model to take longer than the former entire run deadline',async()=>{
    vi.useFakeTimers();const budget=storyExecutionBudget();
    try {
      const work=budget.call(async signal=>{await vi.advanceTimersByTimeAsync(5*60_000);expect(signal.aborted).toBe(false);return 'complete';});
      await expect(work).resolves.toBe('complete');
      expect(budget.elapsedSeconds()).toBe(300);
    }finally{budget.dispose();}
  });
  it('aborts an individual stuck call without exhausting the whole run',async()=>{
    vi.useFakeTimers();const budget=storyExecutionBudget();
    try {
      const work=budget.call(signal=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(new Error('fetch aborted')),{once:true})));
      const rejection=expect(work).rejects.toMatchObject({name:'StoryDeadlineError',kind:'call'});
      await vi.advanceTimersByTimeAsync(STORY_CALL_MS);await rejection;
      expect(budget.signal.aborted).toBe(false);
      await expect(budget.call(async()=>42)).resolves.toBe(42);
    }finally{budget.dispose();}
  });
  it('bounds total work and cleans all timers on completion',async()=>{
    vi.useFakeTimers();const budget=storyExecutionBudget();
    await vi.advanceTimersByTimeAsync(STORY_RUN_MS);
    expect(budget.signal.reason).toBeInstanceOf(StoryDeadlineError);
    await expect(budget.call(async()=>42)).rejects.toMatchObject({kind:'run'});
    budget.dispose();expect(vi.getTimerCount()).toBe(0);
  });
});
