// Research is long-running background work, not an interactive HTTP read.
// Keep work < lease < delivery/Cloud Run deadline so a slow call cannot cause
// overlapping workers. Logical call/token budgets remain unchanged.
export const STORY_RUN_MS = 25 * 60_000;
export const STORY_CALL_MS = 8 * 60_000;
export const STORY_REPORT_RESERVE_MS = 8 * 60_000;
export const STORY_LEASE_MS = 28 * 60_000;
export const STORY_TASK_DEADLINE_SECONDS = 1800;

export class StoryDeadlineError extends Error {
  constructor(readonly kind: 'run' | 'call') {
    super(kind === 'run' ? 'Story execution timed out' : 'Story model call timed out');
    this.name = 'StoryDeadlineError';
  }
}

export async function storyModelCall<T>(parent:AbortSignal,work:(signal:AbortSignal)=>Promise<T>):Promise<T> {
  parent.throwIfAborted();
  const call=new AbortController();
  const timer=setTimeout(()=>call.abort(new StoryDeadlineError('call')),STORY_CALL_MS);
  timer.unref?.();
  const signal=AbortSignal.any([parent,call.signal]);
  try { const value=await work(signal);signal.throwIfAborted();return value; }
  catch(error) { if(signal.aborted)throw signal.reason;throw error; }
  finally { clearTimeout(timer); }
}

export function storyExecutionBudget() {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new StoryDeadlineError('run')), STORY_RUN_MS);
  timer.unref?.();
  return {
    signal: controller.signal,
    researchUntil: started + STORY_RUN_MS - STORY_REPORT_RESERVE_MS,
    elapsedSeconds: () => Math.max(0, Math.round((Date.now() - started) / 1000)),
    async call<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
      return storyModelCall(controller.signal,work);
    },
    dispose: () => clearTimeout(timer),
  };
}

export function storyStageLabel(stage: string): string {
  return ({setup:'Preparation',trackers:'Chart and tracker checks',planning:'Research planning',
    library:'GoodBrief library search',web_research:'External source research',
    coverage_review:'Evidence coverage review',report:'Report writing and validation',
    publication:'Saving the completed update'} as Record<string,string>)[stage] || 'Research';
}
