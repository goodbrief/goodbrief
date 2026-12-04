import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { useBaselineDatabase } from "../../../test/baselineDatabase.js";

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("additive authoring migration", () => {
  let pool: Pool;
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, db => { pool = db; });
  it("reinstalls on an A2 baseline and grants only the authoring columns the runtime writes", async () => {
    const sql = (name: string) => readFileSync(new URL("../../../../../tools/db/migrations/adapter-authoring" + name, import.meta.url), "utf8");
    const baseline = readFileSync(new URL("../../../../../tools/dev/schema.sql", import.meta.url), "utf8");
    expect(baseline).toContain(sql(".up.sql"));
    const role = "fixture_" + randomUUID().split("-").join("");
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query(sql(".down.sql"));
      expect((await c.query("SELECT to_regclass('public.adapter_definitions') AS a2")).rows[0].a2).toBe("adapter_definitions");
      await c.query(sql(".up.sql"));
      await c.query("CREATE ROLE " + role);
      await c.query(sql("-privileges.sql").split(':"runtime_role"').join(role));
      for (const [col, allowed] of [["candidate", false], ["candidate_digest", false], ["samples", false], ["fixture_digest", false],
        ["base_revision", false], ["user_id", false], ["result", true], ["superseded", true], ["confirmed_version_id", true]]) {
        expect((await c.query("SELECT has_column_privilege($1,'adapter_proposals',$2,'UPDATE') AS ok", [role, col])).rows[0].ok).toBe(allowed);
      }
    } finally { await c.query("ROLLBACK"); c.release(); }
  });
});
