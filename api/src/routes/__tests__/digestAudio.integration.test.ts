import type { Pool } from "pg";
import type { Context, Next } from "hono";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
import { Hono } from "hono";
const url = process.env.MCP_TEST_DATABASE_URL;
const state = vi.hoisted(() => ({ pool: null as Pool | null, generate: vi.fn() }));
vi.mock("../../lib/db.js", () => ({
  getPool: () => state.pool,
  query: (sql: string, args: unknown[]) => state.pool.query(sql, args),
  queryOne: async (sql: string, args: unknown[]) => (await state.pool.query(sql, args)).rows[0] || null,
  queryRows: async (sql: string, args: unknown[]) => (await state.pool.query(sql, args)).rows,
}));
vi.mock("../../lib/tts.js", () => ({ generateEpisode: state.generate }));
vi.mock("../../lib/errorLogger.js", () => ({ logError: vi.fn() }));
vi.mock("../../middleware/auth.js", () => ({ requireAuth: async (c: Context, next: Next) => {
  c.set("userId", c.req.header("Authorization") || "alice"); await next();
} }));
import { digestsRoutes } from "../digests.js";
import { speechNormalizer } from "../../recapAudio/speech.js";
const app = new Hono().route("/digests", digestsRoutes);
const digestId = "00000000-0000-4000-8000-000000000010";
const post = (user = "alice",kind="read_aloud") => app.request(`/digests/${digestId}/generate-audio`, { method: "POST", headers: { Authorization: user,"Content-Type":"application/json" },body:JSON.stringify({kind}) });
const audio = { audioUrl: "stored.wav", durationSeconds: 90, fileSize: 100 };

describe.skipIf(!url)("audio leases against disposable PostgreSQL", () => {
  useBaselineDatabase(url, db => { state.pool = db; });
  beforeAll(async () => {
    await state.pool.query("INSERT INTO profiles(user_id) VALUES ('alice'), ('bob')");
  });
  beforeEach(async () => {
    state.generate.mockReset().mockResolvedValue(audio);
    await state.pool.query("TRUNCATE digests, recap_editions CASCADE");
    await state.pool.query("INSERT INTO digests(id,user_id,digest_type,content,period_start,period_end) VALUES($1,'alice','evening','{\"text\":\"Recap\"}',now(),now())", [digestId]);
  });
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
