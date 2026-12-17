import type { Pool } from "pg";
import { useBaselineDatabase } from "../../../test/baselineDatabase.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  queryRows: vi.fn(),
  safeFetch: vi.fn(),
  fetchReadableArticle: vi.fn(),
  evaluateReadable: vi.fn(),
  cacheImageViaBrightData: vi.fn(),
  cacheImageViaDirectFetch: vi.fn(),
  fetchAndCacheArticleImages: vi.fn(),
  fetchTextViaBrightData: vi.fn(),
  resolveUserBrightDataCredential: vi.fn(),
}));

vi.mock("../../../lib/db.js", () => ({ query: mocks.query, queryOne: mocks.queryOne, queryRows: mocks.queryRows }));
vi.mock("../../../lib/secrets.js", () => ({ getSecret: vi.fn() }));
vi.mock("../../../lib/errorLogger.js", () => ({ logError: vi.fn() }));
vi.mock("../../../lib/ssrf.js", () => ({
  safeFetch: mocks.safeFetch,
  SsrfError: class SsrfError extends Error {},
}));
vi.mock("../../../lib/articleExtract.js", () => ({
  evaluateReadable: mocks.evaluateReadable,
  fetchReadableArticle: mocks.fetchReadableArticle,
}));
vi.mock("../../../lib/imageCache.js", () => ({
  cacheImageViaBrightData: mocks.cacheImageViaBrightData,
  cacheImageViaDirectFetch: mocks.cacheImageViaDirectFetch,
}));
vi.mock("../../../lib/articleImages.js", () => ({ fetchAndCacheArticleImages: mocks.fetchAndCacheArticleImages }));
vi.mock("../../../lib/brightdata.js", () => ({
  fetchTextViaBrightData: mocks.fetchTextViaBrightData,
  resolveUserBrightDataCredential: mocks.resolveUserBrightDataCredential,
}));

const { syncRss } = await import("../rss.js");
const { loggedSyncStatus } = await import("../../types.js");

const RSS = `<?xml version="1.0"?><rss><channel>
  <item><title>One</title><link>https://publisher.example/one</link><description>Teaser one</description><pubDate>Tue, 18 Aug 2026 10:00:00 GMT</pubDate></item>
  <item><title>Two</title><link>https://publisher.example/two</link><description>Teaser two</description><pubDate>Tue, 18 Aug 2026 09:00:00 GMT</pubDate></item>
</channel></rss>`;

const RSS_WITH_IMAGE = `<?xml version="1.0"?><rss><channel>
  <item><title>Car</title><link>https://www.netcarshow.com/make/model/</link><description><![CDATA[<img src="https://www.netcarshow.com/Car-2027-thumb-00.jpg"><br>Car]]></description><pubDate>Tue, 18 Aug 2026 10:00:00 GMT</pubDate></item>
</channel></rss>`;

const YC_JSON = JSON.stringify({ hits: [{
  id: 111184,
  title: "Donkey — the AI-native trading company",
  tagline: "The AI-native trading company: factory prices, delivered, one number.",
  body: "Everything gets cheaper by the container.\n\nYou buy from Donkey. One contract, one company responsible for everything.",
  slug: "SvI-donkey-the-ai-native-trading-company",
  created_at: "2026-08-19T18:00:00.190Z",
  company: { name: "Donkey", url: "https://donkey.trade", batch: "Summer 2026" },
}] });

function feed(extractionConfig: Record<string, unknown> = {}, url = "https://publisher.example/feed.xml") {
  return {
    id: "feed-1",
    user_id: "user-1",
    title: "Publisher",
    url,
    feed_type: "rss",
    feed_subtype: null,
    extraction_config: extractionConfig,
    sync_last_success_at: null,
  };
}

