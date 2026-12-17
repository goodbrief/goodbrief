import { describe, expect, it } from "vitest";
import { appendVideoLinks, extractYcLaunchYoutubeUrls, isYcLaunchesUrl, parseYcLaunchesJson } from "../ycLaunches.js";

const FIXTURE = JSON.stringify({
  hits: [{
    id: 111176,
    title: "Graphify Labs: Knowledge Graph Engine",
    tagline: "Shared memory of your codebase, for humans and agents.",
    slug: "SvA-graphify-labs-knowledge-graph-engine",
    created_at: "2026-08-19T15:00:00.223Z",
    company: {
      name: "Graphify Labs",
      url: "https://www.graphify.com/",
      logo: "https://bookface-images.s3.amazonaws.com/small_logos/graphify.png",
      tags: ["Developer Tools", "Open Source"],
      batch: "Summer 2026",
      industry: "B2B",
    },
    search_path: "https://www.ycombinator.com/launches/SvA-graphify-labs-knowledge-graph-engine",
  }],
  nbHits: 3224,
  page: 0,
});

describe("isYcLaunchesUrl", () => {
  it("accepts only the YC launches index", () => {
    expect(isYcLaunchesUrl("https://www.ycombinator.com/launches")).toBe(true);
    expect(isYcLaunchesUrl("https://ycombinator.com/launches/?page=1")).toBe(true);
    expect(isYcLaunchesUrl("http://www.ycombinator.com/launches")).toBe(false);
    expect(isYcLaunchesUrl("https://www.ycombinator.com/launches/example")).toBe(false);
    expect(isYcLaunchesUrl("https://ycombinator.com.evil.test/launches")).toBe(false);
  });
});

describe("parseYcLaunchesJson", () => {
  it("maps a launch to a normal GoodBrief article", () => {
    const articles = parseYcLaunchesJson(FIXTURE);
    expect(articles).toHaveLength(1);
    expect(articles[0]).toMatchObject({
      title: "Graphify Labs: Knowledge Graph Engine",
      excerpt: "Shared memory of your codebase, for humans and agents.",
      url: "https://www.ycombinator.com/launches/SvA-graphify-labs-knowledge-graph-engine",
      image_url: "https://bookface-images.s3.amazonaws.com/small_logos/graphify.png",
      published_at: "2026-08-19T15:00:00.223Z",
    });
    expect(articles[0].content).toContain("<strong>YC batch:</strong> Summer 2026");
    expect(articles[0].content).toContain("Developer Tools, Open Source");
  });

  it("renders YC's plain-text launch body as readable paragraphs instead of JSON syntax", () => {
    const articles = parseYcLaunchesJson(JSON.stringify({ hits: [{
      id: 111184,
      title: "Donkey — the AI-native trading company",
      tagline: "The AI-native trading company: factory prices, delivered, one number.",
      body: "Everything gets cheaper by the container. Big companies buy the box.\n\nYou buy from Donkey. One contract, one company responsible for everything.\n\nIf costs move under your locked price, that's our problem.",
      slug: "SvI-donkey-the-ai-native-trading-company",
      created_at: "2026-08-19T18:00:00.190Z",
      company: { name: "Donkey", url: "https://donkey.trade", batch: "Summer 2026" },
    }] }));

    expect(articles).toHaveLength(1);
    expect(articles[0].content).toContain("<p>Everything gets cheaper by the container.");
    expect(articles[0].content).toContain("<p>You buy from Donkey.");
    expect(articles[0].content).toContain("that&#39;s our problem.</p>");
    expect(articles[0].content).not.toContain("&quot;body&quot;");
    expect(articles[0].content.match(/<p>/g)).toHaveLength(6);
  });

  it("falls back to a canonical slug URL and filters invalid records", () => {
    const articles = parseYcLaunchesJson(JSON.stringify({ hits: [
      { title: "Fallback", slug: "abc-launch", created_at: "2026-08-19T12:00:00Z" },
      { title: "No URL" },
      null,
    ] }));
    expect(articles).toHaveLength(1);
    expect(articles[0].url).toBe("https://www.ycombinator.com/launches/abc-launch");
  });

  it("escapes text and rejects unsafe external URLs", () => {
    const articles = parseYcLaunchesJson(JSON.stringify({ hits: [{
      title: "<script>alert(1)</script>",
      tagline: "Ship <fast>",
      slug: "safe-launch",
      created_at: "2026-08-19T12:00:00Z",
      company: { name: "A&B", url: "javascript:alert(1)", logo: "data:image/png;base64,bad" },
    }] }));
    expect(articles[0].content).toContain("Ship &lt;fast&gt;");
    expect(articles[0].content).toContain("A&amp;B");
    expect(articles[0].content).not.toContain("javascript:");
    expect(articles[0].image_url).toBeNull();
  });

  it("only marks launches with a usable creation date for publication time corrections", () => {
    const articles = parseYcLaunchesJson(JSON.stringify({ hits: [
      { slug: "dated", title: "Dated", created_at: "2006-01-02" },
      { slug: "undated", title: "Undated" },
      { slug: "invalid", title: "Invalid", created_at: "invalid" },
    ] }));
    expect(articles.map(article => article.hasFeedDate)).toEqual([true, false, false]);
  });

  it("returns no articles for malformed or unrelated JSON", () => {
    expect(parseYcLaunchesJson("not json")).toEqual([]);
    expect(parseYcLaunchesJson(JSON.stringify({ items: [] }))).toEqual([]);
  });

  it("extracts and canonicalizes safe video links from launch detail data", () => {
    const html = String.raw`body https://www.youtube.com/watch?v=kZmj9NTDALo\u003e duplicate https://youtu.be/kZmj9NTDALo and https://youtube.com/shorts/abcdefghijk`;
    expect(extractYcLaunchYoutubeUrls(html)).toEqual([
      "https://www.youtube.com/watch?v=kZmj9NTDALo",
      "https://www.youtube.com/watch?v=abcdefghijk",
    ]);
    expect(extractYcLaunchYoutubeUrls("https://youtube.com/watch?v=bad javascript:alert(1)")).toEqual([]);
  });

  it("adds safe video anchors to stored launch content", () => {
    expect(appendVideoLinks("<p>Launch</p>", ["https://www.youtube.com/watch?v=kZmj9NTDALo"]))
      .toContain('href="https://www.youtube.com/watch?v=kZmj9NTDALo"');
  });
});
