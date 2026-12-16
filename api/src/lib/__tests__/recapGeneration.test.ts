import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../db.js", () => ({ query: vi.fn(), queryOne: vi.fn() }));
vi.mock("../llm.js", () => ({ callLLM: vi.fn(async () => ({ text: "Recap" })) }));
import { callLLM } from "../llm.js";
import { queryOne } from "../db.js";
import { callRecapModel, publishRecap, RECAP_MODEL_MS, RECAP_WORK_MS, RECAP_LEASE_MS } from "../recapGeneration.js";
import { discussionCallTimeoutMs } from "../../recapAudio/script.js";
import { STORY_HTTP_TIMEOUT_MS } from "../storyLLMTransport.js";
import {
  recapAudioLeaseMs,
  recapModelBudget,
  RECAP_AUDIO_LEASE_MS,
  RECAP_AUDIO_REVIEW_RESERVE_MS,
  RECAP_AUDIO_SPEECH_RESERVE_MS,
  RECAP_REASONING_MODEL_MS,
  RECAP_BACKGROUND_WORK_MS,
  RECAP_BACKGROUND_LEASE_MS,
  RECAP_JOB_MS,
} from "../recapExecution.js";
beforeEach(() => vi.clearAllMocks());
describe("bounded recap execution", () => {
  it("gives Neon final synthesis sixty minutes without changing output or reasoning settings",async()=>{
    expect(recapModelBudget('gemini-4-neon','recap')).toBe(60*60_000);
    expect(recapModelBudget('gemini-4-neon','recap-audio-script')).toBe(RECAP_REASONING_MODEL_MS);
    expect(recapModelBudget('google/gemini-4-carbon','recap-audio-script')).toBe(RECAP_REASONING_MODEL_MS);
    expect(recapModelBudget('gemini-4-argon','recap-audio-grounding')).toBe(RECAP_REASONING_MODEL_MS);
    expect(recapModelBudget('gemini-3.8-flash','recap-audio-script')).toBe(RECAP_MODEL_MS);
    expect(recapModelBudget('gemini-4-neon','recap-prefilter')).toBe(RECAP_MODEL_MS);
    const reservesMs = RECAP_AUDIO_SPEECH_RESERVE_MS + RECAP_AUDIO_REVIEW_RESERVE_MS;
    const firstScriptMs = discussionCallTimeoutMs("gemini-4-neon", "recap-audio-script", RECAP_BACKGROUND_WORK_MS, true, 0);
    expect(firstScriptMs).toBeGreaterThanOrEqual(30 * 60_000);
    expect(firstScriptMs + reservesMs).toBeLessThanOrEqual(RECAP_BACKGROUND_WORK_MS);
    expect(RECAP_REASONING_MODEL_MS).toBeLessThan(RECAP_BACKGROUND_WORK_MS);
    expect(RECAP_BACKGROUND_WORK_MS).toBeLessThan(RECAP_BACKGROUND_LEASE_MS);
    expect(RECAP_BACKGROUND_LEASE_MS).toBeLessThan(RECAP_JOB_MS);
    expect(recapAudioLeaseMs('read_aloud')).toBe(RECAP_AUDIO_LEASE_MS);
    expect(recapAudioLeaseMs('discussion')).toBe(RECAP_BACKGROUND_LEASE_MS);
    const prepareTextInput=vi.fn();
    await callRecapModel({userId:'alice',model:'gemini-4-neon',feature:'recap',messages:[],prepareTextInput});
    expect(callLLM).toHaveBeenCalledWith(expect.objectContaining({generationTimeoutMs:RECAP_REASONING_MODEL_MS,maxRetries:0,longRunning:true}));
    expect(vi.mocked(callLLM).mock.calls[0][0].maxTokens).toBeUndefined();
  });
  it("orders model, total work, lease, and Cloud Run deadlines without a hidden shorter socket limit", () => {
    expect(RECAP_MODEL_MS).toBe(480_000);
    expect(STORY_HTTP_TIMEOUT_MS).toBeGreaterThan(RECAP_MODEL_MS);
    expect(RECAP_MODEL_MS).toBeLessThan(RECAP_WORK_MS);
    expect(RECAP_WORK_MS).toBeLessThan(RECAP_LEASE_MS);
    expect(RECAP_LEASE_MS).toBeLessThan(30 * 60_000);
  });
  it("uses the selected user model/key policy and same shared call, not paid-research or a second pass", async () => {
    expect(await callRecapModel({ userId: "alice", model: "gemini-3.8-flash", messages: [{ role: "user", content: "News" }], feature: "recap" })).toEqual({ text: "Recap" });
    expect(callLLM).toHaveBeenCalledTimes(1);
    expect(callLLM).toHaveBeenCalledWith(expect.objectContaining({ userId: "alice", model: "gemini-3.8-flash", longRunning: true, signal: expect.any(AbortSignal) }));
    expect(vi.mocked(callLLM).mock.calls[0][0].credentialPolicy).toBeUndefined();
  });
  it("retains the total-work cancellation signal on each model call", async () => {
    const controller = new AbortController();
    await callRecapModel({ userId: "alice", model: "gemini-3.8-flash", messages: [], signal: controller.signal });
    controller.abort(new Error("work deadline"));
    expect(vi.mocked(callLLM).mock.calls[0][0].signal?.aborted).toBe(true);
    expect(vi.mocked(callLLM).mock.calls[0][0].signal?.reason.message).toBe("work deadline");
  });
  it("fails a spent work budget before requesting another paid call", async () => {
    const controller = new AbortController(); controller.abort();
    await expect(callRecapModel({ userId: "alice", model: "gemini-3.8-flash", messages: [], signal: controller.signal })).rejects.toThrow("25-minute work budget");
    expect(callLLM).not.toHaveBeenCalled();
  });
  it("keeps input preparation under the work deadline, with a fresh eight minutes for final generation", async () => {
    const controller = new AbortController();
    const prepareTextInput = vi.fn();
    await callRecapModel({ userId: "alice", model: "gemini-3.8-flash", messages: [], prepareTextInput, signal: controller.signal });
    expect(callLLM).toHaveBeenCalledWith(expect.objectContaining({ prepareTextInput, generationTimeoutMs: RECAP_MODEL_MS, signal: controller.signal, longRunning: true }));
  });
  it("never allows daily publication without a valid lease or under another owner", async () => {
    const input = { userId: "alice", type: "morning", content: "{}", periodStart: "2026-10-28", periodEnd: "2026-10-29", articleCount: 1, customPrompt: null };
    await expect(publishRecap(input, null)).rejects.toThrow("requires a generation lease");
    await expect(publishRecap(input, { userId: "bob", type: "morning", token: "test", signal: new AbortController().signal })).rejects.toThrow("ownership mismatch");
    expect(queryOne).not.toHaveBeenCalled();
  });
});
