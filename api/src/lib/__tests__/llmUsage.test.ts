import { describe, it, expect, vi } from "vitest";
import { assertLLMBudget, LLMBudgetError, normalizeUsage } from "../llmUsage.js";

// normalizeUsage — extract token counts from either provider's response shape.
describe("normalizeUsage", () => {
  it("counts Interactions nested output once when the top-level total omits it", () => {
    const calls = [{ candidates_tokens_details: [{ modality: "text", tokens: 2052 }] }];
    expect(normalizeUsage({ usage: { total_input_tokens: 16724, total_output_tokens: 0, total_tokens: 16724,
      model_invocation_token_counts: calls, non_grounding_model_invocation_token_counts: calls } }))
      .toEqual({ promptTokens: 16724, completionTokens: 2052, totalTokens: 18776 });
  });
  it("reads the OpenRouter speech input_tokens/output_tokens fields", () => {
    expect(normalizeUsage({ usage: { input_tokens: 83, output_tokens: 30, total_tokens: 113 } }))
      .toEqual({ promptTokens: 83, completionTokens: 30, totalTokens: 113 });
  });
  it("reads Gemini usageMetadata (promptTokenCount/candidatesTokenCount/totalTokenCount)", () => {
    expect(
      normalizeUsage({ usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 340, totalTokenCount: 1540 } }),
    ).toEqual({ promptTokens: 1200, completionTokens: 340, totalTokens: 1540 });
  });

  it("reads OpenRouter usage (prompt_tokens/completion_tokens/total_tokens)", () => {
    expect(
      normalizeUsage({ usage: { prompt_tokens: 90, completion_tokens: 10, total_tokens: 100 } }),
    ).toEqual({ promptTokens: 90, completionTokens: 10, totalTokens: 100 });
  });

  it("falls back to prompt+completion when total is missing", () => {
    expect(normalizeUsage({ usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 7 } }).totalTokens).toBe(12);
    expect(normalizeUsage({ usage: { prompt_tokens: 5, completion_tokens: 7 } }).totalTokens).toBe(12);
  });

  it("returns zeros when usage is absent", () => {
    expect(normalizeUsage({})).toEqual({ promptTokens: 0, completionTokens: 0, totalTokens: 0 });
    expect(normalizeUsage(null)).toEqual({ promptTokens: 0, completionTokens: 0, totalTokens: 0 });
  });

  it("prefers Gemini usageMetadata when both are present", () => {
    expect(
      normalizeUsage({ usageMetadata: { totalTokenCount: 1 }, usage: { total_tokens: 999 } }).totalTokens,
    ).toBe(1);
  });
});

describe("budget preflight estimates", () => {
  it("blocks a call whose reservation would overshoot a personal token cap", async () => {
    const executor = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes("preferences->'llm_caps'")) {
          return { rows: [{ caps: { own_gemini_daily_tokens: 100 } }] };
        }
        return { rows: [{ t: 80, c: 1 }] };
      }),
    };
    await expect(assertLLMBudget({
      userId: "estimate-user",
      keySource: "custom",
      provider: "gemini",
      estimatedTokens: 25,
    }, executor)).rejects.toBeInstanceOf(LLMBudgetError);
  });

  it("counts zero-token xAI calls against a personal request cap", async () => {
    const executor = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes("preferences->'llm_caps'")) {
          return { rows: [{ caps: { own_xai_daily_calls: 1 } }] };
        }
        return { rows: [{ t: 0, c: 1 }] };
      }),
    };
    await expect(assertLLMBudget({
      userId: "xai-cap-user",
      keySource: "custom",
      provider: "xai",
    }, executor)).rejects.toBeInstanceOf(LLMBudgetError);
  });
});
