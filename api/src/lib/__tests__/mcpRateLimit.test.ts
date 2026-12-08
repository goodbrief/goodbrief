import { beforeEach, describe, expect, it, vi } from "vitest";

const connect = vi.hoisted(() => vi.fn());
vi.mock("../db.js", () => ({
  getPool: () => ({ connect }),
  query: vi.fn(),
}));

import { query } from "../db.js";
import {
  acquireMcpToolRateLimit,
  completeMcpToolUsage,
  MCP_RATE_LIMIT_TOTAL_PER_MINUTE,
  MCP_RATE_LIMIT_WINDOW_SECONDS,
  MCP_RATE_LIMIT_WRITE_PER_MINUTE,
  MCP_USAGE_PENDING_STATUS,
} from "../mcpRateLimit.js";
import { toolWritePermission } from "../mcpTools.js";

type MockCountRow = {
  total_calls: number;
  write_calls: number;
  total_retry_after?: number | null;
  write_retry_after?: number | null;
};

function mockReservationClient(countRow: MockCountRow, insertedId = "usage-1") {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  const release = vi.fn();
  const clientQuery = vi.fn(async (sql: string, params?: unknown[]) => {
    calls.push({ sql, params });
    if (sql.includes("FROM mcp_usage")) return { rows: [countRow], rowCount: 1 };
    if (sql.includes("INSERT INTO mcp_usage")) return { rows: [{ id: insertedId }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  connect.mockResolvedValueOnce({ query: clientQuery, release });
  return { calls, clientQuery, release };
}

describe("MCP per-user tool rate limit", () => {
  beforeEach(() => {
    connect.mockReset();
    vi.mocked(query).mockReset();
  });

  it("reserves a pending mcp_usage row inside an advisory-locked transaction when under both limits", async () => {
    const { calls, release } = mockReservationClient({
      total_calls: MCP_RATE_LIMIT_TOTAL_PER_MINUTE - 1,
      write_calls: MCP_RATE_LIMIT_WRITE_PER_MINUTE - 1,
      total_retry_after: 42,
      write_retry_after: 18,
    }, "usage-reserved-1");

    const reservation = await acquireMcpToolRateLimit({
      userId: "user-under",
      tokenId: "token-1",
      toolName: "generate_recap",
      writePermission: "ai_actions",
    });

    expect(reservation).toEqual({ allowed: true, usageId: "usage-reserved-1" });
    expect(calls.map(c => c.sql.trim().split(/\s+/)[0])).toEqual(["BEGIN", "SELECT", "SELECT", "INSERT", "COMMIT"]);
    expect(calls[1]).toEqual({
      sql: "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      params: ["mcp-rate-limit:user-under"],
    });
    expect(calls[2].sql).toContain("FROM mcp_usage");
    expect(calls[2].params).toEqual(["user-under", MCP_RATE_LIMIT_WINDOW_SECONDS]);
    expect(calls[3].sql).toContain("INSERT INTO mcp_usage");
    expect(calls[3].params).toEqual([
      "user-under",
      "token-1",
      "generate_recap",
      MCP_USAGE_PENDING_STATUS,
      "ai_actions",
    ]);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("rejects both reads and writes at the general limit, rolls back without inserting, and releases the client", async () => {
    for (const writePermission of [null, "library"] as const) {
      const { calls, release } = mockReservationClient({
        total_calls: MCP_RATE_LIMIT_TOTAL_PER_MINUTE,
        write_calls: 0,
        total_retry_after: 27,
        write_retry_after: null,
      });

      const result = await acquireMcpToolRateLimit({
        userId: "user-total",
        tokenId: "token-1",
        toolName: writePermission ? "save_article" : "list_articles",
        writePermission,
      });

      expect(result).toEqual({
        allowed: false,
        denied: {
          tier: "total",
          limit: MCP_RATE_LIMIT_TOTAL_PER_MINUTE,
          windowSeconds: MCP_RATE_LIMIT_WINDOW_SECONDS,
          retryAfterSeconds: 27,
          message: `MCP tool rate limit exceeded (${MCP_RATE_LIMIT_TOTAL_PER_MINUTE} calls per minute), retry later.`,
        },
      });
      expect(calls.some(c => c.sql.includes("INSERT INTO mcp_usage"))).toBe(false);
      expect(calls[calls.length - 1].sql).toBe("ROLLBACK");
      expect(release).toHaveBeenCalledTimes(1);
    }
  });

  it("rejects write/AI calls at the write tier without inserting while allowing reads under the general tier", async () => {
    const writeMock = mockReservationClient({
      total_calls: MCP_RATE_LIMIT_WRITE_PER_MINUTE,
      write_calls: MCP_RATE_LIMIT_WRITE_PER_MINUTE,
      total_retry_after: 55,
      write_retry_after: 19,
    });

    const writeDenied = await acquireMcpToolRateLimit({
      userId: "user-write",
      tokenId: "token-1",
      toolName: "fact_check_article",
      writePermission: "library",
    });
    expect(writeDenied).toEqual({
      allowed: false,
      denied: {
        tier: "write",
        limit: MCP_RATE_LIMIT_WRITE_PER_MINUTE,
        windowSeconds: MCP_RATE_LIMIT_WINDOW_SECONDS,
        retryAfterSeconds: 19,
        message: `MCP write/AI tool rate limit exceeded (${MCP_RATE_LIMIT_WRITE_PER_MINUTE} calls per minute), retry later.`,
      },
    });
    expect(writeMock.calls.some(c => c.sql.includes("INSERT INTO mcp_usage"))).toBe(false);
    expect(writeMock.calls[writeMock.calls.length - 1].sql).toBe("ROLLBACK");
    expect(writeMock.release).toHaveBeenCalledTimes(1);

    const readMock = mockReservationClient({
      total_calls: MCP_RATE_LIMIT_WRITE_PER_MINUTE,
      write_calls: MCP_RATE_LIMIT_WRITE_PER_MINUTE,
      total_retry_after: 55,
      write_retry_after: 19,
    }, "usage-read-1");

    const readAllowed = await acquireMcpToolRateLimit({
      userId: "user-write",
      tokenId: "token-1",
      toolName: "list_articles",
      writePermission: null,
    });
    expect(readAllowed).toEqual({ allowed: true, usageId: "usage-read-1" });
    expect(readMock.calls[3].params).toEqual([
      "user-write",
      "token-1",
      "list_articles",
      MCP_USAGE_PENDING_STATUS,
      null,
    ]);
    expect(readMock.calls[4].sql).toBe("COMMIT");
    expect(readMock.release).toHaveBeenCalledTimes(1);
  });

  it("clamps Retry-After values and defaults to the window when none is returned", async () => {
    mockReservationClient({ total_calls: 120, write_calls: 0, total_retry_after: 0, write_retry_after: null });
    mockReservationClient({ total_calls: 120, write_calls: 0, total_retry_after: 999, write_retry_after: null });

    const fallback = await acquireMcpToolRateLimit({
      userId: "user-clamp",
      tokenId: null,
      toolName: "search",
      writePermission: null,
    });
    expect(fallback.allowed).toBe(false);
    expect(fallback.denied?.retryAfterSeconds).toBe(MCP_RATE_LIMIT_WINDOW_SECONDS);

    const capped = await acquireMcpToolRateLimit({
      userId: "user-clamp",
      tokenId: null,
      toolName: "search",
      writePermission: null,
    });
    expect(capped.allowed).toBe(false);
    expect(capped.denied?.retryAfterSeconds).toBe(MCP_RATE_LIMIT_WINDOW_SECONDS);
  });

  it("rolls back and releases the DB client when a query fails (fail closed)", async () => {
    const calls: string[] = [];
    const release = vi.fn();
    connect.mockResolvedValueOnce({
      query: vi.fn(async (sql: string) => {
        calls.push(sql);
        if (sql.includes("FROM mcp_usage")) throw new Error("db unavailable");
        return { rows: [], rowCount: 0 };
      }),
      release,
    });

    await expect(acquireMcpToolRateLimit({
      userId: "user-err",
      tokenId: "token-1",
      toolName: "search",
      writePermission: null,
    })).rejects.toThrow("db unavailable");

    expect(calls[0]).toBe("BEGIN");
    expect(calls[calls.length - 1]).toBe("ROLLBACK");
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("updates the reserved row on ok/error and swallows final update DB errors without throwing", async () => {
    vi.mocked(query, { partial: true }).mockResolvedValueOnce({ rows: [], rowCount: 1 });
    await completeMcpToolUsage({
      usageId: "usage-1",
      userId: "alice",
      status: "ok",
      resultCount: 12,
      durationMs: 84.6,
      targetId: "article-1",
    });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE mcp_usage"),
      ["ok", 12, 85, "article-1", "usage-1", "alice"],
    );

    vi.mocked(query).mockRejectedValueOnce(new Error("https://private.example/signed?sig=secret"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(completeMcpToolUsage({
        usageId: "usage-2",
        userId: "alice",
        status: "error",
        resultCount: 0,
        durationMs: 12,
        targetId: null,
      })).resolves.toBeUndefined();
      expect(log).toHaveBeenCalledWith("MCP usage update failed", {
        userId: "alice",
        usageId: "usage-2",
        status: "error",
        errorType: "Error",
      });
      expect(JSON.stringify(log.mock.calls)).not.toContain("secret");
    } finally {
      log.mockRestore();
    }
  });

  it("classifies write, AI-spending, and outbound-fetch tools into the write tier and read tools into the general tier", () => {
    for (const writeOrAiTool of [
      "generate_recap",
      "generate_episode_recap",
      "generate_recap_audio",
      "fact_check_article",
      "summarize_article",
      "save_article",
      "refresh_article_content",
      "preview_publication_source",
      "process_publication",
      "process_podcast_episode",
      "propose_story_edit",
      "run_story",
      "add_feed",
      "source_add",
      "sync_feed",
      "deliver_content",
      "settings_update",
      "set_recap_module_prompt",
    ]) {
      expect(toolWritePermission(writeOrAiTool), writeOrAiTool).not.toBeNull();
    }

    for (const readTool of [
      "list_articles",
      "list_recent_articles",
      "search",
      "fetch",
      "preview_attachment",
      "list_feeds",
      "source_list",
      "list_recaps",
      "list_stories",
      "preview_recap_edition",
      "get_user_settings",
      "settings_get",
      "get_recap_status",
    ]) {
      expect(toolWritePermission(readTool), readTool).toBeNull();
    }
  });
});
