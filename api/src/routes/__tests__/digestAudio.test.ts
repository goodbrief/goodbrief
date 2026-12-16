import type { Context, Next } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
const mocks = vi.hoisted(() => ({ one: vi.fn(), query: vi.fn(), rows: vi.fn(), generate: vi.fn(), log: vi.fn() }));
vi.mock("../../lib/db.js", () => ({ queryOne: mocks.one, query: mocks.query, queryRows: mocks.rows, getPool: () => ({query:async()=>({rows:[]})}) }));
vi.mock("../../lib/tts.js", () => ({ generateEpisode: mocks.generate }));
vi.mock("../../lib/errorLogger.js", () => ({ logError: mocks.log }));
vi.mock("../../middleware/auth.js", () => ({ requireAuth: async (c: Context, next: Next) => {
  if (!c.req.header("Authorization")) return c.json({ error: "Unauthorized" }, 401);
  c.set("userId", "alice"); await next();
} }));
import { digestsRoutes } from "../digests.js";
import { TtsInputBudgetError } from "../../lib/ttsAudio.js";
const app = new Hono().route("/api/digests", digestsRoutes);
const headers = { Authorization: "Bearer user" };
const digest = { id: "digest", user_id: "alice", digest_type: "evening", content: '{"text":"Recap"}', created_at: "2026-10-23", recordings: [] };
const lease = "2026-10-24 12:00:00.123456+00";
const post = (body:unknown={kind:"read_aloud"}) => app.request("/api/digests/digest/generate-audio", { method: "POST", headers,body:JSON.stringify(body) });
describe("recap audio generation lifecycle", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.query.mockResolvedValue({ rowCount: 1 });
    mocks.generate.mockResolvedValue({ audioUrl: "stored.wav", durationSeconds: 90, fileSize: 100 });
  });
  it("requires auth and owned digest before any generation", async () => {
    expect((await app.request("/api/digests/digest/generate-audio", { method: "POST" })).status).toBe(401);
    expect((await post()).status).toBe(404);
    expect(mocks.one.mock.calls[0][1]).toEqual(["digest", "alice"]);
    expect(mocks.generate).not.toHaveBeenCalled();
  });
  it("returns existing saved audio without spending or claiming a lock", async () => {
    mocks.one.mockResolvedValueOnce({ ...digest, recordings:[{kind:"read_aloud",ready:true}] });
    const result = await post();
    expect(await result.json()).toMatchObject({ ready:true, already_existed: true });
    expect(mocks.one).toHaveBeenCalledTimes(1);
    expect(mocks.generate).not.toHaveBeenCalled();
  });
  it("uses a 31-minute owner-scoped lease, saves before success and fences release", async () => {
    mocks.one.mockResolvedValueOnce(digest).mockResolvedValueOnce({ lease }).mockResolvedValueOnce({ id: "digest" });
    const result = await post();
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    expect(await result.json()).toMatchObject({ ready:true,kind:"read_aloud" });
    expect(mocks.one.mock.calls[1][0]).toContain("interval '31 minutes'");
    expect(mocks.one.mock.calls[1][0]).toContain("user_id = $2");
    expect(mocks.one.mock.calls[2][1]).toEqual(["digest", "alice", "read_aloud", lease, "stored.wav", 90, 100]);
    expect(mocks.one.mock.calls[2][0]).toContain("started_at = $4::timestamptz");
  });
  it("rejects missing, unknown, disabled or extra fields before spending", async()=>{
    for(const body of [{},{kind:"fake"},{kind:"discussion",owner:"other"}]) expect((await post(body)).status).toBe(400);
    mocks.one.mockResolvedValueOnce(digest);
    expect((await post({kind:"discussion"})).status).toBe(400);
    expect(mocks.generate).not.toHaveBeenCalled();
  });
  it("does not generate or release another active request's lease", async () => {
    mocks.one.mockResolvedValueOnce(digest).mockResolvedValueOnce(null);
    const result = await post();
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({ in_progress: true });
    expect(mocks.generate).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
  });
  it("checks empty content before locking and fences release on failure", async () => {
    mocks.one.mockResolvedValueOnce({ ...digest, content: "" });
    expect((await post()).status).toBe(400);
    expect(mocks.query).not.toHaveBeenCalled();
    for(const error of [new Error("private provider response"),new TtsInputBudgetError("turn 2 unsafe")]){
      mocks.one.mockResolvedValueOnce(digest).mockResolvedValueOnce({lease});
      mocks.generate.mockRejectedValueOnce(error);
      const result=await post();
      const body=await result.json();
      expect(body.generation_failed).toBe(true);
      expect(body.error).not.toContain("private provider");
      if(error instanceof TtsInputBudgetError) expect(body.error).toContain("turn 2");
      expect(mocks.query.mock.calls.at(-1)[1]).toEqual(["digest","alice","read_aloud",lease,body.error]);
    }
  });
  it("never reports saved success when a newer lease superseded this request", async () => {
    mocks.one.mockResolvedValueOnce(digest).mockResolvedValueOnce({ lease }).mockResolvedValueOnce(null);
    const result = await post();
    expect(result.status).toBe(409);
    expect(await result.json()).not.toHaveProperty("ready");
  });
  it("status reads are owned and uncached, returning only derived lock status", async () => {
    mocks.one.mockResolvedValueOnce({ id: "digest", digest_type:"evening", recordings:[{kind:"read_aloud",in_progress:true}] });
    const result = await app.request("/api/digests/digest", { headers });
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    expect(await result.json()).toMatchObject({ audio:[{kind:"read_aloud",in_progress:true}] });
    expect(mocks.one.mock.calls[0][1]).toEqual(["digest", "alice"]);
    expect(mocks.one.mock.calls[0][0]).toContain("AS recordings");
    expect(mocks.one.mock.calls[0][0]).toContain("interval '31 minutes'");
  });
});
