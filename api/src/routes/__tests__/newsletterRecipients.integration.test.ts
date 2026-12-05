import { randomBytes, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { Webhook } from "svix";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withInternalUserRequest } from "../../lib/internalUserRequest.js";
import { executeControl } from "../../lib/mcpControlTools.js";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
import { contentRoutes } from "../content.js";
import { feedsRoutes } from "../feeds.js";

let pool: Pool;
const signingKey = randomBytes(32).toString("base64");
vi.mock("../../lib/db.js", () => ({
  query: (sql: string, values: unknown[]) => pool.query(sql, values),
  queryOne: async (sql: string, values: unknown[]) => (await pool.query(sql, values)).rows[0],
  queryRows: async (sql: string, values: unknown[]) => (await pool.query(sql, values)).rows,
}));
vi.mock("../../lib/secrets.js", () => ({
  getSecret: async (key: string) => key === "RESEND_WEBHOOK_SECRET" ? signingKey : undefined,
}));

async function savedFeed(address: string, type = "newsletter") {
  const owner = randomUUID(), id = randomUUID();
  await pool.query("INSERT INTO profiles(user_id) VALUES ($1)", [owner]);
  await pool.query(`INSERT INTO feeds(id, user_id, title, url, feed_type, newsletter_address)
    VALUES ($1, $2, 'Bulletin', $3, $4, $5)`, [id, owner, "https://example.com/feed", type, address]);
  return { feed_id: id, user_id: owner };
}

async function delivery(to: string[]) {
  const id = randomUUID(), date = new Date();
  const body = JSON.stringify({ data: { to, subject: id, text: "Bulletin" } });
  const response = await contentRoutes.request("/newsletter", { method: "POST", body, headers: {
    "svix-id": id, "svix-timestamp": String(Math.floor(date.getTime() / 1000)),
    "svix-signature": new Webhook(signingKey).sign(id, date, body),
  } });
  const articles = await pool.query("SELECT feed_id, user_id FROM articles WHERE title = $1", [id]);
  const archive = await pool.query("SELECT feed_id, user_id FROM newsletter_raw_emails WHERE subject = $1", [id]);
  return { status: response.status, articles: articles.rows, archive: archive.rows };
}

