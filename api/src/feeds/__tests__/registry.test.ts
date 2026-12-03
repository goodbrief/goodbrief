import { describe, expect, it } from "vitest";
import { listFeedAdapters, resolveFeedAdapter } from "../registry.js";

const feed = (feed_type: string, feed_subtype: string | null = null, url = "https://example.test/feed") => ({ feed_type, feed_subtype, url });

describe("feed adapter registry", () => {
  it("has unique public IDs and does not expose executable functions", () => {
    const descriptors = listFeedAdapters();
    expect(new Set(descriptors.map((item) => item.id)).size).toBe(descriptors.length);
    expect(descriptors.map((item) => item.id)).toContain("publication");
    expect(Object.keys(descriptors[0])).not.toContain("sync");
    expect(Object.keys(descriptors[0])).not.toContain("matches");
  });

  it("resolves subtype-specific adapters before generic ones", () => {
    expect(resolveFeedAdapter(feed("x", "news"))?.id).toBe("x_news");
    expect(resolveFeedAdapter(feed("x"))?.id).toBe("x_account");
    expect(resolveFeedAdapter(feed("publication"))?.id).toBe("publication");
  });

  it("preserves the legacy HTTP RSS fallback but ignores internal unknown rows", () => {
    expect(resolveFeedAdapter(feed("legacy", null, "https://example.test/feed"))?.id).toBe("rss");
    expect(resolveFeedAdapter(feed("legacy", null, "internal://row"))).toBeNull();
  });
});
