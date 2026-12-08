import type { MiddlewareHandler } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  getSecret: vi.fn(),
  getUser: vi.fn(),
  getUserPrefs: vi.fn(),
}));

vi.mock("../../lib/db.js", () => ({
  query: mocks.query,
  queryOne: mocks.queryOne,
  queryRows: async () => [],
}));
vi.mock("../../lib/secrets.js", () => ({ getSecret: mocks.getSecret }));
vi.mock("../../lib/firebase.js", () => ({
  getAuth: () => ({ getUser: mocks.getUser }),
}));
vi.mock("../../lib/gemini.js", () => ({
  getUserPrefs: mocks.getUserPrefs,
  getModelPref: vi.fn(),
  getPodcastSummaryPrompt: vi.fn(),
}));
vi.mock("../../middleware/auth.js", () => ({
  requireAuth: (async (c, next) => {
    c.set("userId", "fixture-user");
    c.set("isCron", false);
    await next();
  }) satisfies MiddlewareHandler,
  requireAuthUnverified: vi.fn(),
  requireCron: vi.fn(),
}));

import { digestsRoutes, sendDigestEmail } from "../digests.js";
import { sendEpisodeEmail } from "../../lib/podcastProcessing.js";

const send = vi.fn<typeof fetch>();

function sentPayload(): { subject: string; html: string; text?: string } {
  expect(send).toHaveBeenCalledTimes(1);
  return JSON.parse(String(send.mock.lastCall![1]!.body));
}

