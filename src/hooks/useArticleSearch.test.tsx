import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { searchArticles, fetchSearchMatches } from "@/lib/api";
import { useArticleSearch } from "./useArticleSearch";
import type { Article } from "@/types/rss";
vi.mock("@/lib/api", () => ({ searchArticles:vi.fn(), fetchSearchMatches:vi.fn() }));
function deferred<T>() { let resolve!:(value:T)=>void; const promise=new Promise<T>(r=>{resolve=r;}); return {promise,resolve}; }
const rows=Array.from({length:21},(_,i)=>({id:String(i),title:`Result ${i}`,isRead:false,tags:[],contentLoaded:false} as Article));
beforeEach(()=>{vi.resetAllMocks();vi.useFakeTimers();vi.mocked(searchArticles).mockResolvedValue(rows);vi.mocked(fetchSearchMatches).mockResolvedValue([]);});
afterEach(()=>{cleanup();vi.useRealTimers();});
describe("progressive article search",()=>{
  it("debounces 300ms, waits for visible rows, then batches sequentially without overwriting edits",async()=>{
    const first=deferred<Awaited<ReturnType<typeof fetchSearchMatches>>>();vi.mocked(fetchSearchMatches).mockReturnValueOnce(first.promise);
    const {result}=renderHook(()=>useArticleSearch("needle",0,true));
    await act(()=>vi.advanceTimersByTimeAsync(299));expect(searchArticles).not.toHaveBeenCalled();
    await act(()=>vi.advanceTimersByTimeAsync(1));
    expect(result.current.results?.map(r=>r.id)).toEqual(rows.map(r=>r.id));
    expect(result.current.searching).toBe(false);expect(result.current.previewsPending).toBe(false);
    expect(fetchSearchMatches).not.toHaveBeenCalled();
    act(()=>result.current.requestPreviews(rows.slice(0,10).map(r=>r.id)));
    act(()=>result.current.requestPreviews([...rows.map(r=>r.id),"not-a-result"]));
    expect(result.current.previewsPending).toBe(true);
    expect(fetchSearchMatches).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fetchSearchMatches).mock.calls[0][1]).toEqual(rows.slice(0,10).map(r=>r.id));
    act(()=>result.current.setResults(previous=>previous!.map(r=>r.id==="0"?{...r,isRead:true}:r)));
    await act(async()=>first.resolve([{id:"0",searchMatches:[{kind:"title",parts:[{text:"needle",match:true}]}]}]));
    expect(fetchSearchMatches).toHaveBeenCalledTimes(3);
    expect(vi.mocked(fetchSearchMatches).mock.calls.map(c=>c[1].length)).toEqual([10,10,1]);
    expect(result.current.results?.[0].isRead).toBe(true);
    expect(result.current.results?.[0].searchMatches?.[0].kind).toBe("title");
    expect(result.current.results?.map(r=>r.id)).toEqual(rows.map(r=>r.id));
    expect(result.current.previewsPending).toBe(false);
  });
  it("aborts old requests and ignores late results even when a transport ignores cancellation",async()=>{
    const old=deferred<Article[]>();vi.mocked(searchArticles).mockReturnValueOnce(old.promise);
    const {result,rerender,unmount}=renderHook(({q,revision})=>useArticleSearch(q,revision,true),{initialProps:{q:"old",revision:0}});
    await act(()=>vi.advanceTimersByTimeAsync(300));
    const oldSignal=vi.mocked(searchArticles).mock.calls[0][1]!.signal!;
    rerender({q:"new",revision:0});expect(oldSignal.aborted).toBe(true);
    await act(()=>vi.advanceTimersByTimeAsync(300));
    await act(async()=>old.resolve([{...rows[0],id:"stale"}]));
    expect(result.current.results?.[0].id).toBe("0");
    const newSignal=vi.mocked(searchArticles).mock.calls[1][1]!.signal!;
    rerender({q:"new",revision:1});expect(newSignal.aborted).toBe(true);
    await act(()=>vi.advanceTimersByTimeAsync(300));
    const lastSignal=vi.mocked(searchArticles).mock.calls[2][1]!.signal!;
    unmount();expect(lastSignal.aborted).toBe(true);
  });
  it("keeps results on evidence failure and exposes retry rather than claiming no matches",async()=>{
    vi.mocked(fetchSearchMatches).mockRejectedValue(new Error("timeout"));
    const {result}=renderHook(()=>useArticleSearch("needle",0,true));
    await act(()=>vi.advanceTimersByTimeAsync(300));
    await act(async()=>result.current.requestPreviews(["0"]));
    expect(result.current.results).toEqual(rows);expect(result.current.previewError).toBe(true);expect(result.current.error).toBeNull();
    await act(async()=>result.current.requestPreviews(["0"]));
    expect(fetchSearchMatches).toHaveBeenCalledTimes(1); // No visibility-triggered retry loop.
    vi.mocked(fetchSearchMatches).mockResolvedValue([]);act(()=>result.current.retry());
    await act(()=>vi.advanceTimersByTimeAsync(300));expect(result.current.previewError).toBe(false);
    await act(async()=>result.current.requestPreviews(["0"]));expect(fetchSearchMatches).toHaveBeenCalledTimes(2);
  });
  it("clears state and cancels previews when cleared or security is disabled",async()=>{
    const preview=deferred<Awaited<ReturnType<typeof fetchSearchMatches>>>();vi.mocked(fetchSearchMatches).mockReturnValue(preview.promise);
    const {result,rerender}=renderHook(({q,enabled})=>useArticleSearch(q,0,enabled),{initialProps:{q:"needle",enabled:true}});
    await act(()=>vi.advanceTimersByTimeAsync(300));
    act(()=>result.current.requestPreviews(["0"]));
    const signal=vi.mocked(fetchSearchMatches).mock.calls[0][2]!.signal!;
    rerender({q:"",enabled:true});expect(signal.aborted).toBe(true);expect(result.current.results).toBeNull();
    await act(async()=>preview.resolve([{id:"0",searchMatches:[]}]));expect(result.current.results).toBeNull();
    rerender({q:"needle",enabled:false});await act(()=>vi.advanceTimersByTimeAsync(500));expect(searchArticles).toHaveBeenCalledTimes(1);
  });
  it("reports a result-query failure explicitly",async()=>{
    vi.mocked(searchArticles).mockRejectedValue(new Error("busy"));
    const {result}=renderHook(()=>useArticleSearch("needle",0,true));await act(()=>vi.advanceTimersByTimeAsync(300));
    expect(result.current.error).toContain("retry");expect(result.current.searching).toBe(false);expect(fetchSearchMatches).not.toHaveBeenCalled();
  });
  it("coalesces input changes and admits a single character only on explicit submission",async()=>{
    const {result,rerender}=renderHook(({q,automatic})=>useArticleSearch(q,0,true,automatic),{initialProps:{q:"po",automatic:true}});
    await act(()=>vi.advanceTimersByTimeAsync(200));
    rerender({q:"por",automatic:true});await act(()=>vi.advanceTimersByTimeAsync(200));
    rerender({q:"p",automatic:true});await act(()=>vi.advanceTimersByTimeAsync(1000));
    expect(searchArticles).not.toHaveBeenCalled();expect(result.current.awaitingSubmit).toBe(true);
    rerender({q:"p",automatic:false});await act(()=>vi.advanceTimersByTimeAsync(0));
    expect(searchArticles).toHaveBeenCalledExactlyOnceWith("p",expect.anything());
    expect(result.current.awaitingSubmit).toBe(false);
    act(()=>result.current.retry());await act(()=>vi.advanceTimersByTimeAsync(0));
    expect(searchArticles).toHaveBeenCalledTimes(2);
  });
  it("executes explicit links immediately, and supersession discards pending preview batches",async()=>{
    const first=deferred<Awaited<ReturnType<typeof fetchSearchMatches>>>();vi.mocked(fetchSearchMatches).mockReturnValueOnce(first.promise);
    const {result,rerender}=renderHook(({q})=>useArticleSearch(q,0,true,false),{initialProps:{q:"x"}});
    await act(()=>vi.advanceTimersByTimeAsync(0));
    act(()=>result.current.requestPreviews(rows.map(r=>r.id)));
    const oldVersion=result.current.previewVersion;
    rerender({q:"next"});await act(()=>vi.advanceTimersByTimeAsync(0));
    expect(result.current.previewVersion).toBeGreaterThan(oldVersion);
    await act(async()=>first.resolve([{id:"0",searchMatches:[{kind:"title",parts:[]}]}]));
    expect(fetchSearchMatches).toHaveBeenCalledTimes(1);
    expect(result.current.results?.[0].searchMatches).toBeUndefined();
    await act(async()=>result.current.requestPreviews(["0","0","unknown"]));
    expect(fetchSearchMatches).toHaveBeenCalledTimes(2);
    expect(vi.mocked(fetchSearchMatches).mock.calls[1][1]).toEqual(["0"]);
  });
});
