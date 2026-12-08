import type { Pool } from "pg";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";

const state = vi.hoisted(() => ({ pool: null as Pool | null }));
vi.mock("../db.js", () => ({
  getPool: () => state.pool,
  query: (sql: string, args?: unknown[]) => state.pool!.query(sql, args),
  queryOne: async (sql: string, args?: unknown[]) => (await state.pool!.query(sql, args)).rows[0] ?? null,
}));

import {
  acquireMcpToolRateLimit,
  completeMcpToolUsage,
  MCP_USAGE_PENDING_STATUS,
} from "../mcpRateLimit.js";

const dbUrl = process.env.MCP_TEST_DATABASE_URL;

describe.skipIf(!dbUrl)("MCP per-user rate limit reservation (PostgreSQL)", () => {
  useBaselineDatabase(dbUrl, db => { state.pool = db; });

  let aliceTokenId = "";

  beforeAll(async () => {
    await state.pool!.query(
      `INSERT INTO mcp_oauth_clients(client_id, client_name, redirect_uris)
       VALUES ('rate-client', 'Rate Test', '[]')`,
    );
    const token = await state.pool!.query<{ id: string }>(
      `INSERT INTO mcp_oauth_tokens
         (user_id, client_id, access_token_hash, refresh_token_hash, scope, access_expires_at, refresh_expires_at)
       VALUES ('alice', 'rate-client', 'rate-access-hash', 'rate-refresh-hash', 'articles:read', now() + interval '1 hour', now() + interval '1 hour')
       RETURNING id`,
    );
    aliceTokenId = token.rows[0].id;
  });

  it("serializes concurrent reservations across connections with pg_advisory_xact_lock and rejects excess without inserting", async () => {
    const opts = { totalLimit: 4, writeLimit: 2, windowSeconds: 60 };
    const results = await Promise.all(
      Array.from({ length: 6 }, () => acquireMcpToolRateLimit({
        userId: "alice",
        tokenId: aliceTokenId,
        toolName: "generate_recap",
        writePermission: "ai_actions",
      }, opts)),
    );

    const allowed = results.filter(r => r.allowed);
    const rejected = results.filter(r => !r.allowed);
    expect(allowed).toHaveLength(2);
    expect(rejected).toHaveLength(4);
    expect(rejected.every(r => r.denied.tier === "write")).toBe(true);

    const rows = (await state.pool!.query(
      `SELECT id, user_id, token_id, tool_name, status, write_permission
       FROM mcp_usage WHERE user_id = 'alice' ORDER BY created_at`,
    )).rows;
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toMatchObject({
        user_id: "alice",
        token_id: aliceTokenId,
        tool_name: "generate_recap",
        status: MCP_USAGE_PENDING_STATUS,
        write_permission: "ai_actions",
      });
    }

    // Complete first row as ok, leave second row pending to simulate an orphaned crash row.
    await completeMcpToolUsage({
      usageId: allowed[0].usageId,
      userId: "alice",
      status: "ok",
      resultCount: 3,
      durationMs: 42,
      targetId: "recap-1",
    });

    // Read calls remain allowed up to totalLimit (2 remaining slots).
    const readRes = await acquireMcpToolRateLimit({
      userId: "alice",
      tokenId: aliceTokenId,
      toolName: "list_articles",
      writePermission: null,
    }, opts);
    expect(readRes.allowed).toBe(true);
    if (!readRes.allowed) throw new Error("expected read reservation");
    await completeMcpToolUsage({
      usageId: readRes.usageId,
      userId: "alice",
      status: "error",
      resultCount: 0,
      durationMs: 9,
      targetId: null,
    });

    // 30-day usage summary excludes pending/orphaned rows (counts ok + error = 2, not 3).
    const summary = (await state.pool!.query(
      `SELECT count(*)::int AS calls_30d
       FROM mcp_usage
       WHERE user_id = $1 AND status <> 'pending' AND created_at > now() - interval '30 days'`,
      ["alice"],
    )).rows[0];
    expect(summary.calls_30d).toBe(2);
  });
});
