import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../llmInput.js", () => ({ textInputTools: vi.fn(async (options: Parameters<typeof import("../llmInput.js").textInputTools>[0]) => ({
  model: options.model, keyId: options.keyId, inputLimit: options.provider === "gemini" ? 1000000 : 32000,
  outputLimit: 8192, measure: async () => ({ tokens: 10, method: "provider" }),
})) }));

vi.mock("../llmCredentials.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../llmCredentials.js")>();
  return {
    ...actual,
    getUserAIPreferences: vi.fn().mockResolvedValue({}),
    resolveLLMCredential: vi.fn().mockResolvedValue({
      provider: "gemini", key: "free-key", keySource: "custom", keyId: "own-gemini",
    }),
    resolveGeminiQuotaFallbacks: vi.fn().mockReturnValue([{
      kind: "openrouter",
      model: "deepseek/backup",
      credential: { provider: "openrouter", key: "or-key", keySource: "custom", keyId: "own-openrouter" },
    }]),
  };
});

vi.mock("../llmUsage.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../llmUsage.js")>();
  return {
    ...actual,
    reserveLLMBudget: vi.fn().mockResolvedValue({ id: 1 }),
    releaseLLMBudget: vi.fn().mockResolvedValue(undefined),
    recordLLMUsage: vi.fn().mockResolvedValue(undefined),
  };
});

import { callLLM } from "../llm.js";
import { textInputTools } from '../llmInput.js';
import { callGeminiStream } from "../gemini.js";
import { resolveGeminiQuotaFallbacks } from "../llmCredentials.js";
import { recordLLMUsage, releaseLLMBudget, reserveLLMBudget } from "../llmUsage.js";

