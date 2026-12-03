import { afterEach, describe, expect, it, vi } from "vitest";
import { conservativeTextTokens, textInputTools } from "../llmInput.js";
const nativeBody = (input: import("../llmInput.js").TextInput) => ({ contents: input.messages.map((m) => ({ role: m.role, parts: [{ text: m.content }] })), system_instruction: { parts: [{ text: input.system }] } });
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
afterEach(() => vi.unstubAllGlobals());
describe("provider-specific text sizing", () => {
  it("uses Gemini model metadata and counts the complete request including system/history with the user's header key", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json({ inputTokenLimit: 1048576, outputTokenLimit: 65536 }))
      .mockResolvedValueOnce(json({ totalTokens: 200 }));
    vi.stubGlobal("fetch", fetch);
    const tools = await textInputTools({ provider: "gemini", model: "gemini-input-test", key: "fixture-key", keyId: "own-gemini", nativeBody });
    expect(tools.inputLimit).toBe(1048576);
    expect(tools.providerOutputLimit).toBe(65536);
    expect(await tools.measure({ system: "Complete instructions", messages: [{ role: "user", content: "Sources and history" }] })).toEqual({ tokens: 200, method: "provider" });
    const [url, request] = fetch.mock.calls[1];
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-input-test:countTokens");
    expect(url).not.toContain("fixture-key");
    expect(request.headers).toMatchObject({ "x-goog-api-key": "fixture-key" });
    expect(JSON.parse(request.body).generateContentRequest).toEqual({ model: "models/gemini-input-test", ...nativeBody({ system: "Complete instructions", messages: [{ role: "user", content: "Sources and history" }] }) });
    expect(request.redirect).toBe("error");
  });
  it("uses the exact OR model context, reserves output space and labels its conservative Unicode-safe estimate", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ data: [{ id: "vendor/small-test", context_length: 32768,
      top_provider: { context_length: 16384, max_completion_tokens: 4096 } }] })));
    const tools = await textInputTools({ provider: "openrouter", model: "vendor/small-test", key: "fixture-or-key", keyId: "own-openrouter", nativeBody });
    expect(tools.inputLimit).toBe(12288);
    expect(tools.outputLimit).toBe(4096);
    const input = { system: "Focus", messages: [{ role: "user" as const, content: "中国😀" }] };
    expect(await tools.measure(input)).toEqual({ tokens: conservativeTextTokens(input), method: "conservative_bytes" });
    expect(conservativeTextTokens(input)).toBeGreaterThan(input.messages[0].content.length);
  });
  it("does not invent a limit for unknown models or leak upstream error bodies", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ data: [] })));
    await expect(textInputTools({ provider: "openrouter", model: "missing/model", key: "fixture", keyId: "own-openrouter", nativeBody })).rejects.toThrow("no usable context metadata");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ error: "SECRET_PAYLOAD" }, 503)));
    const result = textInputTools({ provider: "gemini", model: "gemini-failed-test", key: "fixture", keyId: "own-gemini", nativeBody });
    await expect(result).rejects.toMatchObject({ message: "Recap input sizing failed: gemini HTTP 503", status: 503 });
  });
  it('keeps the real OR output ceiling separate from recap input allocation',async()=>{
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue(json({data:[{id:'vendor/output-default-test',context_length:32768,
      top_provider:{context_length:32768,max_completion_tokens:16384}}]})));
    const tools=await textInputTools({provider:'openrouter',model:'vendor/output-default-test',key:'fixture',keyId:'own-openrouter',nativeBody});
    expect(tools.outputLimit).toBe(8192);
    expect(tools.providerOutputLimit).toBe(16384);
  });
  it('uses the context ceiling only for conservative budget accounting if OR omits its output maximum',async()=>{
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue(json({data:[{id:'vendor/unknown-output-test',context_length:32768}]})));
    const tools=await textInputTools({provider:'openrouter',model:'vendor/unknown-output-test',key:'fixture',keyId:'own-openrouter',nativeBody});
    expect(tools.outputLimit).toBe(8192);
    expect(tools.providerOutputLimit).toBe(32768);
  });
  it("rejects path/host injection before fetch", async () => {
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
    await expect(textInputTools({ provider: "gemini", model: "../evil?key=x", key: "fixture", keyId: "own-gemini", nativeBody })).rejects.toThrow("invalid model identifier");
    expect(fetch).not.toHaveBeenCalled();
  });
});
