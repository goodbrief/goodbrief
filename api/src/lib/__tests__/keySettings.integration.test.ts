import { Pool } from "pg";
import { describe, it, expect } from "vitest";
import { keySettingsMergeSql, SAVED_KEY } from "../keySettings.js";
const url = process.env.MCP_TEST_DATABASE_URL;
describe.skipIf(!url)("write-only key merge in PostgreSQL", () => {
  it("preserves saved values, replaces/clears explicitly, and never persists the sentinel", async () => {
    const target = new URL(url!);
    if (!["localhost", "127.0.0.1"].includes(target.hostname) || target.pathname !== "/mcp_test") throw new Error("Disposable CI database required");
    const pool = new Pool({ connectionString: url });
    const merge = async (stored: unknown, incoming: unknown) => (await pool.query(
      `SELECT ${keySettingsMergeSql(2)} AS keys FROM (SELECT $1::jsonb AS preferences) p`,
      [JSON.stringify({ api_keys: stored }), JSON.stringify(incoming)],
    )).rows[0].keys;
    try {
      expect(await merge({ gemini: "old", xai: "remove" }, { gemini: SAVED_KEY, xai: "", openrouter: "replacement", gemini_free_tier: true }))
        .toEqual({ gemini: "old", openrouter: "replacement", gemini_free_tier: true });
      expect(await merge({ gemini: "old" }, {})).toEqual({});
      expect(JSON.stringify(await merge({}, { gemini: SAVED_KEY }))).not.toContain(SAVED_KEY);
      expect(await merge({ gemini: "rotated" }, { gemini: SAVED_KEY })).toEqual({ gemini: "rotated" });
    } finally { await pool.end(); }
  });
});
