import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import type { Pool } from "pg";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../../../test/baselineDatabase.js";
import { requireAuth } from "../../../middleware/auth.js";
import { withInternalUserRequest } from "../../../lib/internalUserRequest.js";
import { hashOpaque } from "../../../lib/mcpAuth.js";
import { digestParts } from "../../budget.js";
import { mcpRoutes } from "../../../routes/mcp.js";
import { saveVersion } from "../../store.js";
import { mountAuthoringRoutes } from "../routes.js";
import { definition, samples } from "./fixtures.js";
import classifieds from "../../examples/classifieds.definition.json" with { type: "json" };

let db: Pool;
vi.mock("../../../lib/db.js", () => ({ getPool: () => db,
  query: (sql: string, args: unknown[]) => db.query(sql, args),
  queryOne: async (sql: string, args: unknown[]) => (await db.query(sql, args)).rows[0] }));
vi.mock("../../../lib/firebase.js", () => ({ getAuth: () => ({ getUser: async () => ({ disabled: false, emailVerified: true }), verifyIdToken: async (token: string) => {
  if (!token.startsWith("session.")) throw new Error("Invalid fixture session");
  return { uid: token.slice("session.".length), email_verified: true, exp: Date.now() / 1000 + 3600 };
} }) }));
vi.mock("../../../lib/secrets.js", () => ({ getSecret: async () => "fixture-cron" }));
vi.mock("../../../lib/accountSecurity.js", async orig => ({ ...await orig<object>(), securitySessionAllowed: async () => true }));
async function owner() {
  const id = randomUUID();
  await db.query("INSERT INTO profiles(user_id,approved) VALUES ($1,true)", [id]);
  return id;
}
function client(id: string, credential = "session." + id) {
  const app = new Hono();
  mountAuthoringRoutes(app, { gate: true, requireAuth });
  return async (path: string, body?: unknown, internal = false) => {
    const request = new Request("https://example.org/api/adapter-authoring/" + path, {
      headers: { authorization: "Bearer " + credential, "content-type": "application/json" },
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
    });
    const r = await (internal ? withInternalUserRequest(id, request, async () => app.fetch(request)) : app.request(request));
    return { status: r.status, data: await r.json() };
  };
}
type Client = ReturnType<typeof client>;
async function tested(call: Client, args = {}) {
  const { data, status } = await call("proposals", { candidate: definition, samples, baseRevision: 0, ...args });
  expect(status).toBe(201);
  const { proposalId, definitionId, candidateDigest, fixtureDigest, baseRevision } = data;
  const result = await call("test", { proposalId });
  expect(result.data.result.passed).toBe(true);
  return { definitionId, result: result.data.result, intent: { proposalId, candidateDigest, fixtureDigest, baseRevision, operation: "confirm" } };
}
async function mint(call: Client, intent: unknown) {
  const r = await call("receipts", intent);
  expect(r.status).toBe(201);
  return r.data.receipt as string;
}
async function feed(id: string) {
  const { rows: [row] } = await db.query(`INSERT INTO feeds(user_id,url,title,feed_type)
    VALUES ($1,'https://example.org/alerts','Alerts','newsletter') RETURNING id`, [id]);
  return { feedId: row.id, mode: "shadow", publishMode: "item", includeInSearch: false };
}
describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("owner adapter review on PostgreSQL", () => {
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, pool => { db = pool; });
  beforeEach(() => vi.stubEnv("ADAPTER_ENGINE", "shadow"));
  afterEach(() => vi.unstubAllEnvs());

  it("tests a saved search, confirms a shadow pin, revises it and restores the first tested content", async () => {
    const id = await owner(), call = client(id);
    const first = await tested(call);
    expect(first.result.positive.map(r => r.outcome)).toEqual(["matched", "matched", "matched", "matched", "matchedEmpty"]);
    expect(first.result.positive.map(r => r.items.length)).toEqual([1, 2, 3, 1, 0]);
    expect(first.result.positive[0].items[0]).toMatchObject({ title: "Series Coupe Example Alpha..." });
    expect(first.result.negative).toMatchObject([
      { items: [], outcome: "unmatched", passed: true },
      { items: [], outcome: "unrecognizedTemplate", passed: true },
    ]);
    const intent = { ...first.intent, binding: await feed(id) };
    const receipt = await mint(call, intent);
    const initial = await call("confirm", { intent, receipt });
    expect(initial.data.version).toMatchObject({ version: 1, digest: first.intent.candidateDigest });
    expect((await db.query("SELECT mode,definition_version_id FROM feed_adapter_bindings WHERE user_id=$1", [id])).rows)
      .toEqual([{ mode: "shadow", definition_version_id: initial.data.version.id }]);
    const second = await tested(call, { definitionId: first.definitionId, baseRevision: 1, candidate: { ...definition, name: "Reviewed alerts" } });
    expect((await call("confirm", { intent: second.intent, receipt: await mint(call, second.intent) })).data.version.version).toBe(2);
    const restore = { ...first.intent, operation: "rollback", baseRevision: 2 };
    expect((await call("confirm", { intent: restore, receipt })).status).toBe(409);
    expect((await call("confirm", { intent: restore, receipt: await mint(call, restore) })).data.version)
      .toMatchObject({ version: 3, digest: first.intent.candidateDigest });
    const events = (await db.query("SELECT action,digest FROM adapter_audit_events WHERE user_id=$1", [id])).rows;
    expect(events.map(r => r.action)).toEqual(expect.arrayContaining(["propose", "test", "confirm", "bind_shadow", "rollback"]));
    expect(events.every(e => !e.digest || /^[a-f0-9]{64}$/.test(e.digest))).toBe(true);
  });

  it("lets a scoped MCP client propose and replay while reserving activation for the owner HTTP session", async () => {
    const id = await owner(), access = randomUUID(), clientId = randomUUID();
    await db.query("INSERT INTO mcp_user_settings(user_id,enabled) VALUES ($1,true)", [id]);
    await db.query("INSERT INTO mcp_oauth_clients(client_id,client_name,redirect_uris) VALUES ($1,'Fixture','[]')", [clientId]);
    await db.query(`INSERT INTO mcp_oauth_tokens(user_id,client_id,access_token_hash,refresh_token_hash,
      scope,write_permissions,access_expires_at,refresh_expires_at)
      VALUES ($1,$2,$3,$4,'articles:read',ARRAY['sources'],now()+interval '1 hour',now()+interval '1 day')`,
      [id, clientId, hashOpaque(access), hashOpaque(randomUUID())]);
    const app = new Hono();
    mountAuthoringRoutes(app, { gate: true, requireAuth });
    app.route("/", mcpRoutes);
    async function tool(name: string, args: unknown) {
      const response = await app.request("/mcp", { method: "POST",
        headers: { authorization: "Bearer " + access, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "tools/call", id: 1, params: { name, arguments: args } }),
      });
      return (await response.json()).result;
    }
    const proposed = await tool("propose_adapter", { baseRevision: 0, candidate: definition, samples });
    const { proposalId, baseRevision, candidateDigest, fixtureDigest } = proposed.structuredContent;
    expect((await tool("test_adapter_proposal", { proposalId })).structuredContent.result.passed).toBe(true);
    expect((await tool("get_adapter_proposal_result", { proposalId })).structuredContent.fixtureDigest).toBe(fixtureDigest);
    const intent = { proposalId, baseRevision, candidateDigest, fixtureDigest, operation: "confirm" };
    expect((await tool("confirm_adapter", { ...intent, confirmed: true })).isError).toBe(true);
    // The OAuth credential has no Firebase owner session.
    const human = client(id), oauth = client(id, access);
    expect((await oauth("receipts", intent)).status).toBe(401);
    const receipt = await mint(human, intent);
    expect((await oauth("confirm", { receipt, intent })).status).toBe(401);
    expect((await db.query("SELECT 1 FROM adapter_definition_versions WHERE user_id=$1", [id])).rowCount).toBe(0);
    expect((await human("confirm", { receipt, intent })).status).toBe(200);
  });

  it("rechecks current account approval before test, review and activation with a cached session", async () => {
    const id = await owner(), call = client(id), { intent } = await tested(call);
    const receipt = await mint(call, intent);
    await db.query("UPDATE profiles SET approved=false WHERE user_id=$1", [id]);
    expect((await call("test", { proposalId: intent.proposalId })).status).toBe(404);
    expect((await call("proposals/" + intent.proposalId)).status).toBe(404);
    expect((await call("receipts", intent)).status).toBe(404);
    expect((await call("confirm", { intent, receipt })).status).toBe(404);
  });

  it("checks owner and feed ancestry and refuses delegated sessions, cron, or confirmation flags", async () => {
    const id = await owner(), call = client(id), other = await owner(), foreign = client(other);
    const { intent, definitionId } = await tested(call);
    const receipt = await mint(call, intent);
    expect((await foreign("proposals/" + intent.proposalId)).status).toBe(404);
    expect((await foreign("test", { proposalId: intent.proposalId })).status).toBe(404);
    expect((await foreign("proposals", { samples, candidate: definition, definitionId, baseRevision: 0 })).status).toBe(404);
    expect((await foreign("receipts", intent)).status).toBe(404);
    expect((await foreign("confirm", { intent, receipt })).status).toBe(404);
    expect((await call("receipts", { ...intent, binding: await feed(other) })).status).toBe(404);
    expect((await call("receipts", intent, true)).status).toBe(403);
    expect((await call("confirm", { intent, receipt }, true)).status).toBe(403);
    expect((await client(id, "fixture-cron")("receipts", intent)).status).toBe(403);
    expect((await client(id, "fixture-cron")("confirm", { intent, receipt })).status).toBe(403);
    expect((await call("confirm", { intent, confirmed: true })).status).toBe(400);
    const own = await tested(foreign);
    expect((await foreign("confirm", { intent: own.intent, receipt })).status).toBe(409);
    expect((await call("confirm", { intent, receipt })).status).toBe(200);
  });

  it("compares every intent field, expires receipts, and consumes exactly once across concurrent requests", async () => {
    const id = await owner(), call = client(id), { intent } = await tested(call);
    let receipt = await mint(call, intent);
    const replaced = receipt;
    receipt = await mint(call, intent);
    expect((await call("confirm", { intent, receipt: replaced })).status).toBe(409);
    for (const patch of [{ operation: "rollback" }, { candidateDigest: "1".repeat(64) }, { fixtureDigest: "2".repeat(64) },
      { baseRevision: 1 }, { binding: await feed(id) }]) {
      expect((await call("confirm", { intent: { ...intent, ...patch }, receipt })).status).toBe(409);
    }
    await db.query("UPDATE adapter_confirmation_receipts SET expires_at=now() WHERE user_id=$1", [id]);
    expect((await call("confirm", { intent, receipt })).status).toBe(409);
    receipt = await mint(call, intent);
    const confirmations = await Promise.all([call("confirm", { intent, receipt }), call("confirm", { intent, receipt })]);
    expect(confirmations.map(r => r.status).sort()).toEqual([200,409]);
    expect((await call("confirm", { intent, receipt })).status).toBe(409);
  });

  it("serializes the owner's last free proposal slot across concurrent definitions", async () => {
    const id = await owner(), call = client(id);
    const { intent } = await tested(call);
    await db.query(`INSERT INTO adapter_proposals(user_id,definition_id,base_revision,candidate,candidate_digest,samples,fixture_digest,superseded)
      SELECT user_id,definition_id,base_revision,candidate,candidate_digest,samples,fixture_digest,true
      FROM adapter_proposals CROSS JOIN generate_series(1,254) WHERE user_id=$1 AND id=$2`, [id, intent.proposalId]);
    const input = { baseRevision: 0, candidate: definition, samples };
    const responses = await Promise.all([call("proposals", input), call("proposals", input)]);
    expect(responses.map(r => r.status).sort()).toEqual([201, 429]);
    expect((await db.query("SELECT count(*)::int AS n FROM adapter_proposals WHERE user_id=$1", [id])).rows[0].n).toBe(256);
  });

  it.each(["owner", "definition"])("applies the %s draft rate limit to propose and replay", async scope => {
    const id = await owner(), call = client(id), { intent, definitionId } = await tested(call);
    // Keep the test independent of the wall-clock minute boundary.
    await db.query(`UPDATE adapter_rate_limits SET used=$2,window_start=now()+interval '1 minute'
      WHERE scope_key=$1`, [digestParts("authoring", scope, scope === "owner" ? id : definitionId), scope === "owner" ? 120 : 30]);
    expect((await call("test", { proposalId: intent.proposalId })).status).toBe(429);
    expect((await call("proposals", { candidate: definition, samples, definitionId, baseRevision: 0 })).status).toBe(429);
    expect((await call("proposals/" + intent.proposalId)).status).toBe(200);
  });

  it.each(["candidate", "samples"])("supersedes old receipts and requires a new replay on %s edits", async edit => {
    const call = client(await owner()), { intent, definitionId } = await tested(call);
    const receipt = await mint(call, intent);
    const next = await call("proposals", { baseRevision: 0, definitionId,
      candidate: edit === "candidate" ? { ...definition, name: "Changed" } : definition,
      samples: edit === "samples" ? { ...samples, now: 1 } : samples });
    expect(next.status).toBe(201);
    expect((await call("confirm", { intent, receipt })).status).toBe(409);
    expect((await call("receipts", intent)).status).toBe(409);
    const { definitionId: _id, ...newIntent } = next.data;
    expect((await call("receipts", { ...newIntent, operation: "confirm" })).status).toBe(409);
  });

  it("rolls back receipt consumption, audit and the version when the feed is already pinned", async () => {
    const id = await owner(), call = client(id), binding = await feed(id);
    const first = await tested(call);
    const initial = { ...first.intent, binding };
    expect((await call("confirm", { intent: initial, receipt: await mint(call, initial) })).status).toBe(200);
    const second = await tested(call);
    const intent = { ...second.intent, binding };
    const receipt = await mint(call, intent);
    expect((await call("confirm", { intent, receipt })).status).toBe(409);
    const args = [id, second.definitionId];
    expect((await db.query("SELECT id FROM adapter_definition_versions WHERE user_id=$1 AND definition_id=$2", args)).rowCount).toBe(0);
    expect((await db.query("SELECT 1 FROM adapter_confirmation_receipts WHERE user_id=$1 AND definition_id=$2", args)).rowCount).toBe(1);
    expect((await db.query("SELECT action FROM adapter_audit_events WHERE user_id=$1 AND definition_id=$2", args)).rows)
      .toEqual(expect.arrayContaining([{ action: "test" }, { action: "propose" }]));
  });

  it("rejects stale bases even when the head was advanced outside authoring", async () => {
    const id = await owner(), call = client(id), { intent, definitionId } = await tested(call);
    const receipt = await mint(call, intent);
    await saveVersion(id, definitionId, 0, definition);
    expect((await call("confirm", { receipt, intent })).status).toBe(409);
    expect((await call("receipts", { ...intent, baseRevision: 1 })).status).toBe(409);
  });

  it("keeps failed negative tests reviewable and blocks their activation", async () => {
    const call = client(await owner());
    const { data } = await call("proposals", { baseRevision: 0, candidate: definition,
      samples: { ...samples, negative: [samples.positive[0]] } });
    const { proposalId, baseRevision, candidateDigest, fixtureDigest } = data;
    expect((await call("test", { proposalId })).data.result).toMatchObject({ passed: false, negative: [{ passed: false }] });
    expect((await call("proposals/" + proposalId)).data.result.passed).toBe(false);
    expect((await call("receipts", { operation: "confirm", proposalId, baseRevision, candidateDigest, fixtureDigest })).status).toBe(409);
  });

  it("charges the replay slot and keeps activation closed when the report exceeds its storage budget", async () => {
    const id = await owner(), call = client(id);
    const candidate = { ...classifieds, match: { senderAddress: "alerts@example.com" },
      fields: [...classifieds.fields, { name: "envelope", type: "text", fromInput: "subject" }] };
    const sample = { kind: "newsletter", sender: "alerts@example.com", subject: "x".repeat(1000),
      body: Array.from({ length: 300 }, (_, i) => "Lamp | https://example.com/listings/lamp-" + i).join("\n") };
    const r = await call("proposals", { candidate, baseRevision: 0,
      samples: { positive: Array(4).fill(sample), negative: [{ ...sample, sender: "other@example.com" }] } });
    expect(r.status).toBe(201);
    const { definitionId, ...intent } = r.data;
    const key = digestParts("authoring", "owner", id);
    await db.query("UPDATE adapter_rate_limits SET window_start=now()+interval '1 minute' WHERE scope_key=$1", [key]);
    expect((await call("test", { proposalId: intent.proposalId })).status).toBe(413);
    expect((await call("proposals/" + intent.proposalId)).data.result).toBeNull();
    expect((await call("receipts", { ...intent, operation: "confirm" })).status).toBe(409);
    const events = await db.query("SELECT action,digest FROM adapter_audit_events WHERE user_id=$1 AND definition_id=$2", [id, definitionId]);
    expect(events.rows).toContainEqual({ action: "test_failed", digest: intent.fixtureDigest });
    const counter = await db.query("SELECT used FROM adapter_rate_limits WHERE scope_key=$1", [key]);
    expect(counter.rows[0].used).toBe(2);
  });
});
