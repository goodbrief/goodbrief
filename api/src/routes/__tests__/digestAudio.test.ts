import type { Context, Next } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { internalRequestOwner } from "../../lib/internalUserRequest.js";
const mocks = vi.hoisted(() => ({
  one: vi.fn(),
  query: vi.fn(),
  rows: vi.fn(),
  generate: vi.fn(),
  log: vi.fn(),
  isJob: false,
  dispatch: vi.fn(),
}));
vi.mock("../../lib/db.js", () => ({ queryOne: mocks.one, query: mocks.query, queryRows: mocks.rows, getPool: () => ({query:async()=>({rows:[]})}) }));
vi.mock("../../lib/tts.js", () => ({ generateEpisode: mocks.generate }));
vi.mock("../../lib/errorLogger.js", () => ({ logError: mocks.log }));
vi.mock("../../lib/recapJobs.js", () => ({ isRecapJob: () => mocks.isJob, dispatchRecapJob: mocks.dispatch }));
vi.mock("../../middleware/auth.js", () => ({ requireAuth: async (c: Context, next: Next) => {
  const internal = internalRequestOwner(c.req.raw);
  if (internal) { c.set("userId", internal); await next(); return; }
  if (!c.req.header("Authorization")) return c.json({ error: "Unauthorized" }, 401);
  c.set("userId", "alice"); await next();
} }));
import { digestsRoutes } from "../digests.js";
import { RECAP_BACKGROUND_WORK_MS } from "../../lib/recapExecution.js";
import { TtsInputBudgetError } from "../../lib/ttsAudio.js";
import { runRecapJob } from "../../scripts/runRecapJob.js";
const app = new Hono().route("/api/digests", digestsRoutes);
const headers = { Authorization: "Bearer user" };
const digest = { id: "digest", user_id: "alice", digest_type: "evening", content: '{"text":"Recap"}', created_at: "2026-10-23", recordings: [] };
const discussionEdition = {
  model: "gemini-4-neon",
  audio: {
    formats: [
      { kind: "read_aloud", enabled: true, prompt: "", hosts: [{ name: "Narrator", role: "Reader", voice: "" }], section_order: [], coverage_target: 100 },
      {
        kind: "discussion",
        enabled: true,
        prompt: "Discuss each section clearly.",
        hosts: [
          { name: "Mara", role: "Lead", voice: "VoiceA" },
          { name: "Devon", role: "Analyze", voice: "VoiceB" },
        ],
        section_order: [],
        coverage_target: 85,
      },
    ],
    pronunciations: [],
  },
};
const lease = "2026-10-24 12:00:00.123456+00";
const post = (body:unknown={kind:"read_aloud"}) => app.request("/api/digests/digest/generate-audio", { method: "POST", headers,body:JSON.stringify(body) });
describe("recap audio generation lifecycle", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.isJob = false;
    mocks.dispatch.mockResolvedValue(true);
    mocks.query.mockResolvedValue({ rowCount: 1 });
    mocks.generate.mockResolvedValue({ audioUrl: "stored.wav", durationSeconds: 90, fileSize: 100 });
  });
  afterEach(() => vi.unstubAllEnvs());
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
  it("uses a 31-minute owner-scoped lease for read-aloud, saves before success and fences release", async () => {
    mocks.one.mockResolvedValueOnce(digest).mockResolvedValueOnce({ lease }).mockResolvedValueOnce({ id: "digest" });
    const result = await post();
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    expect(await result.json()).toMatchObject({ ready:true,kind:"read_aloud" });
    expect(mocks.one.mock.calls[1][0]).toContain("interval '31 minutes'");
    expect(mocks.one.mock.calls[1][0]).toContain("interval '75 minutes'");
    expect(mocks.one.mock.calls[1][0]).toContain("user_id = $2");
    expect(mocks.one.mock.calls[2][1]).toEqual(["digest", "alice", "read_aloud", lease, "stored.wav", 90, 100]);
    expect(mocks.one.mock.calls[2][0]).toContain("started_at = $4::timestamptz");
  });
  it("renews the fenced lease on checkLease and stops writes when renewal fails", async () => {
    const renewed = "2026-10-24 12:15:00.654321+00";
    mocks.one
      .mockResolvedValueOnce(digest)
      .mockResolvedValueOnce({ lease })
      .mockResolvedValueOnce({ lease: renewed })
      .mockResolvedValueOnce({ id: "digest" });
    mocks.generate.mockImplementationOnce(async ({ checkLease }) => {
      await checkLease();
      return { audioUrl: "stored.wav", durationSeconds: 90, fileSize: 100 };
    });
    expect((await post()).status).toBe(200);
    expect(mocks.one.mock.calls[2][0]).toContain("UPDATE recap_audio");
    expect(mocks.one.mock.calls[2][0]).toContain("SET started_at = now()");
    expect(mocks.one.mock.calls[2][1]).toEqual(["digest", "alice", "read_aloud", lease]);
    expect(mocks.one.mock.calls[3][1]).toEqual(["digest", "alice", "read_aloud", renewed, "stored.wav", 90, 100]);

    mocks.one.mockReset()
      .mockResolvedValueOnce(digest)
      .mockResolvedValueOnce({ lease })
      .mockResolvedValueOnce(null);
    mocks.generate.mockImplementationOnce(async ({ checkLease }) => {
      await checkLease();
      return { audioUrl: "stored.wav", durationSeconds: 90, fileSize: 100 };
    });
    const lost = await post();
    expect(lost.status).toBe(422);
    expect(await lost.json()).toMatchObject({ generation_failed: true, error: expect.stringContaining("lease expired") });
  });
  it("queues reasoning-model discussions to the background worker while keeping read-aloud in-request", async () => {
    vi.stubEnv("RECAP_BACKGROUND_ENABLED", "true");
    const reasoningDigest = { ...digest, edition: discussionEdition };
    mocks.one
      .mockResolvedValueOnce(reasoningDigest)
      .mockResolvedValueOnce({ lease })
      .mockResolvedValueOnce({ state: {} })
      .mockResolvedValueOnce({ user_id: "alice" });
    const queued = await post({ kind: "discussion" });
    expect(queued.status).toBe(202);
    expect(await queued.json()).toMatchObject({ kind: "discussion", ready: false, in_progress: true, queued: true, submission_confirmed: true });
    expect(mocks.generate).not.toHaveBeenCalled();
    expect(mocks.dispatch).toHaveBeenCalledWith(expect.objectContaining({ userId: "alice", type: "_audio_digest_discussion" }));

    // Read-aloud stays on its in-request path even when the edition uses a reasoning model.
    mocks.dispatch.mockClear();
    mocks.one.mockResolvedValueOnce(reasoningDigest).mockResolvedValueOnce({ lease }).mockResolvedValueOnce({ id: "digest" });
    const readAloud = await post({ kind: "read_aloud" });
    expect(readAloud.status).toBe(200);
    expect(mocks.generate).toHaveBeenCalledTimes(1);
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });
  it("blocks reasoning-model discussion cleanly when background workers are unavailable", async () => {
    vi.stubEnv("RECAP_BACKGROUND_ENABLED", "false");
    mocks.one.mockResolvedValueOnce({ ...digest, edition: { ...discussionEdition, model: null }, default_model: "gemini-4-neon" });
    const res = await post({ kind: "discussion" });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ generation_failed: true, error: expect.stringContaining("background worker is unavailable") });
    expect(mocks.one).toHaveBeenCalledTimes(1);
    expect(mocks.generate).not.toHaveBeenCalled();
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });
  it("rejects impossible discussion section coverage before claiming a lease or dispatching a background job", async () => {
    vi.stubEnv("RECAP_BACKGROUND_ENABLED", "true");
    const manySections = Array.from({ length: 48 }, (_, i) => `## Section ${i + 1}\n- Entry ${i + 1}.`).join("\n");
    mocks.one.mockResolvedValueOnce({ ...digest, content: JSON.stringify({ text: manySections }), edition: discussionEdition });
    const res = await post({ kind: "discussion" });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ generation_failed: true, error: expect.stringContaining("exceeds the 40-turn limit") });
    expect(mocks.one).toHaveBeenCalledTimes(1);
    expect(mocks.dispatch).not.toHaveBeenCalled();
    expect(mocks.generate).not.toHaveBeenCalled();
  });
  it("rejects missing, unknown, disabled, extra or worker fields on HTTP API before spending", async()=>{
    for(const body of [
      {},
      {kind:"fake"},
      {kind:"discussion",owner:"other"},
      {kind:"discussion",workerToken:"00000000-0000-4000-8000-000000000001",workerLease:lease},
    ]) expect((await post(body)).status).toBe(400);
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
    expect(mocks.one.mock.calls[0][0]).toContain("interval '75 minutes'");
  });
  it("worker executes a queued discussion audio job only with a live owned queued lease and stops on expiry", async () => {
    const token = "00000000-0000-4000-8000-000000000001";
    const refreshedLease = "2026-10-24 12:01:00.000000+00";
    const reasoningDigest = { ...digest, edition: discussionEdition };
    mocks.isJob = true;
    vi.stubEnv("RECAP_JOB_USER", "alice");
    vi.stubEnv("RECAP_JOB_TYPE", "_audio_digest_discussion");
    vi.stubEnv("RECAP_JOB_TOKEN", token);

    // No live owned queued lease -> skips cleanly with zero work.
    mocks.one.mockResolvedValueOnce(null);
    await runRecapJob();
    expect(mocks.generate).not.toHaveBeenCalled();

    // Live owned queued lease, but expired recap_audio lease -> fails before spending and releases profile state.
    mocks.one
      .mockResolvedValueOnce({ request: { jobKind: "audio", digestId: "digest", kind: "discussion", audioLease: lease } })
      .mockResolvedValueOnce({ state: {} }) // attachRecapLease
      .mockResolvedValueOnce(reasoningDigest)
      .mockResolvedValueOnce(null) // recap_audio lease expired
      .mockResolvedValueOnce({ user_id: "alice" }); // releaseRecapRecovery
    await expect(runRecapJob()).rejects.toThrow("Recap audio execution did not complete");
    expect(mocks.generate).not.toHaveBeenCalled();

    // Live owned queued lease + live recap_audio lease -> runs once with background work deadline and releases profile state.
    mocks.one.mockReset()
      .mockResolvedValueOnce({ request: { jobKind: "audio", digestId: "digest", kind: "discussion", audioLease: lease } })
      .mockResolvedValueOnce({ state: {} }) // attachRecapLease
      .mockResolvedValueOnce(reasoningDigest)
      .mockResolvedValueOnce({ lease: refreshedLease }) // refresh recap_audio lease
      .mockResolvedValueOnce({ id: "digest" }) // save audio
      .mockResolvedValueOnce({ user_id: "alice" }); // releaseRecapRecovery
    const before = Date.now();
    await runRecapJob();
    expect(mocks.generate).toHaveBeenCalledTimes(1);
    expect(mocks.generate.mock.calls[0][0].deadlineMs).toBeGreaterThanOrEqual(before + RECAP_BACKGROUND_WORK_MS - 5_000);
    expect(mocks.one.mock.calls[0][0]).toContain("approved=true");
    expect(mocks.one.mock.calls[0][0]).toContain("dispatch'='queued'");
    expect(mocks.one.mock.calls[4][1]).toEqual(["digest", "alice", "discussion", refreshedLease, "stored.wav", 90, 100]);
    expect(mocks.one.mock.calls[5][0]).toContain("SET recap_generation_state=CASE");
  });
});
