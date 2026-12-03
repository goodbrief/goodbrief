import { describe, expect, it } from "vitest";
import { LLMRateLimitError, LLMTransientError } from "../llm.js";
import { asLLMErrorResponse } from "../llmErrors.js";

describe("asLLMErrorResponse", () => {
  it("maps a terminal provider quota error to an actionable HTTP 429", () => {
    expect(asLLMErrorResponse(new LLMRateLimitError("gemini", "quota exhausted"))).toEqual({
      status: 429,
      error: "AI provider quota exhausted. Automatic work will retry; manual actions can be tried again.",
    });
  });

  it("maps a terminal provider overload to an actionable HTTP 503", () => {
    expect(asLLMErrorResponse(new LLMTransientError("gemini", "high demand"))).toEqual({
      status: 503,
      error: "AI provider is temporarily unavailable. Automatic work will retry; manual actions can be tried again shortly.",
    });
  });
});
