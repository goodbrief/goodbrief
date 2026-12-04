import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { Pool, PoolClient } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDisposableDatabase } from "../../test/baselineDatabase.js";

describe("existing database connection configuration", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([{ label: "unset", value: undefined }, { label: "empty", value: "" }])(
    "uses the existing Cloud SQL defaults when DB_USER is $label", async ({ value }) => {
      vi.resetModules();
      for (const key of ["DATABASE_URL", "DB_HOST", "DB_NAME", "DB_PASSWORD"]) vi.stubEnv(key, undefined);
      vi.stubEnv("DB_USER", value);
      vi.stubEnv("CLOUD_SQL_CONNECTION_NAME", "example-project:example-region:example-instance");
      const { getPool } = await import("../db.js");
      const pool = getPool();
      expect(pool.options).toMatchObject({
        host: "/cloudsql/example-project:example-region:example-instance",
        database: "goodbrief", user: "goodbrief_app", max: 5,
      });
      await pool.end();
    },
  );

  it("keeps an explicitly configured database login and socket", async () => {
    vi.resetModules();
    vi.stubEnv("DATABASE_URL", undefined);
    vi.stubEnv("DB_HOST", "/example/socket");
    vi.stubEnv("DB_NAME", "example_database");
    vi.stubEnv("DB_USER", "example_login");
    const { getPool } = await import("../db.js");
    const pool = getPool();
    expect(pool.options).toMatchObject({ host: "/example/socket", database: "example_database", user: "example_login" });
    await pool.end();
  });

  it("keeps DATABASE_URL precedence over socket settings", async () => {
    vi.resetModules();
    const url = "postgresql://example_login@localhost/example_database";
    vi.stubEnv("DATABASE_URL", url);
    vi.stubEnv("DB_USER", "example_socket_login");
    const { getPool } = await import("../db.js");
    const pool = getPool();
    expect(pool.options.connectionString).toBe(url);
    expect(pool.options.user).toBeUndefined();
    await pool.end();
  });
});

