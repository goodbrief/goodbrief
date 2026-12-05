import type { PoolClient } from "pg";
import { getPool } from "./db.js";
import { getAuth } from "./firebase.js";

// Acquire the owner lock before touching settings, codes or tokens. The profile
// already exists before first consent and also serializes changes to approval.
export async function lockMcpOwner(client: PoolClient, userId: string): Promise<boolean> {
  const result = await client.query("SELECT approved FROM profiles WHERE user_id = $1 FOR NO KEY UPDATE", [userId]);
  return result.rows[0]?.approved === true;
}

export async function withMcpOwner<T>(
  userId: string, work: (client: PoolClient, approved: boolean) => Promise<T>,
): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const approved = await lockMcpOwner(client, userId);
    const result = await work(client, approved);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function revokeMcpGrants(client: PoolClient, userId: string): Promise<void> {
  await client.query("UPDATE mcp_oauth_codes SET used_at = now() WHERE user_id = $1 AND used_at IS NULL", [userId]);
  await client.query("UPDATE mcp_oauth_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [userId]);
}

type AccountStatus = "active" | "inactive" | "unavailable";
const statusTtlMs = 30_000;
const reads = new Map<string, { expires: number; status: Promise<AccountStatus> }>();

async function lookup(userId: string): Promise<AccountStatus> {
  try {
    const user = await getAuth().getUser(userId);
    if (user.disabled === false && user.emailVerified === true) return "active";
    if (user.disabled !== true && user.emailVerified !== false) return "unavailable";
  } catch (error) {
    if ((error as { code?: string })?.code !== "auth/user-not-found") return "unavailable";
  }
  reads.delete(userId);
  try {
    await withMcpOwner(userId, client => revokeMcpGrants(client, userId));
    return "inactive";
  } catch {
    console.error("MCP grant retirement unavailable");
    return "unavailable";
  }
}

export async function delegatedAccountStatus(userId: string, mode: "fresh" | "cached"): Promise<AccountStatus> {
  if (mode === "fresh") {
    reads.delete(userId);
    return lookup(userId);
  }
  const now = Date.now();
  const cached = reads.get(userId);
  if (cached && cached.expires > now) return cached.status;

  const entry = { expires: now + statusTtlMs, status: lookup(userId) };
  if (reads.size >= 2_000) reads.delete(reads.keys().next().value);
  reads.set(userId, entry);
  let active = false;
  try {
    const status = await entry.status;
    active = status === "active";
    return status;
  } finally {
    if (!active && reads.get(userId) === entry) reads.delete(userId);
  }
}
