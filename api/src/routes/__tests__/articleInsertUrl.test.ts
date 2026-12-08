import type { Context, Next } from "hono";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  queryRows: vi.fn(),
}));

vi.mock("../../lib/db.js", () => ({
  query: mocks.query,
  queryOne: mocks.queryOne,
  queryRows: mocks.queryRows,
  getPool: vi.fn(),
}));
vi.mock("../../middleware/auth.js", () => ({
  requireAuth: async (c: Context, next: Next) => {
    c.set("userId", "alice");
    await next();
  },
  requireCron: async (_c: Context, next: Next) => next(),
}));

import { articlesRoutes } from "../articles.js";

const app = new Hono().route("/api/articles", articlesRoutes);
const rssFeedId = "00000000-0000-4000-8000-000000000001";
const notesFeedId = "00000000-0000-4000-8000-000000000002";

function postArticles(rows: unknown[]) {
  return app.request("/api/articles", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ rows }),
  });
}

describe("POST /api/articles URL scheme validation", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("rejects caller-supplied newsletter://, javascript:, and mismatched note:// URLs", async () => {
    for (const row of [
      { feed_id: rssFeedId, title: "Spoof NL", url: "newsletter://feed-1/item-1", content_source: "feed" },
      { feed_id: rssFeedId, title: "Spoof JS", url: "javascript:alert(1)", content_source: "feed" },
      { feed_id: rssFeedId, title: "Wrong feed note", url: "note://item-1", content_source: "note" },
      { feed_id: notesFeedId, title: "Wrong source note", url: "note://item-1", content_source: "feed" },
    ]) {
      mocks.queryRows.mockResolvedValueOnce([
        { id: row.feed_id, feed_type: row.feed_id === notesFeedId ? "notes" : "rss" },
      ]);
      const res = await postArticles([row]);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "Invalid article URL" });
    }
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("accepts http(s) URLs and note:// URLs on a notes feed with content_source=note", async () => {
    mocks.queryRows
      .mockResolvedValueOnce([{ id: rssFeedId, feed_type: "rss" }])
      .mockResolvedValueOnce([{ id: "art-1", feed_id: rssFeedId, url: "https://example.com/post" }])
      .mockResolvedValueOnce([]);
    const okWeb = await postArticles([{ feed_id: rssFeedId, title: "Post", url: "https://example.com/post" }]);
    expect(okWeb.status).toBe(200);

    mocks.queryRows
      .mockResolvedValueOnce([{ id: notesFeedId, feed_type: "notes" }])
      .mockResolvedValueOnce([{ id: "art-2", feed_id: notesFeedId, url: "note://abc-123", content_source: "note" }])
      .mockResolvedValueOnce([]);
    const okNote = await postArticles([{
      feed_id: notesFeedId,
      title: "Note",
      url: "note://abc-123",
      content_source: "note",
    }]);
    expect(okNote.status).toBe(200);
  });
});
