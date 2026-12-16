import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_TTS_CHARS,
  MAX_TTS_CHUNKS,
  TtsInputBudgetError,
  audioToPcm,
  boundedSpeechChunks,
  chunkText,
  markdownToSpeechText,
  pcmToWav,
} from "../ttsAudio.js";
import { TTS_DEFAULTS, validateTtsSettings } from "../ttsConfig.js";
const mocks = vi.hoisted(() => ({ call: vi.fn(), resolve: vi.fn(), reserve: vi.fn(), record: vi.fn(), release: vi.fn() }));
vi.mock("../llm.js", () => ({ callLLMWithRetry: mocks.call }));
vi.mock("../llmCredentials.js", () => ({ resolveLLMCredential: mocks.resolve, OWNER_USER_ID: "owner" }));
vi.mock("../llmUsage.js", async importOriginal => ({ ...await importOriginal<typeof import("../llm.js")>(), reserveLLMBudget: mocks.reserve, recordLLMUsage: mocks.record, releaseLLMBudget: mocks.release }));
import { geminiTtsRequest, listGeminiVoices, previewGeminiTts, synthesizeGeminiPcm } from "../ttsGemini.js";

describe("TTS text and binary safety", () => {
  it("keeps complete sentences and refuses to slice a long clause", () => {
    const text="One sentence. Then an unfinished tail";
    expect(chunkText(text,25).join("")).toBe(text);
    expect(chunkText("The U.S. deal closed. A second deal.",23)).toEqual(["The U.S. deal closed. ","A second deal."]);
    expect(chunkText("First clause, next clause.",15)).toEqual(["First clause, ","next clause."]);
    for (const s of ["a".repeat(9001), "a ".repeat(999)+"€100 中文😀", "....".repeat(3000)]) {
      expect(()=>chunkText(s,25)).toThrow(TtsInputBudgetError);
    }
  });
  it("preserves currencies, numbers and non-Latin writing, removes citations and images", () => {
    const text = markdownToSpeechText("## 📰 Markets\n- **€10.5bn** — £20; 中文 [[2]] [company](https://example.com) ![image](https://example.com/a.jpg)");
    expect(text).toContain("Markets."); expect(text).toContain("€10.5bn — £20; 中文");
    expect(text).not.toMatch(/https|\[\[|📰|image/);
  });
  it("accepts raw PCM and extracts only frames from a WAV", () => {
    const pcm=Buffer.from([1,0,2,0]);
    expect(audioToPcm(pcm,"audio/l16; rate=24000; channels=1")).toEqual(pcm);
    expect(audioToPcm(pcmToWav(pcm),"audio/wav")).toEqual(pcm);
    expect(() => audioToPcm(pcm,"audio/mpeg")).toThrow();
    expect(() => audioToPcm(pcm,"audio/l16; rate=16000")).toThrow();
    expect(() => audioToPcm(pcmToWav(pcm).subarray(0,46),"audio/wav")).toThrow();
    const wrong=pcmToWav(pcm); wrong.writeUInt16LE(2,22);
    expect(() => audioToPcm(wrong,"audio/wav")).toThrow();
  });
  it("preserves provider defaults and validates only supported style combinations", () => {
    expect(TTS_DEFAULTS.gemini.model).toBe("gemini-3.1-flash-tts-preview");
    for (const cfg of [{}, {provider:"xai"}, {provider:"gemini",model:"gemini-3.8-flash-tts",style:"Calm"}]) expect(() => validateTtsSettings(cfg)).not.toThrow();
    for (const cfg of [{provider:"evil"},{voice:"../../"},{model:"a?key=b"},{style:"x"},{provider:"xai",style:"calm"},{provider:"gemini",voice:"a".repeat(161)}]) expect(() => validateTtsSettings(cfg)).toThrow();
  });
});

describe("Gemini speech API and BYOK accounting", () => {
  const model="gemini-3.8-flash-tts", pcm=Buffer.from([1,0,2,0]);
  const response = (status="completed", mime="audio/wav") => ({status,usage:{total_input_tokens:10,total_output_tokens:20},steps:[{type:"model_output",content:[{type:"audio",mime_type:mime,data:pcmToWav(pcm).toString("base64")}]}]});
  beforeEach(() => {vi.clearAllMocks(); mocks.reserve.mockResolvedValue({id:1}); mocks.resolve.mockResolvedValue({key:"alice-key",keySource:"custom",keyId:"own-gemini"}); mocks.call.mockImplementation(async()=>new Response(JSON.stringify(response())));});
  it("puts style in metadata, requests PCM, disables stored interactions, and leaves old requests compatible", () => {
    const modern=geminiTtsRequest("Hello",model,"Puck","Brisk");
    expect(modern.body).toMatchObject({store:false,response_format:{mime_type:"audio/l16"},input:[{content:[{text:"Hello",annotations:[{style:"Brisk"}]}]}]});
    expect(geminiTtsRequest("Hello",TTS_DEFAULTS.gemini.model,"Kore").body).toHaveProperty("contents");
  });
  it("concatenates frames, not WAV headers, and accounts for every chunk", async () => {
    const result=await synthesizeGeminiPcm("Sentence. ".repeat(401),model,"Kore","key","alice","custom","own-gemini","Calm");
    expect(result).toEqual(Buffer.concat([pcm,pcm])); expect(mocks.record).toHaveBeenCalledTimes(2);
    expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({userId:"alice",keyId:"own-gemini",usage:{promptTokens:10,completionTokens:20,totalTokens:30}}));
  });
  it("retains accounting for billable but incomplete or malformed output", async () => {
    mocks.call.mockResolvedValue(new Response(JSON.stringify(response("in_progress"))));
    await expect(synthesizeGeminiPcm("Hello",model,"Kore","key","alice","custom","own-gemini")).rejects.toThrow("incomplete");
    expect(mocks.record).toHaveBeenCalled(); expect(mocks.release).not.toHaveBeenCalled();
  });
  it("releases a reservation on upstream rejection without returning its sensitive body", async () => {
    mocks.call.mockResolvedValue(new Response("secret upstream content",{status:429}));
    await expect(synthesizeGeminiPcm("Hello",model,"Kore","key","alice","custom","own-gemini")).rejects.toThrow("(429)");
    expect(mocks.release).toHaveBeenCalledWith({id:1}); expect(mocks.record).not.toHaveBeenCalled();
  });
  it("previews use the authenticated user's saved key, no retries and no storage", async () => {
    const out=await previewGeminiTts("alice",{provider:"gemini",model,voice:"Puck",style:"Calm"},"Hello");
    expect(out.toString("ascii",0,4)).toBe("RIFF");
    expect(mocks.resolve).toHaveBeenCalledWith(expect.objectContaining({userId:"alice",capability:"tts",feature:"tts-preview"}));
    expect(mocks.call).toHaveBeenCalledWith(expect.any(String),expect.objectContaining({headers:expect.objectContaining({"x-goog-api-key":"alice-key"})}),0);
    expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({feature:"tts-preview"}));
  });
  it("fails closed when the user's key is missing", async () => {
    mocks.resolve.mockRejectedValue(new Error("Missing own key"));
    await expect(previewGeminiTts("alice",{provider:"gemini",model},"Hello")).rejects.toThrow("Missing own key");
    expect(mocks.call).not.toHaveBeenCalled(); expect(mocks.reserve).not.toHaveBeenCalled();
  });
  it("catalog is prebuilt-only, paginated and does not return extra provider fields", async () => {
    const fetcher=vi.spyOn(globalThis,"fetch").mockResolvedValue(new Response(JSON.stringify({voices:[{id:"kore",type:"prebuilt",display_name:"Kore",key:"never-return"},{id:"private",type:"prompted"}],next_page_token:"page2"})));
    try {
      expect(await listGeminiVoices("alice",{language:"de-DE",search:"calm",page_token:"page1"})).toEqual({voices:[{id:"kore",name:"Kore",description:"",language:"",accent:""}],next_page_token:"page2"});
      const url=new URL(String(fetcher.mock.calls[0][0])); expect(url.searchParams.get("type")).toBe("prebuilt"); expect(url.searchParams.get("page_token")).toBe("page1");
      expect(mocks.resolve).toHaveBeenCalledWith(expect.objectContaining({userId:"alice"}));
    } finally {fetcher.mockRestore();}
  });
  it("rejects oversized narration inputs and excessive chunk counts before reserving budget or calling providers", async () => {
    expect(() => boundedSpeechChunks("a".repeat(MAX_TTS_CHARS + 1), 4000)).toThrow(TtsInputBudgetError);
    const forcedSmallChunks = `${"a".repeat(2005)}. `.repeat(MAX_TTS_CHUNKS + 2);
    expect(forcedSmallChunks.length).toBeLessThanOrEqual(MAX_TTS_CHARS);
    expect(() => boundedSpeechChunks(forcedSmallChunks, 4000)).toThrow(TtsInputBudgetError);

    await expect(
      synthesizeGeminiPcm("a".repeat(MAX_TTS_CHARS + 1), model, "Kore", "key", "alice", "custom", "own-gemini"),
    ).rejects.toBeInstanceOf(TtsInputBudgetError);
    expect(mocks.reserve).not.toHaveBeenCalled();
    expect(mocks.call).not.toHaveBeenCalled();
  });
});
