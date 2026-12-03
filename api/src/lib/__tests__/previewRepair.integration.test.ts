import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { APPLY_PREVIEW_REPAIR_SQL, READ_PREVIEW_REPAIR_SQL, READ_NULL_PREVIEW_REPAIR_SQL } from "../previewRepair.js";

const databaseUrl = process.env.MCP_TEST_DATABASE_URL;
const id = "00000000-0000-4000-8000-000000000001";
let pool: Pool;
describe.skipIf(!databaseUrl)("preview repair tenant/CAS boundaries (PostgreSQL)", () => {
  beforeAll(async () => {
    const target = new URL(databaseUrl!);
    if (!["localhost", "127.0.0.1"].includes(target.hostname) || target.pathname !== "/mcp_test") throw new Error("Disposable local mcp_test database required");
    pool = new Pool({ connectionString: databaseUrl, options: "-c search_path=preview_repair_test,public" });
    await pool.query("CREATE SCHEMA preview_repair_test; CREATE TABLE preview_repair_test.articles(id uuid PRIMARY KEY,user_id text,excerpt text,content text,is_read boolean,created_at timestamptz,feed_id uuid,content_source text); CREATE TABLE preview_repair_test.feeds(id uuid,user_id text,feed_type text,feed_subtype text)");
  });
  beforeEach(async () => {
    await pool.query("TRUNCATE articles");
    await pool.query("INSERT INTO articles(id,user_id,excerpt,content,is_read) VALUES($1,'owner','Old','Original body',true)", [id]);
  });
  afterAll(async () => {
    if (pool) { await pool.query("DROP SCHEMA preview_repair_test CASCADE"); await pool.end(); }
  });
  const change = (user = "owner", before: string | null = "Old") => pool.query(APPLY_PREVIEW_REPAIR_SQL, [
    JSON.stringify([{ id, user_id: user, before, after: "Clean 96 & more", type: "newsletter" }]),
  ]);
  it("changes only the excerpt", async () => {
    expect((await change()).rowCount).toBe(1);
    expect((await pool.query("SELECT * FROM articles")).rows[0]).toMatchObject({
      user_id: "owner", excerpt: "Clean 96 & more", content: "Original body", is_read: true,
    });
  });
  it("rejects another user's article even with a correct id", async () => {
    expect((await change("other")).rowCount).toBe(0);
  });
  it("preserves concurrent edits", async () => {
    await pool.query("UPDATE articles SET excerpt='Concurrent edit'");
    expect((await change()).rowCount).toBe(0);
  });
  it("handles null originals and repeated applications safely", async () => {
    await pool.query("UPDATE articles SET excerpt=NULL");
    expect((await change("owner", null)).rowCount).toBe(1);
    expect((await change("owner", null)).rowCount).toBe(0);
  });
  it("enumerates microsecond dates and null dates without crossing owners", async () => {
    const second = "00000000-0000-4000-8000-000000000002";
    const third = "00000000-0000-4000-8000-000000000003";
    await pool.query("INSERT INTO articles(id,user_id,created_at) VALUES($1,'owner','2020-01-01T00:00:00.000001Z'),($2,'owner','2020-01-01T00:00:00.000002Z')", [second, third]);
    expect((await pool.query(READ_PREVIEW_REPAIR_SQL, ["other", null, null])).rowCount).toBe(0);
    const firstPage = await pool.query(READ_PREVIEW_REPAIR_SQL, ["owner", null, null]);
    expect(firstPage.rows.map((r) => r.id)).toEqual([third, second]);
    const cursor = firstPage.rows[0];
    expect((await pool.query(READ_PREVIEW_REPAIR_SQL, ["owner", cursor.saved_at, cursor.id])).rows.map((r) => r.id)).toEqual([second]);
    expect((await pool.query(READ_NULL_PREVIEW_REPAIR_SQL, ["owner", null])).rows.map((r) => r.id)).toEqual([id]);
    expect((await pool.query(READ_NULL_PREVIEW_REPAIR_SQL, ["owner", id])).rowCount).toBe(0);
  });
});
