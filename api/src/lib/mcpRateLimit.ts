import { getPool, query } from "./db.js";
import type { McpWritePermission } from "./mcpAuth.js";

export const MCP_RATE_LIMIT_WINDOW_SECONDS = 60;
export const MCP_RATE_LIMIT_TOTAL_PER_MINUTE = 120;
export const MCP_RATE_LIMIT_WRITE_PER_MINUTE = 30;
export const MCP_RATE_LIMIT_ERROR_CODE = -32029;
export const MCP_USAGE_PENDING_STATUS = "pending";

export type McpRateLimitTier = "total" | "write";

export type McpRateLimitDenied = {
  tier: McpRateLimitTier;
  limit: number;
  windowSeconds: number;
  retryAfterSeconds: number;
  message: string;
};

export type McpRateLimitRequest = {
  userId: string;
  tokenId: string | null;
  toolName: string;
  writePermission: McpWritePermission | null;
};

export type McpRateLimitResult =
  | { allowed: true; usageId: string; denied?: undefined }
  | { allowed: false; usageId?: undefined; denied: McpRateLimitDenied };

export type McpRateLimitOptions = {
  totalLimit?: number;
  writeLimit?: number;
  windowSeconds?: number;
};

export type McpUsageCompletion = {
  usageId: string;
  userId: string;
  status: "ok" | "error";
  resultCount?: number;
  durationMs: number;
  targetId: string | null;
};

function clampRetryAfter(value: unknown, windowSeconds: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return windowSeconds;
  return Math.max(1, Math.min(windowSeconds, Math.ceil(parsed)));
}

function denied(
  tier: McpRateLimitTier,
  limit: number,
  windowSeconds: number,
  retryAfterSeconds: number,
): McpRateLimitResult {
  const message = tier === "write"
    ? `MCP write/AI tool rate limit exceeded (${limit} calls per minute), retry later.`
    : `MCP tool rate limit exceeded (${limit} calls per minute), retry later.`;
  return {
    allowed: false,
    denied: { tier, limit, windowSeconds, retryAfterSeconds, message },
  };
}

export async function acquireMcpToolRateLimit(
  request: McpRateLimitRequest,
  options: McpRateLimitOptions = {},
): Promise<McpRateLimitResult> {
  const totalLimit = options.totalLimit ?? MCP_RATE_LIMIT_TOTAL_PER_MINUTE;
  const writeLimit = options.writeLimit ?? MCP_RATE_LIMIT_WRITE_PER_MINUTE;
  const windowSeconds = options.windowSeconds ?? MCP_RATE_LIMIT_WINDOW_SECONDS;
  const isWrite = request.writePermission !== null;

  const client = await getPool().connect();
  let inTransaction = false;
  try {
    await client.query("BEGIN");
    inTransaction = true;
    // Serialize per-user check-and-reserve across API instances without a schema change.
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      [`mcp-rate-limit:${request.userId}`],
    );
    const { rows } = await client.query<{
      total_calls: number | string;
      write_calls: number | string;
      total_retry_after: number | string | null;
      write_retry_after: number | string | null;
    }>(
      `SELECT
         count(*)::int AS total_calls,
         count(*) FILTER (WHERE write_permission IS NOT NULL)::int AS write_calls,
         CEIL(EXTRACT(EPOCH FROM (min(created_at) + ($2 * interval '1 second') - now())))::int AS total_retry_after,
         CEIL(EXTRACT(EPOCH FROM (min(created_at) FILTER (WHERE write_permission IS NOT NULL) + ($2 * interval '1 second') - now())))::int AS write_retry_after
       FROM mcp_usage
       WHERE user_id = $1
         AND created_at > now() - ($2 * interval '1 second')`,
      [request.userId, windowSeconds],
    );
    const row = rows[0];
    const totalCalls = Number(row?.total_calls ?? 0);
    const writeCalls = Number(row?.write_calls ?? 0);

    if (totalCalls >= totalLimit) {
      await client.query("ROLLBACK");
      inTransaction = false;
      return denied("total", totalLimit, windowSeconds, clampRetryAfter(row?.total_retry_after, windowSeconds));
    }
    if (isWrite && writeCalls >= writeLimit) {
      await client.query("ROLLBACK");
      inTransaction = false;
      return denied("write", writeLimit, windowSeconds, clampRetryAfter(row?.write_retry_after, windowSeconds));
    }

    const inserted = await client.query<{ id: string }>(
      `INSERT INTO mcp_usage
         (user_id, token_id, tool_name, status, write_permission)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [
        request.userId,
        request.tokenId,
        request.toolName || "unknown",
        MCP_USAGE_PENDING_STATUS,
        request.writePermission,
      ],
    );
    const usageId = inserted.rows[0]?.id;
    if (!usageId) {
      throw new Error("MCP usage reservation did not return an id");
    }
    await client.query("COMMIT");
    inTransaction = false;
    return { allowed: true, usageId: String(usageId) };
  } catch (error) {
    if (inTransaction) {
      await client.query("ROLLBACK").catch(() => undefined);
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function completeMcpToolUsage(completion: McpUsageCompletion): Promise<void> {
  try {
    await query(
      `UPDATE mcp_usage
       SET status = $1,
           result_count = $2,
           duration_ms = $3,
           target_id = $4
       WHERE id = $5 AND user_id = $6`,
      [
        completion.status,
        completion.resultCount ?? 0,
        Math.max(0, Math.round(completion.durationMs)),
        completion.targetId,
        completion.usageId,
        completion.userId,
      ],
    );
  } catch (error) {
    console.error("MCP usage update failed", {
      userId: completion.userId,
      usageId: completion.usageId,
      status: completion.status,
      errorType: error instanceof Error ? error.name : "UnknownError",
    });
  }
}
