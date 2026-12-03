import { describe, expect, it } from "vitest";
import {
  buildGuardedYouTubeSummaryPrompt,
  isUnavailableYouTubeMetadata,
  isUnavailableYouTubeResponse,
} from "../youtubeAvailability.js";

describe("YouTube availability guards", () => {
  it("recognizes terminal playlist placeholders", () => {
    expect(isUnavailableYouTubeMetadata({ title: "Private video" })).toBe(true);
    expect(isUnavailableYouTubeMetadata({ title: " Deleted Video " })).toBe(true);
    expect(isUnavailableYouTubeMetadata({ title: "A real private markets interview" })).toBe(false);
  });

  it("recognizes the exact model-side terminal response", () => {
    expect(isUnavailableYouTubeResponse("VIDEO_UNAVAILABLE")).toBe(true);
    expect(isUnavailableYouTubeResponse(" VIDEO_UNAVAILABLE\n")).toBe(true);
    expect(isUnavailableYouTubeResponse("The video discusses availability.")).toBe(false);
  });

  it("anchors the request to episode metadata and the user's instructions", () => {
    const prompt = buildGuardedYouTubeSummaryPrompt({
      title: "A real episode",
      url: "https://youtube.com/watch?v=abc",
      feedTitle: "Example channel",
      publishedAt: "2026-08-26T10:00:00Z",
      description: "Episode description",
    }, "Use bullets.");
    expect(prompt).toContain('Title: "A real episode"');
    expect(prompt).toContain("VIDEO_UNAVAILABLE");
    expect(prompt).toContain("Use bullets.");
  });
});
