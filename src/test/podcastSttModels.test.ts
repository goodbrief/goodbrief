import { describe, it, expect, vi } from "vitest";
vi.mock("../lib/preferencesApi", () => ({ DEFAULT_AI_MODEL: "gemini-3.8-flash" }));
import { PODCAST_STT_MODELS, podcastSttModelHelp } from "../lib/podcastSttModels";

describe("podcast transcription choices", () => {
  it("offers general Gemini and dedicated Gemini without silently changing the default", () => {
    expect(PODCAST_STT_MODELS.gemini.map(m => m.id)).toEqual(["gemini-3.8-flash", "gemini-3.5-transcribe"]);
    expect(podcastSttModelHelp("gemini", "gemini-3.5-transcribe")).toContain("30 minutes");
    expect(podcastSttModelHelp("gemini", "gemini-3.8-flash")).toContain("not word timestamps");
  });
  it("does not promise timestamps for Mini or custom OpenRouter models", () => {
    expect(podcastSttModelHelp("openrouter", "openai/gpt-4o-mini-transcribe")).toContain("without timestamps");
    expect(podcastSttModelHelp("openrouter", "vendor/custom")).toContain("not requested");
    expect(PODCAST_STT_MODELS.openrouter.some(m => m.id === "mistralai/voxtral-mini-transcribe")).toBe(true);
  });
});
