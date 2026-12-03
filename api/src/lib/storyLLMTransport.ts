import { Agent, fetch as transportFetch, type RequestInit as TransportInit } from 'undici';
import { STORY_CALL_MS } from './storyExecution.js';
import { RECAP_BACKGROUND_WORK_MS } from './recapExecution.js';

// Scope longer socket deadlines to story research and explicit bounded recap
// calls. Transport selection does NOT change credential policy. Use the same
// Undici version for fetch and its dispatcher; never change the global agent.
// The caller's eight-minute AbortSignal remains authoritative, including body
// reads and retries. The extra margin lets that typed deadline win the race.
export const STORY_HTTP_TIMEOUT_MS = STORY_CALL_MS + 5_000;
const dispatcher = new Agent({
  headersTimeout: STORY_HTTP_TIMEOUT_MS,
  bodyTimeout: STORY_HTTP_TIMEOUT_MS,
});
export const RECAP_HTTP_TIMEOUT_MS = RECAP_BACKGROUND_WORK_MS + 5_000;
const recapDispatcher = new Agent({ headersTimeout: RECAP_HTTP_TIMEOUT_MS, bodyTimeout: RECAP_HTTP_TIMEOUT_MS });

export async function fetchRecapLLM(url: string, options: RequestInit): Promise<Response> {
  if (!options.signal) throw new Error('Recap transport requires a caller deadline');
  return await transportFetch(url, { ...options, dispatcher: recapDispatcher } as TransportInit) as unknown as Response;
}

export async function fetchStoryLLM(url: string, options: RequestInit): Promise<Response> {
  if (!options.signal) throw new Error('Story model transport requires a caller deadline');
  return await transportFetch(url, { ...options, dispatcher } as TransportInit) as unknown as Response;
}
