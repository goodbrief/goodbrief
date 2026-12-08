import { describe, expect, it, vi } from "vitest";
import { extractApplePodcastId, parsePodcastDuration, parsePodcastFeed, resolvePodcastRssUrl } from "../podcastRss.js";

const RSS = `<?xml version="1.0"?>
<rss><channel>
  <title><![CDATA[The Test &amp; Show]]></title>
  <description>Long-form interviews</description>
  <itunes:author>Alex Host</itunes:author>
  <itunes:image href="https://cdn.example.com/show.jpg" />
  <language>en-US</language>
  <item>
    <guid>episode-new</guid><title>New Episode</title>
    <description><![CDATA[<p>Alice joins Alex.</p>]]></description>
    <link>https://example.com/new</link>
    <pubDate>Sun, 02 Aug 2026 10:00:00 GMT</pubDate>
    <itunes:duration>1:02:03</itunes:duration>
    <enclosure url="https://cdn.example.com/new.mp3?x=1&amp;y=2" length="12345" type="audio/mpeg" />
  </item>
  <item>
    <guid>skip-video</guid><title>Not Audio</title>
    <enclosure url="https://cdn.example.com/video.mp4" type="video/mp4" />
  </item>
</channel></rss>`;

describe("podcast RSS", () => {
  it("parses feed identity, playable episodes, metadata, and duration", () => {
    const feed = parsePodcastFeed(RSS);
    expect(feed.title).toBe("The Test & Show");
    expect(feed.author).toBe("Alex Host");
    expect(feed.imageUrl).toBe("https://cdn.example.com/show.jpg");
    expect(feed.episodes).toHaveLength(1);
    expect(feed.episodes[0]).toMatchObject({
      guid: "episode-new",
      title: "New Episode",
      audioUrl: "https://cdn.example.com/new.mp3?x=1&y=2",
      audioMimeType: "audio/mpeg",
      audioFileSize: 12345,
      durationSeconds: 3723,
      excerpt: "Alice joins Alex.",
    });
  });

  it("supports seconds and mm:ss while rejecting malformed durations", () => {
    expect(parsePodcastDuration("95")).toBe(95);
    expect(parsePodcastDuration("12:34")).toBe(754);
    expect(parsePodcastDuration("1:02:03")).toBe(3723);
    expect(parsePodcastDuration("1:2:3:4")).toBeNull();
  });

  it("extracts stable Apple collection IDs without misclassifying ordinary URLs", () => {
    expect(extractApplePodcastId("https://podcasts.apple.com/us/podcast/all-in/id1502871393?i=1000700000000"))
      .toBe("1502871393");
    expect(extractApplePodcastId("1502871393")).toBe("1502871393");
    expect(extractApplePodcastId("https://rss.libsyn.com/shows/254861/rss")).toBeNull();
  });

  it("discovers a relative RSS alternate from a publisher webpage", async () => {
    const fetchSafe = vi.fn(async () => new Response('<html><head><link rel="alternate" type="application/rss+xml" href="/podcast.xml"></head></html>'));
    await expect(resolvePodcastRssUrl("https://example.com/show", fetchSafe)).resolves.toBe("https://example.com/podcast.xml");
  });

  it("rejects non-http(s) site, page, and audio enclosure URLs", () => {
    const xml = `<rss><channel>
      <title>Show</title>
      <link>javascript:alert(1)</link>
      <item>
        <guid>bad-audio</guid><title>Bad Audio</title>
        <enclosure url="newsletter://feed/audio.mp3" type="audio/mpeg" />
      </item>
      <item>
        <guid>bad-page</guid><title>Good Audio</title>
        <link>newsletter://feed/spoof</link>
        <enclosure url="https://cdn.example.com/ok.mp3" type="audio/mpeg" />
      </item>
    </channel></rss>`;
    const parsed = parsePodcastFeed(xml);
    expect(parsed.siteUrl).toBeNull();
    expect(parsed.episodes).toHaveLength(1);
    expect(parsed.episodes[0].guid).toBe("bad-page");
    expect(parsed.episodes[0].pageUrl).toBe("https://cdn.example.com/ok.mp3");
  });
});
