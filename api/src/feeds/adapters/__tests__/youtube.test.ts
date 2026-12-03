import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ prefs: vi.fn(), query: vi.fn(), rows: vi.fn(), log: vi.fn() }));
vi.mock("../../../lib/db.js", () => ({ query: mocks.query, queryRows: mocks.rows, queryOne: vi.fn() }));
vi.mock("../../../lib/gemini.js", () => ({ getUserPrefs: mocks.prefs, getModelPref: vi.fn(), getYouTubeSummaryPrompt: vi.fn(), callGeminiStream: vi.fn() }));
vi.mock("../../../lib/errorLogger.js", () => ({ logError: mocks.log }));
import { syncYoutube } from "../youtube.js";
const playlist = "PLM4u6XbiXf5rnUvH5NLdV_It2QLgbHBDZ";
const feed = { id: "feed", user_id: "alice", title: "Show", url: `youtube://https://www.youtube.com/show/VL${playlist}?sbp=tracking`, feed_type: "youtube", feed_subtype: null, extraction_config: {}, sync_last_success_at: null };
beforeEach(() => {
  vi.clearAllMocks(); mocks.prefs.mockResolvedValue({ api_keys: { youtube: "test-key" } });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ items: [] }))));
});
afterEach(() => vi.unstubAllGlobals());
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
