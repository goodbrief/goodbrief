import { describe, expect, it } from "vitest";
import { computeFeedSyncStatus, isFeedLikelyUnavailable } from "./feedSyncStatus";
import type { Feed } from "@/types/rss";

function feed(overrides: Partial<Feed> = {}): Feed {
  return {
    id: "feed-1",
    title: "Test",
    url: "https://example.com/feed",
    category: "News",
    icon: "📰",
    ...overrides,
  };
}

describe("feed sync presentation", () => {
  it("labels weekly-probe feeds as likely unavailable", () => {
    const value = feed({
      syncStatus: {
        last_success_at: "2026-06-01T00:00:00Z",
        last_attempt_at: "2026-08-25T00:00:00Z",
        last_error_at: "2026-08-25T00:00:00Z",
        last_error_msg: "Feed returned 404",
        consecutive_errors: 10,
      },
    });
    expect(isFeedLikelyUnavailable(value)).toBe(true);
    expect(computeFeedSyncStatus(value, Date.parse("2026-08-26T00:00:00Z"))).toMatchObject({
      level: "error",
      label: "Source appears unavailable",
    });
  });

  it("makes a paused source explicit without hiding its prior failures", () => {
    const value = feed({
      extractionConfig: { paused: true },
      syncStatus: {
        last_success_at: null,
        last_attempt_at: "2026-08-25T00:00:00Z",
        last_error_at: "2026-08-25T00:00:00Z",
        last_error_msg: "Feed returned 403",
        consecutive_errors: 25,
      },
    });
    const status = computeFeedSyncStatus(value, Date.parse("2026-08-26T00:00:00Z"));
    expect(status.level).toBe("paused");
    expect(status.detail).toContain("25 prior failures");
  });
});
