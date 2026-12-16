import type { Pool } from "pg";
import type { Context, Next } from "hono";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
import { Hono } from "hono";
import { internalRequestOwner } from "../../lib/internalUserRequest.js";
const url = process.env.MCP_TEST_DATABASE_URL;
const state = vi.hoisted(() => ({ pool: null as Pool | null, generate: vi.fn(), dispatch: vi.fn() }));
vi.mock("../../lib/db.js", () => ({
  getPool: () => state.pool,
  query: (sql: string, args: unknown[]) => state.pool.query(sql, args),
  queryOne: async (sql: string, args: unknown[]) => (await state.pool.query(sql, args)).rows[0] || null,
  queryRows: async (sql: string, args: unknown[]) => (await state.pool.query(sql, args)).rows,
}));
vi.mock("../../lib/tts.js", () => ({ generateEpisode: state.generate }));
vi.mock("../../lib/errorLogger.js", () => ({ logError: vi.fn() }));
vi.mock("../../lib/recapJobs.js", async (original) => ({
  ...(await original<typeof import("../../lib/recapJobs.js")>()),
  dispatchRecapJob: state.dispatch,
}));
vi.mock("../../middleware/auth.js", () => ({ requireAuth: async (c: Context, next: Next) => {
  c.set("userId", internalRequestOwner(c.req.raw) || c.req.header("Authorization") || "alice"); await next();
} }));
import { digestsRoutes } from "../digests.js";
import { speechNormalizer } from "../../recapAudio/speech.js";
import { readRecapStatus } from "../../lib/recapStatus.js";
import { RECAP_BACKGROUND_WORK_MS } from "../../lib/recapExecution.js";
import { runRecapJob } from "../../scripts/runRecapJob.js";
const app = new Hono().route("/digests", digestsRoutes);
const digestId = "00000000-0000-4000-8000-000000000010";
const post = (user = "alice",kind="read_aloud") => app.request(`/digests/${digestId}/generate-audio`, { method: "POST", headers: { Authorization: user,"Content-Type":"application/json" },body:JSON.stringify({kind}) });
const audio = { audioUrl: "stored.wav", durationSeconds: 90, fileSize: 100 };

