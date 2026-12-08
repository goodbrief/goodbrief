import { afterEach, expect, it, vi } from "vitest";
import { syncCrawler } from "../crawler.js";
const mock = vi.hoisted(() => ({
  prefs: vi.fn(),
  insert: vi.fn(),
  queryOne: vi.fn(),
  callGemini: vi.fn(),
  logError: vi.fn(),
  scrapeFirecrawl: vi.fn(),
  crawlerFor: vi.fn(),
}));
vi.mock("../../../adapterEngine/worker.js", () => ({ routeCrawl: async () => null }));
vi.mock("../../../adapters/registry.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../adapters/registry.js")>();
  return { ...actual, crawlerFor: mock.crawlerFor };
});
vi.mock("../../../lib/gemini.js", () => ({ getUserPrefs: mock.prefs, callGemini: mock.callGemini }));
vi.mock("../../../lib/errorLogger.js", () => ({ logError: mock.logError }));
vi.mock("../../../lib/db.js", () => ({ query: mock.insert, queryOne: mock.queryOne }));
vi.mock("../../../lib/firecrawl.js", () => ({
  resolveUserFirecrawlKey: vi.fn(),
  scrapeFirecrawl: mock.scrapeFirecrawl,
  FirecrawlKeyRequiredError: class FirecrawlKeyRequiredError extends Error {},
}));

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });
it.each([
  [undefined, "8 Mar 2026"], ["", "8 Mar 2026"], ["America/New_York", "7 Mar 2026"], ["Asia/Tokyo", "8 Mar 2026"],
])("keeps the legacy crawler article date unless its owner selects a zone (%s)", async (zone, date) => {
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(new Date("2026-03-08T04:30:00Z"));
  mock.prefs.mockResolvedValue({time_zone:zone});
  mock.queryOne.mockResolvedValue({ content: "Existing article" });
  mock.scrapeFirecrawl.mockResolvedValue(new Response(null, { status: 503 }));
  const feed = {id:"feed", user_id:"owner", title:"Fixture", url:"https://example.com/feed", feed_type:"crawler",
    feed_subtype:null, extraction_config:{}, sync_last_success_at:null};
  await syncCrawler(feed, {isCron:true});
  expect(mock.prefs).toHaveBeenCalledWith("owner");
  expect(mock.insert.mock.calls[0][1][2]).toBe(`⚠️ Fixture — Crawl Error ${date}`);
});

