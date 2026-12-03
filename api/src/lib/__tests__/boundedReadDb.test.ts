import {afterEach,describe,it,expect,vi} from 'vitest';
const state=vi.hoisted(()=>({connect:vi.fn()}));
vi.mock('../db.js',()=>({getPool:()=>({connect:state.connect})}));
import {acquireBoundedClient,queryRows} from '../boundedReadDb.js';
afterEach(()=>{vi.useRealTimers();vi.resetAllMocks();});
describe('bounded pool checkout',()=>{
  it('does not check out a connection for an already cancelled request',async()=>{
    const controller=new AbortController();controller.abort();
    await expect(acquireBoundedClient(controller.signal)).rejects.toMatchObject({name:'AbortError'});
    expect(state.connect).not.toHaveBeenCalled();
  });
  it('releases a late lease after cancellation while waiting for the pool',async()=>{
    let resolve!:(client:{release: () => void})=>void;state.connect.mockImplementation(()=>new Promise(r=>{resolve=r;}));
    const controller=new AbortController();const pending=expect(acquireBoundedClient(controller.signal)).rejects.toMatchObject({name:'AbortError'});
    controller.abort();await pending;const client={release:vi.fn()};resolve(client);await Promise.resolve();
    expect(client.release).toHaveBeenCalledOnce();
  });
  it('keeps interactive reads short and gives only explicit background reads a larger SQL budget',async()=>{
    const client={query:vi.fn().mockResolvedValue({rows:[]}),release:vi.fn()};state.connect.mockResolvedValue(client);
    await queryRows('SELECT 1');
    expect(client.query).toHaveBeenCalledWith("SET LOCAL statement_timeout='12000ms'");
    client.query.mockClear();await queryRows('SELECT 1',[],'background');
    expect(client.query).toHaveBeenCalledWith("SET LOCAL statement_timeout='30000ms'");
    expect(client.query).toHaveBeenCalledWith('BEGIN READ ONLY');
    expect(client.query).toHaveBeenCalledWith('COMMIT');
  });
  it('returns an available client without releasing the caller lease',async()=>{
    const client={release:vi.fn()};state.connect.mockResolvedValue(client);
    expect(await acquireBoundedClient()).toBe(client);expect(client.release).not.toHaveBeenCalled();
  });
  it('times out a busy pool and releases a late lease instead of leaking it',async()=>{
    vi.useFakeTimers();let resolve!:(client:{release: () => void})=>void;
    state.connect.mockImplementation(()=>new Promise(r=>{resolve=r;}));
    const pending=expect(acquireBoundedClient()).rejects.toThrow('database busy');
    await vi.advanceTimersByTimeAsync(5001);await pending;
    const client={release:vi.fn()};resolve(client);await Promise.resolve();
    expect(client.release).toHaveBeenCalledTimes(1);
  });
});
