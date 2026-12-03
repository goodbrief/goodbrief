import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../db.js", () => ({ queryOne: vi.fn() }));

import {
  LLMKeyRequiredError,
  OWNER_USER_ID,
  resolveGeminiQuotaFallbacks,
  resolveLLMCredential,
} from "../llmCredentials.js";

describe("resolveLLMCredential", () => {
  it('requires paid-capable Gemini for every research stage without changing ordinary work',async()=>{
    const opts={provider:'gemini' as const,userId:OWNER_USER_ID,capability:'paid-research' as const};
    await expect(resolveLLMCredential(opts,{api_keys:{gemini:'free',gemini_free_tier:true,gemini_grounding:'paid'}}))
      .resolves.toMatchObject({key:'paid',keyId:'own-gemini-grounding'});
    for(const flags of [{gemini_free_tier:false},{gemini_grounding_capable:true}]) {
      await expect(resolveLLMCredential(opts,{api_keys:{gemini:'paid-main',...flags}}))
        .resolves.toMatchObject({key:'paid-main',keyId:'own-gemini'});
    }
    for(const flags of [{},{gemini_free_tier:true},{gemini_free_tier:true,gemini_grounding_capable:true}]) {
      await expect(resolveLLMCredential(opts,{api_keys:{gemini:'free-or-unknown',...flags}}))
        .rejects.toThrow('Free-tier keys are never used for story research');
    }
    await expect(resolveLLMCredential({...opts,capability:'standard'},{api_keys:{gemini:'free',gemini_free_tier:true}}))
      .resolves.toMatchObject({key:'free',keyId:'own-gemini'});
    await expect(resolveLLMCredential({...opts,provider:'openrouter'},{api_keys:{openrouter:'own-or'}}))
      .resolves.toMatchObject({key:'own-or',keyId:'own-openrouter'});
  });
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns a user's Gemini key and its source together", async () => {
    await expect(resolveLLMCredential(
      { provider: "gemini", userId: "custom-gemini" },
      { api_keys: { gemini: "user-gemini" } },
    )).resolves.toEqual({ provider: "gemini", key: "user-gemini", keySource: "custom", keyId: "own-gemini" });
  });

  it("requires the owner's own saved Gemini key", async () => {
    await expect(resolveLLMCredential(
      { provider: "gemini", userId: OWNER_USER_ID },
      {},
    )).rejects.toBeInstanceOf(LLMKeyRequiredError);
  });

  it("requires a legacy account's own saved Gemini key", async () => {
    await expect(resolveLLMCredential(
      { provider: "gemini", userId: "grandfathered-user" },
      {},
    )).rejects.toBeInstanceOf(LLMKeyRequiredError);
  });

  it("uses only a user's dedicated or explicitly capable key for Gemini web search", async () => {
    await expect(resolveLLMCredential(
      { provider: "gemini", userId: "grounding-user", capability: "web-search" },
      { api_keys: { gemini: "free-main", gemini_grounding: "paid-grounding" } },
    )).resolves.toEqual({ provider: "gemini", key: "paid-grounding", keySource: "custom", keyId: "own-gemini-grounding" });

    await expect(resolveLLMCredential(
      { provider: "gemini", userId: "capable-user", capability: "web-search" },
      { api_keys: { gemini: "paid-main", gemini_grounding_capable: true } },
    )).resolves.toEqual({ provider: "gemini", key: "paid-main", keySource: "custom", keyId: "own-gemini" });

    await expect(resolveLLMCredential(
      { provider: "gemini", userId: "new-paid-main", capability: "web-search" },
      { api_keys: { gemini: "paid-main", gemini_free_tier: false } },
    )).resolves.toEqual({ provider: "gemini", key: "paid-main", keySource: "custom", keyId: "own-gemini" });

    await expect(resolveLLMCredential(
      { provider: "gemini", userId: "declared-free", capability: "web-search" },
      { api_keys: { gemini: "free-main", gemini_free_tier: true } },
    )).rejects.toBeInstanceOf(LLMKeyRequiredError);

    await expect(resolveLLMCredential(
      { provider: "gemini", userId: "ungrounded-user", capability: "web-search" },
      { api_keys: { gemini: "free-main" } },
    )).rejects.toBeInstanceOf(LLMKeyRequiredError);
  });

  it("never falls back from OpenRouter or TTS to a shared key", async () => {
    await expect(resolveLLMCredential(
      { provider: "openrouter", userId: "or-user" },
      { api_keys: { openrouter: "user-or" } },
    )).resolves.toEqual({ provider: "openrouter", key: "user-or", keySource: "custom", keyId: "own-openrouter" });

    await expect(resolveLLMCredential(
      { provider: "openrouter", userId: "missing-or" },
      {},
    )).rejects.toBeInstanceOf(LLMKeyRequiredError);

    await expect(resolveLLMCredential(
      { provider: "xai", userId: "missing-tts", capability: "tts" },
      {},
    )).rejects.toBeInstanceOf(LLMKeyRequiredError);
  });

  it("keeps podcast STT and recap processing strictly BYOK", async () => {
    await expect(resolveLLMCredential(
      { provider: "xai", userId: "podcaster", capability: "stt" },
      { api_keys: { xai: "user-xai" } },
    )).resolves.toEqual({ provider: "xai", key: "user-xai", keySource: "custom", keyId: "own-xai" });
    await expect(resolveLLMCredential(
      { provider: "openrouter", userId: "podcaster", capability: "stt" },
      { api_keys: { openrouter: "user-or" } },
    )).resolves.toEqual({ provider: "openrouter", key: "user-or", keySource: "custom", keyId: "own-openrouter" });
    await expect(resolveLLMCredential(
      { provider: "gemini", userId: "podcaster", capability: "stt" },
      { api_keys: { gemini: "user-gemini" } },
    )).resolves.toEqual({ provider: "gemini", key: "user-gemini", keySource: "custom", keyId: "own-gemini" });
    await expect(resolveLLMCredential(
      { provider: "gemini", userId: OWNER_USER_ID, capability: "user-standard" },
      {},
    )).rejects.toBeInstanceOf(LLMKeyRequiredError);
    await expect(resolveLLMCredential(
      { provider: "xai", userId: "podcaster", capability: "stt" },
      {},
    )).rejects.toBeInstanceOf(LLMKeyRequiredError);
  });

  it("rejects anonymous credential resolution", async () => {
    await expect(resolveLLMCredential({ provider: "gemini" })).rejects.toThrow(
      "Authenticated AI credential resolution requires a userId",
    );
  });
});