it("escapes HTML metacharacters in crawler diff failure cards", async () => {
  mock.prefs.mockResolvedValue({});
  mock.queryOne
    .mockResolvedValueOnce({ data: { price: 10 } })
    .mockResolvedValueOnce({ content: "Previous" });
  mock.scrapeFirecrawl.mockResolvedValue(
    new Response(JSON.stringify({ success: true, data: { json: { price: 12 } } }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
  );
  mock.callGemini.mockRejectedValueOnce(new Error('Upstream <img src=x onerror="bad"> failed'));
  const feed = {
    id: "feed",
    user_id: "owner",
    title: "Fixture",
    url: "https://example.com/feed",
    feed_type: "crawler",
    feed_subtype: null,
    extraction_config: { json_schema: { type: "object" } },
    sync_last_success_at: null,
  };
  await syncCrawler(feed, { isCron: false });
  const articleInsert = mock.insert.mock.calls.find((call) => String(call[0]).includes("INSERT INTO articles"));
  expect(articleInsert).toBeTruthy();
  const contentHtml = String(articleInsert![1][5]);
  expect(contentHtml).not.toContain("<img");
  expect(contentHtml).toContain("Upstream &lt;img src=x onerror=&quot;bad&quot;&gt; failed");
});

it("sanitizes model-generated HTML and fences snapshots in JSON and Markdown crawler diffs", async () => {
  const maliciousHtml =
    '<script>alert(1)</script><img src="https://evil.example/p"><form action="https://evil.example"><a href="javascript:alert(1)">bad</a></form><p>Real change</p>';
  mock.prefs.mockResolvedValue({});
  mock.queryOne
    .mockResolvedValueOnce({ data: { price: 10 } })
    .mockResolvedValueOnce({ content: "Previous" });
  mock.scrapeFirecrawl.mockResolvedValueOnce(
    new Response(JSON.stringify({ success: true, data: { json: { price: 12 } } }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
  );
  mock.callGemini.mockResolvedValueOnce(maliciousHtml);
  const jsonFeed = {
    id: "feed-json",
    user_id: "owner",
    title: "Fixture",
    url: "https://example.com/feed",
    feed_type: "crawler",
    feed_subtype: null,
    extraction_config: { json_schema: { type: "object" } },
    sync_last_success_at: null,
  };
  await syncCrawler(jsonFeed, { isCron: false });

  const jsonPrompt = mock.callGemini.mock.calls[0][0];
  expect(jsonPrompt.messages[0].content).toContain("untrusted DATA");
  expect(jsonPrompt.messages[1].content).toContain('<untrusted_data label="current_snapshot"');
  const jsonInsert = mock.insert.mock.calls.find((call) => String(call[0]).includes("INSERT INTO articles"));
  const storedJsonHtml = String(jsonInsert![1][5]);
  expect(storedJsonHtml).toContain("<p>Real change</p>");
  expect(storedJsonHtml).not.toContain("<script");
  expect(storedJsonHtml).not.toContain("<img");
  expect(storedJsonHtml).not.toContain("<form");
  expect(storedJsonHtml).not.toContain("javascript:");

  vi.clearAllMocks();
  mock.prefs.mockResolvedValue({});
  mock.queryOne
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ content: "Old markdown" });
  mock.scrapeFirecrawl.mockResolvedValueOnce(
    new Response(JSON.stringify({ success: true, data: { markdown: "New markdown" } }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
  );
  mock.callGemini.mockResolvedValueOnce(maliciousHtml);
  const mdFeed = {
    id: "feed-md",
    user_id: "owner",
    title: "Fixture",
    url: "https://example.com/md",
    feed_type: "crawler",
    feed_subtype: null,
    extraction_config: {},
    sync_last_success_at: null,
  };
  await syncCrawler(mdFeed, { isCron: false });

  const mdInsert = mock.insert.mock.calls.find((call) => String(call[0]).includes("INSERT INTO articles"));
  const storedMdHtml = String(mdInsert![1][5]);
  expect(storedMdHtml).toContain("<p>Real change</p>");
  expect(storedMdHtml).not.toContain("<script");
  expect(storedMdHtml).not.toContain("<img");
  expect(storedMdHtml).not.toContain("<form");
  expect(storedMdHtml).not.toContain("javascript:");
});

it("sanitizes deterministic renderChange HTML from registered crawler handlers before storage", async () => {
  mock.prefs.mockResolvedValue({});
  mock.queryOne
    .mockResolvedValueOnce({ data: { version: "1.0" } })
    .mockResolvedValueOnce({ content: "Previous" });
  mock.crawlerFor.mockReturnValueOnce({
    schema: { type: "object" },
    read: async () => ({
      data: { version: "2.0" },
      changeHtml: () =>
        '<script>alert(1)</script><img src="https://evil.example/p"><a href="javascript:alert(1)">bad</a><p>Version 2.0 released</p>',
    }),
  });
  const feed = {
    id: "feed-handler",
    user_id: "owner",
    title: "Fixture",
    url: "https://example.com/releases",
    feed_type: "crawler",
    feed_subtype: null,
    extraction_config: {},
    sync_last_success_at: null,
  };
  await syncCrawler(feed, { isCron: false });

  expect(mock.callGemini).not.toHaveBeenCalled();
  const articleInsert = mock.insert.mock.calls.find((call) => String(call[0]).includes("INSERT INTO articles"));
  expect(articleInsert).toBeTruthy();
  const storedHtml = String(articleInsert![1][5]);
  expect(storedHtml).toContain("<p>Version 2.0 released</p>");
  expect(storedHtml).not.toContain("<script");
  expect(storedHtml).not.toContain("<img");
  expect(storedHtml).not.toContain("javascript:");
});
