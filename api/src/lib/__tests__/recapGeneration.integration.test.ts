import type { Pool } from "pg";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
const url = process.env.MCP_TEST_DATABASE_URL;
const state = vi.hoisted(() => ({ pool: null as Pool | null }));
vi.mock("../db.js", () => ({
  query: (sql: string, args: unknown[]) => state.pool.query(sql, args),
  queryOne: async (sql: string, args: unknown[]) => (await state.pool.query(sql, args)).rows[0] || null,
}));
import { claimRecapGeneration, publishRecap, releaseRecapGeneration } from "../recapGeneration.js";

const input = { userId: "alice", type: "morning", content: '{"text":"Briefing"}', periodStart: "2026-10-28T16:00:00Z", periodEnd: "2026-10-29T05:00:00Z", articleCount: 1, customPrompt: null };
describe.skipIf(!url)("daily recap lease and fenced publication with real PostgreSQL", () => {
  useBaselineDatabase(url, db => { state.pool = db; });
  beforeEach(async () => {
    await state.pool.query("TRUNCATE profiles,digests CASCADE");
    await state.pool.query("INSERT INTO profiles(user_id,preferences) VALUES('alice','{\"theme\":\"swiss\"}'),('bob','{}')");
  });
  it("admits one concurrent generation, while other users and recap types remain independent", async () => {
    const claims = await Promise.all([claimRecapGeneration("alice", "morning"), claimRecapGeneration("alice", "morning")]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(await claimRecapGeneration("alice", "evening")).not.toBeNull();
    expect(await claimRecapGeneration("bob", "morning")).not.toBeNull();
    expect((await state.pool.query("SELECT preferences FROM profiles WHERE user_id='alice'")).rows[0].preferences).toEqual({ theme: "swiss" });
    await releaseRecapGeneration(claims.find(Boolean)!);
    expect(await claimRecapGeneration("alice", "morning")).not.toBeNull();
  });
  it("allows an expired worker to be replaced, but never lets it publish or release the newer generation", async () => {
    const old = (await claimRecapGeneration("alice", "morning"))!;
    await state.pool.query("UPDATE profiles SET recap_generation_state=jsonb_set(recap_generation_state,'{morning,until}',to_jsonb(now()-interval '1 minute')) WHERE user_id='alice'");
    const current = (await claimRecapGeneration("alice", "morning"))!;
    expect(current.token).not.toBe(old.token);
    await expect(publishRecap(input, old)).rejects.toThrow("expired or was replaced");
    await releaseRecapGeneration(old);
    expect(await claimRecapGeneration("alice", "morning")).toBeNull();
    expect(await publishRecap(input, current)).toMatch(/^[a-f0-9-]{36}$/);
    expect((await state.pool.query("SELECT count(*) FROM digests")).rows[0].count).toBe("1");
    await releaseRecapGeneration(current);
    expect((await state.pool.query("SELECT recap_generation_state FROM profiles WHERE user_id='alice'")).rows[0].recap_generation_state).toEqual({});
  });
  it("fences expired leases and empty-period publication too", async () => {
    const lease = (await claimRecapGeneration("alice", "morning"))!;
    await state.pool.query("UPDATE profiles SET recap_generation_state=jsonb_set(recap_generation_state,'{morning,until}',to_jsonb(now()-interval '1 minute')) WHERE user_id='alice'");
    await expect(publishRecap({ ...input, articleCount: 0 }, lease)).rejects.toThrow("expired or was replaced");
    expect((await state.pool.query("SELECT count(*) FROM digests")).rows[0].count).toBe("0");
  });
  it("persists test identity without changing legacy records or the publication fence", async () => {
    const lease = (await claimRecapGeneration("alice", "morning"))!;
    await publishRecap({ ...input, isTest: true }, lease);
    expect((await state.pool.query("SELECT is_test FROM digests")).rows).toEqual([{is_test:true}]);
    await releaseRecapGeneration(lease);
    const normal = (await claimRecapGeneration("alice", "morning"))!;
    await publishRecap(input, normal);
    expect((await state.pool.query("SELECT count(*)::int AS n FROM digests WHERE NOT is_test")).rows[0].n).toBe(1);
    await releaseRecapGeneration(normal);
  });
  it("cannot publish across owners or types and does not turn ad-hoc recaps into daily jobs", async () => {
    const lease = (await claimRecapGeneration("alice", "morning"))!;
    await expect(publishRecap({ ...input, userId: "bob" }, lease)).rejects.toThrow("ownership mismatch");
    await expect(publishRecap({ ...input, type: "evening" }, lease)).rejects.toThrow("ownership mismatch");
    await expect(claimRecapGeneration("alice", "custom")).rejects.toThrow("Unsupported");
    expect(await publishRecap({ ...input, type: "custom" }, null)).toBeTruthy();
  });
});
