const HOUR_MS = 60 * 60 * 1000;
const MAX_RETRY_DELAY_MS = 7 * 24 * HOUR_MS;

/** Automatic RSS failures get three hourly chances, then back off
 * exponentially to a weekly probe. A manual Retry resets the error counter,
 * so users can always test a repaired URL immediately. */
export function failedFeedRetryDelayMs(consecutiveErrors: number): number {
  if (!Number.isFinite(consecutiveErrors) || consecutiveErrors < 3) return 0;
  return Math.min(MAX_RETRY_DELAY_MS, 2 ** Math.min(consecutiveErrors - 2, 8) * HOUR_MS);
}

export function shouldBackoffFailedFeed(
  consecutiveErrors: unknown,
  lastAttemptAt: string | Date | null | undefined,
  now = new Date(),
): boolean {
  const delay = failedFeedRetryDelayMs(Number(consecutiveErrors) || 0);
  if (!delay || !lastAttemptAt) return false;
  const attemptedAt = new Date(lastAttemptAt).getTime();
  if (!Number.isFinite(attemptedAt)) return false;
  return now.getTime() - attemptedAt < delay;
}