describe("Gemini failure fallback transport", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllGlobals());
  it('reserves each actual fallback model ceiling without capping either provider request',async()=>{
    vi.mocked(textInputTools)
      .mockResolvedValueOnce({model:'gemini-3.8-flash',keyId:'own-gemini',inputLimit:1000000,outputLimit:65536,providerOutputLimit:65536,measure:async()=>({tokens:10,method:'provider'})})
      .mockResolvedValueOnce({model:'deepseek/backup',keyId:'own-openrouter',inputLimit:32000,outputLimit:8192,providerOutputLimit:16384,measure:async()=>({tokens:10,method:'provider'})});
    const fetchMock=vi.fn().mockResolvedValueOnce(new Response('{}',{status:429}))
      .mockResolvedValueOnce(new Response('{"choices":[{"message":{"content":"Backup report"}}]}'));
    vi.stubGlobal('fetch',fetchMock);
    expect((await callLLM({model:'gemini-3.8-flash',userId:'user-1',messages:[],useProviderOutputLimit:true})).text).toBe('Backup report');
    const reservations=vi.mocked(reserveLLMBudget).mock.calls.map(([r])=>r);
    expect(reservations[0].estimatedTokens).toBeGreaterThanOrEqual(65536);
    expect(reservations[1]).toMatchObject({model:'deepseek/backup',keyId:'own-openrouter'});
    expect(reservations[1].estimatedTokens).toBeGreaterThanOrEqual(16384);
    expect(reservations[1].estimatedTokens).toBeLessThan(65536);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).generationConfig?.maxOutputTokens).toBeUndefined();
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body)).max_tokens).toBeUndefined();
  });
  it("prepares each actual model before reservation and sends the smaller fallback's own fitted input", async () => {
    const prepareTextInput = vi.fn(async (tools: import("../llmInput.js").TextInputTools) => ({ system: "Policies preserved", messages: [{ role: "user" as const,
      content: `${tools.model}:${tools.inputLimit}:prepared sources` }], inputTokens: 321,
      metadata: { model: tools.model, condensed_count: tools.model.includes("/") ? 1 : 0 } }));
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response('{"error":{"message":"quota"}}', { status: 429 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: "backup recap" }, finish_reason: "stop" }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await callLLM({ model: "gemini-3.8-flash", userId: "user-1", feature: "recap", messages: [], prepareTextInput });
    expect(prepareTextInput).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toMatchObject({ model: "deepseek/backup",
      messages: [{ role: "system", content: "Policies preserved" }, { role: "user", content: "deepseek/backup:32000:prepared sources" }] });
    expect(result).toMatchObject({ inputBudget: { model: "deepseek/backup", condensed_count: 1 }, finishReason: "stop" });
    expect(reserveLLMBudget).toHaveBeenCalledWith(expect.objectContaining({ estimatedTokens: 321 + 8192 }));
  });
  it("does not reserve or generate when input cannot be safely prepared", async () => {
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
    await expect(callLLM({ model: "gemini-3.8-flash", userId: "user-1", messages: [],
      prepareTextInput: async () => { throw new Error("input exceeds model budget"); },
    })).rejects.toThrow("input exceeds model budget");
    expect(fetch).not.toHaveBeenCalled();
    expect(reserveLLMBudget).not.toHaveBeenCalled();
  });
  it("lets OCR retain paid-Gemini fallback without selecting a text-only OR backup",async()=>{
    vi.mocked(resolveGeminiQuotaFallbacks).mockReturnValueOnce([]);
    vi.stubGlobal("fetch",vi.fn().mockResolvedValue(new Response(JSON.stringify({candidates:[{content:{parts:[{text:"ok"}]}}]}),{status:200})));
    await callLLM({model:"gemini-3.8-flash",userId:"user-1",allowOpenRouterFallback:false,messages:[{role:"user",content:"OCR"}]});
    expect(resolveGeminiQuotaFallbacks).toHaveBeenCalledWith(expect.objectContaining({allowOpenRouter:false}));
  });

  it("uses the OR backup only after the selected native Gemini model returns 429", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('{"error":{"message":"quota"}}', { status: 429 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ message: { content: "backup answer" } }],
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
      }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await callLLM({
      model: "gemini-3.6-flash",
      userId: "user-1",
      feature: "test-fallback",
      messages: [{ role: "user", content: "hello" }],
    });

    expect(result.text).toBe("backup answer");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0][0])).toContain("generativelanguage.googleapis.com");
    expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({ "x-goog-api-key": "free-key" });
    expect(fetchMock.mock.calls[1][0]).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(fetchMock.mock.calls[1][1]?.headers).toMatchObject({ Authorization: "Bearer or-key" });
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body)).model).toBe("deepseek/backup");
    expect(releaseLLMBudget).toHaveBeenCalledTimes(1);
    expect(recordLLMUsage).toHaveBeenCalledWith(expect.objectContaining({
      model: "deepseek/backup", provider: "openrouter", keyId: "own-openrouter",
    }));
  });

  it("advances immediately to the configured backup after Gemini returns 503", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('{"error":{"message":"high demand"}}', { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ message: { content: "backup answer" } }],
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
      }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await callLLM({
      model: "gemini-3.8-flash",
      userId: "user-1",
      feature: "test-high-demand-fallback",
      messages: [{ role: "user", content: "hello" }],
      executionMode: "automatic",
    });

    expect(result.text).toBe("backup answer");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({ "x-goog-api-key": "free-key" });
    expect(fetchMock.mock.calls[1][1]?.headers).toMatchObject({ Authorization: "Bearer or-key" });
  });

  it("can probe an OpenRouter backup directly without calling the primary key", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ message: { content: "backup probe" } }],
      usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
    }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await callLLM({
      model: "gemini-3.8-flash",
      userId: "user-1",
      feature: "coverage-test",
      messages: [{ role: "user", content: "hello" }],
      maxRetries: 0,
      diagnosticKeyId: "own-openrouter",
    });

    expect(result.text).toBe("backup probe");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({ Authorization: "Bearer or-key" });
  });

  it("retries native YouTube immediately with paid Gemini after a primary 503", async () => {
    vi.mocked(resolveGeminiQuotaFallbacks).mockReturnValueOnce([{
      kind: "gemini-paid",
      model: "gemini-3.8-flash",
      credential: { provider: "gemini", key: "paid-key", keySource: "custom", keyId: "own-gemini-grounding" },
    }]);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('{"error":{"message":"high demand"}}', { status: 503 }))
      .mockResolvedValueOnce(new Response(
        'data: {"candidates":[{"content":{"parts":[{"text":"paid answer"}]}}],"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":2,"totalTokenCount":12}}\n\n',
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ));
    vi.stubGlobal("fetch", fetchMock);

    const result = await callGeminiStream({
      model: "gemini-3.8-flash",
      userId: "user-1",
      feature: "youtube-summary",
      executionMode: "automatic",
      contents: [{ role: "user", parts: [{ fileData: { mimeType: "video/mp4", fileUri: "https://youtube.com/watch?v=test" } }] }],
    });

    expect(result).toBe("paid answer");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({ "x-goog-api-key": "free-key" });
    expect(fetchMock.mock.calls[1][1]?.headers).toMatchObject({ "x-goog-api-key": "paid-key" });
  });

  it("can probe the paid native-YouTube backup without calling the free key", async () => {
    vi.mocked(resolveGeminiQuotaFallbacks).mockReturnValueOnce([{
      kind: "gemini-paid",
      model: "gemini-3.8-flash",
      credential: { provider: "gemini", key: "paid-key", keySource: "custom", keyId: "own-gemini-grounding" },
    }]);
    const fetchMock = vi.fn().mockResolvedValue(new Response(
      'data: {"candidates":[{"content":{"parts":[{"text":"paid probe"}]}}],"usageMetadata":{"promptTokenCount":4,"candidatesTokenCount":2,"totalTokenCount":6}}\n\n',
      { status: 200, headers: { "content-type": "text/event-stream" } },
    ));
    vi.stubGlobal("fetch", fetchMock);

    const result = await callGeminiStream({
      model: "gemini-3.8-flash",
      userId: "user-1",
      feature: "coverage-test",
      contents: [{ role: "user", parts: [{ text: "hello" }] }],
      diagnosticKeyId: "own-gemini-grounding",
    });

    expect(result).toBe("paid probe");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({ "x-goog-api-key": "paid-key" });
  });

  it("carries non-secret user and key ownership metadata on a terminal 429", async () => {
    vi.mocked(resolveGeminiQuotaFallbacks).mockReturnValueOnce([]);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response('{"error":{"message":"quota exceeded"}}', { status: 429 }),
    ));

    await expect(callLLM({
      model: "gemini-3.6-flash",
      userId: "user-1",
      feature: "youtube-summary",
      messages: [{ role: "user", content: "hello" }],
      maxRetries: 0,
    })).rejects.toMatchObject({
      status: 429,
      provider: "gemini",
      credentialContext: {
        userId: "user-1",
        keySource: "custom",
        keyId: "own-gemini",
        model: "gemini-3.6-flash",
        feature: "youtube-summary",
      },
    });
  });

  it("carries non-secret user and key ownership metadata on a terminal 503", async () => {
    vi.mocked(resolveGeminiQuotaFallbacks).mockReturnValueOnce([]);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response('{"error":{"message":"high demand"}}', { status: 503 }),
    ));

    await expect(callLLM({
      model: "gemini-3.8-flash",
      userId: "user-1",
      feature: "youtube-summary",
      messages: [{ role: "user", content: "hello" }],
      maxRetries: 0,
    })).rejects.toMatchObject({
      status: 503,
      provider: "gemini",
      credentialContext: {
        userId: "user-1",
        keySource: "custom",
        keyId: "own-gemini",
        model: "gemini-3.8-flash",
        feature: "youtube-summary",
      },
    });
  });
});
