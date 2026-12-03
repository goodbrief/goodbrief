import { describe, expect, it } from "vitest";
import { resolveFeedHydrationPolicy } from "../feedHydrationPolicy.js";

const article = (length: number, index: number) => ({
  content: `<p>${"x".repeat(length)}</p>`,
  url: `https://publisher.example/${index}`,
});

describe("feed hydration policy", () => {
  it.each([
    "http://www.techmeme.com/index.xml",
    "https://feeds.finance.yahoo.com/rss/2.0/headline?s=SPY",
    "https://news.google.com/rss/search?q=example",
  ])("does not fetch article pages for known incompatible feed architecture: %s", (feedUrl) => {
    const policy = resolveFeedHydrationPolicy({ feedUrl, articles: [article(50, 1), article(60, 2)] });
    expect(policy.hydrateContent).toBe(false);
    expect(policy.mode).toBe("known_incompatible");
  });

  it("uses a feed that already carries substantial article bodies", () => {
    const policy = resolveFeedHydrationPolicy({
      feedUrl: "https://publisher.example/feed.xml",
      articles: [article(1_500, 1), article(1_400, 2), article(100, 3)],
    });
    expect(policy.hydrateContent).toBe(false);
    expect(policy.mode).toBe("feed_content");
  });

  it("fetches article pages for excerpt-only feeds", () => {
    const policy = resolveFeedHydrationPolicy({
      feedUrl: "https://publisher.example/feed.xml",
      articles: [article(100, 1), article(200, 2), article(1_500, 3)],
    });
    expect(policy.hydrateContent).toBe(true);
    expect(policy.mode).toBe("article_pages");
  });

  it("always respects an explicit user override", () => {
    const policy = resolveFeedHydrationPolicy({
      feedUrl: "https://www.techmeme.com/index.xml",
      articles: [article(50, 1), article(60, 2)],
      explicitHydrateContent: true,
    });
    expect(policy.hydrateContent).toBe(true);
    expect(policy.automatic).toBe(false);
  });
});
