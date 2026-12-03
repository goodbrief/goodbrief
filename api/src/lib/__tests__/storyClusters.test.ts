import { describe, expect, it } from "vitest";
import { parseClusterResponse } from "../storyClusters.js";

describe("parseClusterResponse", () => {
  it("accepts the results[] alias returned by some providers", () => {
    expect(parseClusterResponse(JSON.stringify({
      results: [{ title: "AI Chips", importance: 8, category: "AI & Tech", indexes: [0, 2] }],
    }))).toEqual([
      { title: "AI Chips", importance: 8, category: "AI & Tech", indexes: [0, 2] },
    ]);
  });

  it("still accepts the requested clusters[] property", () => {
    expect(parseClusterResponse(JSON.stringify({
      clusters: [{ title: "Swiss Vote", importance: 7, category: "Switzerland", indexes: [1] }],
    }))).toHaveLength(1);
  });

  it("salvages complete cluster objects from a truncated response", () => {
    const text = '{"clusters":[{"title":"Complete","importance":4,"indexes":[0]}, {"title":"cut';
    expect(parseClusterResponse(text)).toEqual([
      { title: "Complete", importance: 4, indexes: [0] },
    ]);
  });

  it("rejects a successful-looking response with no usable clusters", () => {
    expect(() => parseClusterResponse('{"results":[]}')).toThrow(/unparseable cluster response/);
  });
});
