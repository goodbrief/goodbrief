import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import type { Pool } from "pg";
import { expect } from "vitest";
import { hashOpaque } from "../../../lib/mcpAuth.js";
import { adapterEngineMode } from "../../../lib/cloudResources.js";
import { recordParents, recordArticleGuard } from "../../persistence.js";
import type { AdapterRecordStore, RecordPageQuery, StoredAdapterRecord } from "../../recordService.js";

// A3-independent mount fixture. Read the actual published rows with the public
// ancestry guard. The record service needs a creation timestamp for its cursor;
// use the published article's immutable creation time for these linked fixtures.
function readStore(pool: Pool): AdapterRecordStore {
  async function read(owner: string, page: RecordPageQuery, q?: string, id?: string) {
    if (page.feedId && !(await pool.query("SELECT 1 FROM feeds WHERE user_id=$1 AND id=$2", [owner, page.feedId])).rowCount)
      return null;
    return (await pool.query<StoredAdapterRecord>(`SELECT r.id,r.feed_id,r.binding_id,r.user_id AS owner_id,
      f.user_id AS feed_owner_id,b.user_id AS binding_owner_id,r.fields->>'title' AS title,
      coalesce(r.fields->>'description','') AS summary,
      to_char(a.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
      FROM ${recordParents} JOIN articles a ON a.id=r.article_id AND a.user_id=r.user_id AND a.feed_id=r.feed_id
      WHERE r.user_id=$1 AND ${recordArticleGuard}
      AND ($2::uuid IS NULL OR r.feed_id=$2) AND ($3::uuid IS NULL OR r.id=$3)
      AND ($4::text IS NULL OR strpos(lower(r.fields->>'title'),lower($4))>0
        OR strpos(lower(r.fields->>'description'),lower($4))>0)
      AND ($5::timestamptz IS NULL OR (a.created_at,r.id)<($5,$6::uuid))
      ORDER BY a.created_at DESC,r.id DESC LIMIT $7`,
      [owner, page.feedId, id, q, page.after?.created_at, page.after?.id, page.take])).rows;
  }
  return {
    listRecords: (owner, page) => read(owner, page),
    searchRecords: (owner, page, q) => read(owner, page, q),
    getRecord: async (owner, id) => (await read(owner, { take: 1 }, undefined, id))[0] ?? null,
    async requestReprocess() { throw new Error("Use the ingestion run replay route in this fixture"); },
  };
}

export async function reader(pool: Pool, owner: string, sessionToken: string) {
  const token = randomUUID(), client = randomUUID();
  await pool.query("INSERT INTO mcp_oauth_clients(client_id,client_name,redirect_uris) VALUES ($1,'Fixture','[]')", [client]);
  await pool.query("INSERT INTO mcp_user_settings(user_id,enabled) VALUES ($1,true) ON CONFLICT DO NOTHING", [owner]);
  await pool.query(`INSERT INTO mcp_oauth_tokens(user_id,client_id,access_token_hash,refresh_token_hash,scope,
    access_expires_at,refresh_expires_at) VALUES ($1,$2,$3,$4,'articles:read',now()+interval '1 hour',now()+interval '1 hour')`,
    [owner, client, hashOpaque(token), hashOpaque(randomUUID())]);
  const { mountAdapterRecordRoutes } = await import("../../routes.js");
  const { mcpRoutes } = await import("../../../routes/mcp.js");
  const { requireAuth } = await import("../../../middleware/auth.js");
  const app = new Hono();
  mountAdapterRecordRoutes(app, { store: readStore(pool), requireAuth, gate: adapterEngineMode() !== "off" });
  app.route("/", mcpRoutes);
  async function rpc(method: string, params?: unknown) {
    const res = await app.request("/mcp", { method: "POST", headers: {
      Authorization: "Bearer " + token, "Content-Type": "application/json",
    }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    expect(res.status).toBe(200);
    return (await res.json()).result;
  }
  return {
    records: (path = "") => app.request("/api/adapter-records" + path, { headers: { Authorization: "Bearer " + sessionToken } }),
    discover: () => rpc("tools/list"),
    tool: (name: string, args: Record<string, unknown> = {}) => rpc("tools/call", { name, arguments: args }),
  };
}
