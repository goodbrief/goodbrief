import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultAudio, type AudioFormat, type Pronunciation } from "./config.js";
import { generateEpisode } from "../lib/tts.js";
import { TtsInputBudgetError } from "../lib/ttsAudio.js";
import { PodcastSttInputError } from "../lib/podcastSttModels.js";

const fake = vi.hoisted(() => ({
  save: vi.fn(),
  script: vi.fn(),
  tts: vi.fn(),
  stt: vi.fn(),
  check: vi.fn(),
}));
vi.mock("@google-cloud/storage", () => ({
  Storage: class {
    bucket() {
      return { file: () => ({ save: fake.save }) };
    }
  },
}));
vi.mock("../lib/llm.js", () => ({ callLLM: fake.script }));
vi.mock("../lib/ttsGemini.js", () => ({ synthesizeGeminiPcm: fake.tts }));
vi.mock("../lib/podcastStt.js", () => ({ transcribePodcast: fake.stt }));
vi.mock("../lib/llmCredentials.js", () => ({
  OWNER_USER_ID: "fixture",
  getUserAIPreferences: async () => ({ tts: { provider: "gemini", voice: "Saved" }, api_keys: { gemini: "fixture" } }),
  resolveLLMCredential: async () => ({ keySource: "custom" }),
}));

const [reader] = defaultAudio().formats;
const panel: AudioFormat = {
  kind: "discussion",
  enabled: true,
  prompt: "Summarize each reported item clearly.",
  section_order: ["Highlights"],
  coverage_target: 75,
  hosts: [
    { name: "Mara", role: "Lead the discussion", voice: "VoiceA" },
    { name: "Devon", role: "Explain the numbers", voice: "VoiceB" },
    { name: "Tessa", role: "Note open caveats", voice: "VoiceC" },
  ],
};
const fixtureDictionary: Pronunciation[] = [{ token: "€", spoken: "euros", category: "currency" }];
const request = {
  digestId: "fixture",
  userId: "fixture",
  digestType: "morning",
  createdAt: new Date("2026-01-01"),
  format: panel,
  markdown: "## Highlights\n- Bluepond raised €25 million.",
  dictionary: fixtureDictionary,
  overrides: [] as Pronunciation[],
  checkLease: fake.check,
};
const turns = panel.hosts.map(({ name }, i) => ({
  speaker: name,
  section: 0,
  text: ["What did Bluepond raise?", "Bluepond raised €25 million.", "Was that figure confirmed?"][i],
}));

beforeEach(() => {
  vi.resetAllMocks();
  fake.script
    .mockResolvedValueOnce({ text: JSON.stringify({ turns }) })
    .mockResolvedValueOnce({ text: '{"grounded":true}' });
  fake.tts.mockResolvedValue(Buffer.from([1, 0]));
  fake.stt.mockImplementation(async () => ({ text: fake.tts.mock.calls.at(-1)![0] }));
});

describe("shared episode generation with offline providers", () => {
  it("uses configured hosts, prompt, model and voice, verifying WAVs before a single upload", async () => {
    const format = {
      ...panel,
      prompt: "Ask about terms.",
      hosts: panel.hosts.map((h, i) => ({ ...h, voice: "Voice" + i })),
    };
    const result = await generateEpisode({ ...request, format, scriptModel: "fixture/model" });
    expect(fake.script.mock.calls[0][0]).toMatchObject({
      model: "fixture/model",
      credentialPolicy: "user-only",
      system: expect.stringContaining(format.prompt),
    });
    expect(fake.tts.mock.calls.map((c) => c[2])).toEqual(["Voice0", "Voice1", "Voice2"]);
    expect(fake.tts.mock.calls[1][0]).toContain("twenty five million euros");
    expect(fake.stt).toHaveBeenCalledTimes(3);
    for (const [opts] of fake.stt.mock.calls) {
      expect(opts.audioBytes.toString("ascii", 0, 4)).toBe("RIFF");
      expect(opts).not.toHaveProperty("audioUrl");
    }
    expect(fake.save).toHaveBeenCalledTimes(1);
    expect(result.fileSize).toBe(44 + 6);
  });

  it("uses the saved narration voice and the identical gate without a script", async () => {
    await generateEpisode({ ...request, format: reader });
    expect(fake.script).not.toHaveBeenCalled();
    expect(fake.tts.mock.calls[0][2]).toBe("Saved");
    expect(fake.stt).toHaveBeenCalledTimes(1);
    expect(fake.save).toHaveBeenCalledTimes(1);
  });

  it("refuses currency amounts when the dictionary is empty", async () => {
    await expect(generateEpisode({ ...request, format: reader, dictionary: [] })).rejects.toThrow(TtsInputBudgetError);
    expect(fake.tts).not.toHaveBeenCalled();
    expect(fake.save).not.toHaveBeenCalled();
  });

  it.each([reader, panel])("blocks publication after incomplete transcription", async (format) => {
    fake.stt.mockRejectedValue(new PodcastSttInputError("incomplete"));
    await expect(generateEpisode({ ...request, format })).rejects.toThrow(/turn 1.*inconclusive/);
    expect(fake.save).not.toHaveBeenCalled();
    expect(fake.stt).toHaveBeenCalledTimes(3);
  });

  it("never synthesizes a script that fails grounding review", async () => {
    fake.script
      .mockReset()
      .mockResolvedValueOnce({ text: JSON.stringify({ turns }) })
      .mockResolvedValueOnce({ text: '{"grounded":false}' });
    await expect(generateEpisode(request)).rejects.toThrow("factual review");
    expect(fake.tts).not.toHaveBeenCalled();
    expect(fake.save).not.toHaveBeenCalled();
  });

  it("rejects unsafe speech and stale leases before synthesis", async () => {
    await expect(generateEpisode({ ...request, format: reader, markdown: "Unknown X99." })).rejects.toThrow(
      TtsInputBudgetError,
    );
    fake.check.mockRejectedValue(new Error("Lost lease"));
    await expect(generateEpisode(request)).rejects.toThrow("Lost lease");
    expect(fake.script).not.toHaveBeenCalled();
    expect(fake.tts).not.toHaveBeenCalled();
    expect(fake.save).not.toHaveBeenCalled();
  });
});
