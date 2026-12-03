import { describe, expect, it } from "vitest";
import { CUSTOM_RECAP_SOURCE_TYPES, parseCustomRecapOptions, customRecapTypeDefaults, customRecapWindow } from "../customRecapOptions.js";
import { buildRecapSourcePredicate } from "../../routes/digests.js";
describe("one-off custom recap scope", () => {
  it("describes the actual selected period to the model, not a hardcoded seven days", () => {
    expect(customRecapWindow(new Date("2026-11-04T05:00Z"),new Date("2026-11-06T05:00Z"))).toBe("48 hours (2026-11-04T05:00:00.000Z to 2026-11-06T05:00:00.000Z)");
  });
  it("preserves defaults when options are omitted and does not mutate saved filters", () => {
    expect(parseCustomRecapOptions({}, false)).toEqual({});
    const saved = Object.freeze({ include_rss: false, include_youtube: false, include_unprocessed_youtube: false });
    expect(customRecapTypeDefaults(saved)).toBe(saved);
    expect(customRecapTypeDefaults(saved, ["youtube"]).include_youtube).toBe(true);
    expect(saved.include_youtube).toBe(false);
  });
  it("accepts bounded hours and deduplicates supported source types", () => {
    expect(parseCustomRecapOptions({ lookbackHours: 720, sourceTypes: ["rss", "rss", "x"] }, true)).toEqual({ lookbackHours: 720, sourceTypes: ["rss", "x"] });
    expect(parseCustomRecapOptions({ sourceTypes: [...CUSTOM_RECAP_SOURCE_TYPES] }, true).sourceTypes).toHaveLength(12);
  });
  it.each([0, -1, 721, 2.5, "24", null, Infinity])("rejects invalid lookback %s", lookbackHours => {
    expect(() => parseCustomRecapOptions({ lookbackHours }, true)).toThrow();
  });
  it.each([[], ["admin"], [1], "rss", null, Array(13).fill("rss")])("rejects invalid source types %s", sourceTypes => {
    expect(() => parseCustomRecapOptions({ sourceTypes }, true)).toThrow();
  });
  it("rejects overrides on scheduled/ordinary recap requests", () => {
    expect(() => parseCustomRecapOptions({ lookbackHours: 24 }, false)).toThrow(/custom recap/);
  });
  it("overrides type defaults only and cannot bypass per-feed exclusions or dedicated sections", () => {
    const predicate = buildRecapSourcePredicate({ include_rss: false, include_youtube: false }, ["rss"]);
    expect(predicate({ feed_type: "rss", include_in_recaps: true })).toBe(true);
    expect(predicate({ feed_type: "rss", include_in_recaps: false })).toBe(false);
    expect(predicate({ feed_type: "youtube", recap_section: "featured", ai_summary: "Complete" })).toBe(false);
    expect(predicate({ feed_type: "rss", feed_url: "bookmarks://pocket" })).toBe(false);
  });
  it("retains completed-episode requirements and permits only selected types", () => {
    const predicate = buildRecapSourcePredicate({}, ["youtube", "podcast"]);
    expect(predicate({ feed_type: "youtube" })).toBe(false);
    expect(predicate({ feed_type: "youtube", ai_summary: "Complete brief" })).toBe(true);
    expect(predicate({ feed_type: "rss" })).toBe(false);
    expect(predicate({ feed_type: "podcast", ai_summary: "Complete brief", podcast_transcript_status: "complete" })).toBe(true);
  });
});
