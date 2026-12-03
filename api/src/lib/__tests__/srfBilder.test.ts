import { describe, expect, it } from "vitest";
import {
  isSrfBilderFeedUrl,
  SRF_BILDER_EXTRACTION_CONFIG,
  withSrfBilderConfig,
} from "../srfBilder.js";

describe("isSrfBilderFeedUrl", () => {
  it("accepts only the known public SRF feed", () => {
    expect(isSrfBilderFeedUrl("https://www.srf.ch/news/bnf/rss/19032223")).toBe(true);
    expect(isSrfBilderFeedUrl("https://srf.ch/news/bnf/rss/19032223/")).toBe(true);
    expect(isSrfBilderFeedUrl("http://www.srf.ch/news/bnf/rss/19032223")).toBe(false);
    expect(isSrfBilderFeedUrl("https://www.srf.ch/news/bnf/rss/1646")).toBe(false);
    expect(isSrfBilderFeedUrl("https://srf.ch.evil.test/news/bnf/rss/19032223")).toBe(false);
  });
});
describe("withSrfBilderConfig", () => {
  it("enforces the source contract while preserving unrelated settings", () => {
    expect(withSrfBilderConfig({ paused: true, highlights_count: 2, image_providers: { il: { append: "&w=1" } } })).toEqual({
      paused: true,
      ...SRF_BILDER_EXTRACTION_CONFIG,
      image_providers: {
        il: { append: "&w=1" },
        ...SRF_BILDER_EXTRACTION_CONFIG.image_providers,
      },
    });
  });
});
