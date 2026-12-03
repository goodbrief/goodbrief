import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Mock the Firebase token source so request() never touches real auth.
// getIdToken returns null here -> no Authorization header is attached, which is
// fine: these tests assert URL/query construction and error handling.
vi.mock("@/lib/firebase-auth", () => ({
  getIdToken: vi.fn(async () => null),
}));

import { http, ApiError } from "@/lib/http";
import { getIdToken } from "@/lib/firebase-auth";

// Helper: build a minimal fetch Response stand-in. request() only uses
// res.ok, res.status and res.text().
function fakeResponse(opts: { ok: boolean; status: number; body?: string }) {
  return {
    ok: opts.ok,
    status: opts.status,
    text: async () => opts.body ?? "",
  } as unknown as Response;
}

describe("http buildQuery (via the public client)", () => {
  it('does not fetch with an already aborted signal or after token lookup is superseded',async()=>{
    const fetchMock=vi.spyOn(globalThis,'fetch');
    const aborted=new AbortController();aborted.abort();
    await expect(http.get('/api/articles',{signal:aborted.signal})).rejects.toMatchObject({name:'AbortError'});
    expect(fetchMock).not.toHaveBeenCalled();
    let resolve!:(value:null)=>void;vi.mocked(getIdToken).mockReturnValueOnce(new Promise(r=>{resolve=r;}));
    const controller=new AbortController();const pending=http.get('/api/articles',{signal:controller.signal});
    controller.abort();resolve(null);await expect(pending).rejects.toMatchObject({name:'AbortError'});
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('propagates cancellation through response body reading without retrying or reporting a timeout',async()=>{
    let signal:AbortSignal;
    const fetchMock=vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,opts)=>{
      signal=opts!.signal!;return {ok:true,status:200,text:()=>new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))} as Response;
    });
    const controller=new AbortController();const pending=http.get('/api/articles',{signal:controller.signal,timeoutMs:10000});
    // Let auth and response headers settle; cancellation must still reach text().
    await Promise.resolve();await Promise.resolve();await Promise.resolve();controller.abort();
    await expect(pending).rejects.toMatchObject({name:'AbortError'});expect(signal!.aborted).toBe(true);expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('aborts rate-limit backoff without sending another POST',async()=>{
    const fetchMock=vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response('{"error":"busy"}',{status:429,headers:{'retry-after':'8'}}));
    const controller=new AbortController();const pending=http.post('/api/articles/search',{query:'needle'},{signal:controller.signal});
    await new Promise(r=>setTimeout(r,0));controller.abort();
    await expect(pending).rejects.toMatchObject({name:'AbortError'});expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('does not replay a paid summary POST after a provider quota response when retry is disabled',async()=>{
    const fetchMock=vi.spyOn(globalThis,'fetch').mockResolvedValue(fakeResponse({ok:false,status:429,body:'{"error":"Provider quota exhausted"}'}));
    await expect(http.post('/api/stories/summarize-youtube',{article_id:'owned'},{retry:false})).rejects.toMatchObject({status:429});
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("downloads private file bytes without converting them to text", async () => {
    const blob = new Blob([new Uint8Array([0, 255, 1])]);
    const text = vi.fn();
    vi.spyOn(globalThis, "fetch").mockResolvedValue({ok:true,status:200,blob:async()=>blob,text} as unknown as Response);
    expect(await http.getBlob("/api/articles/example/attachments/file/download")).toBe(blob);
    expect(text).not.toHaveBeenCalled();
  });

  it("serializes arrays as comma-separated, drops undefined keys, stringifies scalars", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(fakeResponse({ ok: true, status: 200, body: "{}" }));

    await http.get("/api/x", {
      query: { a: 1, tags: ["x", "y"], skip: undefined, ok: true },
    });

    const calledUrl = fetchMock.mock.calls[0][0] as string;
    // VITE_API_URL is unset in tests so API_URL === "" -> path is bare.
    // URLSearchParams encodes the comma joining the array as %2C.
    expect(calledUrl).toBe("/api/x?a=1&tags=x%2Cy&ok=true");
    // Dropped-undefined check, explicit:
    expect(calledUrl).not.toContain("skip");
  });

  it("produces no query string when query is omitted", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(fakeResponse({ ok: true, status: 200, body: "{}" }));

    await http.get("/api/y");

    expect(fetchMock.mock.calls[0][0]).toBe("/api/y");
  });

  it("produces no query string when query is an empty object", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(fakeResponse({ ok: true, status: 200, body: "{}" }));

    await http.get("/api/z", { query: {} });

    expect(fetchMock.mock.calls[0][0]).toBe("/api/z");
  });

  it("uses the request method passed (DELETE) on fetch", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(fakeResponse({ ok: true, status: 200, body: "{}" }));

    await http.del("/api/d");

    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "DELETE" });
  });
});

