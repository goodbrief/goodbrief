import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  safeFetch: vi.fn(),
  persist: vi.fn(),
}));

vi.mock("../../../lib/db.js", () => ({ query: mocks.query, queryOne: mocks.queryOne }));
vi.mock("../../../lib/podcastEpisodes.js", () => ({ persistPodcastEpisodes: mocks.persist }));
vi.mock("../../../lib/ssrf.js", () => ({
  safeFetch: mocks.safeFetch,
  SsrfError: class SsrfError extends Error {},
}));

const { syncPodcast } = await import("../podcast.js");

const RSS = `<?xml version="1.0"?><rss><channel><title>Moved Show</title><item>
  <guid>episode-1</guid><title>Recovered episode</title>
  <link>https://publisher.example/episode-1</link>
  <pubDate>Sun, 02 Aug 2026 10:00:00 GMT</pubDate>
  <enclosure url="https://media.example/episode-1.mp3" type="audio/mpeg" />
</item></channel></rss>`;

describe("podcast feed migration recovery", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mocks.query.mockReset().mockResolvedValue(undefined);
    mocks.persist.mockReset().mockResolvedValue(0);
    mocks.queryOne.mockReset().mockResolvedValue(null);
    mocks.safeFetch.mockReset().mockImplementation(async (url: string) =>
      new Response(url.includes("old-host") ? "gone" : RSS, { status: url.includes("old-host") ? 404 : 200 })
    );
  });

  it("uses the stored Apple ID to adopt a changed official RSS URL after failure", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      results: [{ feedUrl: "https://new-host.example/show.xml" }],
    }), { status: 200, headers: { "Content-Type": "application/json" } })));

    const result = await syncPodcast({
      id: "feed-1",
      user_id: "user-1",
      title: "Moved Show",
      url: "https://old-host.example/show.xml",
      feed_type: "podcast",
      feed_subtype: null,
      extraction_config: { apple_show_id: "1502871393", history_limit: 20 },
      sync_last_success_at: null,
    }, { isCron: true });

    expect(result).toMatchObject({ status: "success", fetched: 1 });
    expect(mocks.query).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE feeds SET url = $1"),
      ["https://new-host.example/show.xml", "feed-1", "user-1"],
    );
  });
});
