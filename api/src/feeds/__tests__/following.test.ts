import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { isFollowingOnlyPatch, isSourceStopped } from "../following.js";
import { listFeedAdapters, resolveFeedAdapter } from "../registry.js";
import type { FeedRow } from "../types.js";

describe("stop following without deleting history", () => {
  it("defaults to following and requires an explicit boolean", () => {
    expect(isSourceStopped({})).toBe(false);
    expect(isSourceStopped({ extraction_config: { paused: false } })).toBe(false);
    expect(isSourceStopped({ extraction_config: { paused: true } })).toBe(true);
    expect(isFollowingOnlyPatch({ paused: true })).toBe(true);
    expect(isFollowingOnlyPatch({ paused: false })).toBe(true);
    expect(isFollowingOnlyPatch({ paused: "true" })).toBe(false);
    expect(isFollowingOnlyPatch({ paused: true, fetch_via: "brightdata" })).toBe(false);
  });

  it.each(listFeedAdapters())("$id skips before any database, network or model access", async (descriptor) => {
    const feed = { id: "stopped", user_id: "owner", title: "History", feed_type: descriptor.feedType,
      feed_subtype: descriptor.feedSubtype || null, url: "https://example.test/",
      extraction_config: { paused: true }, sync_last_success_at: null } as FeedRow;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Must not fetch"));
    try {
      const adapter = resolveFeedAdapter(feed)!;
      expect(adapter.id).toBe(descriptor.id);
      expect(await adapter.sync(feed, { isCron: true })).toMatchObject({ status: "skipped" });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally { fetchSpy.mockRestore(); }
  });

  it("does not treat pushed or manually curated containers as RSS subscriptions", () => {
    for (const type of ["newsletter", "notes", "web", "agent_news"]) {
      expect(resolveFeedAdapter({ feed_type: type, feed_subtype: null, url: "https://example.test" })).toBeNull();
    }
    expect(resolveFeedAdapter({ feed_type: "rss", feed_subtype: null, url: "bookmarks://local" })).toBeNull();
  });

  it("gates independent episode/issue queues and email intake", () => {
    const read = (name: string) => readFileSync(new URL("../../routes/" + name + ".ts", import.meta.url), "utf8");
    for (const name of ["podcast", "publications"]) {
      expect(read(name)).toContain("(f.extraction_config->>'paused') IS DISTINCT FROM 'true'");
    }
    const email = read("content");
    expect(email.indexOf("if (isSourceStopped(feed))")).toBeLessThan(email.indexOf("// Fetch email content from Resend API"));
    expect(email).toContain("if (isSourceStopped(feed))");
    // Manual uploads historically carry paused=true to prevent discovery, not explicit upload processing.
    expect(read("publications")).toContain("OR f.extraction_config->>'manual' = 'true'");
  });

  it("retains user-scoped atomic updates and searchable history", () => {
    const api = readFileSync(new URL("../../routes/feeds.ts", import.meta.url), "utf8");
    expect(api).toContain('const followingOnly = isLocalSourcePolicyPatch(patch)');
    expect(api).toContain("WHERE id = $${values.length - 1} AND user_id = $${values.length}");
    expect(api).toContain("extraction_config = COALESCE(extraction_config, '{}'::jsonb) ||");
    for (const file of ["articleSearch", "mcpReadTools"]) {
      const search = readFileSync(new URL("../../lib/" + file + ".ts", import.meta.url), "utf8");
      expect(search).not.toContain("->>'paused'");
    }
  });
});
