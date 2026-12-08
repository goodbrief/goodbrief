import type { Context, Next } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
const mocks = vi.hoisted(() => ({ one: vi.fn(), query: vi.fn(), rows: vi.fn(), generate: vi.fn(), log: vi.fn() }));
vi.mock("../../lib/db.js", () => ({ queryOne: mocks.one, query: mocks.query, queryRows: mocks.rows, getPool: vi.fn() }));
vi.mock("../../lib/tts.js", () => ({ generateDigestAudio: mocks.generate }));
vi.mock("../../lib/errorLogger.js", () => ({ logError: mocks.log }));
vi.mock("../../middleware/auth.js", () => ({ requireAuth: async (c: Context, next: Next) => {
  if (!c.req.header("Authorization")) return c.json({ error: "Unauthorized" }, 401);
  c.set("userId", "alice"); await next();
} }));
import { digestsRoutes } from "../digests.js";
import { TtsInputBudgetError } from "../../lib/ttsAudio.js";
const app = new Hono().route("/api/digests", digestsRoutes);
const headers = { Authorization: "Bearer user" };
const digest = { id: "digest", user_id: "alice", digest_type: "evening", content: '{"text":"Recap"}', created_at: "2026-10-23", audio_url: null };
const lease = "2026-10-24 12:00:00.123456+00";
const post = () => app.request("/api/digests/digest/generate-audio", { method: "POST", headers });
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
    mocks.one.mockResolvedValueOnce({ ...digest, audio_url: "existing.wav" });
    const result = await post();
    expect(await result.json()).toMatchObject({ audio_url: "existing.wav", already_existed: true });
    expect(mocks.one).toHaveBeenCalledTimes(1);
    expect(mocks.generate).not.toHaveBeenCalled();
  });
  it("uses a 31-minute owner-scoped lease, saves before success and fences release", async () => {
    mocks.one.mockResolvedValueOnce(digest).mockResolvedValueOnce({ lease }).mockResolvedValueOnce({ id: "digest" });
    const result = await post();
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    expect(await result.json()).toMatchObject({ audio_url: "stored.wav" });
    expect(mocks.one.mock.calls[1][0]).toContain("INTERVAL '1860 seconds'");
    expect(mocks.one.mock.calls[1][0]).toContain("user_id = $2");
    expect(mocks.one.mock.calls[2][1]).toEqual(["stored.wav", 90, 100, "digest", "alice", lease]);
    expect(mocks.query.mock.calls.at(-1)[1]).toEqual(["digest", "alice", lease]);
    expect(mocks.query.mock.calls.at(-1)[0]).toContain("audio_generation_started_at = $3::timestamptz");
  });
  it("does not generate or release another active request's lease", async () => {
    mocks.one.mockResolvedValueOnce(digest).mockResolvedValueOnce(null);
    const result = await post();
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({ in_progress: true });
    expect(mocks.generate).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
  });
  it("releases on empty content as well as provider failure", async () => {
    mocks.one.mockResolvedValueOnce({ ...digest, content: "" }).mockResolvedValueOnce({ lease });
    expect((await post()).status).toBe(400);
    expect(mocks.query.mock.calls.at(-1)[1]).toEqual(["digest", "alice", lease]);
    mocks.one.mockResolvedValueOnce(digest).mockResolvedValueOnce({ lease });
    mocks.generate.mockRejectedValueOnce(new Error("Provider rejected request"));
    const result = await post();
    expect(result.status).toBe(500);
    expect(await result.json()).toMatchObject({ generation_failed: true });
    expect(mocks.query.mock.calls.at(-1)[1]).toEqual(["digest", "alice", lease]);
    mocks.one.mockResolvedValueOnce(digest).mockResolvedValueOnce({ lease });
    mocks.generate.mockRejectedValueOnce(new TtsInputBudgetError("narration text exceeds the 120,000-character limit"));
    const overBudget = await post();
    expect(overBudget.status).toBe(400);
    expect(await overBudget.json()).toMatchObject({ generation_failed: true, error: expect.stringContaining("120,000-character limit") });
    expect(mocks.query.mock.calls.at(-1)[1]).toEqual(["digest", "alice", lease]);
  });
  it("never reports saved success when a newer lease superseded this request", async () => {
    mocks.one.mockResolvedValueOnce(digest).mockResolvedValueOnce({ lease }).mockResolvedValueOnce(null);
    const result = await post();
    expect(result.status).toBe(409);
    expect(await result.json()).not.toHaveProperty("audio_url");
  });
  it("status reads are owned and uncached, returning only derived lock status", async () => {
    mocks.one.mockResolvedValueOnce({ id: "digest", audio_url: null, audio_generation_in_progress: true });
    const result = await app.request("/api/digests/digest", { headers });
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    expect(await result.json()).toMatchObject({ audio_generation_in_progress: true });
    expect(mocks.one.mock.calls[0][1]).toEqual(["digest", "alice"]);
    expect(mocks.one.mock.calls[0][0]).toContain("AS audio_generation_in_progress");
    expect(mocks.one.mock.calls[0][0]).toContain("INTERVAL '1860 seconds'");
  });
});
