import { readFileSync } from "node:fs";
import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
import { SECURITY_SCHEMA_SQL } from "../startup.js";

const migration = (direction: "up" | "down") => readFileSync(new URL(
  `../../../../tools/db/migrations/signup-decision-tokens.${direction}.sql`, import.meta.url), "utf8");

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("signup decision migration", () => {
  let pool: Pool;
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, db => { pool = db; });
  const columns = async () => (await pool.query(`SELECT column_name FROM information_schema.columns
    WHERE table_schema='public' AND table_name='profiles' ORDER BY ordinal_position`)).rows;

  it("requires the signup columns for startup", async () => {
    await pool.query(SECURITY_SCHEMA_SQL);
    await pool.query(migration("down"));
    await expect(pool.query(SECURITY_SCHEMA_SQL)).rejects.toMatchObject({ code: "42703" });
    await pool.query(migration("up"));
    await pool.query(SECURITY_SCHEMA_SQL);
  });

  it("matches the fresh profile layout after upgrade", async () => {
    const fresh = await columns();
    await pool.query(migration("down"));
    await pool.query(migration("up"));
    expect(await columns()).toEqual(fresh);
  });

  it("keeps only mailed live decisions and anchors pending deadlines", async () => {
    await pool.query(migration("down"));
    await pool.query(`INSERT INTO profiles
      (user_id, approval_token, approval_email_sent, created_at, approved, signup_rejected_at) VALUES
      ('mailed', gen_random_uuid(), true, now(), false, NULL),
      ('unsent', gen_random_uuid(), false, now(), false, NULL),
      ('expired', gen_random_uuid(), true, now() - interval '25 hours', false, NULL),
      ('approved', gen_random_uuid(), true, now(), true, NULL),
      ('rejected', gen_random_uuid(), true, now(), false, now()),
      ('missing', NULL, true, now(), false, NULL)`);
    await pool.query(migration("up"));
    const rows = await pool.query(`SELECT user_id, approval_token_digest IS NOT NULL AS retained,
      approval_expires_at = created_at + interval '24 hours' AS anchored, approval_email_sent AS sent
      FROM profiles ORDER BY user_id`);
    expect(rows.rows).toEqual([
      { user_id: "approved", retained: false, anchored: null, sent: true },
      { user_id: "expired", retained: false, anchored: true, sent: true },
      { user_id: "mailed", retained: true, anchored: true, sent: true },
      { user_id: "missing", retained: false, anchored: true, sent: false },
      { user_id: "rejected", retained: false, anchored: null, sent: true },
      { user_id: "unsent", retained: false, anchored: true, sent: false },
    ]);
  });

  it("reports only the count of duplicate groups requiring reissue", async () => {
    await pool.query(migration("down"));
    await pool.query(`WITH shared AS (SELECT gen_random_uuid() AS id)
      INSERT INTO profiles (user_id, approval_token, approval_email_sent)
      SELECT name, shared.id, name='group-first' FROM shared, (VALUES ('group-first'), ('group-second')) AS names(name)`);
    const client = await pool.connect();
    try {
      await expect(client.query(migration("up"))).rejects.toMatchObject({
        message: "Signup decisions require reissue for 1 duplicate groups",
      });
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
    await pool.query("UPDATE profiles SET approval_email_sent=false WHERE user_id='group-first'");
    await pool.query(migration("up"));
  });

  it("bounds profile lock waits in both directions and preserves the previous schema", async () => {
    const reader = await pool.connect();
    const writer = await pool.connect();
    try {
      for (const direction of ["down", "up"] as const) {
        const before = await columns();
        await reader.query("BEGIN");
        await reader.query("SELECT 1 FROM profiles LIMIT 1");
        // Outer bound keeps the regression finite if the migration loses its lock timeout.
        await writer.query("SET statement_timeout='4s'");
        await expect(writer.query(migration(direction))).rejects.toMatchObject({ code: "55P03" });
        await writer.query("ROLLBACK");
        await reader.query("ROLLBACK");
        expect(await columns()).toEqual(before);
        await writer.query(migration(direction));
      }
    } finally {
      await writer.query("ROLLBACK");
      await reader.query("ROLLBACK");
      writer.release();
      reader.release();
    }
  }, 12000);
});
