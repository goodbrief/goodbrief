import type { Context, Next } from "hono";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  queryRows: vi.fn(),
  callLLM: vi.fn(),
  callLLMStream: vi.fn(),
  getModelPref: vi.fn(),
  logError: vi.fn(),
}));

vi.mock("../../lib/db.js", () => ({
  query: mocks.query,
  queryOne: mocks.queryOne,
  queryRows: mocks.queryRows,
  getPool: vi.fn(),
}));
vi.mock("../../lib/llm.js", () => ({
  callLLM: mocks.callLLM,
  callLLMStream: mocks.callLLMStream,
  callLLMWithRetry: vi.fn(),
  geminiNativeUrl: vi.fn(),
  isRetryableLLMError: () => false,
}));
vi.mock("../../lib/gemini.js", () => ({
  getModelPref: mocks.getModelPref,
  getUserPrefs: vi.fn().mockResolvedValue({}),
  getYouTubeSummaryPrompt: vi.fn(),
  callGemini: vi.fn(),
  callGeminiStream: vi.fn(),
}));
vi.mock("../../lib/errorLogger.js", () => ({ logError: mocks.logError }));
vi.mock("../../middleware/auth.js", () => ({
  requireAuth: async (c: Context, next: Next) => {
    c.set("userId", "alice");
    await next();
  },
  requireCron: async (_c: Context, next: Next) => { await next(); },
}));

import { articlesRoutes } from "../articles.js";
import { storiesRoutes } from "../stories.js";
import {
  MAX_ARTICLE_CHAT_CONTEXT_CHARS,
  MAX_CHAT_MESSAGE_CHARS,
  MAX_CHAT_TOTAL_CHARS,
  MAX_FACT_CHECK_RAW_CHARS,
  MAX_FACT_CHECK_TEXT_CHARS,
  MAX_STORY_CHAT_CONTEXT_CHARS,
  MAX_SUGGEST_ARTICLE_CHARS,
} from "../../lib/llmInputBounds.js";

const app = new Hono()
  .route("/api/articles", articlesRoutes)
  .route("/api/stories", storiesRoutes);

const postJson = (path: string, body: unknown) => app.request(path, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

describe("bounded request and context limits on chat, fact-check, and story suggestion routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getModelPref.mockResolvedValue("gemini-test");
  });

  it("rejects oversized messages and article contexts on POST /api/articles/chat without calling the model", async () => {
    const tooLongMsg = await postJson("/api/articles/chat", {
      articleId: "art-1",
      messages: [{ role: "user", content: "a".repeat(MAX_CHAT_MESSAGE_CHARS + 1) }],
    });
    expect(tooLongMsg.status).toBe(413);

    const tooLongHistory = await postJson("/api/articles/chat", {
      articleId: "art-1",
      messages: Array.from({ length: 5 }, () => ({ role: "user", content: "a".repeat(Math.ceil(MAX_CHAT_TOTAL_CHARS / 4)) })),
    });
    expect(tooLongHistory.status).toBe(413);

    mocks.queryOne.mockResolvedValueOnce({
      id: "art-1",
      title: "Long Article",
      url: "https://example.com/a",
      content: "x".repeat(MAX_ARTICLE_CHAT_CONTEXT_CHARS + 100),
      excerpt: "",
      ai_summary: null,
      published_at: "2026-12-01T00:00:00Z",
      content_source: "rss",
      feed_title: "Example Feed",
      feed_type: "rss",
    });
    const tooLongContext = await postJson("/api/articles/chat", {
      articleId: "art-1",
      messages: [{ role: "user", content: "Summarize this." }],
    });
    expect(tooLongContext.status).toBe(413);
    expect(mocks.callLLMStream).not.toHaveBeenCalled();
  });

  it("rejects malformed or oversized payloads on POST /api/articles/fact-check without calling the model", async () => {
    expect((await postJson("/api/articles/fact-check", { title: 123, content: "ok" })).status).toBe(400);
    expect((await postJson("/api/articles/fact-check", { title: "t", url: 42, content: "ok" })).status).toBe(400);
    expect((await postJson("/api/articles/fact-check", { title: "t".repeat(1001), content: "ok" })).status).toBe(413);
    expect((await postJson("/api/articles/fact-check", { title: "t", content: "x".repeat(MAX_FACT_CHECK_RAW_CHARS + 1) })).status).toBe(413);
    expect((await postJson("/api/articles/fact-check", { title: "t", content: "x".repeat(MAX_FACT_CHECK_TEXT_CHARS + 1) })).status).toBe(413);
    expect(mocks.callLLM).not.toHaveBeenCalled();
  });

  it("rejects oversized messages and story contexts on POST /api/stories/:id/chat/respond without calling the model", async () => {
    expect((await postJson("/api/stories/story-1/chat/respond", {
      messages: [{ role: "user", content: "a".repeat(MAX_CHAT_MESSAGE_CHARS + 1) }],
    })).status).toBe(413);

    mocks.queryOne.mockResolvedValueOnce({
      id: "story-1",
      name: "Topic",
      description: "Track topic",
      summary: "Summary",
      research_config: {},
      research_state: {},
    });
    mocks.queryRows.mockResolvedValueOnce([{
      id: "art-1",
      title: "Huge Source",
      url: "https://example.com/1",
      excerpt: "",
      content: "y".repeat(MAX_STORY_CHAT_CONTEXT_CHARS + 50),
      ai_summary: "Short summary",
      published_at: "2026-12-01T00:00:00Z",
      content_source: "rss",
      feed_title: "Example Feed",
      feed_type: "rss",
      notes: null,
      transcript_text: null,
    }]);
    const tooLargeStory = await postJson("/api/stories/story-1/chat/respond", {
      messages: [{ role: "user", content: "What changed?" }],
      includeFullSources: true,
    });
    expect(tooLargeStory.status).toBe(413);
    expect(mocks.callLLMStream).not.toHaveBeenCalled();
  });

  it("validates articleId and bounds prompt context and returned fields on POST /api/stories/generate-entry", async () => {
    expect((await postJson("/api/stories/generate-entry", { articleId: "" })).status).toBe(400);

    mocks.queryOne.mockResolvedValueOnce({
      title: "Example Title",
      url: "https://example.com/story",
      excerpt: "Brief excerpt",
      content: "z".repeat(MAX_SUGGEST_ARTICLE_CHARS + 10_000),
    });
    mocks.queryRows.mockResolvedValueOnce([]);
    mocks.callLLM.mockResolvedValueOnce({
      text: "",
      functionCall: {
        name: "suggest_story",
        args: { name: "N".repeat(250), description: "D".repeat(5000), existing_story_id: "", is_update: false },
      },
    });
    const res = await postJson("/api/stories/generate-entry", { articleId: "art-1" });
    expect(res.status).toBe(200);
    const promptSent = String(mocks.callLLM.mock.calls[0][0].messages[0].content);
    expect(promptSent.length).toBeLessThan(MAX_SUGGEST_ARTICLE_CHARS + 500);
    const json = await res.json();
    expect(json.name).toHaveLength(120);
    expect(json.description).toHaveLength(4000);
  });
});
