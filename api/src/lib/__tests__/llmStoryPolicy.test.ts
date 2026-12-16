import {afterEach,describe,expect,it,vi} from 'vitest';
vi.mock('../llmCredentials.js',async original=>({
  ...await original<typeof import("../llmCredentials.js")>(), getUserAIPreferences:vi.fn(async()=>({})),
  resolveLLMCredential:vi.fn(async()=>({provider:'gemini',key:'test-paid',keyId:'own-gemini-grounding',keySource:'custom'})),
  resolveGeminiQuotaFallbacks:vi.fn(()=>[]),
}));
vi.mock('../llmUsage.js',async original=>({
  ...await original<typeof import("../llmUsage.js")>(),reserveLLMBudget:vi.fn(async()=>({id:1})),
  releaseLLMBudget:vi.fn(),recordLLMUsage:vi.fn(),
}));
vi.mock('../storyLLMTransport.js',()=>({fetchStoryLLM:vi.fn(),fetchRecapLLM:vi.fn()}));
import {callLLM,callLLMStream} from '../llm.js';
import {reserveLLMBudget} from '../llmUsage.js';
import {fetchStoryLLM,fetchRecapLLM} from '../storyLLMTransport.js';
import {resolveLLMCredential} from '../llmCredentials.js';
import {processingErrorDiagnostics} from '../processingDiagnostics.js';
import {StoryDeadlineError} from '../storyExecution.js';
afterEach(()=>{vi.clearAllMocks();vi.unstubAllGlobals();});
describe('story LLM routing and safe failures',()=>{
  const request={model:'gemini-3.8-flash',userId:'alice',credentialPolicy:'paid-research' as const,maxRetries:0,messages:[{role:'user' as const,content:'Research'}]};
  it('omits output caps and thinking overrides while reserving the advertised ceiling',async()=>{
    vi.stubGlobal('fetch',vi.fn());
    vi.mocked(fetchStoryLLM)
      .mockResolvedValueOnce(new Response('{"inputTokenLimit":1048576,"outputTokenLimit":65536}'))
      .mockResolvedValueOnce(new Response('{"candidates":[{"content":{"parts":[{"text":"Complete report"}]}}]}'));
    const signal=new AbortController().signal;
    const result=await callLLM({...request,model:'gemini-provider-default-test',useProviderOutputLimit:true,signal});
    expect(result.text).toBe('Complete report');
    expect(fetchStoryLLM).toHaveBeenCalledTimes(2);
    const metadata=vi.mocked(fetchStoryLLM).mock.calls[0];
    expect(metadata[0]).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-provider-default-test');
    expect(metadata[1]?.headers).toMatchObject({'x-goog-api-key':'test-paid'});
    const body=JSON.parse(String(vi.mocked(fetchStoryLLM).mock.calls[1][1]?.body));
    expect(body.generationConfig?.maxOutputTokens).toBeUndefined();
    expect(body.generationConfig?.thinkingConfig).toBeUndefined();
    expect(reserveLLMBudget).toHaveBeenCalledWith(expect.objectContaining({estimatedTokens:expect.any(Number),keyId:'own-gemini-grounding'}));
    expect(vi.mocked(reserveLLMBudget).mock.calls[0][0].estimatedTokens).toBeGreaterThanOrEqual(65536);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('preserves budget reservations and provider defaults for streaming too',async()=>{
    vi.mocked(fetchStoryLLM)
      .mockResolvedValueOnce(new Response('{"inputTokenLimit":1048576,"outputTokenLimit":65536}'))
      .mockResolvedValueOnce(new Response('data: {"candidates":[{"content":{"parts":[{"text":"Complete"}]},"finishReason":"STOP"}]}\n\n'));
    const chunks=[];
    for await(const chunk of callLLMStream({...request,model:'gemini-provider-default-stream-test',useProviderOutputLimit:true,signal:new AbortController().signal}))chunks.push(chunk);
    expect(chunks.join('')).toBe('Complete');
    expect(vi.mocked(reserveLLMBudget).mock.calls[0][0].estimatedTokens).toBeGreaterThanOrEqual(65536);
    const body=JSON.parse(String(vi.mocked(fetchStoryLLM).mock.calls[1][1]?.body));
    expect(body.generationConfig?.maxOutputTokens).toBeUndefined();
    expect(body.generationConfig?.thinkingConfig).toBeUndefined();
  });
  it('does not generate or under-reserve when model metadata is unavailable',async()=>{
    vi.mocked(fetchStoryLLM).mockResolvedValueOnce(new Response('{}'));
    await expect(callLLM({...request,model:'gemini-provider-missing-metadata-test',useProviderOutputLimit:true,signal:new AbortController().signal}))
      .rejects.toThrow('Model output metadata unavailable; no generation was started');
    expect(fetchStoryLLM).toHaveBeenCalledTimes(1);
    expect(reserveLLMBudget).not.toHaveBeenCalled();
  });
  it('rejects contradictory output settings before accessing credentials',async()=>{
    await expect(callLLM({...request,useProviderOutputLimit:true,maxTokens:4000})).rejects.toThrow('cannot be combined');
    expect(resolveLLMCredential).not.toHaveBeenCalled();
    expect(fetchStoryLLM).not.toHaveBeenCalled();
  });
  it('selects paid research and scoped transport for non-grounded planning',async()=>{
    vi.stubGlobal('fetch',vi.fn());
    vi.mocked(fetchStoryLLM).mockResolvedValue(new Response('{"candidates":[{"content":{"parts":[{"text":"Plan"}]}}]}'));
    const signal=new AbortController().signal;
    expect((await callLLM({...request,signal})).text).toBe('Plan');
    expect(resolveLLMCredential).toHaveBeenCalledWith(expect.objectContaining({capability:'paid-research',userId:'alice'}),{});
    expect(fetchStoryLLM).toHaveBeenCalledWith(expect.any(String),expect.objectContaining({signal}));
    expect(fetch).not.toHaveBeenCalled();
  });
  it('retains route and transport code without inventing a quota failure',async()=>{
    vi.mocked(fetchStoryLLM).mockRejectedValue(new TypeError('fetch failed',{cause:{code:'UND_ERR_HEADERS_TIMEOUT',private:'SECRET'}}));
    let failure:unknown;try{await callLLM({...request,signal:new AbortController().signal});}catch(e){failure=e;}
    expect(processingErrorDiagnostics(failure)).toMatchObject({provider:'gemini',keyId:'own-gemini-grounding',transportCode:'UND_ERR_HEADERS_TIMEOUT'});
    expect(processingErrorDiagnostics(failure).httpStatus).toBeUndefined();
    expect(JSON.stringify(processingErrorDiagnostics(failure))).not.toContain('SECRET');
  });
  it('preserves the selected route on a caller deadline',async()=>{
    const controller=new AbortController();
    vi.mocked(fetchStoryLLM).mockImplementation(async()=>{controller.abort(new StoryDeadlineError('call'));throw new TypeError('aborted');});
    await expect(callLLM({...request,signal:controller.signal})).rejects.toMatchObject({name:'StoryDeadlineError',kind:'call'});
    expect(processingErrorDiagnostics(controller.signal.reason)).toMatchObject({provider:'gemini',keyId:'own-gemini-grounding'});
  });
  it('lets bounded recaps use longer transport without choosing paid research or changing the model',async()=>{
    vi.stubGlobal('fetch',vi.fn());
    vi.mocked(resolveLLMCredential).mockResolvedValueOnce({provider:'gemini',key:'test-main',keyId:'own-gemini',keySource:'custom'});
    vi.mocked(fetchStoryLLM).mockResolvedValue(new Response('{"candidates":[{"content":{"parts":[{"text":"Briefing"}]}}]}'));
    expect((await callLLM({...request,credentialPolicy:undefined,longRunning:true,signal:new AbortController().signal})).text).toBe('Briefing');
    expect(resolveLLMCredential).toHaveBeenCalledWith(expect.objectContaining({capability:'standard',model:'gemini-3.8-flash'}),{});
    expect(fetch).not.toHaveBeenCalled();
  });
  it('uses the recap-specific transport for Neon without a hidden eight-minute socket limit',async()=>{
    vi.mocked(resolveLLMCredential).mockResolvedValueOnce({provider:'gemini',key:'fixture',keyId:'own-gemini',keySource:'custom'});
    vi.mocked(fetchRecapLLM).mockResolvedValue(new Response('{"candidates":[{"content":{"parts":[{"text":"Complete"}]}}]}'));
    expect((await callLLM({...request,feature:'recap',model:'gemini-4-neon',credentialPolicy:undefined,longRunning:true,signal:AbortSignal.timeout(1000)})).text).toBe('Complete');
    expect(fetchRecapLLM).toHaveBeenCalledOnce();expect(fetchStoryLLM).not.toHaveBeenCalled();
  });
  it('supports user-only discussion script calls with provider output defaults, recap transport and thinking token counts', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('{"inputTokenLimit":1048576,"outputTokenLimit":65536}')));
    vi.mocked(resolveLLMCredential).mockResolvedValueOnce({provider:'gemini',key:'user-key',keyId:'own-gemini',keySource:'custom'});
    vi.mocked(fetchRecapLLM).mockResolvedValueOnce(new Response(JSON.stringify({
      candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"turns":[]}' }] } }],
      usageMetadata: { promptTokenCount: 13500, candidatesTokenCount: 22, thoughtsTokenCount: 18700, totalTokenCount: 32222 },
    })));
    const result = await callLLM({
      model: 'gemini-4-neon',
      userId: 'alice',
      feature: 'recap-audio-script',
      credentialPolicy: 'user-only',
      useProviderOutputLimit: true,
      longRunning: true,
      maxRetries: 0,
      messages: [{ role: 'user', content: 'Script' }],
      signal: AbortSignal.timeout(60_000),
    });
    expect(result.finishReason).toBe('STOP');
    expect(result.usage).toEqual({ promptTokens: 13500, visibleTokens: 22, thinkingTokens: 18700, totalTokens: 32222 });
    expect(fetchRecapLLM).toHaveBeenCalledOnce();
    const sent = JSON.parse(String(vi.mocked(fetchRecapLLM).mock.calls[0][1]?.body));
    expect(sent.generationConfig?.maxOutputTokens).toBeUndefined();
    expect(sent.generationConfig?.thinkingConfig).toBeUndefined();
    expect(vi.mocked(reserveLLMBudget).mock.calls[0][0].estimatedTokens).toBeGreaterThanOrEqual(65536);
  });
  it('separates OpenRouter reasoning tokens from visible tokens when reported', async () => {
    vi.mocked(resolveLLMCredential).mockResolvedValueOnce({provider:'openrouter',key:'test-or',keyId:'own-openrouter',keySource:'custom'});
    vi.mocked(fetchRecapLLM).mockResolvedValueOnce(new Response(JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { content: '{"grounded":true}' } }],
      usage: { prompt_tokens: 4000, completion_tokens: 900, total_tokens: 4900, completion_tokens_details: { reasoning_tokens: 850 } },
    })));
    const result = await callLLM({
      model: 'google/gemini-4-neon',
      userId: 'alice',
      feature: 'recap-audio-grounding',
      credentialPolicy: 'user-only',
      longRunning: true,
      maxRetries: 0,
      messages: [{ role: 'user', content: 'Audit' }],
      signal: AbortSignal.timeout(60_000),
    });
    expect(result.usage).toEqual({ promptTokens: 4000, visibleTokens: 50, thinkingTokens: 850, totalTokens: 4900 });
  });
  it('requires a deadline before resolving credentials for an opt-in long request',async()=>{
    await expect(callLLM({...request,credentialPolicy:undefined,longRunning:true})).rejects.toThrow('require a caller deadline');
    expect(resolveLLMCredential).not.toHaveBeenCalled();
  });
  it('keeps an OpenRouter recap on its own model and key with the same bounded transport',async()=>{
    vi.stubGlobal('fetch',vi.fn());
    vi.mocked(resolveLLMCredential).mockResolvedValueOnce({provider:'openrouter',key:'test-or',keyId:'own-openrouter',keySource:'custom'});
    vi.mocked(fetchStoryLLM).mockResolvedValue(new Response('{"choices":[{"message":{"content":"OR briefing"}}]}'));
    expect((await callLLM({...request,model:'vendor/model',credentialPolicy:undefined,longRunning:true,signal:new AbortController().signal})).text).toBe('OR briefing');
    expect(resolveLLMCredential).toHaveBeenCalledWith(expect.objectContaining({provider:'openrouter',capability:'standard',model:'vendor/model'}),{});
    expect(fetch).not.toHaveBeenCalled();
  });
});