describe("episode and digest email HTML escaping", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSecret.mockResolvedValue("synthetic-resend-key");
    mocks.getUser.mockResolvedValue({ email: "reader@example.com" });
    mocks.getUserPrefs.mockResolvedValue({ youtube_episode_recap: { enabled: true, emailEnabled: true } });
    mocks.query.mockResolvedValue({ rowCount: 1, rows: [] });
    vi.stubGlobal("fetch", send.mockReset().mockResolvedValue(new Response("{}")));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("escapes raw tags/attributes/links in YouTube episode brief emails while keeping formatting and safe links", async () => {
    const summary = [
      "**Executive Summary**",
      "- Key **finding** with *nuance* and [Official report](https://example.com/report?a=1&b=2)",
      '- Raw HTML: <a href="https://untrusted.example" onclick="bad()">click</a> <img src="https://untrusted.example/px" onerror="bad()">',
      '<div style="display:none">hidden text</div>',
      "Unsafe links: [Script](javascript:alert(1)) and [Data](data:text/html,<script>x</script>)",
    ].join("\n");

    mocks.queryOne
      .mockResolvedValueOnce({
        id: "yt-article-1",
        title: "Episode One\r\nInjected-Header: yes",
        url: "https://example.com/watch?v=demo",
        ai_summary: summary,
        user_id: "fixture-user",
        feed_id: "yt-feed-1",
        feed_title: "Example Channel",
      })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "yt-digest-1" });

    const response = await digestsRoutes.request("/youtube-recap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ article_id: "yt-article-1" }),
    });
    expect(response.status).toBe(200);

    const [sql, params] = mocks.queryOne.mock.calls[0];
    expect(sql).toContain("JOIN feeds f ON f.id = a.feed_id AND f.user_id = a.user_id");
    expect(sql).toContain("a.content_source = 'youtube'");
    expect(sql).toContain("f.feed_type = 'youtube'");
    expect(params).toEqual(["yt-article-1", "fixture-user"]);

    const mail = sentPayload();
    expect(mail.subject).not.toMatch(/[\r\n]/);
    expect(mail.html).toContain("<strong>Executive Summary</strong>");
    expect(mail.html).toContain("Key <strong>finding</strong> with <em>nuance</em>");
    expect(mail.html).toContain(
      '<a href="https://example.com/report?a=1&amp;b=2" target="_blank" rel="noopener noreferrer" style="color:#0066cc">Official report</a>',
    );
    expect(mail.html).toContain(
      "&lt;a href=&quot;https://untrusted.example&quot; onclick=&quot;bad()&quot;&gt;click&lt;/a&gt;",
    );
    expect(mail.html).toContain(
      "&lt;img src=&quot;https://untrusted.example/px&quot; onerror=&quot;bad()&quot;&gt;",
    );
    expect(mail.html).toContain("&lt;div style=&quot;display:none&quot;&gt;hidden text&lt;/div&gt;");
    expect(mail.html).not.toContain('<a href="https://untrusted.example"');
    expect(mail.html).not.toContain("<img ");
    expect(mail.html).not.toContain("javascript:");
    expect(mail.html).not.toContain("data:text/html");
    expect(mail.html).toContain("Unsafe links: Script and Data");
    expect(mail.html).toContain('href="https://example.com/watch?v=demo"');
    expect(mail.text).toContain("Episode Brief");
    expect(mail.text).toContain("Watch on YouTube: https://example.com/watch?v=demo");
  });

  it("omits the Watch on YouTube link when article.url is not an http(s) URL and returns 404 for non-YouTube articles", async () => {
    mocks.queryOne.mockResolvedValueOnce(null);
    const rejected = await digestsRoutes.request("/youtube-recap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ article_id: "rss-article-1" }),
    });
    expect(rejected.status).toBe(404);
    expect(send).not.toHaveBeenCalled();

    mocks.queryOne
      .mockResolvedValueOnce({
        id: "yt-article-2",
        title: "Episode Two",
        url: "javascript:alert(1)",
        ai_summary: "Plain summary",
        user_id: "fixture-user",
        feed_id: "yt-feed-1",
        feed_title: "Example Channel",
      })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "yt-digest-2" });

    const ok = await digestsRoutes.request("/youtube-recap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ article_id: "yt-article-2" }),
    });
    expect(ok.status).toBe(200);
    const mail = sentPayload();
    expect(mail.html).not.toContain("Watch on YouTube");
    expect(mail.html).not.toContain("javascript:");
  });

  it("escapes raw HTML and drops non-http links in podcast episode brief emails", async () => {
    await sendEpisodeEmail(
      "fixture-user",
      { title: "Example Show\nLine2", extraction_config: {} },
      {
        id: "pod-article-1",
        title: "Episode Three",
        url: "javascript:alert(1)",
        content: "",
        published_at: "2026-12-08T00:00:00Z",
      },
      [
        "**Highlights**",
        "- **Takeaway** with <script>bad()</script> and [Safe](https://example.com/ep) and [Bad](javascript:alert(1))",
      ].join("\n"),
    );

    const mail = sentPayload();
    expect(mail.subject).not.toMatch(/[\r\n]/);
    expect(mail.html).toContain("<strong>Highlights</strong>");
    expect(mail.html).toContain("&lt;script&gt;bad()&lt;/script&gt;");
    expect(mail.html).toContain('<a href="https://example.com/ep" target="_blank" rel="noopener noreferrer" style="color:#0066cc">Safe</a>');
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).not.toContain("javascript:");
    expect(mail.html).not.toContain("Open original episode");
    expect(mail.text).toContain("Episode Brief");
  });

  it("escapes raw HTML in digest emails without double-escaping weather city names", async () => {
    await sendDigestEmail(
      "fixture-user",
      "morning",
      "- Update <img src=x> with [Bad](javascript:alert(1)) [[1]]",
      [{ ref: 1, articleId: "a1", title: "Story", source: "Feed", url: "https://example.com/story" }],
      [],
      new Date("2026-12-08T08:00:00Z"),
      {},
      "reader@example.com",
      "digest-1",
      false,
      false,
      [{
        key: "weather",
        placement: "header",
        renderer: "weather",
        data: [{ city: "St. John's & <Bay>", days: [{ label: "Mon", code: 0, emoji: "☀️", min: 5, max: 11 }] }],
      }],
    );

    const mail = sentPayload();
    expect(mail.html).toContain("&lt;img src=x&gt;");
    expect(mail.html).not.toContain("javascript:");
    expect(mail.html).toContain("St. John&#39;s &amp; &lt;Bay&gt;");
    expect(mail.html).not.toContain("&amp;#39;");
  });
});