describe.skipIf(!url)("audio leases against disposable PostgreSQL", () => {
  useBaselineDatabase(url, db => { state.pool = db; });
  beforeAll(async () => {
    await state.pool.query("INSERT INTO profiles(user_id, approved) VALUES ('alice', true), ('bob', false)");
  });
  beforeEach(async () => {
    state.generate.mockReset().mockResolvedValue(audio);
    state.dispatch.mockReset().mockResolvedValue(true);
    await state.pool.query("TRUNCATE digests, recap_editions CASCADE");
    await state.pool.query("UPDATE profiles SET recap_generation_state = '{}'::jsonb");
    await state.pool.query("INSERT INTO digests(id,user_id,digest_type,content,period_start,period_end) VALUES($1,'alice','evening','{\"text\":\"Recap\"}',now(),now())", [digestId]);
  });
  afterEach(() => vi.unstubAllEnvs());
  it("persists success using the exact timestamp and returns status without the lease", async () => {
    expect((await post()).status).toBe(200);
    const { dictionary } = state.generate.mock.calls[0][0];
    expect(dictionary).toHaveLength(68);
    expect(speechNormalizer(dictionary)("The CEO of an AI startup in the US led an IPO.")).toBe(
      "The C E O of an A I startup in the U S led an I P O.",
    );
    const response = await app.request(`/digests/${digestId}`);
    expect(await response.json()).toMatchObject({ audio: [{kind:"read_aloud",ready:true,in_progress:false}] });
    const row = (await state.pool.query("SELECT * FROM recap_audio")).rows[0];
    expect(row.started_at).toBeNull();
    expect(row.audio_url).toBe("stored.wav");
  });
  it("cannot read or generate another user's audio", async () => {
    expect((await post("bob")).status).toBe(404);
    expect((await app.request(`/digests/${digestId}`, { headers: { Authorization: "bob" } })).status).toBe(404);
    expect(state.generate).not.toHaveBeenCalled();
  });
  it("protects a long-running lease and recovers a stale one", async () => {
    await state.pool.query("INSERT INTO recap_audio(digest_id,kind,started_at) SELECT id,'read_aloud',NOW()-INTERVAL '10 minutes' FROM digests");
    expect((await post()).status).toBe(409);
    expect(state.generate).not.toHaveBeenCalled();
    await state.pool.query("UPDATE recap_audio SET started_at=NOW()-INTERVAL '32 minutes'");
    expect((await post()).status).toBe(200);
    expect(state.generate).toHaveBeenCalledTimes(1);
  });
  it("a second concurrent request cannot generate duplicate audio", async () => {
    let finish!: (value: typeof audio) => void;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    state.generate.mockImplementationOnce(() => { entered(); return new Promise((resolve) => { finish = resolve; }); });
    const first = post();
    await started;
    expect((await post()).status).toBe(409);
    expect(state.generate).toHaveBeenCalledTimes(1);
    finish(audio);
    expect((await first).status).toBe(200);
  });
  it("a late request cannot overwrite or clear a newer lease", async () => {
    state.generate.mockImplementationOnce(async () => {
      await state.pool.query("UPDATE recap_audio SET started_at=NOW()+INTERVAL '1 second'");
      return audio;
    });
    expect((await post()).status).toBe(409);
    const row = (await state.pool.query("SELECT * FROM recap_audio")).rows[0];
    expect(row.audio_url).toBeNull();
    expect(row.started_at).not.toBeNull();
  });
  it("renews a live lease during long work and stops writes after lease loss or expiry", async () => {
    state.generate.mockImplementationOnce(async ({ checkLease }) => {
      await state.pool.query("UPDATE recap_audio SET started_at=NOW()+INTERVAL '1 second'");
      await checkLease();
      return audio;
    });
    const lost = await post();
    expect(lost.status).toBe(422);
    expect(await lost.json()).toMatchObject({ generation_failed: true, error: expect.stringContaining("lease expired") });
    const rowAfterLoss = (await state.pool.query("SELECT audio_url, started_at, failure FROM recap_audio")).rows[0];
    expect(rowAfterLoss.audio_url).toBeNull();
    expect(rowAfterLoss.started_at).not.toBeNull();
    expect(rowAfterLoss.failure).toBeNull();

    await state.pool.query("TRUNCATE recap_audio");
    state.generate.mockImplementationOnce(async ({ checkLease }) => {
      const before = (await state.pool.query("SELECT started_at FROM recap_audio")).rows[0].started_at;
      await new Promise((resolve) => setTimeout(resolve, 15));
      await checkLease();
      const after = (await state.pool.query("SELECT started_at FROM recap_audio")).rows[0].started_at;
      expect(after.getTime()).toBeGreaterThan(before.getTime());
      return audio;
    });
    expect((await post()).status).toBe(200);
    expect((await state.pool.query("SELECT audio_url FROM recap_audio")).rows[0].audio_url).toBe("stored.wav");
  });
  it("queues reasoning-model discussion to the existing background job and executes it only with a live owned queued lease", async () => {
    vi.stubEnv("RECAP_BACKGROUND_ENABLED", "true");
    await state.pool.query("UPDATE digests SET digest_type = 'topic_panel'");
    const configuredAudio = {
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
    };
    await state.pool.query(
      `INSERT INTO recap_editions (user_id, key, label, enabled, email_enabled, period_mode, deduplicate, model, audio)
       VALUES ('alice', 'topic_panel', 'Topic panel', true, false, 'default', false, 'gemini-4-neon', $1::jsonb)`,
      [JSON.stringify(configuredAudio)],
    );

    // Read-aloud on the same reasoning edition still runs in-request.
    expect((await post("alice", "read_aloud")).status).toBe(200);
    expect(state.generate).toHaveBeenCalledTimes(1);
    expect(state.dispatch).not.toHaveBeenCalled();

    // Discussion queues to the background worker without calling generateEpisode in-request.
    state.generate.mockClear();
    const queued = await post("alice", "discussion");
    expect(queued.status).toBe(202);
    expect(await queued.json()).toMatchObject({ kind: "discussion", ready: false, in_progress: true, queued: true });
    expect(state.generate).not.toHaveBeenCalled();
    expect(state.dispatch).toHaveBeenCalledTimes(1);
    const jobLease = state.dispatch.mock.calls[0][0];
    expect(jobLease).toMatchObject({ userId: "alice", type: `_audio_${digestId}_discussion` });

    // Background audio job keys do not pollute text-recap status reads.
    const textStatus = await readRecapStatus("alice", async (sql, args) => (await state.pool.query(sql, args)).rows);
    expect(textStatus.runs).toEqual([]);

    // Discussion stays live at 45 minutes (75-minute background lease).
    await state.pool.query("UPDATE recap_audio SET started_at = NOW() - INTERVAL '45 minutes' WHERE kind = 'discussion'");
    const midStatus = await (await app.request(`/digests/${digestId}`)).json();
    expect(midStatus.audio).toContainEqual({ kind: "discussion", ready: false, in_progress: true, failure: null });
    expect((await post("alice", "discussion")).status).toBe(409);

    // Restore the queued audioLease timestamp so the worker's fence matches, then test worker guards.
    const savedState = (await state.pool.query("SELECT recap_generation_state->$1 AS s FROM profiles WHERE user_id='alice'", [jobLease.type])).rows[0].s;
    await state.pool.query("UPDATE recap_audio SET started_at = $1::timestamptz WHERE kind = 'discussion'", [savedState.jobRequest.audioLease]);

    vi.stubEnv("CLOUD_RUN_JOB", "goodbrief-recap-worker");
    vi.stubEnv("RECAP_JOB_TYPE", jobLease.type);

    // Wrong owner / unapproved user skips without work.
    vi.stubEnv("RECAP_JOB_USER", "bob");
    vi.stubEnv("RECAP_JOB_TOKEN", jobLease.token);
    await runRecapJob();
    expect(state.generate).not.toHaveBeenCalled();

    // Wrong token skips without work.
    vi.stubEnv("RECAP_JOB_USER", "alice");
    vi.stubEnv("RECAP_JOB_TOKEN", "00000000-0000-4000-8000-000000000099");
    await runRecapJob();
    expect(state.generate).not.toHaveBeenCalled();

    // Expired queued lease skips without work.
    vi.stubEnv("RECAP_JOB_TOKEN", jobLease.token);
    await state.pool.query(
      `UPDATE profiles SET recap_generation_state = jsonb_set(recap_generation_state, ARRAY[$1::text, 'until'], to_jsonb((now() - interval '1 second')::text)) WHERE user_id = 'alice'`,
      [jobLease.type],
    );
    await runRecapJob();
    expect(state.generate).not.toHaveBeenCalled();

    // Restore live queued lease, then verify an expired (>75 min) recap_audio lease stops writes before spending.
    await state.pool.query(
      `UPDATE profiles SET recap_generation_state = jsonb_set(recap_generation_state, ARRAY[$1::text, 'until'], to_jsonb((now() + interval '75 minutes')::text)) WHERE user_id = 'alice'`,
      [jobLease.type],
    );
    await state.pool.query("UPDATE recap_audio SET started_at = NOW() - INTERVAL '76 minutes' WHERE kind = 'discussion'");
    await expect(runRecapJob()).rejects.toThrow("Recap audio execution did not complete");
    expect(state.generate).not.toHaveBeenCalled();
    expect((await state.pool.query("SELECT audio_url FROM recap_audio WHERE kind = 'discussion'")).rows[0].audio_url).toBeNull();
    expect((await state.pool.query("SELECT recap_generation_state FROM profiles WHERE user_id='alice'")).rows[0].recap_generation_state).toEqual({});

    // Re-queue cleanly from the HTTP API, then verify a live owned queued lease runs once in the worker and cleans up profile state.
    vi.stubEnv("CLOUD_RUN_JOB", "");
    state.dispatch.mockClear();
    const requeued = await post("alice", "discussion");
    expect(requeued.status).toBe(202);
    const freshLease = state.dispatch.mock.calls[0][0];
    vi.stubEnv("CLOUD_RUN_JOB", "goodbrief-recap-worker");
    vi.stubEnv("RECAP_JOB_TOKEN", freshLease.token);
    const beforeRun = Date.now();
    await runRecapJob();
    expect(state.generate).toHaveBeenCalledTimes(1);
    expect(state.generate.mock.calls[0][0].deadlineMs).toBeGreaterThanOrEqual(beforeRun + RECAP_BACKGROUND_WORK_MS - 5_000);
    const afterStatus = await (await app.request(`/digests/${digestId}`)).json();
    expect(afterStatus.audio).toContainEqual({ kind: "discussion", ready: true, in_progress: false, failure: null });
    expect((await state.pool.query("SELECT recap_generation_state FROM profiles WHERE user_id='alice'")).rows[0].recap_generation_state).toEqual({});

    // Replaying the same job token skips with zero additional work.
    await runRecapJob();
    expect(state.generate).toHaveBeenCalledTimes(1);
  });
  it("keeps discussion disabled until configured, then keeps both formats independent", async () => {
    await state.pool.query("UPDATE digests SET digest_type = 'topic_panel'");
    const unconfigured = await (await app.request("/digests/" + digestId)).json();
    expect(unconfigured.audio).toEqual([{ kind: "read_aloud", ready: false, in_progress: false }]);
    expect((await post("alice", "discussion")).status).toBe(400);

    const configuredAudio = {
      formats: [
        {
          kind: "read_aloud",
          enabled: true,
          prompt: "",
          hosts: [{ name: "Narrator", role: "Reader", voice: "" }],
          section_order: [],
          coverage_target: 100,
        },
        {
          kind: "discussion",
          enabled: true,
          prompt: "Discuss each section clearly.",
          hosts: [
            { name: "Mara", role: "Lead", voice: "VoiceA" },
            { name: "Devon", role: "Analyze", voice: "VoiceB" },
          ],
          section_order: [],
          coverage_target: 75,
        },
      ],
      pronunciations: [],
    };
    await state.pool.query(
      `INSERT INTO recap_editions (user_id, key, label, enabled, email_enabled, period_mode, deduplicate, audio)
       VALUES ('alice', 'topic_panel', 'Topic panel', true, false, 'default', false, $1::jsonb)`,
      [JSON.stringify(configuredAudio)],
    );

    expect((await post()).status).toBe(200);
    state.generate.mockRejectedValueOnce(new Error("private provider detail"));
    expect((await post("alice", "discussion")).status).toBe(502);
    const status = await (await app.request("/digests/" + digestId)).json();
    expect(status.audio).toMatchObject([
      { kind: "read_aloud", ready: true },
      { kind: "discussion", ready: false, failure: expect.stringContaining("failed") },
    ]);
    expect(JSON.stringify(status)).not.toContain("private provider");
    expect((await post("alice", "discussion")).status).toBe(200);
    expect((await post("alice", "discussion")).status).toBe(200);
    expect(state.generate).toHaveBeenCalledTimes(3);
    expect((await state.pool.query("SELECT DISTINCT id FROM recap_audio")).rowCount).toBe(2);
  });
  it("persists owner-bound read state idempotently without changing the recap",async()=>{
    const id="00000000-0000-4000-8000-000000000001";
    await state.pool.query("INSERT INTO digests(id,user_id,content,period_start,period_end) VALUES($1,'alice','Keep report',now(),now())",[id]);
    expect((await state.pool.query("SELECT read_at FROM digests WHERE id=$1",[id])).rows[0].read_at).toBeNull();
    const patch=(owner:string,is_read:boolean)=>app.request(`/digests/${id}/read`,{method:"PATCH",headers:{Authorization:owner,"Content-Type":"application/json"},body:JSON.stringify({is_read})});
    expect((await patch("bob",true)).status).toBe(404);
    const first=await (await patch("alice",true)).json();
    expect(first.read_at).toEqual(expect.any(String));
    expect(await (await patch("alice",true)).json()).toEqual(first);
    expect((await (await app.request(`/digests/${id}`,{headers:{Authorization:"alice"}})).json()).read_at).toBe(first.read_at);
    expect((await patch("bob",false)).status).toBe(404);
    expect(await (await patch("alice",false)).json()).toEqual({id,read_at:null});
    expect((await state.pool.query("SELECT content FROM digests WHERE id=$1",[id])).rows[0].content).toBe("Keep report");
  });
});
