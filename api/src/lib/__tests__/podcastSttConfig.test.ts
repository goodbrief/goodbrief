import { describe, expect, it } from "vitest";
import { resolvePodcastSttSelection } from "../podcastSttConfig.js";

describe("resolvePodcastSttSelection", () => {
  it("preserves a user's dedicated native Gemini choice", () => {
    expect(resolvePodcastSttSelection({ api_keys: { gemini: "own-key" },
      podcast_stt: { provider: "gemini", model: "gemini-3.5-transcribe" } }))
      .toMatchObject({ provider: "gemini", model: "gemini-3.5-transcribe", autoSelected: false });
  });
  it("keeps the selected provider when its own key exists", () => {
    expect(resolvePodcastSttSelection({
      api_keys: { openrouter: "or-key", gemini: "gemini-key" },
      podcast_stt: { provider: "openrouter", model: "openai/custom-transcribe" },
    })).toMatchObject({ provider: "openrouter", model: "openai/custom-transcribe", autoSelected: false });
  });

  it("recommends the first saved compatible key instead of a missing xAI key", () => {
    expect(resolvePodcastSttSelection({
      api_keys: { gemini: "gemini-key", openrouter: "or-key" },
      podcast_stt: { provider: "xai" },
    })).toMatchObject({ provider: "gemini", model: "gemini-3.8-flash", requestedProvider: "xai", autoSelected: true });
  });

  it("keeps a missing provider when no own STT key exists so resolution fails actionably", () => {
    expect(resolvePodcastSttSelection({ podcast_stt: { provider: "xai" } })).toMatchObject({
      provider: "xai", model: "xai-stt", autoSelected: false,
    });
  });
});
