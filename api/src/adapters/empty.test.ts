import { describe, expect, it, vi } from "vitest";
import { contentRoutes } from "../routes/content.js";
import { storiesRoutes } from "../routes/stories.js";
import { controlOperations } from "../lib/mcpControlTools.js";
import { libraryKinds } from "../lib/mcpLibraryResources.js";
import { chronologicalSearchSql } from "../lib/articleSearch.js";
import { adapterPrompts, adapterRecaps, articleFeedPredicate, crawlerFor, crawlerUsesFirecrawl, defaultTickers, newsletterFor, suppliedPhotosFor } from "./registry.js";

vi.mock("./registered.js", () => ({ adapters: [] }));
describe("empty installation", () => {
  it("retains core routes and advertises only the ordinary newsletter schema", async () => {
    expect(contentRoutes.routes.map(r => r.path)).toContain("/newsletter");
    expect(storiesRoutes.routes.map(r => r.path)).toContain("/generate-entry");
    expect((await contentRoutes.request("/unregistered-example")).status).toBe(404);
    const tool = controlOperations.find(t => t.name === "create_newsletter_source")!;
    expect(tool.schema.properties).toHaveProperty("title");
    expect(tool.schema.properties).not.toHaveProperty("feed_subtype");
    expect(libraryKinds).toContain("newsletter");
    expect(libraryKinds).toContain("source_snapshot");
  });
  it("uses configured crawler providers, with no inherited sources, recaps or hidden feeds", () => {
    const url = "https://example.com/prices";
    expect(crawlerFor(url)).toBeUndefined();
    expect(crawlerUsesFirecrawl({}, "crawler", url)).toBe(true);
    expect(crawlerUsesFirecrawl({ fetch_via: "brightdata" }, "crawler", url)).toBe(false);
    expect(newsletterFor("unknown")).toBeUndefined();
    expect(articleFeedPredicate).toBe("TRUE");
    expect(chronologicalSearchSql).toContain("a.user_id=$1 AND f.user_id=$1");
    expect(suppliedPhotosFor("sample_gallery")).toBeUndefined();
    expect(defaultTickers).toEqual([]);
    expect(adapterPrompts).toEqual({});
    expect(adapterRecaps).toEqual([]);
  });
});
