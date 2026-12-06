import { randomBytes, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { Webhook } from "svix";
import { describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../../../test/baselineDatabase.js";
import { contentRoutes } from "../../../routes/content.js";
import { executeReadTool } from "../../../lib/mcpReadTools.js";
import { parseListings } from "./parse.js";

vi.mock("../../registered.js", async () => ({ adapters: [(await import("./index.js")).classifieds] }));
let pool: Pool;
vi.mock("../../../lib/db.js", () => ({
  getPool: () => pool,
  query: (sql: string, values: unknown[]) => pool.query(sql, values),
  queryOne: async (sql: string, values: unknown[]) => (await pool.query(sql, values)).rows[0],
}));
const signingKey = randomBytes(32).toString("base64");
const cronKey = randomUUID();
vi.mock("../../../lib/secrets.js", () => ({
  getSecret: async (key: string) => ({ RESEND_WEBHOOK_SECRET: signingKey, CRON_SECRET: cronKey })[key],
}));

const listing = "Reading desk | https://example.test/listings/desk-7";
it("parses unique listing keys from bounded plain text", () => {
  expect(parseListings([listing, listing, "Footer", "Mirror | https://other.example.test/listings/desk-7"]
    .join("\r\n"))).toEqual([{ key: "desk-7", title: "Reading desk" }]);
  expect(parseListings(listing + "\n" + "é".repeat(8192))).toEqual([]);
});

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("classifieds installation", () => {
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, db => { pool = db; });
  const user = randomUUID(), other = randomUUID(), feed = randomUUID();
  const address = "bulletin@example.test";
  async function processNext() {
    const response = await contentRoutes.request("/classifieds/process-next", {
      method: "POST", headers: { Authorization: `Bearer ${cronKey}` },
    });
    expect(response.status).toBe(200);
    return response.json();
  }

  it("receives signed mail, publishes once and exposes scoped list and fetch", async () => {
    await pool.query("INSERT INTO profiles(user_id) VALUES ($1), ($2)", [user, other]);
    await pool.query(`INSERT INTO feeds(id,user_id,title,url,feed_type,feed_subtype,newsletter_address)
      VALUES ($1,$2,'Classifieds','https://example.test/bulletin','newsletter','listing_bulletin',$3)`,
      [feed, user, address]);
    const date = new Date(), id = randomUUID();
    const body = JSON.stringify({ data: { to: [address], subject: "Bulletin", text: listing } });
    const received = await contentRoutes.request("/newsletter", {
      method: "POST", body, headers: { "svix-id": id, "svix-timestamp": String(Math.floor(+date / 1000)),
        "svix-signature": new Webhook(signingKey).sign(id, date, body) },
    });
    expect(await received.json()).toMatchObject({ queued: true });
    expect((await contentRoutes.request("/classifieds/process-next", { method: "POST" })).status).toBe(401);
    expect(await Promise.all([processNext(), processNext()])).toEqual(expect.arrayContaining([
      { processed: true, listings: 1 }, { processed: false },
    ]));
    // Another delivery with the same publisher key still points to the same article.
    await pool.query("INSERT INTO newsletter_raw_emails(user_id,feed_id,text_body) VALUES ($1,$2,$3)", [user, feed, listing]);
    expect(await processNext()).toEqual({ processed: true, listings: 1 });
    const scopes = new Set(["articles:read"]), args = { collection: "classified_listing" };
    const list = (owner: string) => executeReadTool(owner, scopes, "list_library_records", args);
    const { records } = await list(user);
    expect(records).toHaveLength(1);
    const uri = records[0].uri;
    expect((await executeReadTool(user, scopes, "fetch", { uri })).title).toBe("Reading desk");
    await pool.query(`INSERT INTO articles(user_id,feed_id,title,url)
      VALUES ($1,$2,'Mismatched parent','https://example.test/orphan')`, [other, feed]);
    expect((await list(other)).records).toEqual([]);
    await expect(executeReadTool(other, scopes, "fetch", { uri })).rejects.toThrow("not found");
    await expect(executeReadTool(user, new Set(), "list_library_records", args)).rejects.toThrow("scope");
    await expect(executeReadTool(user, scopes, "search", { query: "desk", types: [args.collection] })).rejects.toThrow("supported search types");
  });

  it("only claims its own eligible subtype and records malformed input once", async () => {
    const owner = randomUUID(), stranger = randomUUID();
    await pool.query("INSERT INTO profiles(user_id) VALUES ($1), ($2)", [owner, stranger]);
    const queued = [];
    for (const [type, paused, mailOwner] of [
      ["ordinary", false, owner], ["listing_bulletin", true, owner], ["listing_bulletin", false, stranger],
      ["listing_bulletin", false, owner],
    ] as const) {
      const id = randomUUID();
      await pool.query(`INSERT INTO feeds(id,user_id,title,url,feed_type,feed_subtype,extraction_config)
        VALUES ($1,$2,'Bulletin',$3,'newsletter',$4,$5)`,
        [id, owner, `https://example.test/${id}`, type, { paused }]);
      const { rows } = await pool.query(`INSERT INTO newsletter_raw_emails(user_id,feed_id,text_body)
        VALUES ($1,$2,'No listing lines') RETURNING id`, [mailOwner, id]);
      queued.push(rows[0].id);
    }
    expect(await processNext()).toEqual({ processed: true, listings: 0 });
    expect(await processNext()).toEqual({ processed: false });
    const { rows } = await pool.query(`SELECT status FROM newsletter_raw_emails
      WHERE id = ANY($1::uuid[]) ORDER BY array_position($1::uuid[], id)`, [queued]);
    expect(rows.map(row => row.status)).toEqual(["pending", "pending", "pending", "failed"]);
  });
});