describe("generic RSS full-text hydration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.query.mockResolvedValue(undefined);
    mocks.queryRows.mockResolvedValue([]);
    mocks.resolveUserBrightDataCredential.mockResolvedValue({ apiKey: "personal-bd-key", zone: "personal-zone" });
    mocks.safeFetch.mockResolvedValue(new Response(RSS, { status: 200 }));
    mocks.cacheImageViaBrightData.mockImplementation(async (url: string) => `https://cache.example/${url.split("/").pop()}`);
    mocks.cacheImageViaDirectFetch.mockImplementation(async (url: string) => `https://cache.example/${url.split("/").pop()}`);
    mocks.fetchReadableArticle.mockImplementation(async (url: string) => ({
      usable: true,
      extractedHtml: `<article><p>Complete body for ${url}</p><p>More.</p><p>End.</p></article>`,
    }));
  });

  it("records the publisher status without turning it into the route status", async () => {
    mocks.safeFetch.mockResolvedValueOnce(new Response("slow down", { status: 429 }));
    const result = await syncRss(feed(), { isCron: true });
    expect(result).toMatchObject({ status: "error", httpStatus: 502, upstreamStatus: 429, message: "Feed returned 429" });
    if (result.status === "error") expect(loggedSyncStatus(result)).toBe(429);
    mocks.safeFetch.mockResolvedValueOnce(new Response("down", { status: 503 }));
    const unavailable = await syncRss(feed(), { isCron: true });
    expect(unavailable).toMatchObject({ httpStatus: 502, upstreamStatus: 503 });
  });

  it("hydrates every new item on initial sync by default and stores it as web content", async () => {
    const result = await syncRss(feed(), { isCron: true });

    expect(result).toMatchObject({ status: "success", fetched: 2, inserted: 2 });
    expect(mocks.fetchReadableArticle).toHaveBeenCalledTimes(2);
    expect(mocks.fetchReadableArticle).toHaveBeenCalledWith("https://publisher.example/one", {});
    expect(mocks.fetchReadableArticle).toHaveBeenCalledWith("https://publisher.example/two", {});

    const insert = mocks.query.mock.calls.find(([sql]) => String(sql).includes("INSERT INTO articles"));
    expect(insert).toBeTruthy();
    expect(insert![1][4]).toContain("Complete body for https://publisher.example/one");
    expect(insert![1][8]).toBe("web");
    expect(insert![1][13]).toContain("Complete body for https://publisher.example/two");
    expect(insert![1][17]).toBe("web");
  });

  it("honors the explicit per-feed opt-out", async () => {
    const result = await syncRss(feed({ hydrate_content: false }), { isCron: true });

    expect(result.status).toBe("success");
    expect(mocks.fetchReadableArticle).not.toHaveBeenCalled();
    const insert = mocks.query.mock.calls.find(([sql]) => String(sql).includes("INSERT INTO articles"));
    expect(insert![1][4]).toBe("Teaser one");
    expect(insert![1][8]).toBe("feed");
  });

  it("only corrects rows with a parsed feed date and preserves stored content unless hydration applies", async () => {
    mocks.safeFetch.mockResolvedValueOnce(new Response(`<rss><channel>
      <item><link>https://example.com/undated</link></item>
      <item><link>https://example.com/dated</link><pubDate>2006-01-02</pubDate></item>
    </channel></rss>`));
    await syncRss(feed({ hydrate_content: false }), { isCron: true });

    const insert = mocks.query.mock.calls.find(([sql]) => String(sql).includes("INSERT INTO articles"));
    const sql = insert![0].replace(/\s+/g, " ");
    const hydrate = "(articles.content_source IN ('feed', 'feed_retry') AND EXCLUDED.content_source IN ('web', 'feed_unavailable'))"
      + " OR (FALSE AND articles.content_source IN ('web', 'feed_unavailable') AND EXCLUDED.content_source = 'web')";
    const hasFeedDate = "EXCLUDED.url = ANY($19::text[])";
    expect(insert![1][18]).toEqual(["https://example.com/dated"]);
    expect(sql).toContain(`SET published_at = CASE WHEN ${hasFeedDate} THEN EXCLUDED.published_at ELSE articles.published_at END`);
    expect(sql).toContain(`WHERE (${hasFeedDate} AND articles.published_at IS DISTINCT FROM EXCLUDED.published_at) OR ${hydrate}`);
    expect(sql).toContain(`content = CASE WHEN ${hydrate} THEN EXCLUDED.content ELSE articles.content END`);
    expect(sql).toContain(`excerpt = CASE WHEN (${hydrate}) AND NULLIF(btrim(articles.excerpt), '') IS NULL THEN EXCLUDED.excerpt ELSE articles.excerpt END`);
    expect(sql).toContain(`image_url = CASE WHEN ${hydrate} THEN COALESCE(EXCLUDED.image_url, articles.image_url) ELSE articles.image_url END`);
    expect(sql).toContain(`content_source = CASE WHEN ${hydrate} THEN EXCLUDED.content_source ELSE articles.content_source END`);
  });

  describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("publication dates in PostgreSQL", () => {
    let db: Pool;
    useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, pool => { db = pool; });

    it("keeps undated rows in place across syncs while accepting a publisher correction in the same batch", async () => {
      const source = feed({ hydrate_content: false });
      await db.query("INSERT INTO profiles(user_id) VALUES ($1)", [source.user_id]);
      const savedFeed = await db.query("INSERT INTO feeds(user_id, title, url) VALUES ($1, $2, $3) RETURNING id",
        [source.user_id, source.title, source.url]);
      source.id = savedFeed.rows[0].id;
      const writes: number[] = [];
      mocks.query.mockImplementation(async (sql, params) => {
        const result = await db.query(sql, params);
        writes.push(result.rowCount!);
        return result;
      });
      const sync = async (thirdDate: string) => {
        mocks.safeFetch.mockResolvedValueOnce(new Response(`<rss><channel>
          <item><link>https://example.com/a</link></item>
          <item><link>https://example.com/b</link><pubDate>invalid</pubDate></item>
          <item><link>https://example.com/c</link><pubDate>${thirdDate}</pubDate></item>
        </channel></rss>`));
        expect((await syncRss(source, { isCron: true })).status).toBe("success");
        return (await db.query("SELECT published_at FROM articles WHERE feed_id = $1 ORDER BY url", [source.id]))
          .rows.map(row => row.published_at.toISOString());
      };

      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const firstSync = "2025-01-01T00:00:00.000Z";
        const corrected = "2024-12-30T00:00:00.000Z";
        vi.setSystemTime(firstSync);
        expect(await sync("2030-01-01")).toEqual([firstSync, firstSync, firstSync]);
        vi.setSystemTime("2025-01-02T00:00:00Z");
        expect(await sync(corrected)).toEqual([firstSync, firstSync, corrected]);
        expect(writes).toEqual([3, 1]);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("lets an explicit force refresh bypass the per-feed sync interval", async () => {
    const recent = feed({ min_hours_between_syncs: 24 });
    recent.sync_last_success_at = new Date().toISOString();

    const result = await syncRss(recent, { isCron: true, force: true });

    expect(result).toMatchObject({ status: "success", fetched: 2, inserted: 2 });
    expect(mocks.safeFetch).toHaveBeenCalled();
  });

  it("rehosts the RSS thumbnail when every in-page gallery image is rejected", async () => {
    mocks.fetchTextViaBrightData.mockResolvedValueOnce(RSS_WITH_IMAGE);
    mocks.fetchAndCacheArticleImages.mockResolvedValue({
      contentHtml: "<article><p>Complete vehicle description with enough source text.</p></article>",
      thumbnailUrl: null,
      hasFullBody: true,
    });

    const result = await syncRss(feed({
      fetch_via: "brightdata",
      fetch_article_images: true,
      content_selector: ".a-b",
      gallery_selector: "img.pvI",
    }, "http://www.netcarshow.com/updates.xml"), { isCron: true, force: true });

    expect(result).toMatchObject({ status: "success", fetched: 1, inserted: 1 });
    expect(mocks.cacheImageViaBrightData).toHaveBeenCalledWith(
      "https://www.netcarshow.com/Car-2027-thumb-00.jpg",
      { apiKey: "personal-bd-key", zone: "personal-zone" },
    );
    const insert = mocks.query.mock.calls.find(([sql]) => String(sql).includes("INSERT INTO articles"));
    expect(insert![1]).toContain("https://cache.example/Car-2027-thumb-00.jpg");
  });

  it("uses a forced gallery refresh to repair an existing one-image article", async () => {
    mocks.fetchTextViaBrightData.mockResolvedValueOnce(RSS_WITH_IMAGE);
    mocks.queryRows.mockResolvedValueOnce([{
      url: "https://www.netcarshow.com/make/model/",
      content_source: "web",
      content: '<article><img src="https://cache.example/old.jpg"><p>Existing body.</p></article>',
    }]);
    mocks.fetchAndCacheArticleImages.mockResolvedValueOnce({
      contentHtml: '<article><img src="https://cache.example/one.jpg"><img src="https://cache.example/two.jpg"><p>Refreshed body.</p></article>',
      thumbnailUrl: "https://cache.example/one.jpg",
      hasFullBody: true,
    });

    const result = await syncRss(feed({
      fetch_via: "brightdata",
      fetch_article_images: true,
      content_selector: ".a-b",
      gallery_selector: "img.pvI",
    }, "http://www.netcarshow.com/updates.xml"), { isCron: true, force: true });

    expect(result).toMatchObject({ status: "success", fetched: 1, inserted: 1 });
    expect(mocks.fetchAndCacheArticleImages).toHaveBeenCalledTimes(1);
    const insert = mocks.query.mock.calls.find(([sql]) => String(sql).includes("INSERT INTO articles"));
    expect(insert![0]).toContain("articles.content_source IN ('web', 'feed_unavailable')");
    expect(insert![1][4]).toContain("Refreshed body");
    expect(insert![1][8]).toBe("web");
  });

  it("automatically skips incompatible feed architectures and persists the effective setting", async () => {
    await syncRss(feed({}, "https://www.techmeme.com/index.xml"), { isCron: true });

    expect(mocks.fetchReadableArticle).not.toHaveBeenCalled();
    expect(mocks.query).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE feeds"),
      [expect.stringContaining('"hydrate_content":false'), "feed-1"],
    );
    const insert = mocks.query.mock.calls.find(([sql]) => String(sql).includes("INSERT INTO articles"));
    expect(insert![1][8]).toBe("feed");
  });

  it("lets an explicit user setting override the automatic architecture policy", async () => {
    await syncRss(feed({ hydrate_content: true }, "https://www.techmeme.com/index.xml"), { isCron: true });

    expect(mocks.fetchReadableArticle).toHaveBeenCalledTimes(2);
  });

  it("keeps YC's structured body when its detail endpoint also returns JSON", async () => {
    mocks.safeFetch
      .mockResolvedValueOnce(new Response(YC_JSON, { status: 200, headers: { "content-type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        id: 111184,
        body: "Everything gets cheaper by the container.",
        video_url: "https://www.youtube.com/watch?v=kZmj9NTDALo",
      }), { status: 200, headers: { "content-type": "application/json" } }));

    const result = await syncRss(feed({}, "https://www.ycombinator.com/launches"), { isCron: true });

    expect(result).toMatchObject({ status: "success", fetched: 1, inserted: 1 });
    expect(mocks.evaluateReadable).not.toHaveBeenCalled();
    const insert = mocks.query.mock.calls.find(([sql]) => String(sql).includes("INSERT INTO articles"));
    expect(insert![1][4]).toContain("<p>Everything gets cheaper by the container.</p>");
    expect(insert![1][4]).toContain("Watch launch video");
    expect(insert![1][4]).not.toContain("&quot;id&quot;");
    expect(insert![1][8]).toBe("web");
  });

  it("marks a new extraction miss for one automatic later-sync retry", async () => {
    mocks.fetchReadableArticle.mockResolvedValue({ usable: false, extractedHtml: "" });

    await syncRss(feed(), { isCron: true });

    const insert = mocks.query.mock.calls.find(([sql]) => String(sql).includes("INSERT INTO articles"));
    expect(insert![1][8]).toBe("feed_retry");
    expect(insert![1][17]).toBe("feed_retry");
  });

  it("retries an existing teaser once and stops automatic retries after another failure", async () => {
    mocks.queryRows.mockResolvedValue([
      { url: "https://publisher.example/one", content_source: "feed_retry" },
      { url: "https://publisher.example/two", content_source: "feed_unavailable" },
    ]);
    mocks.fetchReadableArticle.mockResolvedValue({ usable: false, extractedHtml: "" });

    const result = await syncRss(feed(), { isCron: true });

    expect(result.status).toBe("success");
    expect(mocks.fetchReadableArticle).toHaveBeenCalledTimes(1);
    expect(mocks.fetchReadableArticle).toHaveBeenCalledWith("https://publisher.example/one", {});
    const insert = mocks.query.mock.calls.find(([sql]) => String(sql).includes("INSERT INTO articles"));
    expect(insert![0]).toContain("ON CONFLICT (user_id, url) DO UPDATE");
    expect(insert![1][8]).toBe("feed_unavailable");
    expect(insert![1][17]).toBe("feed");
  });

  it("skips feed items with internal or non-http(s) URL schemes and strips hidden HTML at ingest", async () => {
    const mixedFeed = `<?xml version="1.0"?><rss><channel>
      <item><title>Spoof NL</title><link>newsletter://feed-1/spoof</link><description>Bad</description></item>
      <item><title>Spoof Note</title><link>note://spoof-1</link><description>Bad</description></item>
      <item><title>Bad JS</title><link>javascript:alert(1)</link><description>Bad</description></item>
      <item>
        <title>Good</title>
        <link>https://publisher.example/good</link>
        <description><![CDATA[<p>Visible\u200B\u202E</p><div style="display:none">Hidden</div><!-- comment --><template>Tpl</template>]]></description>
      </item>
    </channel></rss>`;
    mocks.safeFetch.mockResolvedValueOnce(new Response(mixedFeed, { status: 200 }));

    const result = await syncRss(feed({ hydrate_content: false }), { isCron: true });

    expect(result).toMatchObject({ status: "success", fetched: 1, inserted: 1 });
    const insert = mocks.query.mock.calls.find(([sql]) => String(sql).includes("INSERT INTO articles"));
    expect(insert).toBeTruthy();
    expect(insert![1][4]).toBe("<p>Visible</p>");
    expect(insert![1][5]).toBe("https://publisher.example/good");
  });
});
