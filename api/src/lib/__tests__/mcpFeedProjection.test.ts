import { describe, expect, it } from "vitest";
import { mcpFeedUrl } from "../mcpFeedProjection.js";
import { YC_LAUNCHES_URL } from "../ycLaunches.js";

describe("MCP feed addresses", () => {
  it.each([
    ["https://example.com:8443/collection/sample?mode=full#latest", "https://example.com:8443"],
    ["https://sample@example.com/collection", "https://example.com"],
    ["http://example.com/subscription", "http://example.com"],
    [YC_LAUNCHES_URL, YC_LAUNCHES_URL],
    [YC_LAUNCHES_URL + "?format=feed", new URL(YC_LAUNCHES_URL).origin],
    ["x://@sample", "x://@sample"],
    ["youtube://@sample", "youtube://@sample"],
    ["notes://local", "notes://local"],
    ["x://@sample/path", null],
    ["youtube://@sample?format=feed", null],
    ["newsletter://sample", null],
    ["collection/sample", null],
    ["https:///sample", null],
    ["https:sample", null],
  ])("projects %s", (input, expected) => {
    expect(mcpFeedUrl(input)).toBe(expected);
  });
});
