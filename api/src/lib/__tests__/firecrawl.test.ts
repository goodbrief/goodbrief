import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";

const queryOne = vi.fn();
const lookup = vi.hoisted(() => vi.fn());
vi.mock("dns", () => ({ promises: { lookup } }));
vi.mock("../db.js", () => ({ queryOne }));

const { FirecrawlKeyRequiredError, resolveUserFirecrawlKey, scrapeFirecrawl } = await import("../firecrawl.js");

describe("resolveUserFirecrawlKey", () => {
  beforeEach(() => queryOne.mockReset());

  it("returns only the affected user's saved key", async () => {
    queryOne.mockResolvedValue({ api_key: "  user-firecrawl-key  " });
    await expect(resolveUserFirecrawlKey("user-1", "crawler-fetch")).resolves.toBe("user-firecrawl-key");
    expect(queryOne).toHaveBeenCalledWith(expect.stringContaining("preferences->'api_keys'"), ["user-1"]);
  });

  it("fails closed with safe ownership metadata when no key is saved", async () => {
    queryOne.mockResolvedValue({ api_key: "" });
    const error = await resolveUserFirecrawlKey("user-1", "crawler-fetch").catch((value) => value);
    expect(error).toBeInstanceOf(FirecrawlKeyRequiredError);
    expect(error.credentialContext).toEqual({
      userId: "user-1",
      keySource: "custom",
      keyId: "own-firecrawl",
      feature: "crawler-fetch",
    });
    expect(error.message).not.toContain("FIRECRAWL_API_KEY");
  });
});

describe("Firecrawl v2 REST contract", () => {
  beforeEach(() => lookup.mockReset().mockResolvedValue([{ address: "8.8.8.8", family: 4 }]));
  afterEach(() => vi.unstubAllGlobals());
  it("rejects the target before contacting Firecrawl if any DNS answer is private", async () => {
    lookup.mockResolvedValueOnce([{ address: "8.8.8.8", family: 4 }, { address: "fd00::1", family: 6 }]);
    vi.stubGlobal("fetch", vi.fn());
    await expect(scrapeFirecrawl("test-key", { url: "https://example.com", formats: ["markdown"] }))
      .rejects.toMatchObject({ name: "SsrfError", code: "unsafe" });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("uses v2 object JSON extraction, fresh content and only the supplied BYOK", async () => {
    const response = new Response(JSON.stringify({ success: true, data: { markdown: "Fresh", json: { price: 12 } } }));
    const fetchMock = vi.fn().mockResolvedValue(response);
    vi.stubGlobal("fetch", fetchMock);
    const schema = { type: "object", properties: { price: { type: "number" } } };
    const result = await scrapeFirecrawl("test-owner-key", { url: "https://example.com", formats: ["markdown"], jsonSchema: schema });
    expect(fetchMock).toHaveBeenCalledWith("https://api.firecrawl.dev/v2/scrape", expect.objectContaining({
      method: "POST", headers: { Authorization: "Bearer test-owner-key", "Content-Type": "application/json" },
    }));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ url: "https://example.com/", maxAge: 0, onlyMainContent: true, formats: ["markdown", { type: "json", schema }] });
    expect(await result.json()).toEqual({ success: true, data: { markdown: "Fresh", json: { price: 12 } } });
  });
  it.each(["markdown", "rawHtml"] as const)("preserves %s without adding paid extraction or parsers", async format => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("provider error", { status: 429 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await scrapeFirecrawl("test-key", { url: "https://example.com/rss", formats: [format], onlyMainContent: format !== "rawHtml" });
    expect(result.status).toBe(429);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ url: "https://example.com/rss", formats: [format], onlyMainContent: format !== "rawHtml", maxAge: 0 });
  });
  it("includes the saved extraction prompt inside the v2 JSON format, not an ignored v1 option", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    const schema = { type: "object" };
    await scrapeFirecrawl("test-key", { url: "https://example.com", formats: ["markdown"], jsonSchema: schema, extractionPrompt: " All published terms; never invent missing rates. " });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).formats[1]).toEqual({ type: "json", schema, prompt: "All published terms; never invent missing rates." });
  });
  it("has one REST endpoint and all three active callers use it (not retired Deno code)", () => {
    const root = new URL("../../", import.meta.url);
    function sources(directory: URL): string[] {
      return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
        const file = new URL(entry.name + (entry.isDirectory() ? "/" : ""), directory);
        return entry.isDirectory() ? sources(file) : entry.name.endsWith(".ts") && !entry.name.includes(".test.") ? [readFileSync(file, "utf8")] : [];
      });
    }
    const active = sources(root);
    expect(active.filter(source => source.includes("api.firecrawl.dev/v2/scrape"))).toHaveLength(1);
    expect(active.some(source => source.includes("api.firecrawl.dev/v1"))).toBe(false);
    for (const file of ["feeds/adapters/crawler.ts", "feeds/adapters/rss.ts", "routes/stories.ts"]) {
      const source = readFileSync(new URL(file, root), "utf8");
      expect(source).toContain("await scrapeFirecrawl(");
      expect(source).toContain("await resolveUserFirecrawlKey(");
      expect(source).not.toContain("jsonOptions");
    }
  });
});