async function writeFeed(owner: string, body: Record<string, unknown>, id?: string) {
  const request = new Request("https://example.com/" + (id ?? ""), {
    method: id ? "PATCH" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const response = await withInternalUserRequest(owner, request, async () => feedsRoutes.fetch(request));
  expect(response.status).toBe(200);
  return response.json();
}

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("newsletter recipients", () => {
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, db => { pool = db; });
  afterEach(() => vi.unstubAllEnvs());

  it("prefers an exact recipient anywhere in the delivery list", async () => {
    await savedFeed("alternate@old.example.com");
    await savedFeed("edition@old.example.com");
    const target = await savedFeed("edition@example.com");
    expect(await delivery(["alternate@example.com", "Bulletin <Edition@Example.com>"]))
      .toEqual({ status: 200, articles: [target], archive: [target] });
  });

  it.each([
    ['"daily digest"@example.com', 'Bulletin <"Daily Digest"@Example.com>'],
    ['"daily@desk"@example.com', '"Daily@Desk"@example.com'],
    [" padded@example.com ", "Bulletin < padded@example.com >"],
    ["legacy-alias", " Legacy-Alias "],
  ])("delivers the stored legacy address %s by exact match", async (stored, recipient) => {
    const target = await savedFeed(stored);
    expect(await delivery([recipient])).toEqual({ status: 200, articles: [target], archive: [target] });
  });

  it("matches the stored domain regardless of case before considering migration", async () => {
    const target = await savedFeed("journal@InBound.Example.com");
    await savedFeed("journal@old.example.com");
    expect(await delivery(["Journal@inbound.example.com"])).toEqual({ status: 200, articles: [target], archive: [target] });
  });

  it("preserves recipient order across full-address matches with different domain spellings", async () => {
    const first = await savedFeed("first-edition@InBound.Example.com");
    const second = await savedFeed("second-edition@example.com");
    const to = ["first-edition@inbound.example.com", "second-edition@example.com"];
    expect(await delivery(to)).toEqual({ status: 200, articles: [first], archive: [first] });
    expect(await delivery(to.reverse())).toEqual({ status: 200, articles: [second], archive: [second] });
  });

  it("preserves local-part case when comparing legacy domains", async () => {
    const target = await savedFeed("Digest@InBound.Example.com");
    await savedFeed("digest@InBound.Example.com");
    expect(await delivery(["Digest@inbound.example.com"])).toEqual({ status: 200, articles: [target], archive: [target] });
  });

  it("declines ambiguous domain spellings and preserves a main-compatible exact match", async () => {
    await savedFeed("circular@Inbound.example.com");
    await savedFeed("circular@INBOUND.example.com");
    await savedFeed("other-circular@old.example.com");
    const to = ["circular@inbound.example.com", "other-circular@example.com"];
    expect(await delivery(to)).toEqual({ status: 404, articles: [], archive: [] });
    const target = await savedFeed(to[0]);
    expect(await delivery(to)).toEqual({ status: 200, articles: [target], archive: [target] });
  });

  it("limits migration matching to simple mailbox shapes", async () => {
    await savedFeed('"legacy digest"@old.example.com');
    await savedFeed("old-digest@desk@old.example.com");
    expect(await delivery(["old-digest@example.com"])).toEqual({ status: 404, articles: [], archive: [] });
    expect(await delivery(['"legacy digest"@example.com'])).toEqual({ status: 404, articles: [], archive: [] });
  });

  it.each(["%", "_"])("matches %s literally in a migrated local part", async character => {
    const part = "letter" + character + "box";
    await savedFeed("letter" + (character === "%" ? "wide" : "x") + "box@old.example.com");
    const to = [part + "@example.com"];
    expect(await delivery(to)).toEqual({ status: 404, articles: [], archive: [] });
    const target = await savedFeed(part + "@old.example.com");
    expect(await delivery(to)).toEqual({ status: 200, articles: [target], archive: [target] });
  });

  it("declines a migrated recipient shared by two newsletter feeds", async () => {
    await savedFeed("shared@first.example.com");
    await savedFeed("shared@second.example.com");
    expect(await delivery(["shared@example.com"])).toEqual({ status: 404, articles: [], archive: [] });
  });

  it("preserves stored exact addresses and considers only newsletters for migration", async () => {
    const exact = await savedFeed("weekly@example.com", "rss");
    const target = await savedFeed("weekly@old.example.com");
    expect(await delivery(["weekly@example.com"])).toEqual({ status: 200, articles: [exact], archive: [exact] });
    expect(await delivery(["weekly@new.example.com"])).toEqual({ status: 200, articles: [target], archive: [target] });
  });

  it("assigns the receiving address on create and preserves it on update", async () => {
    vi.stubEnv("INBOUND_EMAIL_DOMAIN", "example.com");
    const owner = randomUUID();
    await pool.query("INSERT INTO profiles(user_id) VALUES ($1)", [owner]);
    const supplied = { newsletter_address: "requested@example.com" };
    const url = "https://example.com/bulletin";
    const feed = await writeFeed(owner, { title: "Bulletin", feed_type: "newsletter", url, ...supplied });
    expect(feed.url).toBe(url);
    expect(feed.newsletter_address).toMatch(/^newsletter-[0-9a-f-]{36}@example\.com$/);
    const edited = await writeFeed(owner, { title: "Renamed", ...supplied }, feed.id);
    expect(edited).toMatchObject({ title: "Renamed", newsletter_address: feed.newsletter_address });
    const rss = await writeFeed(owner, { title: "Feed", url: "https://example.com/rss", ...supplied });
    expect(rss.newsletter_address).toBeNull();
  });

  it("uses the owner's configured inbound domain for MCP newsletter creation", async () => {
    const owner = randomUUID();
    const config = { inbound_email_domain: "InBound.Example.com", resend_api_key: randomUUID() };
    await pool.query("INSERT INTO profiles(user_id, preferences) VALUES ($1, $2)", [owner, { newsletter_config: config }]);
    const create = (args: Record<string, unknown>) =>
      executeControl(owner, "create_newsletter_source", args, new Set(["sources"]));
    await expect(create({ title: "Bulletin", newsletter_address: "requested@example.com" }))
      .rejects.toThrow("Unsupported field");
    const feed = await create({ title: "Bulletin" });
    const { rows } = await pool.query(
      "SELECT url, newsletter_address FROM feeds WHERE id = $1 AND user_id = $2", [feed.id, owner],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].url).toMatch(/^newsletter:\/\/[0-9a-f-]{36}$/);
    expect(rows[0].newsletter_address).toBe("newsletter-" + rows[0].url.slice("newsletter://".length) + "@inbound.example.com");
    expect(feed.newsletter_address).toBe(rows[0].newsletter_address);
  });
});
