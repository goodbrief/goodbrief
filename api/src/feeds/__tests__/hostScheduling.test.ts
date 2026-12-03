import { describe, expect, it } from "vitest";
import {
  buildHostAwareBatches,
  buildHostRetryStates,
  httpHostKey,
  shouldBackoffDegradedHost,
} from "../hostScheduling.js";

describe("RSS host-aware scheduling", () => {
  it("normalizes HTTP hostnames", () => {
    expect(httpHostKey("https://WWW.News.Google.com/rss/search?q=ai")).toBe("news.google.com");
    expect(httpHostKey("youtube://channel")).toBeNull();
    expect(httpHostKey("not a url")).toBeNull();
  });

  it("never places two feeds for the same host in one batch", () => {
    const feeds = [
      { id: "g1", url: "https://news.google.com/rss/search?q=one" },
      { id: "g2", url: "https://news.google.com/rss/search?q=two" },
      { id: "g3", url: "https://news.google.com/rss/search?q=three" },
      { id: "s1", url: "https://seekingalpha.com/feed.xml" },
      { id: "a1", url: "https://example.com/feed.xml" },
    ];
    const batches = buildHostAwareBatches(feeds, 3);

    expect(batches.flat()).toHaveLength(feeds.length);
    for (const batch of batches) {
      expect(batch.length).toBeLessThanOrEqual(3);
      const hosts = batch.map((feed) => httpHostKey(feed.url));
      expect(new Set(hosts).size).toBe(hosts.length);
    }
  });

  it("slows a host for 24 hours after an intermittent failure", () => {
    const states = buildHostRetryStates([
      {
        url: "https://news.google.com/rss/search?q=one",
        sync_last_attempt_at: "2026-08-26T10:00:00Z",
        sync_last_error_at: "2026-08-26T09:00:00Z",
      },
      {
        url: "https://news.google.com/rss/search?q=two",
        sync_last_attempt_at: "2026-08-26T10:30:00Z",
        sync_last_error_at: "2026-08-25T08:00:00Z",
      },
    ]);
    const state = states.get("news.google.com");

    expect(shouldBackoffDegradedHost(state, new Date("2026-08-26T11:59:59Z"))).toBe(true);
    expect(shouldBackoffDegradedHost(state, new Date("2026-08-26T12:30:00Z"))).toBe(false);
    expect(shouldBackoffDegradedHost(state, new Date("2026-08-27T10:31:00Z"))).toBe(false);
  });
});
