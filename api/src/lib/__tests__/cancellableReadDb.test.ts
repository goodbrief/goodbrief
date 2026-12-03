import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
interface MockQuery {
  text: string;
  callback(error: Error | null, result?: { rows: Record<string, unknown>[] }): void;
}

const state=vi.hoisted(()=>({query:vi.fn(),release:vi.fn(),connect:vi.fn(),cancel:vi.fn(),destroy:vi.fn(),transport:null as import("node:events").EventEmitter | null,pending:null as MockQuery | null}));
vi.mock('../db.js',()=>({getPool:()=>({connect:state.connect,options:{host:'test'}})}));
vi.mock('pg',async()=>{
  const {EventEmitter}=await import('node:events');
  return {default:{
    Query:class {constructor(public text:string,public values:unknown[],public callback:MockQuery["callback"]){}},
    Client:class extends EventEmitter {
      connection=Object.assign(new EventEmitter(),{stream:{destroy:state.destroy}});
      constructor(..._args:unknown[]){super();state.transport=this.connection;}
      cancel(client:unknown,query:MockQuery){state.cancel(client,query);this.connection.emit('error',new Error('cancel transport unavailable'));}
    },
  }};
});
import { cancellableReadRows } from '../cancellableReadDb.js';
beforeEach(()=>{
  vi.resetAllMocks();state.pending=null;
  state.connect.mockResolvedValue({query:state.query,release:state.release});
  state.query.mockImplementation((q:MockQuery)=>{
    if(q.text==='SELECT slow')state.pending=q;
    else queueMicrotask(()=>q.callback(null,{rows:q.text==='SELECT 1'?[{ok:1}]:[]}));
  });
  state.release.mockImplementation(()=>{if(state.pending)state.pending.callback(new Error('Connection terminated'));});
});
afterEach(()=>vi.restoreAllMocks());
describe('search-only cancellable reader',()=>{
  it('separates checkout and every SQL round trip without changing the read contract',async()=>{
    let now=0;vi.spyOn(performance,'now').mockImplementation(()=>now);
    state.connect.mockImplementation(async()=>{now+=7;return {query:state.query,release:state.release};});
    const durations:Record<string,number>={'BEGIN READ ONLY':2,"SET LOCAL statement_timeout='12000ms'":3,'SELECT 1':20,'COMMIT':4};
    state.query.mockImplementation((q:MockQuery)=>queueMicrotask(()=>{now+=durations[q.text]??0;q.callback(null,{rows:q.text==='SELECT 1'?[{ok:1}]:[]});}));
    const observe=vi.fn();
    expect(await cancellableReadRows('SELECT 1',[],new AbortController().signal,observe)).toEqual([{ok:1}]);
    expect(observe).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      acquire_ms:7,begin_ms:2,setup_ms:3,sql_ms:20,commit_ms:4,rollback_ms:0,total_ms:36,
      pool_total_start:null,pool_idle_start:null,pool_waiting_start:null,
    }));
    expect(Object.isFrozen(observe.mock.calls[0][0])).toBe(true);
    expect(state.release).toHaveBeenCalledExactlyOnceWith(false);
  });
  it('reports failed acquisition and does not let an observer failure replace the real error',async()=>{
    let now=0;vi.spyOn(performance,'now').mockImplementation(()=>now);
    state.connect.mockImplementation(async()=>{now+=11;throw new Error('connect unavailable');});
    const observe=vi.fn(()=>{throw new Error('metrics failure');});
    await expect(cancellableReadRows('SELECT 1',[],new AbortController().signal,observe)).rejects.toThrow('connect unavailable');
    expect(observe).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({acquire_ms:11,total_ms:11,sql_ms:0}));
    expect(state.query).not.toHaveBeenCalled();expect(state.release).not.toHaveBeenCalled();
  });
  it('reports failed SQL and rollback separately, with no text or parameter values',async()=>{
    let now=0;vi.spyOn(performance,'now').mockImplementation(()=>now);
    state.query.mockImplementation((q:MockQuery)=>queueMicrotask(()=>{now+=q.text==='ROLLBACK'?4:2;
      q.callback(q.text==='SELECT secret_payload'?Object.assign(new Error('private error'),{code:'57014'}):null,{rows:[]});
    }));
    const observe=vi.fn();
    await expect(cancellableReadRows('SELECT secret_payload',['private-value'],new AbortController().signal,observe)).rejects.toMatchObject({kind:'timeout'});
    expect(observe).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({begin_ms:2,setup_ms:2,sql_ms:2,commit_ms:0,rollback_ms:4,total_ms:10}));
    expect(JSON.stringify(observe.mock.calls)).not.toMatch(/private|secret|SELECT/);
  });
  it('commits read-only work and releases a successful lease once',async()=>{
    expect(await cancellableReadRows('SELECT 1',[],new AbortController().signal)).toEqual([{ok:1}]);
    expect(state.query.mock.calls.map(c=>c[0].text)).toEqual(['BEGIN READ ONLY',"SET LOCAL statement_timeout='12000ms'",'SELECT 1','COMMIT']);
    expect(state.release).toHaveBeenCalledExactlyOnceWith(false);expect(state.cancel).not.toHaveBeenCalled();
  });
  it('handles cancel transport errors without an unhandled event and discards the original lease',async()=>{
    const controller=new AbortController();
    const observe=vi.fn();
    let entered!:()=>void;
    const slowQueryStarted=new Promise<void>(resolve=>{entered=resolve;});
    state.query.mockImplementation((q:MockQuery)=>{
      if(q.text==='SELECT slow'){state.pending=q;entered();}
      else queueMicrotask(()=>q.callback(null,{rows:[]}));
    });
    const pending=expect(cancellableReadRows('SELECT slow',[],controller.signal,observe)).rejects.toMatchObject({name:'AbortError'});
    await slowQueryStarted; // Synchronize on the real event, not a microtask count.
    expect(state.pending).toBeTruthy();controller.abort();await pending;
    expect(state.cancel).toHaveBeenCalledOnce();expect(state.destroy).toHaveBeenCalledOnce();expect(state.release).toHaveBeenCalledExactlyOnceWith(true);
    expect(observe).toHaveBeenCalledOnce();expect(observe.mock.calls[0][0].total_ms).toBeGreaterThanOrEqual(0);
  });
});
