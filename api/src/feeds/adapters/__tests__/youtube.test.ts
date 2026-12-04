import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ prefs: vi.fn(), query: vi.fn(), rows: vi.fn(), log: vi.fn(), summarize: vi.fn() }));
vi.mock("../../../lib/db.js", () => ({ query: mocks.query, queryRows: mocks.rows, queryOne: vi.fn() }));
vi.mock("../../../lib/gemini.js", () => ({ getUserPrefs: mocks.prefs, getModelPref: vi.fn(), getYouTubeSummaryPrompt: vi.fn(), callGeminiStream: mocks.summarize }));
vi.mock("../../../lib/errorLogger.js", () => ({ logError: mocks.log }));
vi.mock("../../../lib/processingFailures.js", () => ({ resolveProcessingFailure: vi.fn(), reportProcessingFailure: vi.fn() }));
import { syncYoutube } from "../youtube.js";
const playlist = "PLM4u6XbiXf5rnUvH5NLdV_It2QLgbHBDZ";
const feed = { id: "feed", user_id: "alice", title: "Show", url: `youtube://https://www.youtube.com/show/VL${playlist}?sbp=tracking`, feed_type: "youtube", feed_subtype: null, extraction_config: {}, sync_last_success_at: null };
beforeEach(() => {
  vi.clearAllMocks(); mocks.prefs.mockResolvedValue({ api_keys: { youtube: "test-key" } });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ items: [] }))));
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
describe("YouTube sync normalization", () => {
  it("uses the playlist ID, never the whole legacy show URL", async () => {
    expect(await syncYoutube(feed, { isCron: true })).toMatchObject({ status: "success", fetched: 0 });
    const url = new URL(vi.mocked(fetch).mock.calls[0][0] as string);
    expect(url.searchParams.get("playlistId")).toBe(playlist);
    expect(url.searchParams.get("key")).toBe("test-key");
    expect(url.searchParams.has("sbp")).toBe(false);
    expect(mocks.query).not.toHaveBeenCalled();
  });
  it("rejects malformed sources before credential access or a provider call", async () => {
    expect(await syncYoutube({ ...feed, url: "youtube://garbage&key=attacker" }, { isCron: true })).toMatchObject({ status: "error", httpStatus: 400 });
    expect(mocks.prefs).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
  });
});

it("keeps automatic YouTube recap calls on loopback unless load-balancer ingress is selected", async () => {
  vi.stubEnv("PORT", "8181");
  vi.stubEnv("API_BASE_URL", "https://api.example.com");
  vi.stubEnv("CRON_SECRET", "synthetic-cron");
  mocks.summarize.mockResolvedValue("Synthetic episode summary");
  mocks.rows.mockResolvedValue([{ id: "article", title: "Episode", url: "https://video.example.com/episode" }]);
  for (const mode of [undefined, "", "edge-worker", "load-balancer"]) {
    vi.stubEnv("API_INGRESS", mode);
    const request = vi.fn(async () => Response.json({ items: [] }));
    vi.stubGlobal("fetch", request);
    await syncYoutube({ ...feed, extraction_config: { ai_summary_enabled: true } }, { isCron: true });
    const origin = mode === "load-balancer" ? "https://api.example.com" : "http://localhost:8181";
    expect(request).toHaveBeenLastCalledWith(origin + "/api/digests/youtube-recap", {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer synthetic-cron" },
      body: JSON.stringify({ article_id: "article", user_id: feed.user_id }),
    });
  }
});
