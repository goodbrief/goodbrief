import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/firebase-auth", () => ({ getIdToken: vi.fn(async () => "user-token") }));
import { reconcileRecapAudio } from "./recapAudio";

const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
describe("recap audio reconciliation through the real HTTP client", () => {
  let fetchMock: ReturnType<typeof vi.fn<(url: RequestInfo | URL, opts?: RequestInit) => Promise<Pick<Response, "ok" | "text">>>>;
  let controller: AbortController;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    controller = new AbortController();
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });
  const run = (start = true) => reconcileRecapAudio("recap", { kind:"read_aloud", start, signal: controller.signal });

  it("accepts saved audio and sends one authenticated POST", async () => {
    fetchMock.mockResolvedValue(response({kind:"read_aloud",ready:true}));
    expect(await run()).toEqual({ state: "ready" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]).toMatchObject(["/api/digests/recap/generate-audio", { method: "POST", body: JSON.stringify({kind:"read_aloud"}), headers: { Authorization: "Bearer user-token" } }]);
  });
  it.each(["network", "body", "gateway", "malformed", "empty"])("recovers persisted success after %s failure", async (mode) => {
    if (mode === "network") fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    else if (mode === "body") fetchMock.mockResolvedValueOnce({ ok: true, text: async () => { throw new TypeError("body lost"); } });
    else if (mode === "gateway") fetchMock.mockResolvedValueOnce(new Response("gateway", { status: 504 }));
    else if (mode === "malformed") fetchMock.mockResolvedValueOnce(new Response("not json"));
    else fetchMock.mockResolvedValueOnce(response({}));
    fetchMock.mockResolvedValueOnce(response({audio:[{kind:"read_aloud",ready:true}]}));
    expect(await run()).toEqual({ state: "ready" });
    expect(fetchMock.mock.calls.map(([, opts]) => opts.method)).toEqual(["POST", "GET"]);
  });
  it("shows a persisted discussion failure even when read-aloud is ready", async () => {
    fetchMock.mockResolvedValueOnce(response({ audio: [
      {kind:"read_aloud",ready:true},
      {kind:"discussion",ready:false,in_progress:false,failure:"Discussion script did not pass factual review."},
    ] }));
    expect(await reconcileRecapAudio("recap", {kind:"discussion",start:false,signal:controller.signal}))
      .toEqual({state:"failed",message:"Discussion script did not pass factual review."});
    expect(fetchMock.mock.calls.map(([,opts])=>opts.method)).toEqual(["GET"]);
  });
  it("waits beyond the old 90-second limit on a 409, without restarting", async () => {
    fetchMock.mockResolvedValueOnce(response({ in_progress: true }, 409));
    for (let i = 0; i < 13; i++) fetchMock.mockResolvedValueOnce(response({audio:[{kind:"read_aloud",in_progress:true}]}));
    fetchMock.mockResolvedValueOnce(response({audio:[{kind:"read_aloud",ready:true}]}));
    const result = run();
    await vi.advanceTimersByTimeAsync(130_000);
    expect(await result).toEqual({ state: "ready" });
    expect(fetchMock.mock.calls.filter(([, opts]) => opts.method === "POST")).toHaveLength(1);
  });
  it("does not replay rate-limited POSTs", async () => {
    fetchMock.mockResolvedValueOnce(response({ error: "Rate limited" }, 429));
    fetchMock.mockResolvedValueOnce(response({audio:[{kind:"read_aloud",in_progress:false}]}));
    expect(await run()).toEqual({ state: "failed", message: "Rate limited" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it("only reports an explicit server failure after checking saved state", async () => {
    fetchMock.mockResolvedValueOnce(response({ error: "Provider rejected generation", generation_failed: true }, 500));
    fetchMock.mockResolvedValueOnce(response({audio:[{kind:"read_aloud",in_progress:false}]}));
    expect(await run()).toEqual({ state: "failed", message: "Provider rejected generation" });
  });
  it("saved success wins even over an explicit failure response", async () => {
    fetchMock.mockResolvedValueOnce(response({ error: "DB response lost", generation_failed: true }, 500));
    fetchMock.mockResolvedValueOnce(response({audio:[{kind:"read_aloud",ready:true}]}));
    expect(await run()).toEqual({ state: "ready" });
  });
  it("unknown POST outcome stays unconfirmed, not failed or retried", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    fetchMock.mockResolvedValueOnce(response({audio:[{kind:"read_aloud",in_progress:false}]}));
    expect(await run()).toEqual({ state: "unconfirmed" });
  });
  it("reopening/checking status is read-only and allows an explicit retry after idle", async () => {
    fetchMock.mockResolvedValue(response({audio:[{kind:"read_aloud",in_progress:false}]}));
    expect(await run(false)).toEqual({ state: "idle" });
    expect(fetchMock.mock.calls[0][1].method).toBe("GET");
  });
  it("bounds failed status reads and does not claim generation failed", async () => {
    fetchMock.mockRejectedValue(new TypeError("offline"));
    const result = run(false);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await result).toEqual({ state: "unconfirmed" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
  it("keeps status unknown against an older API without the status field", async () => {
    fetchMock.mockResolvedValue(response({}));
    expect(await run(false)).toEqual({ state: "unconfirmed" });
  });
  it("stops polling on unmount and suppresses late results", async () => {
    fetchMock.mockResolvedValue(response({audio:[{kind:"read_aloud",in_progress:true}]}));
    const result = run(false);
    await vi.advanceTimersByTimeAsync(1);
    controller.abort();
    expect(await result).toEqual({ state: "unconfirmed" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("does not poll hidden tabs and resumes on visibility", async () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    fetchMock.mockResolvedValue(response({audio:[{kind:"read_aloud",ready:true}]}));
    const result = run(false);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(fetchMock).not.toHaveBeenCalled();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await result).toEqual({ state: "ready" });
  });
  it.each([["read_aloud", 31, 25], ["discussion", 75, 70]] as const)(
    "observes a renewed %s lease through expiry without replaying generation", async (kind, lease, work) => {
      const started = Date.now();
      const expires = started + (lease + work) * 60_000;
      const failure = "Audio generation stopped. Please try again.";
      fetchMock.mockImplementation(async () => {
        const live = Date.now() <= expires;
        return response({ audio: [{ kind, ready: false, in_progress: live, failure: live ? null : failure }] });
      });
      const result = reconcileRecapAudio("recap", { kind, start: false, signal: controller.signal });
      await vi.advanceTimersByTimeAsync(expires - started + 10_000);
      expect(await result).toEqual({ state: "failed", message: failure });
      expect(fetchMock.mock.calls.every(([, opts]) => opts.method === "GET")).toBe(true);
    },
  );
  it("watches queued background discussions through the 75-minute background lease window", async () => {
    fetchMock.mockResolvedValueOnce(response({ kind: "discussion", ready: false, in_progress: true, queued: true }, 202));
    let polls = 0;
    fetchMock.mockImplementation(async () => {
      polls++;
      // Finishes after 40 minutes (well past the 31-minute read-aloud window).
      return response({ audio: [{ kind: "discussion", ready: polls >= 240, in_progress: polls < 240 }] });
    });
    const result = reconcileRecapAudio("recap", { kind: "discussion", start: true, signal: controller.signal });
    await vi.advanceTimersByTimeAsync(45 * 60_000);
    expect(await result).toEqual({ state: "ready" });
    expect(fetchMock.mock.calls.filter(([, opts]) => opts.method === "POST")).toHaveLength(1);
  });
  it("bounds a persistently live discussion without inventing a failure", async () => {
    fetchMock.mockImplementation(async () => response({ audio: [{ kind: "discussion", in_progress: true }] }));
    const result = reconcileRecapAudio("recap", { kind: "discussion", start: false, signal: controller.signal });
    await vi.advanceTimersByTimeAsync(145 * 60_000 + 10_000);
    expect(await result).toEqual({ state: "unconfirmed" });
    expect(fetchMock).toHaveBeenCalledTimes(872);
  });
  it("bounds stalled response bodies as well as headers and reconciles", async () => {
    fetchMock.mockImplementationOnce(async (_url, opts) => ({
      ok: true,
      text: () => new Promise((_resolve, reject) => opts.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")))),
    }));
    fetchMock.mockResolvedValueOnce(response({audio:[{kind:"read_aloud",ready:true}]}));
    const result = run();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(await result).toEqual({ state: "ready" });
  });
});
