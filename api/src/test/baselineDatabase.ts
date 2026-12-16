import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Client, Pool } from "pg";
import { afterAll, beforeAll } from "vitest";

/** Each suite owns an empty database, including its triggers, indexes and search path. */
export function useDisposableDatabase(
  connectionString: string | undefined,
  initialize: (pool: Pool, url: URL) => Promise<void>,
  afterDrop?: (admin: Client) => Promise<void>,
) {
  const database = "fixture_" + randomUUID().replaceAll("-", "");
  let admin: Client | undefined;
  let pool: Pool | undefined;
  let created = false;

  beforeAll(async () => {
    const url = new URL(connectionString!);
    if (!["localhost", "127.0.0.1"].includes(url.hostname) || url.pathname !== "/mcp_test" || url.search) {
      throw new Error("A disposable local mcp_test database is required");
    }
    admin = new Client({ connectionString });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${database} TEMPLATE template0`);
    created = true;
    url.pathname = "/" + database;
    pool = new Pool({ connectionString: url.toString() });
    await initialize(pool, url);
  });

  afterAll(async () => {
    try {
      await pool?.end();
      if (created) {
        await admin!.query(`DROP DATABASE ${database}`);
        await afterDrop?.(admin!);
      }
    } finally {
      await admin?.end();
    }
  });
}

export function useBaselineDatabase(connectionString: string | undefined, use: (pool: Pool) => void) {
  useDisposableDatabase(connectionString, async pool => {
    const schema = readFileSync(new URL("../../../tools/dev/schema.sql", import.meta.url), "utf8");
    const pronunciations = readFileSync(
      new URL("../../../tools/db/seeds/recap-pronunciations.sql", import.meta.url),
      "utf8",
    );
    // pg_dump brackets psql restores with these client commands. The pg driver accepts SQL only.
    const sql = schema.replace(/^\\(?:un)?restrict [a-zA-Z0-9]+$/gm, "");
    await pool.query(sql + "\n" + pronunciations + "\nRESET ALL;");
    use(pool);
  });
}
