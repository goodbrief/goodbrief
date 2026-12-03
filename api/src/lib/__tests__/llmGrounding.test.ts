import { afterEach, describe, expect, it, vi } from "vitest";
import { callLLMWithRetry, closeObjectSchemas, geminiBody, geminiGroundedSources, openRouterBody, type LLMRequest } from "../llm.js";

const request: LLMRequest = {
  model: "gemini-3.6-flash",
  messages: [{ role: "user", content: "Find the latest official value" }],
  webSearch: true,
};

describe("provider grounding request builders", () => {
  it('leaves output and reasoning at provider defaults for story calls',()=>{
    const native=geminiBody({...request,model:'gemini-3.8-flash',useProviderOutputLimit:true});
    expect(native.generationConfig?.maxOutputTokens).toBeUndefined();
    expect(native.generationConfig?.thinkingConfig).toBeUndefined();
    const routed=openRouterBody({...request,model:'vendor/model',useProviderOutputLimit:true});
    expect(routed.max_tokens).toBeUndefined();
    expect(routed.reasoning).toBeUndefined();
  });
  it('keeps source-specific support separate instead of assigning the whole answer to every URL',()=>{
    const sources=geminiGroundedSources({groundingMetadata:{groundingChunks:[{web:{uri:'https://official.example/a'}},{web:{uri:'https://official.example/b'}},{web:{uri:'https://official.example/c'}}],groundingSupports:[
      {segment:{text:'Revenue rose.'},groundingChunkIndices:[0]},
      {segment:{text:'Exports fell.'},groundingChunkIndices:[1]},
      {segment:{text:'Revenue rose.'},groundingChunkIndices:[0]},
      {segment:{text:'Ignore malformed attribution.'},groundingChunkIndices:'0'},
    ]}});
    expect(sources.map(s=>s.supportText)).toEqual(['Revenue rose.','Exports fell.','']);
    expect(geminiGroundedSources({groundingMetadata:{groundingChunks:[{web:{uri:'https://official.example/a'}}]}})[0].supportText).toBeUndefined();
  });
  it("sends OCR images as image_url on OpenRouter and inlineData on Gemini, keeping PDF file parts",()=>{
    const req={model:"mistralai/vision-model",messages:[{role:"user" as const,content:"OCR"}],files:[
      {filename:"page.jpg",mimeType:"image/jpeg",dataBase64:"aGVsbG8="},
      {filename:"file.pdf",mimeType:"application/pdf",dataBase64:"cGRm"}]};
    const content=openRouterBody(req).messages[0].content;
    expect(content[0]).toEqual({type:"image_url",image_url:{url:"data:image/jpeg;base64,aGVsbG8="}});
    expect(content[1]).toHaveProperty("type", "file");
    expect(geminiBody(req).contents[0].parts[0]).toEqual({inlineData:{mimeType:"image/jpeg",data:"aGVsbG8="}});
    expect(openRouterBody(req).plugins).toBeUndefined();
  });
  it("adds exactly one native Gemini google_search tool", () => {
    const body = geminiBody(request);
    expect(body.tools).toEqual([{ google_search: {} }]);
  });

  it("adds the OpenRouter web plugin", () => {
    const body = openRouterBody({ ...request, model: "google/gemini-3.6-flash" });
    expect(body.plugins).toEqual([{ id: "web" }]);
  });

  it("does not enable grounding unless the caller requests the capability", () => {
    const plain = { ...request, webSearch: false };
    expect(geminiBody(plain).tools).toBeUndefined();
    expect(openRouterBody(plain).plugins).toBeUndefined();
  });

  it("attaches native video context to the latest Gemini user turn", () => {
    const body = geminiBody({
      ...request,
      nativeMedia: [{ mimeType: "video/*", fileUri: "https://www.youtube.com/watch?v=episode" }],
    });
    expect(body.contents[0].parts[0]).toEqual({
      fileData: { mimeType: "video/*", fileUri: "https://www.youtube.com/watch?v=episode" },
    });
  });

  it("closes every object in OpenRouter structured-output schemas", () => {
    const schema = {
      type: "object",
      properties: {
        mappings: {
          type: "array",
          items: {
            type: "object",
            properties: { speaker_id: { type: "integer" }, evidence: { type: "string" } },
            required: ["speaker_id", "evidence"],
          },
        },
      },
      required: ["mappings"],
    };

    const normalized = closeObjectSchemas(schema);
    expect(normalized).toHaveProperty("additionalProperties", false);
    expect(normalized).toHaveProperty("properties.mappings.items.additionalProperties", false);
    expect(schema).not.toHaveProperty("additionalProperties");

    const body = openRouterBody({
      model: "openai/gpt-5.6-luna",
      messages: [{ role: "user", content: "Identify speakers" }],
      responseSchema: schema,
    });
    expect(body.response_format.json_schema.schema).toEqual(normalized);
  });

  it("preserves an explicit additionalProperties policy", () => {
    const schema = { type: "object", additionalProperties: true };
    expect(closeObjectSchemas(schema)).toHaveProperty("additionalProperties", true);
  });
});

describe("bounded LLM diagnostics", () => {
  afterEach(() => {vi.unstubAllGlobals();vi.useRealTimers();});

  it.each(['overload','network'])('cancels %s backoff immediately instead of outliving the worker lease', async mode => {
    vi.useFakeTimers();
    const controller=new AbortController();
    const fetchMock=mode==='overload'?vi.fn().mockResolvedValue(new Response('{"retryDelay":"3600s"}',{status:503})):vi.fn().mockRejectedValue(new Error('fetch failed'));
    vi.stubGlobal('fetch',fetchMock);
    const pending=callLLMWithRetry('https://provider.invalid',{signal:controller.signal},3);
    const rejected=expect(pending).rejects.toThrow('research deadline');
    await vi.advanceTimersByTimeAsync(1);
    controller.abort(new Error('research deadline'));
    await rejected;expect(fetchMock).toHaveBeenCalledTimes(1);expect(vi.getTimerCount()).toBe(0);
  });

  it("stops immediately when the caller aborts instead of retrying", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    }));
    vi.stubGlobal("fetch", fetchMock);

    const pending = callLLMWithRetry("https://provider.invalid", { signal: controller.signal }, 3);
    controller.abort(new Error("coverage deadline"));

    await expect(pending).rejects.toThrow("coverage deadline");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
