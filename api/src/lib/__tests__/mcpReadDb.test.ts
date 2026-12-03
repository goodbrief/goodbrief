import {beforeEach,afterEach,describe,it,expect,vi} from "vitest";
const state=vi.hoisted(()=>({connect:vi.fn(),query:vi.fn(),release:vi.fn()}));
vi.mock("../db.js",()=>({getPool:()=>({connect:state.connect})}));
import {queryRows,McpReadBudgetError} from "../mcpReadDb.js";
beforeEach(()=>{vi.resetAllMocks();state.connect.mockResolvedValue({query:state.query,release:state.release});state.query.mockResolvedValue({rows:[]});});
afterEach(()=>vi.useRealTimers());
describe("MCP database deadlines",()=>{
  it("sets a server-side read-only deadline and releases after committing",async()=>{
    await queryRows("SELECT 1",[]);
    expect(state.query.mock.calls.map(c=>c[0])).toEqual(["BEGIN READ ONLY","SET LOCAL statement_timeout='12000ms'","SELECT 1","COMMIT"]);
    expect(state.release).toHaveBeenCalledWith(false);
  });
  it("rolls back cancelled work instead of leaving a query running after timeout",async()=>{
    state.query.mockResolvedValueOnce({}).mockResolvedValueOnce({}).mockRejectedValueOnce({code:"57014"});
    await expect(queryRows("slow")).rejects.toBeInstanceOf(McpReadBudgetError);
    expect(state.query).toHaveBeenLastCalledWith("ROLLBACK");expect(state.release).toHaveBeenCalledWith(false);
  });
  it("discards a connection if rollback fails",async()=>{
    state.query.mockResolvedValueOnce({}).mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("broken")).mockRejectedValueOnce(new Error("broken"));
    await expect(queryRows("slow")).rejects.toThrow("broken");expect(state.release).toHaveBeenCalledWith(true);
  });
  it("releases a late pool acquisition after its caller has timed out",async()=>{
    vi.useFakeTimers();let resolve:(c:{ query: typeof state.query; release: typeof state.release })=>void;
    state.connect.mockImplementation(()=>new Promise(r=>{resolve=r;}));
    const waiting=expect(queryRows("SELECT 1")).rejects.toThrow("database busy");
    await vi.advanceTimersByTimeAsync(5001);await waiting;
    resolve!({query:state.query,release:state.release});await Promise.resolve();
    expect(state.release).toHaveBeenCalledOnce();expect(state.query).not.toHaveBeenCalled();
  });
});
