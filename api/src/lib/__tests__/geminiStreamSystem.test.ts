import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  callLLMWithRetry: vi.fn(),
  getUserAIPreferences: vi.fn(),
  resolveLLMCredential: vi.fn(),
  resolveGeminiQuotaFallbacks: vi.fn(),
  reserveLLMBudget: vi.fn(),
  releaseLLMBudget: vi.fn(),
  recordLLMUsage: vi.fn(),
}));

vi.mock("../llm.js", () => ({
  callLLM: vi.fn(),
  callLLMWithRetry: mocks.callLLMWithRetry,
  isRetryableLLMError: () => false,
  LLMProviderError: class LLMProviderError extends Error {},
  LLMRateLimitError: class LLMRateLimitError extends Error {},
  LLMTransientError: class LLMTransientError extends Error {},
}));
vi.mock("../llmCredentials.js", () => ({
  getUserAIPreferences: mocks.getUserAIPreferences,
  resolveLLMCredential: mocks.resolveLLMCredential,
  resolveGeminiQuotaFallbacks: mocks.resolveGeminiQuotaFallbacks,
}));
vi.mock("../llmUsage.js", () => ({
  LLMBudgetError: class LLMBudgetError extends Error {},
  reserveLLMBudget: mocks.reserveLLMBudget,
  releaseLLMBudget: mocks.releaseLLMBudget,
  recordLLMUsage: mocks.recordLLMUsage,
  normalizeUsage: () => ({ inputTokens: 1, outputTokens: 1, totalTokens: 2 }),
}));

import { callGeminiStream } from "../gemini.js";
import { UNTRUSTED_DATA_RULE } from "../promptFence.js";

describe("callGeminiStream system_instruction support", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getUserAIPreferences.mockResolvedValue({});
    mocks.resolveLLMCredential.mockResolvedValue({ key: "test-key", keySource: "paid", keyId: "own-gemini" });
    mocks.resolveGeminiQuotaFallbacks.mockReturnValue([]);
    mocks.reserveLLMBudget.mockResolvedValue({ id: "res-1" });
    mocks.recordLLMUsage.mockResolvedValue(undefined);
    mocks.callLLMWithRetry.mockResolvedValue(
      new Response('data: {"candidates":[{"content":{"parts":[{"text":"Episode summary"}]}}]}\n\n', { status: 200 }),
    );
  });

  it("serializes system into body.system_instruction separately from contents", async () => {
    const out = await callGeminiStream({
      userId: "alice",
      model: "gemini-2.5-flash",
      feature: "youtube-summary",
      system: UNTRUSTED_DATA_RULE,
      contents: [{ role: "user", parts: [{ text: "Summarize video" }] }],
    });
    expect(out).toBe("Episode summary");
    const init = mocks.callLLMWithRetry.mock.calls[0][1] as { body: string };
    const payload = JSON.parse(init.body);
    expect(payload.system_instruction).toEqual({ parts: [{ text: UNTRUSTED_DATA_RULE }] });
    expect(payload.contents).toEqual([{ role: "user", parts: [{ text: "Summarize video" }] }]);
  });
});
