import { createHash, randomUUID } from "node:crypto";
import { Hono } from "hono";
import { Client, escapeIdentifier, type Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { useSchemaDatabase } from "../../adapterEngine/testing/__tests__/preAdapterDatabase.js";
import { requireScheduler } from "../../middleware/auth.js";
import { adminRoutes } from "../../routes/admin.js";
import { authRoutes } from "../../routes/auth.js";
import { listListingBindings } from "../../adapterEngine/recordView.js";
import { getPool } from "../db.js";
import { revokeMcpGrants, withMcpOwner } from "../delegatedAccess.js";
import { deleteUserAccount } from "../userDeletion.js";

const firebase = vi.hoisted(() => ({
  verifyIdToken: async (uid: string) => ({
    uid, email: uid + "@example.com", email_verified: true,
    auth_time: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600,
  }),
  getUser: async (uid: string) => ({ uid, emailVerified: false }),
  updateUser: vi.fn(), revokeRefreshTokens: vi.fn(), deleteUser: vi.fn(),
}));
vi.mock("../firebase.js", () => ({ getAuth: () => firebase }));
vi.mock("@google-cloud/storage", () => ({
  Storage: class { bucket() { return { getFiles: async () => [[]] }; } },
}));

async function seedAccount(db: Pool, user: string) {
  const feed = randomUUID(), article = randomUUID(), definition = randomUUID();
  const current = randomUUID(), confirmed = randomUUID(), proposal = randomUUID();
  const binding = randomUUID(), record = randomUUID(), observation = randomUUID();
  const digest = createHash("sha256").update(user).digest("hex");

  await db.query("INSERT INTO profiles(user_id, approved) VALUES ($1, true)", [user]);
  await db.query("INSERT INTO feeds(id, user_id, title, url) VALUES ($1,$2,'Bulletin','https://example.com/feed')", [feed, user]);
  await db.query("INSERT INTO articles(id, user_id, feed_id, title, url) VALUES ($1,$2,$3,'Issue','https://example.com/issue')",
    [article, user, feed]);
  await db.query("INSERT INTO adapter_definitions(id, user_id, name, kind) VALUES ($1,$2,'Bulletin','newsletter')", [definition, user]);
  await db.query(`INSERT INTO adapter_definition_versions(id, user_id, definition_id, version, digest, definition, created_by)
    VALUES ($1,$3,$4,1,$5,'{}',$3), ($2,$3,$4,2,$5,'{"view":{"listing":{"version":1,"label":"Bulletin","card":{"title":"title"}}}}',$3)`, [confirmed, current, user, definition, digest]);
  await db.query("UPDATE adapter_definitions SET current_version_id=$1 WHERE id=$2", [current, definition]);
  await db.query(`INSERT INTO adapter_proposals(id, user_id, definition_id, base_revision, candidate, candidate_digest,
    samples, fixture_digest, confirmed_version_id) VALUES ($1,$2,$3,0,'{}',$4,'{}',$4,$5)`,
    [proposal, user, definition, digest, confirmed]);
  await db.query(`INSERT INTO adapter_confirmation_receipts(token_digest, user_id, definition_id, proposal_id, intent_digest)
    VALUES ($1,$2,$3,$4,$1)`, [digest, user, definition, proposal]);
  await db.query("INSERT INTO adapter_model_budgets(user_id, day, charged) VALUES ($1,current_date,1)", [user]);
  await db.query("INSERT INTO adapter_model_reservations(user_id, day, definition_id, units) VALUES ($1,current_date,$2,1)", [user, definition]);
  await db.query("INSERT INTO feed_adapter_bindings(id, user_id, feed_id, definition_version_id, mode) VALUES ($1,$2,$3,$4,'active')",
    [binding, user, feed, current]);
  await db.query(`INSERT INTO adapter_records(id, user_id, feed_id, binding_id, identity_key, article_id, fields)
    VALUES ($1,$2,$3,$4,$5,$6,'{}')`, [record, user, feed, binding, digest, article]);
  await db.query(`INSERT INTO adapter_record_observations(id, user_id, binding_id, definition_version_id, observation_key,
    input_id, card_index, identity_key, observed_at, fields, current_record_id)
    VALUES ($1,$2,$3,$4,$5,'issue',0,$5,now(),'{}',$6)`, [observation, user, binding, current, digest, record]);
  await db.query("INSERT INTO adapter_view_cache(user_id,binding_id,slot,cache_key,revision,body) VALUES ($1,$2,1,'fixture',0,'{}')",[user,binding]);
  await db.query(`INSERT INTO adapter_record_values(user_id, binding_id, observation_id, field_name, filterable, value_num)
    VALUES ($1,$2,$3,'price',true,12)`, [user, binding, observation]);
  await db.query(`WITH copy AS (
    INSERT INTO adapter_record_observations(user_id,binding_id,definition_version_id,observation_key,
      input_id,card_index,identity_key,observed_at,fields,copied)
    VALUES ($1,$2,$3,$4,'history',0,$5,now(),'{}',true) RETURNING id
  ) INSERT INTO adapter_issue_copy_children(user_id,binding_id,identity_key,record_id,copy_head_id,representative)
    SELECT $1,$2,$5,$6,id,true FROM copy`, [user, binding, current, createHash("sha256").update("copy" + user).digest("hex"), digest, record]);
  await db.query("INSERT INTO adapter_runs(user_id, binding_id, idempotency_key, shadow) VALUES ($1,$2,$3,false)", [user, binding, digest]);
  await db.query("INSERT INTO adapter_audit_events(user_id, definition_id, actor, action) VALUES ($1,$2,$1,'confirmed')", [user, definition]);
}

// Count independently as the owner so even tables invisible to the runtime role are checked.
async function counts(db: Client, user: string) {
  const tables = await db.query<{ table_name: string }>(`SELECT table_name FROM information_schema.columns
    WHERE table_schema='public' AND column_name='user_id' ORDER BY table_name`);
  const result: Record<string, number> = {};
  for (const { table_name } of tables.rows) {
    const { rows } = await db.query(`SELECT count(*)::int AS n FROM public.${escapeIdentifier(table_name)} WHERE user_id::text=$1`, [user]);
    result[table_name] = rows[0].n;
  }
  return result;
}

// Scheduler OIDC requires Google's signing keys. Check the real guard, then
// exercise the registered POST handler with the same Hono request and response.
async function schedulerPost(path: string, body: object = {}) {
  const request = { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
  expect((await adminRoutes.request(path, request)).status).toBe(401);
  const handlers = adminRoutes.routes.filter(route => route.method === "POST" && route.path === path);
  expect(handlers).toHaveLength(2);
  expect(handlers[0].handler).toBe(requireScheduler);
  return new Hono().post(path, handlers[1].handler).request(path, request);
}

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("account erasure with runtime grants", () => {
  const fixture = useSchemaDatabase("current");
  const bystander = "fixture-bystander";
  let runtime: Pool;
  let owner: Client;

  beforeAll(async () => {
    const db = fixture();
    vi.stubEnv("DATABASE_URL", db.runtimeUrl);
    runtime = getPool();
    expect((await runtime.query("SELECT current_user")).rows).toEqual([{ current_user: db.runtime }]);
    for (const table of ["adapter_definition_versions", "adapter_proposals", "adapter_model_budgets"]) {
      expect((await runtime.query("SELECT has_table_privilege(current_user,$1,'DELETE') AS allowed", [table])).rows)
        .toEqual([{ allowed: false }]);
    }
    const url = new URL(db.runtimeUrl);
    url.searchParams.set("options", "-c role=" + db.owner);
    owner = new Client({ connectionString: url.href });
    await owner.connect();
    await seedAccount(runtime, bystander);
  });

  afterAll(async () => {
    await owner?.end();
    await runtime?.end();
    vi.unstubAllEnvs();
  });

  it.each(["self-delete", "admin delete", "signup rejection", "expired signup"])("erases only the victim via %s", async path => {
    const user = path === "admin delete" ? randomUUID() : "fixture-" + path.replaceAll(" ", "-");
    await seedAccount(runtime, user);
    if (path === "admin delete") {
      await runtime.query("INSERT INTO story_clusters(user_id,title,importance) VALUES ($1,'Issue',1)", [user]);
    }
    expect(await listListingBindings(user)).toHaveLength(1);
    const before = await counts(owner, user);
    const adapters = Object.keys(before).filter(table => table.startsWith("adapter_") || table === "feed_adapter_bindings");
    expect(adapters).toHaveLength(14);
    const kept = await counts(owner, bystander);
    for (const table of adapters) {
      expect(before[table], table).toBeGreaterThan(0);
      expect(kept[table], table).toBeGreaterThan(0);
    }

    if (path === "self-delete") {
      const response = await authRoutes.request("/delete-account", { method: "POST", headers: {
        Authorization: "Bearer " + user, "Content-Type": "application/json",
      }, body: JSON.stringify({ email: user + "@example.com", confirmation: "DELETE MY ACCOUNT" }) });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ deleted: true });
    } else if (path === "admin delete") {
      const response = await schedulerPost("/delete-user", { userId: user });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ deleted: user, results: { database: { story_clusters: 1 } } });
    } else if (path === "signup rejection") {
      const token = randomUUID();
      await runtime.query("UPDATE profiles SET approved=false, approval_expires_at=created_at + interval '24 hours', approval_token_digest=$2 WHERE user_id=$1", [user, createHash("sha256").update(token).digest("hex")]);
      const response = await authRoutes.request("/deny/" + token, { method: "POST" });
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("Account Denied");
      const replay = await authRoutes.request("/deny/" + token, { method: "POST" });
      expect(await replay.text()).toContain("invalid link");
    } else {
      await runtime.query("UPDATE profiles SET approved=false, created_at=now()-interval '25 hours' WHERE user_id=$1", [user]);
      const response = await schedulerPost("/expire-signups");
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ checked: 1, deleted: 1, skipped: 0, failed: 0 });
    }
    expect(await listListingBindings(user)).toEqual([]);
    expect(await listListingBindings(bystander)).toHaveLength(1);
    expect(firebase.deleteUser).toHaveBeenCalledWith(user);
    const after = await counts(owner, user);
    expect(Object.entries(after).filter(([, n]) => n !== 0)).toEqual([]);
    expect(await counts(owner, bystander)).toEqual(kept);
  });

  it.each([false, true])("erases a profile with only ordinary data or a standalone budget (budget=%s)", async hasBudget => {
    const user = hasBudget ? "fixture-budget-only" : "fixture-no-adapter";
    await runtime.query("INSERT INTO profiles(user_id) VALUES ($1)", [user]);
    await runtime.query("INSERT INTO tags(user_id, name) VALUES ($1,'Bulletin')", [user]);
    if (hasBudget) {
      await runtime.query("INSERT INTO adapter_model_budgets(user_id, day, charged) VALUES ($1,current_date,1)", [user]);
    }
    const kept = await counts(owner, bystander);
    const result = await deleteUserAccount(user);
    expect(result).toMatchObject({ database: { profiles: 1, tags: 1 }, firebase: 1 });
    expect(Object.values(await counts(owner, user)).every(n => n === 0)).toBe(true);
    expect(await counts(owner, bystander)).toEqual(kept);
  });

  it("waits for grant retirement before erasing an unapproved owner", async () => {
    const user = "fixture-retirement";
    await runtime.query("INSERT INTO profiles(user_id, approved) VALUES ($1, false)", [user]);
    await runtime.query("INSERT INTO mcp_oauth_clients(client_id, client_name, redirect_uris) VALUES ($1, 'Fixture', '[]')", [user]);
    await runtime.query(`INSERT INTO mcp_oauth_tokens(user_id, client_id, access_token_hash, refresh_token_hash, scope,
      access_expires_at, refresh_expires_at) VALUES ($1, $1, $2, $3, 'articles:read', now(), now())`, [user, randomUUID(), randomUUID()]);

    let erasure: ReturnType<typeof deleteUserAccount>;
    try {
      await withMcpOwner(user, async client => {
        const { rows: [blocker] } = await client.query("SELECT pg_backend_pid() AS pid");
        erasure = deleteUserAccount(user);
        await vi.waitFor(async () => {
          const result = await owner.query("SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))", [blocker.pid]);
          expect(result.rowCount).toBe(1);
        }, { timeout: 4000 });
        // Erasure must still be waiting on the owner, leaving its grants available for retirement.
        const grant = await client.query("SELECT id FROM mcp_oauth_tokens WHERE user_id=$1 FOR UPDATE NOWAIT", [user]);
        expect(grant.rowCount).toBe(1);
        await revokeMcpGrants(client, user);
      });
    } finally {
      if (erasure) await erasure;
    }
    expect((await erasure).database).toMatchObject({ profiles: 1, mcp_oauth_tokens: 1 });
    expect(firebase.deleteUser).toHaveBeenCalledWith(user);
  });

  it("rolls back direct deletes and cascades if the final profile delete fails", async () => {
    const user = "fixture-retry";
    await seedAccount(runtime, user);
    const before = await counts(owner, user);
    const role = escapeIdentifier(fixture().runtime);
    await owner.query(`REVOKE DELETE ON profiles FROM ${role}`);
    try {
      await expect(deleteUserAccount(user)).rejects.toMatchObject({ code: "42501" });
      expect(await counts(owner, user)).toEqual(before);
      expect(firebase.deleteUser).not.toHaveBeenCalledWith(user);
    } finally {
      await owner.query(`GRANT DELETE ON profiles TO ${role}`);
    }
    await deleteUserAccount(user);
    expect(Object.values(await counts(owner, user)).every(n => n === 0)).toBe(true);
  });
});
