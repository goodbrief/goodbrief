import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
const url = process.env.MCP_TEST_DATABASE_URL;
const state = vi.hoisted(() => ({ pool: null as Pool | null }));
vi.mock("../db.js", () => ({ queryRows: async (sql: string, args: unknown[]) => (await state.pool.query(sql, args)).rows }));
import { loadRecapDeduplication } from "../recapDeduplication.js";

describe.skipIf(!url)("recap history selection against disposable PostgreSQL", () => {
  beforeAll(async () => {
    const target = new URL(url!);
    if (!["localhost", "127.0.0.1"].includes(target.hostname) || target.pathname !== "/mcp_test") throw new Error("Disposable CI database required");
    state.pool = new Pool({ connectionString: url, options: "-c search_path=recap_dedup_test,public" });
    await state.pool.query(`CREATE SCHEMA recap_dedup_test;
      CREATE TABLE digests(id text PRIMARY KEY,user_id text,digest_type text,content text,created_at timestamptz,article_count int,is_test boolean NOT NULL DEFAULT false);
      CREATE INDEX ON digests(user_id,created_at DESC);`);
    const fixtures = [
      ["old", "alice", "morning", "2026-10-25T05:00:00Z", 5],
      ["third", "alice", "morning", "2026-10-28T05:00:00Z", 5],
      ["morning", "alice", "morning", "2026-10-29T05:00:00Z", 5],
      ["evening", "alice", "evening", "2026-10-29T16:00:00Z", 5],
      ["empty", "alice", "evening", "2026-10-29T16:01:00Z", 0],
      ["custom", "alice", "custom_tracking", "2026-10-29T16:02:00Z", 5],
      ["episode", "alice", "youtube_episode", "2026-10-29T16:03:00Z", 5],
      ["other-owner", "bob", "evening", "2026-10-29T16:04:00Z", 5],
      ["future", "alice", "evening", "2026-10-30T05:00:00Z", 5],
    ];
    for (const [id, owner, type, created, count] of fixtures) {
      await state.pool.query("INSERT INTO digests(id,user_id,digest_type,content,created_at,article_count) VALUES($1,$2,$3,$4,$5,$6)", [id, owner, type, JSON.stringify({ text: `Covered ${id}` }), created, count]);
    }
    await state.pool.query(`INSERT INTO digests(id,user_id,digest_type,content,created_at,article_count,is_test)
      VALUES('manual-test','alice','evening','{"text":"TEST MUST NOT SUPPRESS NEWS"}','2026-10-29T17:00:00Z',5,true)`);
  });
  afterAll(async () => {
    if (state.pool) { await state.pool.query("DROP SCHEMA recap_dedup_test CASCADE"); await state.pool.end(); }
  });
  it("selects the latest two owned daily recaps, excluding empty, custom, episode, future and stale rows", async () => {
    const result = await loadRecapDeduplication("alice", "morning", { deduplicate: true }, new Date("2026-10-30T04:00:00Z"));
    expect(result?.metadata.compared_recaps.map(row => row.recap_id)).toEqual(["evening", "morning"]);
    expect(result?.context).not.toMatch(/other-owner|future|custom_tracking|Covered old|Covered third|Covered empty|Covered episode|TEST MUST NOT SUPPRESS|manual-test/);
    const bob = await loadRecapDeduplication("bob", "evening", { deduplicate: true }, new Date("2026-10-30T04:00:00Z"));
    expect(bob?.metadata.compared_recaps.map(row => row.recap_id)).toEqual(["other-owner"]);
  });
});
