import { describe, expect, it } from "vitest";
import { geminiTranscribeRequest, parseGeminiTranscribe, openRouterTranscriptionOptions } from "../podcastSttModels.js";

describe("dedicated transcription contracts", () => {
  it("uses Interactions with private storage disabled and no incompatible vocabulary", () => {
    const request = geminiTranscribeRequest("https://example.com/file", "audio/mpeg", "en_US");
    expect(request).toMatchObject({ model: "gemini-3.5-transcribe", store: false,
      generation_config: { transcription_config: { language_codes: ["en-US"], mode: { diarization_mode: "speaker", timestamp_granularities: ["word"] } } } });
    expect(JSON.stringify(request)).not.toMatch(/custom_vocabulary|audioTimestamp/);
    expect(geminiTranscribeRequest("uri", "audio/mpeg").generation_config.transcription_config).not.toHaveProperty("language_codes");
  });
  const response = () => ({ status: "completed", steps: [{ content: [{ type: "text", text: "Hello.There.", annotations: [
    { type: "word_info", text: "Hello.", start_offset: "0.500s", end_offset: "1s", speaker: "spk:0" },
    { type: "word_info", text: "There.", start_offset: "1.200s", end_offset: "2s", speaker: "spk:1" },
  ] }] }] });
  it("normalizes annotated words, speaker IDs and spacing without inventing timings", () => {
    expect(parseGeminiTranscribe(response())).toMatchObject({ provider: "gemini", text: "Hello. There.", duration: 2,
      diarized: true, words: [{ word: "Hello.", start: 0.5, end: 1, speaker: 0 }, { word: "There.", start: 1.2, end: 2, speaker: 1 }] });
  });
  it("rejects failed, missing and invalid timing responses", () => {
    expect(() => parseGeminiTranscribe({ ...response(), status: "failed" })).toThrow("did not complete");
    expect(() => parseGeminiTranscribe({ status: "completed", steps: [] })).toThrow("timestamped words");
    const bad = response(); bad.steps[0].content[0].annotations[0].start_offset = "nonsense";
    expect(() => parseGeminiTranscribe(bad)).toThrow("timestamped words");
    const pastEnd = response(); pastEnd.steps[0].content[0].annotations[0].end_offset = "40402.700s";
    expect(() => parseGeminiTranscribe(pastEnd, "en", 1500)).toThrow("invalid timestamped words");
  });
  it.each(["openai/gpt-4o-mini-transcribe", "openai/gpt-4o-transcribe", "vendor/custom-stt"])("uses compatible plain JSON for %s", model => {
    expect(openRouterTranscriptionOptions(model)).toEqual({ response_format: "json" });
  });
  it.each(["openai/whisper-large-v3-turbo", "mistralai/voxtral-mini-transcribe"])("requests documented timestamps for %s", model => {
    expect(openRouterTranscriptionOptions(model)).toEqual({ response_format: "verbose_json", timestamp_granularities: ["word", "segment"] });
  });
  it("requests Nova speaker labels through provider options", () => {
    expect(openRouterTranscriptionOptions("deepgram/nova-3")).toMatchObject({ provider: { options: { deepgram: { diarize: true } } } });
  });
});
