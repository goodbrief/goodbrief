import { describe, expect, it } from "vitest";
import { failedFeedRetryDelayMs, shouldBackoffFailedFeed } from "../failureBackoff.js";

const HOUR = 60 * 60 * 1000;

describe("failed RSS feed backoff", () => {
  it("gives transient failures three hourly attempts", () => {
    expect(failedFeedRetryDelayMs(0)).toBe(0);
    expect(failedFeedRetryDelayMs(2)).toBe(0);
    expect(shouldBackoffFailedFeed(2, "2026-08-19T10:00:00Z", new Date("2026-08-19T10:30:00Z"))).toBe(false);
  });

  it("backs off exponentially and caps permanent failures at seven days", () => {
    expect(failedFeedRetryDelayMs(3)).toBe(2 * HOUR);
    expect(failedFeedRetryDelayMs(4)).toBe(4 * HOUR);
    expect(failedFeedRetryDelayMs(2_000)).toBe(7 * 24 * HOUR);
  });

  it("runs again when the backoff window expires", () => {
    const lastAttempt = "2026-08-19T10:00:00Z";
    expect(shouldBackoffFailedFeed(4, lastAttempt, new Date("2026-08-19T13:59:59Z"))).toBe(true);
    expect(shouldBackoffFailedFeed(4, lastAttempt, new Date("2026-08-19T14:00:00Z"))).toBe(false);
  });
});