const testUrl = process.env.MCP_TEST_DATABASE_URL;
describe.skipIf(!testUrl)("fresh-install database roles", () => {
  const suffix = randomUUID().replaceAll("-", "");
  const owner = "owner_" + suffix;
  const runtime = "runtime_" + suffix;
  const login = "login_" + suffix;
  let pool: Pool;
  let url: URL;

  function install(ownerRole: string | undefined, runtimeRole: string | undefined) {
    const args = ["-X", "-w"];
    if (ownerRole !== undefined) args.push("-v", "owner_role=" + ownerRole);
    if (runtimeRole !== undefined) args.push("-v", "runtime_role=" + runtimeRole);
    args.push("-f", fileURLToPath(new URL("../../../../tools/db/roles.sql", import.meta.url)));
    const result = spawnSync("psql", args, { encoding: "utf8", env: {
      PATH: process.env.PATH, PGHOST: url.hostname, PGPORT: url.port || "5432", PGDATABASE: url.pathname.slice(1),
      PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password),
    } });
    if (result.error) throw result.error;
    return result;
  }

  useDisposableDatabase(testUrl, async (fixture, target) => {
    pool = fixture;
    url = target;
    const result = install(owner, runtime);
    expect(result.status, result.stderr).toBe(0);
    await pool.query(`CREATE ROLE ${login} LOGIN; GRANT ${runtime} TO ${login}`);
  }, async admin => {
    await admin.query(`DROP ROLE IF EXISTS ${login}, ${runtime}, ${owner}`);
  });

  async function asLogin(run: (db: PoolClient) => Promise<void>) {
    const db = await pool.connect();
    try {
      await db.query(`SET SESSION AUTHORIZATION ${login}`);
      await run(db);
    } finally {
      db.release(true);
    }
  }

  it("preserves owner-created baseline objects and data on a second install", async () => {
    await pool.query("INSERT INTO tags(user_id, name) VALUES ('fixture-reader', 'retained')");
    const result = install(owner, runtime);
    expect(result.status, result.stderr).toBe(0);
    expect((await pool.query("SELECT name FROM tags WHERE user_id='fixture-reader'")).rows).toEqual([{ name: "retained" }]);
    const objects = await pool.query(`SELECT nspowner AS owner FROM pg_namespace WHERE nspname='public'
      UNION SELECT relowner FROM pg_class WHERE relnamespace='public'::regnamespace
      UNION SELECT proowner FROM pg_proc WHERE pronamespace='public'::regnamespace
      UNION SELECT typowner FROM pg_type WHERE typnamespace='public'::regnamespace`);
    expect(objects.rows).toEqual((await pool.query("SELECT oid AS owner FROM pg_roles WHERE rolname=$1", [owner])).rows);
  });

  it("runs the MFA startup read, role check, advisory lock, sequence and tag DML as the runtime login", async () => {
    await asLogin(async db => {
      await db.query(`SELECT p.id, p.user_id, p.credential_id, p.public_key, p.counter,
        p.transports, p.name, p.created_at, p.last_used_at, t.user_id, t.factor_uid,
        c.id, c.user_id, c.kind, c.challenge, c.factor_ids, c.expires_at
        FROM auth_passkeys p, auth_totp_factors t, auth_security_challenges c WHERE false`);
      expect((await db.query("SELECT has_role('fixture-reader','admin') AS admin")).rows).toEqual([{ admin: false }]);
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended('fixture-lock', 0))");
      await db.query("SELECT nextval('source_health_events_id_seq'), currval('source_health_events_id_seq')");
      await db.query("SELECT last_value FROM source_health_events_id_seq");
      await db.query("INSERT INTO tags(user_id, name) VALUES ('fixture-writer', 'draft')");
      await db.query("UPDATE tags SET name='saved' WHERE user_id='fixture-writer'");
      expect((await db.query("SELECT name FROM tags WHERE user_id='fixture-writer'")).rows).toEqual([{ name: "saved" }]);
      expect((await db.query("DELETE FROM tags WHERE user_id='fixture-writer'")).rowCount).toBe(1);
    });
  });

  it("denies CREATE, ALTER, DROP and owner escalation to the runtime login", async () => {
    await asLogin(async db => {
      for (const sql of [
        "CREATE TABLE public.denied(id int)", "CREATE SCHEMA denied", "CREATE TEMP TABLE denied(id int)",
        "ALTER TABLE tags ADD COLUMN denied int", "DROP TABLE tags", "TRUNCATE tags CASCADE",
        "UPDATE adapter_definition_versions SET version=version WHERE false",
        "DELETE FROM adapter_definition_versions WHERE false",
        "SELECT setval('source_health_events_id_seq', 10)", `SET ROLE ${owner}`,
      ]) {
        await expect(db.query(sql), sql).rejects.toMatchObject({ code: "42501" });
      }
    });
  });

  it("grants limited privileges on future owner-created tables, sequences and functions", async () => {
    const db = await pool.connect();
    try {
      await db.query(`SET ROLE ${owner};
        ALTER DEFAULT PRIVILEGES GRANT TRUNCATE ON TABLES TO PUBLIC;
        ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT UPDATE ON SEQUENCES TO ${runtime}`);
      const result = install(owner, runtime);
      expect(result.status, result.stderr).toBe(0);
      await db.query(`CREATE TABLE future_item (id serial, body text);
        CREATE FUNCTION future_value() RETURNS int LANGUAGE sql AS 'SELECT 42'`);
    } finally {
      db.release(true);
    }
    await asLogin(async client => {
      await client.query("INSERT INTO future_item(body) VALUES ('draft')");
      await client.query("UPDATE future_item SET body='saved'");
      expect((await client.query("SELECT body, future_value() AS value FROM future_item")).rows).toEqual([{ body: "saved", value: 42 }]);
      expect((await client.query("DELETE FROM future_item")).rowCount).toBe(1);
      await client.query("SELECT last_value FROM future_item_id_seq");
      await expect(client.query("TRUNCATE future_item")).rejects.toMatchObject({ code: "42501" });
      await expect(client.query("ALTER TABLE future_item ADD COLUMN denied int")).rejects.toMatchObject({ code: "42501" });
      await expect(client.query("SELECT setval('future_item_id_seq', 10)")).rejects.toMatchObject({ code: "42501" });
    });
  });

  it("rejects a runtime_role with CREATE in another schema", async () => {
    await pool.query(`CREATE SCHEMA extra; GRANT CREATE ON SCHEMA extra TO ${runtime}`);
    try {
      const result = install(owner, runtime);
      expect(result.status).toBe(3);
      expect(result.stderr).toContain("Invalid runtime_role");
    } finally {
      await pool.query("DROP SCHEMA extra");
    }
  });

  it("refuses to adopt existing objects from another owner and rolls back role creation", async () => {
    await pool.query("CREATE TABLE operator_table(id int)");
    const alternate = "alternate_" + suffix;
    try {
      const result = install(owner, alternate);
      expect(result.status).toBe(3);
      expect(result.stderr).toContain("owner_role must own the existing GoodBrief baseline");
      expect((await pool.query("SELECT FROM pg_roles WHERE rolname=$1", [alternate])).rowCount).toBe(0);
      expect((await pool.query("SELECT relowner = current_user::regrole AS retained FROM pg_class WHERE oid='operator_table'::regclass")).rows)
        .toEqual([{ retained: true }]);
    } finally {
      await pool.query("DROP TABLE operator_table");
    }
  });

  it("rejects missing, empty, invalid, equal and privileged role inputs by name", () => {
    for (const [ownerRole, runtimeRole, setting] of [
      [undefined, runtime, "owner_role"], ["", runtime, "owner_role"], [owner, undefined, "runtime_role"],
      [owner, "", "runtime_role"], ["pg_read_all_data", runtime, "owner_role"],
      [owner, "invalid-name", "runtime_role"], [owner, owner, "runtime_role"], [owner, login, "runtime_role"],
    ]) {
      const result = install(ownerRole, runtimeRole);
      expect(result.status).toBe(3);
      expect(result.stderr).toContain(setting);
    }
  });
});
