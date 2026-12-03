import {createServer} from 'node:http';
import {afterEach,describe,expect,it,vi} from 'vitest';
const captured=vi.hoisted(()=>({options:[] as import("undici").Agent.Options[]}));
vi.mock('undici',async original=>{
  const actual=await original<typeof import('undici')>();
  return {...actual,Agent:class extends actual.Agent {
    constructor(options:import("undici").Agent.Options){super(options);captured.options.push(options);}
  }};
});
import {getGlobalDispatcher} from 'undici';
import {fetchStoryLLM,fetchRecapLLM,STORY_HTTP_TIMEOUT_MS,RECAP_HTTP_TIMEOUT_MS} from '../storyLLMTransport.js';
import {RECAP_REASONING_MODEL_MS,RECAP_WORK_MS} from '../recapExecution.js';
import {STORY_CALL_MS} from '../storyExecution.js';

afterEach(()=>vi.unstubAllGlobals());
describe('scoped story model HTTP transport',()=>{
  it('keeps HTTP deadlines beyond the typed eight-minute call deadline',()=>{
    expect(STORY_HTTP_TIMEOUT_MS).toBe(STORY_CALL_MS+5000);
    expect(STORY_HTTP_TIMEOUT_MS).toBeGreaterThan(300000);
    expect(captured.options).toContainEqual(expect.objectContaining({headersTimeout:STORY_HTTP_TIMEOUT_MS,bodyTimeout:STORY_HTTP_TIMEOUT_MS}));
    expect(RECAP_HTTP_TIMEOUT_MS).toBeGreaterThan(RECAP_REASONING_MODEL_MS);
    expect(RECAP_HTTP_TIMEOUT_MS).toBeGreaterThan(RECAP_WORK_MS);
    expect(captured.options).toContainEqual(expect.objectContaining({headersTimeout:RECAP_HTTP_TIMEOUT_MS,bodyTimeout:RECAP_HTTP_TIMEOUT_MS}));
  });
  it('uses scoped fetch without replacing global fetch or its dispatcher',async()=>{
    const globalDispatcher=getGlobalDispatcher();
    const globalFetch=vi.fn();vi.stubGlobal('fetch',globalFetch);
    const server=createServer((_,res)=>{res.setHeader('content-type','application/json');res.end('{"ok":true}');});
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    try {
      const address=server.address() as {port:number};
      const response=await fetchStoryLLM(`http://127.0.0.1:${address.port}`,{signal:AbortSignal.timeout(2000)});
      expect(await response.json()).toEqual({ok:true});
      expect(globalFetch).not.toHaveBeenCalled();expect(getGlobalDispatcher()).toBe(globalDispatcher);
    }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
  });
  it('preserves caller cancellation while reading a stalled response body',async()=>{
    const controller=new AbortController();
    const server=createServer((_,res)=>{res.writeHead(200);res.write('{');});
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    try {
      const address=server.address() as {port:number};
      const response=await fetchStoryLLM(`http://127.0.0.1:${address.port}`,{signal:controller.signal});
      const read=expect(response.json()).rejects.toThrow();controller.abort(new Error('Typed caller deadline'));
      await read;
    }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
  });
  it('refuses an unbounded story request',async()=>{
    await expect(fetchStoryLLM('https://example.test',{})).rejects.toThrow('requires a caller deadline');
    await expect(fetchRecapLLM('https://example.test',{})).rejects.toThrow('requires a caller deadline');
  });
});