describe("http error handling (ApiError)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("throws ApiError carrying the HTTP status on a non-2xx response", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      fakeResponse({ ok: false, status: 500, body: "" }),
    );

    await expect(http.get("/api/fail")).rejects.toBeInstanceOf(ApiError);

    // Re-run to inspect the thrown instance's fields.
    let caught: unknown;
    try {
      await http.get("/api/fail");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ApiError);
    if (!(caught instanceof ApiError)) throw caught;
    expect(caught.status).toBe(500);
    expect(caught.name).toBe("ApiError");
    // No parseable error body -> default message "GET /api/fail failed (500)".
    expect(caught.message).toBe("GET /api/fail failed (500)");
    // body is parsed as undefined for an empty response text.
    expect(caught.body).toBeUndefined();
  });

  it("uses the parsed JSON error field as the ApiError message and stores parsed body", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      fakeResponse({ ok: false, status: 422, body: JSON.stringify({ error: "boom" }) }),
    );

    let caught: unknown;
    try {
      await http.post("/api/v", { foo: 1 });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ApiError);
    if (!(caught instanceof ApiError)) throw caught;
    expect(caught.status).toBe(422);
    expect(caught.message).toBe("boom");
    expect(caught.body).toEqual({ error: "boom" });
  });

  it("returns the parsed JSON body on a 2xx response", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      fakeResponse({ ok: true, status: 200, body: JSON.stringify({ hello: "world" }) }),
    );

    const result = await http.get<{ hello: string }>("/api/ok");
    expect(result).toEqual({ hello: "world" });
  });
});

describe("article list request deadlines",()=>{
  it("aborts a stalled list instead of retrying indefinitely",async()=>{
    vi.useFakeTimers();
    try {
      const fetchMock=vi.spyOn(globalThis,"fetch").mockImplementation((_url,opts)=>new Promise((_resolve,reject)=>{
        opts?.signal?.addEventListener("abort",()=>reject(new DOMException("Aborted","AbortError")));
      }));
      const result=expect(http.get("/api/articles",{timeoutMs:25000})).rejects.toMatchObject({status:408});
      await vi.advanceTimersByTimeAsync(25001);await result;
      expect(fetchMock).toHaveBeenCalledOnce();
    } finally {vi.useRealTimers();vi.restoreAllMocks();}
  });
});

describe("MFA denials during parallel session requests", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.mocked(getIdToken).mockResolvedValue(null); });
  it("notifies the gate when the denied request still belongs to the current token", async () => {
    vi.mocked(getIdToken).mockResolvedValue("current-test-token");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(fakeResponse({ ok: false, status: 403, body: '{"code":"MFA_REQUIRED"}' }));
    const dispatch = vi.spyOn(window, "dispatchEvent");
    await expect(http.get("/api/articles")).rejects.toMatchObject({ status: 403 });
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "goodbrief:mfa-required" }));
  });
  it("still rejects an old-token request without relocking the reauthenticated session", async () => {
    vi.mocked(getIdToken).mockResolvedValueOnce("old-test-token").mockResolvedValue("new-test-token");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(fakeResponse({ ok: false, status: 403, body: '{"code":"MFA_REQUIRED"}' }));
    const dispatch = vi.spyOn(window, "dispatchEvent");
    await expect(http.get("/api/articles")).rejects.toMatchObject({ status: 403 });
    expect(dispatch).not.toHaveBeenCalled();
  });
});
