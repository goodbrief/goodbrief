import { afterEach, expect, it, vi } from "vitest";
import { syncCrawler } from "../crawler.js";
const mock = vi.hoisted(() => ({ prefs: vi.fn(), insert: vi.fn() }));
vi.mock("../../../adapterEngine/worker.js", () => ({ routeCrawl: async () => null }));
vi.mock("../../../lib/gemini.js", () => ({ getUserPrefs: mock.prefs }));
vi.mock("../../../lib/db.js", () => ({ query: mock.insert, queryOne: async () => ({ content: "Existing article" }) }));
vi.mock("../../../lib/firecrawl.js", () => ({
  resolveUserFirecrawlKey: vi.fn(), scrapeFirecrawl: async () => new Response(null, {status:503}),
}));

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });
it.each([
  [undefined, "8 Mar 2026"], ["", "8 Mar 2026"], ["America/New_York", "7 Mar 2026"], ["Asia/Tokyo", "8 Mar 2026"],
])("keeps the legacy crawler article date unless its owner selects a zone (%s)", async (zone, date) => {
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(new Date("2026-03-08T04:30:00Z"));
  mock.prefs.mockResolvedValue({time_zone:zone});
  const feed = {id:"feed", user_id:"owner", title:"Fixture", url:"https://example.com/feed", feed_type:"crawler",
    feed_subtype:null, extraction_config:{}, sync_last_success_at:null};
  await syncCrawler(feed, {isCron:true});
  expect(mock.prefs).toHaveBeenCalledWith("owner");
  expect(mock.insert.mock.calls[0][1][2]).toBe(`⚠️ Fixture — Crawl Error ${date}`);
});