describe("resolveGeminiQuotaFallbacks", () => {
  it("supports a paid Gemini backup without OpenRouter", () => {
    expect(resolveGeminiQuotaFallbacks({
      preferences: {
        api_keys: { gemini_grounding: "paid" },
        ai_fallback: { gemini_paid_on_429: true },
      },
      currentKey: "free",
      currentModel: "gemini-3.8-flash",
      allowOpenRouter: true,
    })).toEqual([{
      kind: "gemini-paid",
      model: "gemini-3.8-flash",
      credential: { provider: "gemini", key: "paid", keySource: "custom", keyId: "own-gemini-grounding" },
    }]);
  });

  it("supports an OpenRouter backup without a paid Gemini backup", () => {
    expect(resolveGeminiQuotaFallbacks({
      preferences: {
        api_keys: { openrouter: "or-key" },
        ai_fallback: { openrouter_on_429: true, openrouter_model: "deepseek/deepseek-v4-flash-latest" },
      },
      currentKey: "free",
      currentModel: "gemini-3.8-flash",
      allowOpenRouter: true,
    })).toEqual([{
      kind: "openrouter",
      model: "deepseek/deepseek-v4-flash-latest",
      credential: { provider: "openrouter", key: "or-key", keySource: "custom", keyId: "own-openrouter" },
    }]);
  });

  it("builds the explicit paid-Gemini then OpenRouter chain", () => {
    expect(resolveGeminiQuotaFallbacks({
      preferences: {
        api_keys: { gemini_grounding: "paid", openrouter: "or-key" },
        ai_fallback: { gemini_paid_on_429: true, openrouter_on_429: true, openrouter_model: "~deepseek/deepseek-v4-flash-latest" },
      },
      currentKey: "free",
      currentModel: "gemini-3.6-flash",
      allowOpenRouter: true,
    })).toEqual([
      {
        kind: "gemini-paid",
        model: "gemini-3.6-flash",
        credential: { provider: "gemini", key: "paid", keySource: "custom", keyId: "own-gemini-grounding" },
      },
      {
        kind: "openrouter",
        model: "~deepseek/deepseek-v4-flash-latest",
        credential: { provider: "openrouter", key: "or-key", keySource: "custom", keyId: "own-openrouter" },
      },
    ]);
  });

  it("never applies the OpenRouter fallback to native media", () => {
    expect(resolveGeminiQuotaFallbacks({
      preferences: { api_keys: { openrouter: "or-key" }, ai_fallback: { openrouter_on_429: true, openrouter_model: "deepseek/model" } },
      currentKey: "free",
      currentModel: "gemini-3.6-flash",
      allowOpenRouter: false,
    })).toEqual([]);
  });

  it("keeps a remembered OpenRouter model inactive when the switch is off", () => {
    expect(resolveGeminiQuotaFallbacks({
      preferences: {
        api_keys: { openrouter: "or-key" },
        ai_fallback: { openrouter_on_429: false, openrouter_model: "deepseek/model" },
      },
      currentKey: "free",
      currentModel: "gemini-3.8-flash",
      allowOpenRouter: true,
    })).toEqual([]);
  });

  it("keeps model-only legacy OpenRouter fallbacks enabled", () => {
    expect(resolveGeminiQuotaFallbacks({
      preferences: { api_keys: { openrouter: "or-key" }, ai_fallback: { openrouter_model: "deepseek/model" } },
      currentKey: "free",
      currentModel: "gemini-3.8-flash",
      allowOpenRouter: true,
    })).toHaveLength(1);
  });

  it("requires explicit paid failover and never retries the same key", () => {
    expect(resolveGeminiQuotaFallbacks({
      preferences: { api_keys: { gemini_grounding: "same" }, ai_fallback: { gemini_paid_on_429: true } },
      currentKey: "same",
      currentModel: "gemini-3.6-flash",
      allowOpenRouter: true,
    })).toEqual([]);
  });
});
