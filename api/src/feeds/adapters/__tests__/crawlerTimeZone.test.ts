import { afterEach, expect, it, vi } from "vitest";
import { syncCrawler } from "../crawler.js";
const mock = vi.hoisted(() => ({
  prefs: vi.fn(),
  insert: vi.fn(),
  queryOne: vi.fn(),
  callGemini: vi.fn(),
  logError: vi.fn(),
  scrapeFirecrawl: vi.fn(),
}));
vi.mock("../../../adapterEngine/worker.js", () => ({ routeCrawl: async () => null }));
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
