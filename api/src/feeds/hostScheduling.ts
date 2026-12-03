const HOUR_MS = 60 * 60 * 1000;

/** A recent failure slows every RSS feed on the same upstream host for one
 * day. This catches intermittent 403/503 patterns that a successful request
 * would otherwise hide by resetting the individual consecutive-error count. */
export const DEGRADED_HOST_WINDOW_MS = 24 * HOUR_MS;
export const DEGRADED_HOST_COOLDOWN_MS = 2 * HOUR_MS;

export function httpHostKey(url: unknown): string | null {
  if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return null;
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

type SchedulableFeed = {
  id: string;
  url: string;
};

/** Build batches with at most one request per HTTP host. The dispatcher keeps
 * its normal inter-batch delay, so Google News searches and other shared-host
 * feeds no longer arrive as a three-request burst. */
export function buildHostAwareBatches<T extends SchedulableFeed>(
  feeds: T[],
  batchSize: number,
): T[][] {
  const size = Math.max(1, Math.floor(batchSize) || 1);
  const queues = new Map<string, T[]>();

  for (const feed of feeds) {
    const key = httpHostKey(feed.url) || `feed:${feed.id}`;
    const queue = queues.get(key) || [];
    queue.push(feed);
    queues.set(key, queue);
  }

  const batches: T[][] = [];
  while (queues.size > 0) {
    // Prefer the fullest host queues so repeated hosts are spread across as
    // many batches as possible instead of collecting at the end.
    const keys = [...queues.keys()].sort(
      (a, b) => (queues.get(b)?.length || 0) - (queues.get(a)?.length || 0),
    );
    const batch: T[] = [];
    for (const key of keys.slice(0, size)) {
      const queue = queues.get(key)!;
      batch.push(queue.shift()!);
      if (queue.length === 0) queues.delete(key);
    }
    batches.push(batch);
  }

  return batches;
}

export interface HostRetryState {
  lastAttemptMs: number;
  lastErrorMs: number;
}

export interface HostHealthFeed {
  url: string;
  sync_last_attempt_at?: string | Date | null;
  sync_last_error_at?: string | Date | null;
}

function timestamp(value: string | Date | null | undefined): number {
  if (!value) return 0;
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

export function buildHostRetryStates(feeds: HostHealthFeed[]): Map<string, HostRetryState> {
  const states = new Map<string, HostRetryState>();
  for (const feed of feeds) {
    const host = httpHostKey(feed.url);
    if (!host) continue;
    const current = states.get(host) || { lastAttemptMs: 0, lastErrorMs: 0 };
    current.lastAttemptMs = Math.max(current.lastAttemptMs, timestamp(feed.sync_last_attempt_at));
    current.lastErrorMs = Math.max(current.lastErrorMs, timestamp(feed.sync_last_error_at));
    states.set(host, current);
  }
  return states;
}

export function shouldBackoffDegradedHost(
  state: HostRetryState | undefined,
  now = new Date(),
): boolean {
  if (!state?.lastErrorMs || !state.lastAttemptMs) return false;
  const nowMs = now.getTime();
  const failureIsRecent = nowMs - state.lastErrorMs < DEGRADED_HOST_WINDOW_MS;
  const hostWasJustPolled = nowMs - state.lastAttemptMs < DEGRADED_HOST_COOLDOWN_MS;
  return failureIsRecent && hostWasJustPolled;
}
