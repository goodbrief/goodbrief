import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Pool } from "pg";
import { Webhook } from "svix";
import { describe, expect, it, vi } from "vitest";
import { contentRoutes } from "../../routes/content.js";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";

vi.mock("../../adapters/registered.js", () => ({ adapters: [] }));
let pool: Pool;
vi.mock("../../lib/db.js", () => ({
  query: (sql: string, values: unknown[]) => pool.query(sql, values),
  queryOne: async (sql: string, values: unknown[]) => (await pool.query(sql, values)).rows[0],
}));
const signingKey = randomBytes(32).toString("base64");
vi.mock("../../lib/secrets.js", () => ({
  getSecret: async (key: string) => key === "RESEND_WEBHOOK_SECRET" ? signingKey : undefined,
}));

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("newsletter delivery with an empty registry", () => {
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, db => { pool = db; });
  it.each([null, "classifieds"])("publishes one ordinary article for saved subtype %s", async subtype => {
    const owner = randomUUID(), feed = randomUUID();
    const recipient = (subtype ?? "ordinary") + "@example.com";
    await pool.query("INSERT INTO profiles(user_id) VALUES ($1)", [owner]);
    await pool.query(`INSERT INTO feeds(id,user_id,title,url,feed_type,feed_subtype,newsletter_address)
      VALUES ($1,$2,'Workshop bulletin',$3,'newsletter',$4,$5)`,
      [feed, owner, "https://example.com/bulletin", subtype, recipient]);

    const subject = "Workshop bulletin";
    const html = readFileSync(new URL("./fixtures/classifieds/issue.html", import.meta.url), "utf8");
    const text = readFileSync(new URL("./fixtures/classifieds/issue.txt", import.meta.url), "utf8");
    const body = JSON.stringify({ data: { to: [recipient], subject, html, text } });
    const date = new Date(), id = randomUUID();
    const response = await contentRoutes.request("/newsletter", { method: "POST", body, headers: {
      "svix-id": id, "svix-timestamp": String(Math.floor(date.getTime() / 1000)),
      "svix-signature": new Webhook(signingKey).sign(id, date, body),
    } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, title: subject });
    const articles = await pool.query("SELECT id,title,content_source FROM articles WHERE feed_id=$1 AND user_id=$2", [feed, owner]);
    expect(articles.rows).toEqual([{ id: expect.any(String), title: subject, content_source: "newsletter" }]);
    const archive = await pool.query(`SELECT article_id,status,listing_count FROM newsletter_raw_emails
      WHERE feed_id=$1 AND user_id=$2`, [feed, owner]);
    expect(archive.rows).toEqual([{ article_id: articles.rows[0].id, status: "done", listing_count: 0 }]);
  });
});
