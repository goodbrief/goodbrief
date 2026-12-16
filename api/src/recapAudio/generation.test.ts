import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultAudio, MAX_TURN_CHARS, type AudioFormat } from "./config.js";
import { discussionCallTimeoutMs } from "./script.js";
import { generateEpisode } from "../lib/tts.js";
import { geminiBody, openRouterBody } from "../lib/llm.js";
import { LLMBudgetError } from "../lib/llmUsage.js";
import {
  RECAP_AUDIO_SPEECH_RESERVE_MS,
  RECAP_BACKGROUND_WORK_MS,
  RECAP_MODEL_MS,
  RECAP_WORK_MS,
} from "../lib/recapExecution.js";
import { MAX_TTS_CHUNKS, TtsInputBudgetError } from "../lib/ttsAudio.js";

const fake = vi.hoisted(() => ({
  upload: vi.fn(),
  provider: "gemini",
  send: vi.fn(),
  script: vi.fn(),
  tts: vi.fn(),
  check: vi.fn(),
}));
vi.mock("@google-cloud/storage", () => ({
  Storage: class {
    bucket() {
      return { upload: fake.upload };
    }
  },
}));
vi.mock("../lib/llm.js", async (original) => ({
  ...(await original<typeof import("../lib/llm.js")>()),
  callLLM: fake.script,
  callLLMWithRetry: fake.send,
}));
vi.mock("../lib/llmUsage.js", async (load) => ({
  ...(await load<typeof import("../lib/llmUsage.js")>()),
  reserveLLMBudget: vi.fn(), recordLLMUsage: vi.fn(), releaseLLMBudget: vi.fn(),
}));
vi.mock("../lib/ttsGemini.js", () => ({ synthesizeGeminiPcm: fake.tts }));
vi.mock("../lib/llmCredentials.js", () => ({
  OWNER_USER_ID: "fixture",
  getUserAIPreferences: async () => ({ tts: { provider: fake.provider, voice: "Saved" }, api_keys: { gemini: "fixture" } }),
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
const request = {
  digestId: "fixture",
  userId: "fixture",
  digestType: "morning",
  createdAt: new Date("2026-01-01"),
  format: panel,
  markdown: "## Highlights\n- Bluepond raised €25 million.",
  checkLease: fake.check,
};
const turns = panel.hosts.map(({ name }, i) => ({
  speaker: name,
  section: 0,
  text: ["What did Bluepond raise?", "Bluepond raised €25 million.", "Was that figure confirmed?"][i],
}));

beforeEach(() => {
  vi.resetAllMocks();
  fake.provider = "gemini";
  fake.script
    .mockResolvedValueOnce({ text: JSON.stringify({ turns }) })
    .mockResolvedValueOnce({ text: '{"grounded":true}' });
  fake.tts.mockResolvedValue(Buffer.from([1, 0]));
});

describe("shared episode generation with offline providers", () => {
  it("uses configured hosts, prompt, model and voice, preserving each turn for a single upload", async () => {
    const format = {
      ...panel,
      prompt: "Ask about terms.",
      hosts: panel.hosts.map((h, i) => ({ ...h, voice: "Voice" + i })),
    };
    const result = await generateEpisode({
      ...request, format, scriptModel: "fixture/model", deadlineMs: Date.now() + RECAP_WORK_MS,
    });
    const [scriptCall] = fake.script.mock.calls[0];
    const [groundingCall] = fake.script.mock.calls[1];
    expect(scriptCall).toMatchObject({
      model: "fixture/model",
      feature: "recap-audio-script",
      credentialPolicy: "user-only",
      useProviderOutputLimit: true,
      longRunning: true,
      maxRetries: 0,
      system: expect.stringContaining(format.prompt),
    });
    expect(scriptCall.generationTimeoutMs).toBeGreaterThan(0);
    expect(scriptCall.generationTimeoutMs).toBeLessThanOrEqual(5 * 60_000);
    expect(scriptCall.maxTokens).toBeUndefined();
    expect(groundingCall).toMatchObject({
      model: "fixture/model",
      feature: "recap-audio-grounding",
      generationTimeoutMs: RECAP_MODEL_MS,
      credentialPolicy: "user-only",
      useProviderOutputLimit: true,
      longRunning: true,
      maxRetries: 0,
    });
    expect(groundingCall.maxTokens).toBeUndefined();
    expect(geminiBody(scriptCall).generationConfig?.maxOutputTokens).toBeUndefined();
    expect(openRouterBody(scriptCall).max_tokens).toBeUndefined();
    expect(geminiBody(groundingCall).generationConfig?.maxOutputTokens).toBeUndefined();
    expect(openRouterBody(groundingCall).max_tokens).toBeUndefined();
    expect(fake.tts.mock.calls.map((c) => c[2])).toEqual(["Voice0", "Voice1", "Voice2"]);
    expect(fake.tts.mock.calls.map(([text]) => text)).toEqual(turns.map(turn => turn.text));
    expect(scriptCall.system).toContain("Write for listening");
    expect(fake.upload).toHaveBeenCalledTimes(1);
    expect(fake.upload).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      destination: expect.stringMatching(/^fixture\/fixture-.*\.wav$/),
      contentType: "audio/wav",
      metadata: { cacheControl: "private, no-store" },
      preconditionOpts: { ifGenerationMatch: 0 },
      resumable: true,
      chunkSize: 8 * 1024 * 1024,
    }));
    expect(result.fileSize).toBe(44 + 6);
  });

  it("uses recapModelBudget and the shared generation deadline for reasoning models without a fixed 32768 cap", async () => {
    const now = Date.now();
    await generateEpisode({
      ...request,
      scriptModel: "gemini-4-neon",
      deadlineMs: now + RECAP_BACKGROUND_WORK_MS,
    });
    const [scriptCall] = fake.script.mock.calls[0];
    const [groundingCall] = fake.script.mock.calls[1];
    expect(scriptCall.maxTokens).toBeUndefined();
    expect(scriptCall.useProviderOutputLimit).toBe(true);
    expect(scriptCall.longRunning).toBe(true);
    expect(scriptCall.generationTimeoutMs).toBeGreaterThanOrEqual(35 * 60_000 - 5_000);
    expect(scriptCall.generationTimeoutMs).toBeLessThanOrEqual(35 * 60_000);
    expect(groundingCall.generationTimeoutMs).toBeGreaterThanOrEqual(45 * 60_000 - 5_000);
    expect(groundingCall.generationTimeoutMs).toBeLessThanOrEqual(45 * 60_000);

    // Tighter deadline shrinks subsequent calls while preserving the speech reserve and the 180 s first-call floor.
    expect(
      discussionCallTimeoutMs("gemini-4-neon", "recap-audio-script", now + 40 * 60_000, false, now),
    ).toBe(5 * 60_000);
    // Even a script that uses all 35 minutes leaves the full grounding review.
    expect(
      discussionCallTimeoutMs("gemini-4-neon", "recap-audio-grounding", now + RECAP_BACKGROUND_WORK_MS, false, now + 35 * 60_000),
    ).toBe(10 * 60_000);
    expect(
      discussionCallTimeoutMs("gemini-3.8-flash", "recap-audio-script", now + 11 * 60_000, true, now),
    ).toBe(180_000);
    expect(() =>
      discussionCallTimeoutMs("gemini-4-neon", "recap-audio-grounding", now + RECAP_AUDIO_SPEECH_RESERVE_MS, false, now),
    ).toThrow("generation time budget");
  });

  it("states section/item counts, turn bounds, packing rule and rejects impossible section targets before any model call", async () => {
    const fiveSections = Array.from({ length: 5 }, (_, i) => `## Section ${i + 1}\n- Item alpha ${i + 1} reported.\n- Item beta ${i + 1} reported.`).join("\n");
    const fiveSectionTurns = Array.from({ length: 5 }, (_, i) => ({
      speaker: panel.hosts[i % panel.hosts.length].name,
      section: i,
      text: `Item alpha ${i + 1} reported and item beta ${i + 1} reported.`,
    }));
    fake.script.mockReset()
      .mockResolvedValueOnce({ text: JSON.stringify({ turns: fiveSectionTurns }), finishReason: "STOP" })
      .mockResolvedValueOnce({ text: '{"grounded":true}', finishReason: "STOP" });
    await generateEpisode({
      ...request,
      format: { ...panel, coverage_target: 100 },
      markdown: fiveSections,
    });
    const [scriptCall] = fake.script.mock.calls[0];
    expect(scriptCall.system).toContain("5 nonempty sections and 10 items");
    expect(scriptCall.system).toContain(`between 5 and ${MAX_TTS_CHUNKS} complete plain-text turns`);
    expect(scriptCall.system).toContain(`at most ${MAX_TURN_CHARS} characters`);
    expect(scriptCall.system).toContain("cover several items in one complete turn");
    expect(scriptCall.system).toContain("An empty or partial script is invalid");
    expect(scriptCall.messages[0].content).toContain('"section_count":5');
    expect(scriptCall.messages[0].content).toContain('"item_count":10');
    expect(scriptCall.messages[0].content).toContain('"min_turns":5');
    expect(geminiBody(scriptCall).generationConfig?.responseSchema).toMatchObject({
      properties: { turns: { minItems: 5, maxItems: MAX_TTS_CHUNKS } },
    });

    fake.script.mockReset();
    const tooManySections = Array.from({ length: MAX_TTS_CHUNKS + 2 }, (_, i) => `## Topic ${i + 1}\n- Entry ${i + 1}.`).join("\n");
    await expect(
      generateEpisode({ ...request, format: { ...panel, coverage_target: 100 }, markdown: tooManySections }),
    ).rejects.toThrow(/exceeds the 40-turn limit/);
    expect(fake.script).not.toHaveBeenCalled();
  });

  it("recovers from an empty turn list with exactly two script calls and logs sanitized diagnostics without recap text", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      fake.script.mockReset()
        .mockResolvedValueOnce({
          text: '{"turns":[]}',
          finishReason: "STOP",
          usage: { promptTokens: 13500, visibleTokens: 22, thinkingTokens: 18700, totalTokens: 32222 },
        })
        .mockResolvedValueOnce({
          text: JSON.stringify({ turns }),
          finishReason: "STOP",
          usage: { promptTokens: 13600, visibleTokens: 1800, thinkingTokens: 2400, totalTokens: 17800 },
        })
        .mockResolvedValueOnce({
          text: '{"grounded":true}',
          finishReason: "STOP",
          usage: { promptTokens: 15400, visibleTokens: 12, thinkingTokens: 900, totalTokens: 16312 },
        });
      await generateEpisode({
        ...request,
        userId: "private-user-sentinel",
        digestId: "private-digest-sentinel",
        scriptModel: "gemini-4-neon",
      });
      expect(fake.script).toHaveBeenCalledTimes(3);
      expect(fake.script.mock.calls.filter(([req]) => req.feature === "recap-audio-script")).toHaveLength(2);
      expect(fake.script.mock.calls.filter(([req]) => req.feature === "recap-audio-grounding")).toHaveLength(1);

      const warnings = warnSpy.mock.calls.map(([line]) => JSON.parse(String(line)));
      const infos = infoSpy.mock.calls.map(([line]) => JSON.parse(String(line)));
      expect(warnings).toContainEqual({
        event: "recap_audio_model_call",
        feature: "recap-audio-script",
        model: "gemini-4-neon",
        finish_reason: "STOP",
        visible_chars: 12,
        turn_count: 0,
        prompt_tokens: 13500,
        visible_tokens: 22,
        thinking_tokens: 18700,
      });
      expect(infos).toContainEqual({
        event: "recap_audio_model_call",
        feature: "recap-audio-script",
        model: "gemini-4-neon",
        finish_reason: "STOP",
        visible_chars: JSON.stringify({ turns }).length,
        turn_count: 3,
        prompt_tokens: 13600,
        visible_tokens: 1800,
        thinking_tokens: 2400,
      });
      expect(infos).toContainEqual({
        event: "recap_audio_model_call",
        feature: "recap-audio-grounding",
        model: "gemini-4-neon",
        finish_reason: "STOP",
        visible_chars: '{"grounded":true}'.length,
        prompt_tokens: 15400,
        visible_tokens: 12,
        thinking_tokens: 900,
      });
      const allLogs = [...warnSpy.mock.calls, ...infoSpy.mock.calls].map(([line]) => String(line)).join("\n");
      expect(allLogs).not.toContain("Bluepond");
      expect(allLogs).not.toContain("private-user-sentinel");
      expect(allLogs).not.toContain("private-digest-sentinel");
      expect(allLogs).not.toContain("Mara");
    } finally {
      infoSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it("reads the stripped recap with the saved voice without a script", async () => {
    await generateEpisode({ ...request, format: reader });
    expect(fake.script).not.toHaveBeenCalled();
    expect(fake.tts.mock.calls[0][2]).toBe("Saved");
    expect(fake.tts.mock.calls[0][0]).toContain("Highlights.\nBluepond raised €25 million.");
    expect(fake.upload).toHaveBeenCalledTimes(1);
  });

  it("constrains turns in both providers' outbound schemas", async () => {
    const twoSections = request.markdown + "\n## Empty\n## Figures\n- Bluepond raised €25 million.";
    const secondSectionTurns = turns.map((turn, i) => ({ ...turn, section: i === 0 ? 0 : 1 }));
    fake.script.mockReset()
      .mockResolvedValueOnce({ text: JSON.stringify({ turns: secondSectionTurns }) })
      .mockResolvedValueOnce({ text: '{"grounded":true}' });
    await generateEpisode({ ...request, markdown: twoSections });
    const [scriptRequest] = fake.script.mock.calls[0];
    const schema = {
      properties: {
        turns: {
          minItems: panel.hosts.length,
          maxItems: MAX_TTS_CHUNKS,
          items: {
            properties: {
              speaker: { enum: panel.hosts.map(({ name }) => name) },
              section: { minimum: 0, maximum: 1 },
            },
          },
        },
      },
    };
    expect(geminiBody(scriptRequest).generationConfig?.responseSchema).toMatchObject(schema);
    expect(openRouterBody(scriptRequest).response_format?.json_schema.schema).toMatchObject(schema);
  });

  it("corrects a rejected script and reviews only the accepted turns before synthesis", async () => {
    const rejectedText = "Repeat this model output.";
    const invalidTurns = turns.map(() => ({ ...turns[0], text: rejectedText }));
    fake.script.mockReset()
      .mockResolvedValueOnce({ text: JSON.stringify({ turns: invalidTurns }) })
      .mockResolvedValueOnce({ text: JSON.stringify({ turns }) })
      .mockResolvedValueOnce({ text: '{"grounded":true}' });
    await generateEpisode(request);
    expect(fake.script).toHaveBeenCalledTimes(3);
    const [[first], [retry], [review]] = fake.script.mock.calls;
    expect(retry.system).toContain(panel.prompt);
    const missing = panel.hosts.slice(1).map(({ name }) => name).join(", ");
    expect(retry.system).toContain(`missing configured speakers: ${missing}.`);
    expect(retry.system).not.toContain(rejectedText);
    expect(retry.messages[0].content).not.toContain(rejectedText);
    expect(retry.responseSchema).toEqual(first.responseSchema);
    expect(review.messages[0].content).toContain(JSON.stringify(turns));
    expect(fake.tts.mock.calls.map((call) => call[2])).toEqual(panel.hosts.map(({ voice }) => voice));
    expect(fake.upload).toHaveBeenCalledTimes(1);
  });

  it("stops after one correction if the script stays empty", async () => {
    fake.script.mockReset().mockResolvedValue({ text: '{"turns":[]}' });
    await expect(generateEpisode(request)).rejects.toThrow("too few turns");
    expect(fake.script).toHaveBeenCalledTimes(2);
    expect(fake.tts).not.toHaveBeenCalled();
    expect(fake.upload).not.toHaveBeenCalled();
  });

  it("surfaces the second rejection and stops before review or synthesis", async () => {
    const singleHost = turns.map((turn) => ({ ...turn, speaker: turns[0].speaker }));
    fake.script.mockReset()
      .mockResolvedValueOnce({ text: '{"turns":[]}' })
      .mockResolvedValueOnce({ text: JSON.stringify({ turns: singleHost }) });
    await expect(generateEpisode(request)).rejects.toThrow("missing configured speakers");
    expect(fake.script).toHaveBeenCalledTimes(2);
    expect(fake.tts).not.toHaveBeenCalled();
  });

  it("checks the lease before spending quota on a correction", async () => {
    const expired = new TtsInputBudgetError("generation lease expired.");
    fake.check.mockResolvedValueOnce(undefined).mockRejectedValueOnce(expired);
    fake.script.mockReset().mockResolvedValueOnce({ text: '{"turns":[]}' });
    await expect(generateEpisode(request)).rejects.toBe(expired);
    expect(fake.script).toHaveBeenCalledTimes(1);
  });

  it.each([new LLMBudgetError("Budget exhausted"), new DOMException("Timed out", "TimeoutError")])(
    "propagates a request error without retrying", async (error) => {
      fake.script.mockReset().mockRejectedValueOnce(error);
      await expect(generateEpisode(request)).rejects.toBe(error);
      expect(fake.script).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    [{ text: '{"turns":[]}', finishReason: "length" }, "was incomplete"],
    [{ text: "{" }, "was invalid"],
  ] as const)("stops before script validation on a failed completion", async (result, reason) => {
    fake.script.mockReset().mockResolvedValueOnce(result);
    await expect(generateEpisode(request)).rejects.toThrow(reason);
    expect(fake.script).toHaveBeenCalledTimes(1);
  });

  it("sends ordinary notation unchanged through review and synthesis", async () => {
    // A discussion turn can exceed the Gemini read-aloud limit.
    const text = "Markets reported €44.75/share, $50B/6GW, 30% / 23%, MIT and DACH in 2025/2026. ".repeat(22).trim();
    const script = turns.map(turn => ({ ...turn, text }));
    fake.script.mockReset()
      .mockResolvedValueOnce({ text: JSON.stringify({ turns: script }) })
      .mockResolvedValueOnce({ text: '{"grounded":true}' });
    await generateEpisode({ ...request, markdown: text });
    expect(fake.script.mock.calls[1][0].messages[0].content).toContain(text);
    expect(fake.tts.mock.calls.map(([part]) => part)).toEqual([text, text, text]);
  });

  it("defaults to Flash and checks the lease before each short Gemini read-aloud request", async () => {
    const markdown = "Revenue was €44.75/share. ".repeat(2500).trim();
    await generateEpisode({ ...request, format: reader, markdown });
    const chunks = fake.tts.mock.calls.map(([text, model]) => {
      expect(model).toBe("gemini-3.8-flash-tts");
      expect(text.length).toBeLessThanOrEqual(1500);
      expect(text.trimEnd()).toMatch(/share\.$/);
      return text;
    });
    expect(chunks.length).toBeGreaterThan(MAX_TTS_CHUNKS);
    expect(chunks.join("").endsWith(markdown)).toBe(true);
    expect(fake.check).toHaveBeenCalledTimes(chunks.length + 1);
    expect(fake.upload).toHaveBeenCalledTimes(1);
  });

  it("asks OpenRouter to repeat each bounded chunk exactly and renews the lease before each call", async () => {
    fake.provider = "openrouter";
    const markdown = "Revenue was €44.75/share. ".repeat(200);
    fake.send.mockImplementation(async () => new Response('data: {"choices":[{"delta":{"audio":{"data":"AQA="}}}]}\n'));
    await generateEpisode({ ...request, format: reader, markdown });
    const chunks = fake.send.mock.calls.map(([, options]) => {
      const message = JSON.parse(options.body).messages[1].content;
      expect(message).toMatch(/^Repeat exactly: /);
      return message.slice("Repeat exactly: ".length);
    });
    expect(chunks).toHaveLength(2);
    expect(chunks.join("").endsWith(markdown.trim())).toBe(true);
    expect(fake.check).toHaveBeenCalledTimes(3);
    expect(fake.upload).toHaveBeenCalledTimes(1);
  });

  it("requests xAI normalization and keeps the configured read-aloud order", async () => {
    fake.provider = "xai";
    fake.send.mockResolvedValueOnce(new Response("audio"));
    await generateEpisode({
      ...request, format: { ...reader, section_order: ["Rates"] },
      markdown: "## Markets\n- MIT / DACH.\n## Rates\n- **€44.75/share**.",
    });
    expect(fake.upload).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      destination: expect.stringMatching(/\.mp3$/), contentType: "audio/mpeg",
    }));
    expect(fake.send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fake.send.mock.calls[0][1].body)).toMatchObject({
      text: expect.stringMatching(/Rates.*€44.75\/share.*Markets.*MIT \/ DACH/),
      voice_id: "Saved", text_normalization: true, language: "en",
    });
  });

  it.each([reader, panel])("rejects empty recap text without paid calls", async format => {
    await expect(generateEpisode({ ...request, format, markdown: " ![image](https://example.com) " }))
      .rejects.toThrow(TtsInputBudgetError);
    expect(fake.script).not.toHaveBeenCalled();
    expect(fake.tts).not.toHaveBeenCalled();
  });

  it("stops on empty audio without saving earlier turns", async () => {
    fake.tts.mockResolvedValueOnce(Buffer.from([1, 0])).mockResolvedValueOnce(Buffer.alloc(0));
    await expect(generateEpisode(request)).rejects.toThrow("no audio");
    expect(fake.tts).toHaveBeenCalledTimes(2);
    expect(fake.upload).not.toHaveBeenCalled();
  });

  it("never synthesizes a script that fails grounding review", async () => {
    fake.script
      .mockReset()
      .mockResolvedValueOnce({ text: JSON.stringify({ turns }) })
      .mockResolvedValueOnce({ text: '{"grounded":false}' });
    await expect(generateEpisode(request)).rejects.toThrow("factual review");
    expect(fake.tts).not.toHaveBeenCalled();
    expect(fake.upload).not.toHaveBeenCalled();
  });

  it("rejects stale leases before synthesis", async () => {
    fake.check.mockRejectedValue(new Error("Lost lease"));
    await expect(generateEpisode(request)).rejects.toThrow("Lost lease");
    expect(fake.script).not.toHaveBeenCalled();
    expect(fake.tts).not.toHaveBeenCalled();
    expect(fake.upload).not.toHaveBeenCalled();
  });
});
