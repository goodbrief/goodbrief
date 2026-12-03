import { safeFetch, SsrfError } from './ssrf.js';

// Full publisher archives can exceed 20 MiB. This is RSS only, not audio.
// Keep one bounded policy for discovery, sync and free health diagnostics.
export const PODCAST_RSS_MAX_BYTES = 32 * 1024 * 1024;
export function fetchPodcastRss(url: string): Promise<Response> {
  return safeFetch(url, {
    headers: { 'User-Agent': 'GoodBrief/1.0' },
    timeoutMs: 20_000,
    maxBytes: PODCAST_RSS_MAX_BYTES,
  });
}

export function podcastFetchFailure(error: unknown): { message: string; httpStatus: number } {
  if (error instanceof SsrfError) {
    if (error.code === 'size') return { message: 'Podcast RSS exceeds the 32 MiB download size limit. Use a smaller publisher feed or contact support.', httpStatus: 413 };
    if (error.code === 'timeout') return { message: 'Podcast RSS download timed out. Please retry later.', httpStatus: 504 };
    if (error.code === 'dns') return { message: 'Podcast RSS hostname could not be resolved. Please retry later.', httpStatus: 502 };
    return { message: 'Invalid or unsafe podcast RSS URL', httpStatus: 400 };
  }
  const e = error as { message?: string; httpStatus?: number };
  return { message: String(e?.message || error), httpStatus: Number(e?.httpStatus) || 502 };
}
