import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Context } from "hono";
import type { Pool } from "pg";
import { Webhook } from "svix";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
import { withInternalUserRequest } from "../../lib/internalUserRequest.js";
import { runDefinitionPreview } from "../preview.js";
import example from "../examples/classifieds.definition.json" with {type: "json"};
import {
  audit, bindFeed, createDefinition, getActiveBindingForFeed, listRecords, pauseBinding, saveVersion, upsertRecords,
  type BindingApproval
} from "../store.js";
import { reprocessRun } from "../reprocess.js";
import { claim, failShadowDelivery } from "../leases.js";
import { digestParts } from "../budget.js";
import { processNextRun, routeMail } from "../worker.js";
import { issueDefinition } from "./__tests__/newsletterFixtures.js";
import { runRecorded } from "./replay.js";
import type { Definition } from "../types.js";

let pool: Pool;
const signingKey = randomBytes(32).toString("base64");
const cronCredential = randomBytes(32).toString("hex");
const dbRead = vi.fn(async (sql: string, params: unknown[]) => (await pool.query(sql, params)).rows[0] ?? null);
const dbWrite = vi.fn(async (sql: string, params: unknown[]) => pool.query(sql, params));
const connect = vi.fn(() => pool);
vi.mock("../../lib/db.js", () => ({
  getPool: () => connect(), queryOne: (s, p) => dbRead(s, p), query: (s, p) => dbWrite(s, p),
  queryRows: async (s, p) => (await dbWrite(s, p)).rows,
}));
vi.mock("../../lib/secrets.js", () => ({ getSecret: async name => name === "RESEND_WEBHOOK_SECRET" ? signingKey : name === "CRON_SECRET" ? cronCredential : name === "RESEND_API_KEY" ? "fixture" : undefined }));
vi.mock("../../feeds/dispatcher.js", () => ({ syncAllFeeds: async () => ({ total: 0, synced: 0, errors: 0, skipped: 0 }) }));
vi.mock("../../lib/articleAttachmentStorage.js", async orig => ({ ...await orig<object>(), cleanupArticleAttachments: async () => { } }));
const verifyIdToken = vi.hoisted(() => vi.fn());
vi.mock("../../lib/firebase.js", () => ({ getAuth: () => ({ verifyIdToken }) }));
const fetchHop = vi.hoisted(() => vi.fn());
vi.mock("../../lib/ssrf.js", async orig => ({ ...await orig<object>(), safeFetch: fetchHop }));
const legacy = vi.hoisted(() => ({ prefs: vi.fn(), scrape: vi.fn(), key: vi.fn() }));
vi.mock("../../lib/gemini.js", () => ({ getUserPrefs: legacy.prefs }));
vi.mock("../../lib/firecrawl.js", async orig => ({ ...await orig<object>(), resolveUserFirecrawlKey: legacy.key, scrapeFirecrawl: legacy.scrape }));

const url = "https://example.org/bulletin";
const mail = {
  messageId: "issue-1", sender: "Bulletin <workshop@example.com>", subject: "Bulletin",
  text: "Lamp | https://example.com/listings/lamp\nDesk | https://example.com/listings/desk", html: ""
};
function session(owner: string) {
  const c = new Context(new Request("https://example.org/confirm"));
  c.set("userId", owner);
  c.set("isCron", false);
  return c;
}
async function source(kind = "newsletter") {
  const owner = randomUUID(), feed = randomUUID(), address = feed + "@example.org";
  await pool.query("INSERT INTO profiles(user_id,approved) VALUES ($1,true)", [owner]);
  await pool.query(`INSERT INTO feeds(id,user_id,url,title,feed_type,newsletter_address)
    VALUES ($1,$2,$3,'Bulletin',$4,$5)`, [feed, owner, url, kind, address]);
  return { owner, feed, address };
}
const crawl = {
  ...example, kind: "crawler", match: { origin: "https://example.org", pathPrefix: "/bulletin" },
  network: { allowedOrigins: ["https://example.org"], pathPrefixes: ["/bulletin"] }
};
async function setup(definition = example as unknown as Definition, options: Partial<BindingApproval> = {}) {
  const feed = await source(definition.kind);
  const { owner } = feed;
  const id = await createDefinition(owner, definition.name, definition.kind);
  const version = await saveVersion(owner, id, 0, definition);
  const approval: BindingApproval = {
    confirmed: true, feedId: feed.feed, versionId: version.id, mode: "active",
    publishMode: "item", includeInSearch: false, ...options
  };
  const binding = await bindFeed(owner, approval, session(owner));
  return { ...feed, id, version, binding, approval };
}
const issueLayouts: Definition = { ...issueDefinition, extract: {
  html: { layouts: [{ name: "article", items: issueDefinition.extract.html.items, columns: issueDefinition.extract.html.columns }] },
  expectedCount: { source: "subject", grammar: "leadingInteger", whenPresent: true, compare: "recognizedCards", onMismatch: "warn" },
} };
const fixture = (name: "issue" | "empty") => readFileSync(new URL(`./fixtures/classifieds/${name}.html`, import.meta.url), "utf8");
async function incidents(owner: string, binding: string) {
  return (await pool.query(`SELECT details FROM error_logs WHERE user_id=$1 AND function_name='adapter-processing'
    AND details->>'binding_id'=$2 ORDER BY details->>'error_class'`, [owner, binding])).rows.map(r => r.details);
}
async function runFor(binding: string) {
  return (await pool.query("SELECT * FROM adapter_runs WHERE binding_id=$1 ORDER BY started_at DESC", [binding])).rows[0];
}
async function publishMail(address: string, data: Record<string, unknown> = {}, id = randomUUID()) {
  const { contentRoutes } = await import("../../routes/content.js");
  const date = new Date();
  const body = JSON.stringify({ data: { to: [address], from: mail.sender, subject: mail.subject, text: mail.text, message_id: mail.messageId, ...data } });
  return contentRoutes.request("/newsletter", {
    method: "POST", body, headers: {
      "svix-id": id,
      "svix-timestamp": String(Math.floor(date.getTime() / 1000)), "svix-signature": new Webhook(signingKey).sign(id, date, body)
    }
  });
}
async function sync(owner: string, feed: string) {
  const { syncCrawler } = await import("../../feeds/adapters/crawler.js");
  return syncCrawler({
    id: feed, user_id: owner, url, title: "Bulletin", feed_type: "crawler", feed_subtype: null,
    extraction_config: {}, sync_last_success_at: null
  }, { isCron: true });
}
const input = { kind: "newsletter" as const, subject: mail.subject, sender: "workshop@example.com", body: mail.text };
const preview = runDefinitionPreview(example, input);

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("bound ingestion on the restored baseline", () => {
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, db => { pool = db; });
  beforeEach(() => {
    vi.clearAllMocks();
    legacy.prefs.mockResolvedValue({});
    legacy.scrape.mockImplementation(async () => Response.json({ data: { markdown: "Bulletin" } }));
  });


  it.each(["message", "header", "event", "receiving"])("archives parallel unbound retries once using the %s ID", async key => {
    const { address, owner } = await source();
    const eventId = randomUUID();
    const data = {
      message_id: key === "message" ? "first@example.com" : undefined,
      headers: key === "header" ? { "MESSAGE-ID": "first@example.com" } : undefined,
      email_id: key === "receiving" ? randomUUID() : undefined,
    };
    if (data.email_id) vi.stubGlobal("fetch", async () => Response.json({ text: mail.text }));
    const deliver = () => publishMail(address, data, key === "event" ? eventId : randomUUID());
    try {
      for (const response of await Promise.all([deliver(), deliver()])) expect(response.status).toBe(200);
      expect((await deliver()).status).toBe(200);
    } finally { vi.unstubAllGlobals(); }
    const articles = await pool.query("SELECT id FROM articles WHERE user_id=$1", [owner]);
    expect(articles.rowCount).toBe(1);
    expect((await pool.query("SELECT article_id FROM newsletter_raw_emails WHERE user_id=$1", [owner])).rows)
      .toEqual([{ article_id: articles.rows[0].id }]);

    expect((await publishMail(address, { message_id: "second@example.com" })).status).toBe(200);
    expect((await pool.query("SELECT id FROM articles WHERE user_id=$1", [owner])).rowCount).toBe(2);
  });

  it("reuses a timestamp URL linked to the same archived mail on an unbound feed", async () => {
    const { address, owner, feed } = await source();
    const url = `newsletter://${feed}/1700000000000`;
    const { rows: [article] } = await pool.query(`INSERT INTO articles(user_id,feed_id,url,title,content_source,published_at)
      VALUES ($1,$2,$3,'Original','newsletter',now()) RETURNING id,published_at`, [owner, feed, url]);
    await pool.query(`INSERT INTO newsletter_raw_emails(user_id,feed_id,article_id,message_id,email_date,status)
      VALUES ($1,$2,$3,$4,$5,'done')`, [owner, feed, article.id, mail.messageId, article.published_at]);
    expect((await publishMail(address)).status).toBe(200);
    expect((await pool.query("SELECT id,url,title FROM articles WHERE user_id=$1", [owner])).rows)
      .toEqual([{ id: article.id, url, title: mail.subject }]);
    expect((await pool.query("SELECT id FROM newsletter_raw_emails WHERE user_id=$1", [owner])).rowCount).toBe(1);
  });

  it("reuses a previous run URL even when the ordinary archive is missing", async () => {
    const { address, owner, feed } = await setup(undefined, { mode: "shadow" });
    const delivery = await routeMail(owner, feed, mail);
    if (!delivery || typeof delivery !== "object") throw new Error("Expected a shadow run");
    const url = `newsletter://${feed}/${delivery.shadowRunId}`;
    await pool.query(`INSERT INTO articles(user_id,feed_id,url,title,content_source,published_at)
      VALUES ($1,$2,$3,'Original','newsletter',now())`, [owner, feed, url]);
    expect((await publishMail(address)).status).toBe(200);
    expect((await pool.query("SELECT url,title FROM articles WHERE user_id=$1", [owner])).rows)
      .toEqual([{ url, title: mail.subject }]);
  });

  it("preserves ordinary ingestion for unbound feeds", async () => {
    const ordinary = await source(), crawler = await source("crawler");
    expect(await (await publishMail(ordinary.address)).json()).toEqual({ success: true, title: "Bulletin" });
    expect(await sync(crawler.owner, crawler.feed)).toMatchObject({ status: "success", inserted: 1 });
    expect(legacy.scrape).toHaveBeenCalledOnce();
  });

  it("validates versions, hashes canonical JSON and serializes competing CAS saves", async () => {
    await expect(createDefinition(randomUUID(), "Bulletin", "newsletter")).rejects.toThrow();
    const { id, owner, version, feed } = await setup();
    await expect(saveVersion(owner, id, 1, { ...example, script: "unused" })).rejects.toThrow();
    const reordered = Object.fromEntries(Object.entries(example).reverse());
    const saves = await Promise.allSettled([saveVersion(owner, id, 1, reordered), saveVersion(owner, id, 1, example)]);
    expect(saves.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(saves.find(r => r.status === "fulfilled")).toMatchObject({ value: { version: 2, digest: version.digest } });
    expect(saves.find(r => r.status === "rejected")).toMatchObject({ reason: new Error("Definition base version conflict") });
    const newer = await saveVersion(owner, id, 2, { ...example, name: "New version" });
    expect(newer.digest).not.toBe(version.digest);
    expect((await getActiveBindingForFeed(owner, feed)).definition.name).toBe(example.name);
  });

  it("requires an owning human session and guards version, binding, feed, run, records and audit", async () => {
    const a = await setup(), b = await setup();
    await expect(saveVersion(b.owner, a.id, 1, example)).rejects.toThrow("unavailable");
    await expect(audit(b.owner, a.id, "pause")).rejects.toThrow("unavailable");
    await expect(pauseBinding(b.owner, a.binding)).rejects.toThrow("unavailable");
    expect(await getActiveBindingForFeed(b.owner, a.feed)).toBeNull();
    const c = session(a.owner);
    await expect(bindFeed(b.owner, b.approval, c)).rejects.toThrow("confirmation");
    await expect(withInternalUserRequest(a.owner, c.req.raw, () => bindFeed(a.owner, a.approval, c))).rejects.toThrow("confirmation");
    await expect(bindFeed(a.owner, { ...a.approval, feedId: b.feed }, c)).rejects.toThrow("unavailable");
    await expect(bindFeed(a.owner, { ...a.approval, versionId: b.version.id }, c)).rejects.toThrow("unavailable");
    expect(await routeMail(b.owner, a.feed, mail)).toBeNull();
    await routeMail(a.owner, a.feed, mail);
    const { id } = await runFor(a.binding);
    expect(await claim(b.owner, id)).toBeNull();
    const lease = await claim(a.owner, id);
    await expect(upsertRecords(b.owner, lease, preview)).rejects.toThrow("fenced");
    await upsertRecords(a.owner, lease, preview);
    expect(await listRecords(b.owner)).toEqual([]);
    const [first] = await listRecords(a.owner, 1);
    const second = await listRecords(a.owner, 1, { id: first.id, created_at: first.created_at });
    expect(second).toHaveLength(1);
    expect(second[0].id).not.toBe(first.id);
    await expect(listRecords(a.owner, 0)).rejects.toThrow();
  });

  it("pages by creation time at PostgreSQL microsecond precision", async () => {
    const { owner, feed, binding } = await setup();
    const [newer, older] = [randomUUID(), randomUUID()].sort(); // Smaller ID, later insert time.
    await pool.query(`INSERT INTO adapter_records(id,user_id,feed_id,binding_id,identity_key,fields,created_at)
      VALUES ($4,$1,$2,$3,repeat('a',64),'{}','2026-01-01T00:00:00.123457Z'),
             ($5,$1,$2,$3,repeat('b',64),'{}','2026-01-01T00:00:00.123456Z')`, [owner, feed, binding, newer, older]);
    const [first] = await listRecords(owner, 1);
    expect(first.id).toBe(newer);
    expect((await listRecords(owner, 1, { id: first.id, created_at: first.created_at })).map(row => row.id)).toEqual([older]);
  });

  it("keeps a current-record cursor stable when a later delivery updates the next row", async () => {
    const { owner, feed } = await setup();
    await routeMail(owner, feed, mail);
    await processNextRun();
    const initial = await listRecords(owner);
    expect(initial).toHaveLength(2);
    const [first, next] = initial;
    // Both inserts use the same transaction timestamp, so the larger UUID comes first.
    expect(first.created_at).toEqual(expect.any(String));
    expect(first.created_at).toBe(next.created_at);
    expect(first.id > next.id).toBe(true);
    const cursor = { created_at: first.created_at, id: first.id };
    expect(await listRecords(owner, 1)).toEqual([first]);

    await routeMail(owner, feed, { ...mail, messageId: "price-update",
      text: "Updated | https://example.com/listings/" + next.fields.key });
    expect(await processNextRun()).toEqual({ processed: true });
    const page = await listRecords(owner, 1, cursor);
    expect(page).toEqual([{ ...next, fields: { ...next.fields, title: "Updated" }, observed_at: expect.any(String) }]);
    expect(page[0].observed_at).not.toBe(next.observed_at);
    expect(await listRecords(owner)).toEqual([first, ...page]);
    expect(await listRecords(owner, 1, { created_at: next.created_at, id: next.id })).toEqual([]);
    expect(await listRecords(randomUUID(), 1, cursor)).toEqual([]);

    await expect(pool.query("UPDATE adapter_records SET created_at=created_at + interval '1 microsecond' WHERE id=$1",
      [next.id])).rejects.toMatchObject({ code: "23514", message: "adapter_records.created_at is immutable" });
  });

  it("queues signed mail once and commits one escaped article per identity across issues", async () => {
    const { owner, feed, address, binding } = await setup();
    for (const res of await Promise.all([publishMail(address), publishMail(address)]))
      expect(await res.json()).toEqual({ success: true, queued: true });
    expect(await processNextRun()).toEqual({ processed: true });
    expect(await processNextRun()).toEqual({ processed: false });
    expect(await runFor(binding)).toMatchObject({ generation: 1, status: "done", checkpoint: { input }, counts: { inserted: 2 } });
    await routeMail(owner, feed, { ...mail, messageId: "issue-2", text: mail.text.replace("Lamp", "<Lamp>") });
    await processNextRun();
    expect(await runFor(binding)).toMatchObject({ counts: { inserted: 0 } });
    const articles = (await pool.query("SELECT content FROM articles WHERE user_id=$1", [owner])).rows;
    expect(articles).toHaveLength(2);
    expect(articles.some(a => a.content.includes("&lt;Lamp&gt;"))).toBe(true);
    const { chronologicalSearchSql } = await import("../../lib/articleSearch.js");
    expect((await pool.query(chronologicalSearchSql, [owner, "desk", 10])).rows).toEqual([]);
    legacy.prefs.mockResolvedValue({ top_stories_enabled: true });
    const { clusterTopStories } = await import("../../lib/storyClusters.js");
    expect(await clusterTopStories(owner)).toMatchObject({ reason: "only 0 articles in window" });
  });

  it("publishes an opted-in delivery once and exposes an owner-only fixed MCP projection", async () => {
    const { owner, feed } = await setup(undefined, { publishMode: "issue", includeInSearch: true });
    await routeMail(owner, feed, mail);
    await processNextRun();
    const records = await listRecords(owner);
    expect(records).toHaveLength(2);
    expect(records[0].article_id).toBe(records[1].article_id);
    await routeMail(owner, feed, mail);
    await processNextRun();
    expect((await pool.query("SELECT id FROM articles WHERE user_id=$1", [owner])).rowCount).toBe(1);
    const { chronologicalSearchSql } = await import("../../lib/articleSearch.js");
    expect((await pool.query(chronologicalSearchSql, [owner, "desk", 10])).rows).toHaveLength(1);
    vi.resetModules();
    const { libraryResource, libraryResourceSql, librarySearchSql } = await import("../../lib/mcpLibraryResources.js");
    const resource = libraryResource("adapter_record");
    expect(resource.scopes).toEqual(["articles:read"]);
    for (const caller of [owner, randomUUID()]) {
      const page = await pool.query(libraryResourceSql(resource), [caller]);
      expect(page.rows).toHaveLength(caller === owner ? 2 : 0);
      const hits = await pool.query(librarySearchSql(resource), [caller, "desk"]);
      expect(hits.rows).toHaveLength(caller === owner ? 1 : 0);
    }
    const { executeReadTool } = await import("../../lib/mcpReadTools.js");
    const uri = "goodbrief://adapter_record/" + records[0].id;
    const scopes = new Set(["articles:read"]);
    await expect(executeReadTool(randomUUID(), scopes, "fetch", { uri })).rejects.toThrow("Resource not found");
    await expect(executeReadTool(owner, new Set(), "fetch", { uri })).rejects.toThrow("scope");
    expect(await executeReadTool(owner, scopes, "fetch", { uri })).toHaveProperty("content_format", "json");
    const page = await executeReadTool(owner, scopes, "list_library_records", { collection: "adapter_record", query: "lamp" });
    expect(page).toMatchObject({ records: [expect.objectContaining({ feed_id: feed })] });
    const foreign = await source();
    await pool.query("UPDATE articles SET user_id=$1 WHERE id=$2", [foreign.owner, records[0].article_id]);
    expect((await pool.query(libraryResourceSql(resource), [owner])).rows).toEqual([]);
    expect(await listRecords(owner)).toEqual([]);
  });

  it("isolates duplicate issue deliveries across two feeds of one owner and another owner", async () => {
    const first = await setup(issueDefinition, { publishMode: "issue" });
    const other = await setup(issueDefinition, { publishMode: "issue" });
    const feed = randomUUID();
    await pool.query("INSERT INTO feeds(id,user_id,url,title,feed_type) VALUES ($1,$2,$3,'Second bulletin','newsletter')",
      [feed, first.owner, "https://example.com/second"]);
    const binding = await bindFeed(first.owner, { ...first.approval, feedId: feed }, session(first.owner));
    for (const target of [first, { owner: first.owner, feed, binding }, other]) {
      const delivery = { ...mail, html: fixture("issue") };
      await Promise.all([routeMail(target.owner, target.feed, delivery), routeMail(target.owner, target.feed, delivery)]);
      expect(await processNextRun()).toEqual({ processed: true });
      expect(await processNextRun()).toEqual({ processed: false });
      const run = await runFor(target.binding);
      expect(run).toMatchObject({ status: "done", counts: { extracted: 4, items: 3, inserted: 3, articlesInserted: 1 } });
      const children = (await listRecords(target.owner)).filter(r => r.feed_id === target.feed);
      expect(children).toHaveLength(3);
      expect(new Set(children.map(r => r.article_id))).toEqual(new Set([run.id]));
    }
    expect(await listRecords(first.owner)).toHaveLength(6);
    await routeMail(first.owner, first.feed, { ...mail, messageId: "next-issue", html: fixture("issue") });
    await processNextRun();
    expect(await listRecords(first.owner)).toHaveLength(9);
    expect(await listRecords(other.owner)).toHaveLength(3);
  });

  it("reprocesses the recorded issue with its confirmed version and fences old generations", async () => {
    const feed = await setup(issueLayouts, { publishMode: "issue" });
    await expect(bindFeed(feed.owner, { ...feed.approval, publishMode: "items" }, session(feed.owner))).rejects.toThrow();
    const subject = "5 cards";
    const html = fixture("issue").replace("</main>", "<article>Missing link</article></main>");
    await routeMail(feed.owner, feed.feed, { ...mail, subject, html });
    await processNextRun();
    const run = await runFor(feed.binding);
    expect(run.counts).toMatchObject({ extracted: 5, items: 3, rejected: 1, warnings: 0, empty: false, articlesInserted: 1 });
    const original = await listRecords(feed.owner);
    await saveVersion(feed.owner, feed.id, 1, { ...issueDefinition, match: { subjectContains: "Other template", senderDomain: "example.com" } });
    expect(await reprocessRun(randomUUID(), run.id, run.generation)).toBe(false);
    // Remove a value to demonstrate that replay actually re-extracts and writes the fields.
    await pool.query("UPDATE adapter_records SET fields='{}' WHERE user_id=$1 AND article_id=$2", [feed.owner, run.id]);
    for (let generation = 1; generation <= 4; generation++) {
      expect((await Promise.all([reprocessRun(feed.owner, run.id, generation), reprocessRun(feed.owner, run.id, generation)])).sort())
        .toEqual([false, true]);
      await processNextRun();
      expect(await reprocessRun(feed.owner, run.id, generation)).toBe(false);
      expect(await runFor(feed.binding)).toMatchObject({ status: "done", generation: generation + 1,
        counts: { extracted: 5, items: 3, rejected: 1, warnings: 0, inserted: 0, articlesInserted: 0, attempts: 1 } });
      expect(await listRecords(feed.owner)).toEqual(original);
    }
    expect((await pool.query("SELECT title FROM articles WHERE user_id=$1", [feed.owner])).rows).toEqual([{ title: subject }]);
    await pauseBinding(feed.owner, feed.binding);
    expect(await reprocessRun(feed.owner, run.id, 5)).toBe(false);
  });

  it("recognizes empty mail and records separate, deduplicated incidents for missing HTML and template drift", async () => {
    const { owner, feed, binding } = await setup(issueLayouts, { publishMode: "issue" });
    await routeMail(owner, feed, { ...mail, subject: "1 card", html: fixture("empty") });
    await processNextRun();
    expect(await runFor(binding)).toMatchObject({ status: "done", error_class: null,
      counts: { extracted: 0, inserted: 0, warnings: 1, empty: true, articlesInserted: 1 } });
    await routeMail(owner, feed, { ...mail, messageId: "zero", subject: "0 cards", html: "<main></main>" });
    await processNextRun();
    expect(await runFor(binding)).toMatchObject({ status: "done", counts: { empty: true, warnings: 0, articlesInserted: 1 } });
    const marker = "There are no listings in this issue.";
    for (const [messageId, html, category] of [
      ["absent", "", "missing_html"], ["blank", "   ", "missing_html"],
      ["changed", "<section>Different layout</section>", "unrecognized_template"],
      ["attribute", `<p title="${marker}">Changed layout</p>`, "unrecognized_template"],
      ["script", `<main><script>${marker}</script></main>`, "unrecognized_template"],
    ]) {
      await routeMail(owner, feed, { ...mail, messageId, html });
      await expect(processNextRun()).rejects.toThrow(category);
      expect(await runFor(binding)).toMatchObject({ status: "failed", error_class: category,
        counts: { extracted: 0, inserted: 0, attempts: 1 } });
    }
    expect(await listRecords(owner)).toEqual([]);
    await routeMail(owner, feed, { ...mail, messageId: "other-envelope", sender: "bulletin@alerts.example.com", html: "" });
    await expect(processNextRun()).rejects.toThrow("unrecognized_template");
    expect((await pool.query("SELECT id FROM articles WHERE user_id=$1", [owner])).rowCount).toBe(2);
    expect(await incidents(owner, binding)).toEqual(["missing_html", "unrecognized_template"].map(error_class => ({ binding_id: binding, error_class })));
    expect(await incidents(randomUUID(), binding)).toEqual([]);
  });

  it("accepts an explicit noItems rule on a present document and still fails on missing HTML", async () => {
    const { owner, feed, binding } = await setup({ ...issueDefinition, emptyResult: { when: "noItems" } }, { publishMode: "issue" });
    await routeMail(owner, feed, { ...mail, html: "<main></main>" });
    await processNextRun();
    expect(await runFor(binding)).toMatchObject({ status: "done", counts: { empty: true, articlesInserted: 1 } });
    await routeMail(owner, feed, { ...mail, messageId: "absent" });
    await expect(processNextRun()).rejects.toThrow("missing_html");
  });

  it("accepts an A2 pending checkpoint and requires recorded input for historical replay", async () => {
    const { owner, feed, binding } = await setup({ ...example, publish: { mode: "items" } } as Definition, { publishMode: "items" });
    await routeMail(owner, feed, mail);
    const { id } = await runFor(binding);
    await pool.query("UPDATE adapter_runs SET checkpoint=checkpoint->'input' WHERE user_id=$1 AND id=$2", [owner, id]);
    await processNextRun();
    expect(await runFor(binding)).toMatchObject({ status: "done", counts: { extracted: 2, inserted: 2, articlesInserted: 2 } });
    await pool.query("UPDATE adapter_runs SET checkpoint='{}' WHERE user_id=$1 AND id=$2", [owner, id]);
    expect(await reprocessRun(owner, id, 1)).toBe(false);
  });

  it("rolls back a failed issue and recovers the saved mail on its next lease", async () => {
    const { owner, feed, binding } = await setup(issueDefinition, { publishMode: "issue" });
    await routeMail(owner, feed, { ...mail, html: fixture("issue") });
    await pool.query("ALTER TABLE adapter_records ADD CONSTRAINT fixture_write_failure CHECK (NOT fields ? 'link') NOT VALID");
    try {
      await expect(processNextRun()).rejects.toThrow("database");
      expect(await runFor(binding)).toMatchObject({ status: "pending", counts: { attempts: 1, extracted: 4, inserted: 0 } });
      expect((await pool.query("SELECT id FROM articles WHERE user_id=$1", [owner])).rows).toEqual([]);
      expect(await incidents(owner, binding)).toEqual([]);
      expect(await processNextRun()).toEqual({ processed: false });
    } finally { await pool.query("ALTER TABLE adapter_records DROP CONSTRAINT fixture_write_failure"); }
    await pool.query("UPDATE adapter_runs SET available_at=now() WHERE user_id=$1 AND binding_id=$2", [owner, binding]);
    await processNextRun();
    expect(await runFor(binding)).toMatchObject({ status: "done", error_class: null, counts: { attempts: 2, extracted: 4, inserted: 3, articlesInserted: 1 } });
  });

  it("fences an expired final claim across owner-requested replay and keeps its incident bounded", async () => {
    const { owner, feed, binding } = await setup(issueDefinition, { publishMode: "issue" });
    await routeMail(owner, feed, { ...mail, html: fixture("issue") });
    const { id } = await runFor(binding);
    let stale;
    for (let attempt = 1; attempt <= 3; attempt++) {
      stale = await claim(owner, id);
      expect(stale.generation).toBe(attempt);
      await pool.query("UPDATE adapter_runs SET lease_expires_at=now() WHERE user_id=$1 AND id=$2", [owner, id]);
    }
    expect(await claim(owner, id)).toBeNull();
    expect(await incidents(owner, binding)).toEqual([{ binding_id: binding, error_class: "expired" }]);
    vi.resetModules();
    const { contentRoutes } = await import("../../routes/content.js");
    const path = `/adapter-engine/runs/${id}/reprocess?generation=3`;
    expect((await contentRoutes.request(path, { method: "POST" })).status).toBe(401);
    const post = (token: string) => contentRoutes.request(path, { method: "POST", headers: { Authorization: "Bearer " + token } });
    expect((await post(cronCredential)).status).toBe(403);
    const { withInternalUserRequest: delegated } = await import("../../lib/internalUserRequest.js");
    const request = new Request("https://example.com" + path, { method: "POST" });
    expect((await delegated(owner, request, async () => contentRoutes.request(request))).status).toBe(403);
    verifyIdToken.mockResolvedValueOnce({ uid: owner, email_verified: true, exp: Date.now() / 1000 + 3600 });
    expect((await post(randomUUID())).status).toBe(202);
    await expect(upsertRecords(owner, stale, preview)).rejects.toThrow("fenced");
    await processNextRun();
    expect(await runFor(binding)).toMatchObject({ generation: 4, status: "done", counts: { attempts: 1, inserted: 3 } });
  });

  it("recovers a transient page failure, then replays its saved HTML without another GET", async () => {
    const definition: Definition = { ...issueDefinition, kind: "crawler", match: { origin: "https://example.com", pathPrefix: "/listings" } };
    const { owner, feed, binding } = await setup(definition, { publishMode: "issue" });
    const { routeCrawl } = await import("../worker.js");
    fetchHop.mockResolvedValueOnce(new Response(null, { status: 503 })).mockResolvedValueOnce(new Response(fixture("issue")));
    await expect(routeCrawl(owner, feed, "https://example.com/listings")).rejects.toThrow("transport");
    expect(await processNextRun()).toEqual({ processed: false });
    expect(await incidents(owner, binding)).toEqual([]);
    await pool.query("UPDATE adapter_runs SET available_at=now() WHERE user_id=$1 AND binding_id=$2", [owner, binding]);
    await processNextRun();
    const run = await runFor(binding);
    expect(run).toMatchObject({ status: "done", generation: 2, counts: { attempts: 2, requests: 2, inserted: 3 } });
    expect(await reprocessRun(owner, run.id, 2)).toBe(true);
    await processNextRun();
    expect(await runFor(binding)).toMatchObject({ status: "done", counts: { attempts: 1, requests: 2, inserted: 0 } });
    expect(fetchHop).toHaveBeenCalledTimes(2);
    expect(legacy.key).not.toHaveBeenCalled();
  });

  it("counts shadow results and preserves ordinary mail publication", async () => {
    const { owner, address, binding } = await setup(undefined, { mode: "shadow" });
    for (let delivery = 0; delivery < 2; delivery++) {
      expect(await (await publishMail(address)).json()).toEqual({ success: true, title: "Bulletin" });
    }
    await processNextRun();
    expect(await runFor(binding)).toMatchObject({
      status: "done", counts: { items: 2, inserted: 0 },
      checkpoint: { preview: { identityKeys: preview.identityKeys } }
    });
    expect(await listRecords(owner)).toEqual([]);
    expect((await pool.query("SELECT content_source FROM articles WHERE user_id=$1", [owner])).rows)
      .toEqual([{ content_source: "newsletter" }]);
  });

  it.each(["input", "missing_html", "unrecognized_template", "transport", "database", "pending"])(
    "delivers and archives the same mail as an unbound feed after a shadow %s failure", async category => {
      const target = await setup(issueDefinition, { publishMode: "issue" });
      const { owner, address, feed, binding } = target;
      const data = {
        html: category === "missing_html" ? "" : category === "input" ? "🌿".repeat(32769)
          : category === "unrecognized_template" ? "<main>Unknown &amp; changed</main>" : fixture("issue"),
        created_at: "2026-01-01T00:00:00.000Z",
        email_id: category === "transport" ? randomUUID() : undefined,
      };
      async function ordinaryRows(owner: string, feed: string) {
        const articles = await pool.query(`SELECT to_jsonb(a)-'{id,url,created_at,user_id,feed_id}'::text[] AS article
          FROM articles a WHERE user_id=$1 AND feed_id=$2`, [owner, feed]);
        const raw = await pool.query(`SELECT to_jsonb(r)-'{id,article_id,created_at,processing_finished_at,user_id,feed_id}'::text[] AS mail
          FROM newsletter_raw_emails r JOIN articles a ON a.id=r.article_id AND a.user_id=r.user_id AND a.feed_id=r.feed_id
          WHERE r.user_id=$1 AND r.feed_id=$2`, [owner, feed]);
        return { articles: articles.rows, raw: raw.rows };
      }
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Synthetic provider detail")));
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const unbound = await source();
        expect((await publishMail(unbound.address, data)).status).toBe(200);
        const baseline = await ordinaryRows(unbound.owner, unbound.feed);
        expect(baseline.raw).toMatchObject([{ mail: { message_id: mail.messageId } }]);
        expect(baseline.articles).toHaveLength(1);
        if (category === "pending") {
          await routeMail(owner, feed, { ...mail, html: data.html, observedAt: data.created_at });
          await bindFeed(owner, { ...target.approval, mode: "shadow" }, session(owner));
          expect(await claim(owner, (await runFor(binding)).id)).toBeTruthy();
        } else {
          if (category === "database")
            await pool.query("ALTER TABLE adapter_runs ADD CONSTRAINT fixture_no_preview CHECK (NOT checkpoint ? 'preview') NOT VALID");
          await bindFeed(owner, { ...target.approval, mode: "shadow" }, session(owner));
        }
        for (let delivery = 0; delivery < 2; delivery++) {
          const response = await publishMail(address, data);
          expect(response.status).toBe(200);
          expect(await response.json()).toEqual({ success: true, title: mail.subject });
        }
        const run = await runFor(binding);
        expect(run).toMatchObject({ shadow: true, status: "failed", error_class: category,
          finished_at: expect.any(Date), lease_owner: null, lease_expires_at: null });
        expect(await incidents(owner, binding)).toEqual([{ binding_id: binding, error_class: category }]);
        expect(warn.mock.calls.filter(([message]) => message !== "Newsletter content fetch or decoding failed"))
          .toEqual([["Adapter shadow run failed", category], ["Adapter shadow run failed", category]]);
        expect(await ordinaryRows(owner, feed)).toEqual(baseline);
        expect((await pool.query("SELECT url FROM articles WHERE user_id=$1", [owner])).rows)
          .toEqual([{ url: `newsletter://${feed}/${digestParts("message", mail.messageId)}` }]);
        if (category === "input" || category === "transport") expect(run.checkpoint).not.toHaveProperty("input");
        expect(await listRecords(owner)).toEqual([]);
      } finally {
        warn.mockRestore();
        vi.unstubAllGlobals();
        if (category === "database") await pool.query("ALTER TABLE adapter_runs DROP CONSTRAINT IF EXISTS fixture_no_preview");
      }
    });

  it("keeps undated failing redeliveries idempotent with a null raw message ID", async () => {
    const { owner, address } = await setup(issueDefinition, { publishMode: "issue", mode: "shadow" });
    const data = { html: "<main>Unknown</main>", message_id: undefined };
    const event = randomUUID();
    for (const res of await Promise.all([publishMail(address, data, event), publishMail(address, data, event)]))
      expect(res.status).toBe(200);
    expect((await publishMail(address, data, event)).status).toBe(200);
    expect((await pool.query("SELECT message_id FROM newsletter_raw_emails WHERE user_id=$1", [owner])).rows)
      .toEqual([{ message_id: null }]);
    for (const table of ["articles", "adapter_runs"])
      expect((await pool.query(`SELECT id FROM ${table} WHERE user_id=$1`, [owner])).rowCount).toBe(1);
  });

  it("finishes previously queued work as shadow after the binding switches to shadow", async () => {
    const { owner, feed, address, binding, approval } = await setup(issueDefinition, { publishMode: "issue" });
    await routeMail(owner, feed, { ...mail, html: "<main>Changed</main>" });
    await bindFeed(owner, { ...approval, mode: "shadow" }, session(owner));
    const res = await publishMail(address, { html: "<main>Changed</main>" });
    expect(await res.json()).toEqual({ success: true, title: mail.subject });
    expect(await runFor(binding)).toMatchObject({ status: "failed", shadow: true, error_class: "unrecognized_template" });
  });

  it("retains a terminal shadow failure when incident storage is unavailable", async () => {
    const { address, binding } = await setup(undefined, { mode: "shadow" });
    await pool.query("ALTER TABLE error_logs ADD CONSTRAINT fixture_no_incident CHECK (function_name <> 'adapter-processing') NOT VALID");
    try {
      expect((await publishMail(address, { subject: "x".repeat(1025) })).status).toBe(200);
      expect(await runFor(binding)).toMatchObject({ status: "failed", error_class: "input" });
    } finally { await pool.query("ALTER TABLE error_logs DROP CONSTRAINT fixture_no_incident"); }
  });

  it("keeps a signed date and logs only a known class on redelivery of an old shadow failure", async () => {
    const { owner, feed, address, binding } = await setup(undefined, { mode: "shadow" });
    const run = await routeMail(owner, feed, { ...mail, sender: "bulletin@alerts.example.com", observedAt: "unavailable" });
    expect(typeof run).toBe("object");
    await pool.query("UPDATE adapter_runs SET error_class='synthetic detail' WHERE user_id=$1 AND binding_id=$2", [owner, binding]);
    const created_at = "2026-01-01T00:00:00.000Z";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect((await publishMail(address, { created_at })).status).toBe(200);
      expect(warn.mock.calls).toEqual([["Adapter shadow run failed", "internal"]]);
      expect((await pool.query("SELECT email_date FROM newsletter_raw_emails WHERE user_id=$1", [owner])).rows)
        .toEqual([{ email_date: new Date(created_at) }]);
    } finally { warn.mockRestore(); }
  });

  it("honors a pause committed between shadow enqueue and claim", async () => {
    const { address, owner, binding } = await setup(undefined, { mode: "shadow" });
    // The database trigger puts the pause precisely at the end of the enqueue transaction.
    await pool.query(`CREATE FUNCTION fixture_pause() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN UPDATE feed_adapter_bindings SET paused_at=now() WHERE id=NEW.binding_id AND user_id=NEW.user_id;
      RETURN NEW; END $$;
      CREATE TRIGGER fixture_pause AFTER INSERT ON adapter_runs FOR EACH ROW EXECUTE FUNCTION fixture_pause()`);
    try {
      expect(await (await publishMail(address)).json()).toMatchObject({ skipped: true });
      expect(await runFor(binding)).toMatchObject({ status: "pending" });
      expect((await pool.query("SELECT id FROM articles WHERE user_id=$1", [owner])).rowCount).toBe(0);
    } finally { await pool.query("DROP TRIGGER fixture_pause ON adapter_runs; DROP FUNCTION fixture_pause()"); }
  });

  it("rejects mail sent to a bound crawler feed", async () => {
    const { owner, feed, binding } = await setup(crawl as Definition);
    await expect(routeMail(owner, feed, mail)).rejects.toThrow("policy");
    expect(await runFor(binding)).toBeUndefined();
  });

  it("uses the signed event for an oversized engine key and excludes rejected input from the run", async () => {
    const { owner, address, binding } = await setup(undefined, { mode: "shadow" });
    const event = randomUUID(), data = { message_id: "x".repeat(1025) };
    for (let i = 0; i < 2; i++) expect((await publishMail(address, data, event)).status).toBe(200);
    const run = await runFor(binding);
    expect(run).toMatchObject({ status: "failed", error_class: "input" });
    expect(Object.keys(run.checkpoint)).toEqual(["receivedAt"]);
    expect((await pool.query("SELECT message_id FROM newsletter_raw_emails WHERE user_id=$1", [owner])).rows)
      .toEqual([{ message_id: null }]);
  });

  it("keeps ordinary delivery when the input budget denies creating a shadow run", async () => {
    const { owner, address, id, binding } = await setup(undefined, { mode: "shadow" });
    await pool.query(`INSERT INTO adapter_rate_limits VALUES ($1,date_trunc('minute',now())+interval '1 minute',30)`,
      [digestParts("input", "definition", id)]);
    expect((await publishMail(address)).status).toBe(200);
    expect(await runFor(binding)).toBeUndefined();
    const rows = await pool.query("SELECT a.url,r.message_id FROM articles a JOIN newsletter_raw_emails r ON r.article_id=a.id WHERE a.user_id=$1", [owner]);
    expect(rows.rows).toEqual([{ url: expect.stringMatching(/\/[a-f0-9]{64}$/), message_id: mail.messageId }]);
  });

  it("preserves a shadow failure class from backoff and fences stale and foreign attempts", async () => {
    const { owner, address, feed, binding, approval } = await setup();
    await routeMail(owner, feed, mail);
    const { id } = await runFor(binding);
    await bindFeed(owner, { ...approval, mode: "shadow" }, session(owner));
    const lease = await claim(owner, id);
    await failShadowDelivery(randomUUID(), id, lease.generation, "database");
    await failShadowDelivery(owner, id, lease.generation - 1, "database");
    expect((await runFor(binding)).status).toBe("running");
    await pool.query(`UPDATE adapter_runs SET status='pending',available_at=now()+interval '2 minutes',
      lease_owner=NULL,lease_expires_at=NULL,error_class='transport' WHERE user_id=$1 AND id=$2`, [owner, id]);
    expect((await publishMail(address)).status).toBe(200);
    expect(await runFor(binding)).toMatchObject({ status: "failed", error_class: "transport" });
    await expect(upsertRecords(owner, lease, preview)).rejects.toThrow("fenced");
  });

  it("keeps active mail input failures ahead of ordinary delivery", async () => {
    const { owner, address } = await setup();
    expect((await publishMail(address, { subject: "x".repeat(1025) })).status).toBe(500);
    for (const table of ["articles", "newsletter_raw_emails", "adapter_runs"])
      expect((await pool.query(`SELECT id FROM ${table} WHERE user_id=$1`, [owner])).rowCount).toBe(0);
  });

  it("advances mail from the authenticated cron routes and rejects anonymous consumers", async () => {
    const first = await setup(), second = await setup();
    await routeMail(first.owner, first.feed, mail);
    await routeMail(second.owner, second.feed, mail);
    vi.resetModules();
    const { contentRoutes } = await import("../../routes/content.js");
    const path = "/adapter-engine/process-next";
    expect((await contentRoutes.request(path, { method: "POST" })).status).toBe(401);
    const req = { method: "POST", headers: { Authorization: "Bearer " + cronCredential } };
    expect(await (await contentRoutes.request(path, req)).json()).toEqual({ processed: true });
    const { feedsRoutes } = await import("../../routes/feeds.js");
    expect((await feedsRoutes.request("/sync-all", req)).status).toBe(200);
    for (const feed of [first, second]) expect(await runFor(feed.binding)).toMatchObject({ status: "done", generation: 1 });
  });

  it("preserves a queued shadow run through owner-confirmed promotion and processes fresh active work", async () => {
    const feed = await setup();
    await routeMail(feed.owner, feed.feed, mail);
    await bindFeed(feed.owner, { ...feed.approval, mode: "shadow" }, session(feed.owner));
    await bindFeed(feed.owner, { ...feed.approval, mode: "active" }, session(feed.owner));
    await processNextRun();
    expect(await listRecords(feed.owner)).toEqual([]);
    await routeMail(feed.owner, feed.feed, { ...mail, messageId: "after-promotion" });
    await processNextRun();
    expect(await listRecords(feed.owner)).toHaveLength(2);
  });

  it("finishes queued active work on its recorded version and rejects a backward re-pin", async () => {
    const feed = await setup();
    await routeMail(feed.owner, feed.feed, mail);
    await processNextRun();
    const original = await listRecords(feed.owner);
    await routeMail(feed.owner, feed.feed, { ...mail, messageId: "pre-edit", text: "Sofa | https://example.com/listings/sofa" });
    const newer = await saveVersion(feed.owner, feed.id, 1, { ...example, match: { senderDomain: "other.example.com" } });
    expect(await bindFeed(feed.owner, { ...feed.approval, versionId: newer.id }, session(feed.owner))).toBe(feed.binding);
    await expect(bindFeed(feed.owner, feed.approval, session(feed.owner))).rejects.toThrow("Feed or version unavailable");
    expect((await getActiveBindingForFeed(feed.owner, feed.feed)).definition.match).toEqual({ senderDomain: "other.example.com" });
    expect(await processNextRun()).toEqual({ processed: true });
    expect(await runFor(feed.binding)).toMatchObject({ status: "done", checkpoint: { versionId: feed.version.id },
      counts: { inserted: 1, articlesInserted: 1 } });
    expect((await pool.query(`SELECT definition_version_id FROM adapter_record_observations
      WHERE binding_id=$1 AND input_id='pre-edit'`, [feed.binding])).rows).toEqual([{ definition_version_id: feed.version.id }]);
    const records = await listRecords(feed.owner);
    expect(records).toHaveLength(original.length + 1);
    expect(records).toEqual(expect.arrayContaining(original));
  });

  it("skips locked queue work and allows a second consumer to finish another feed", async () => {
    const first = await setup(), second = await setup();
    await routeMail(first.owner, first.feed, mail);
    await routeMail(second.owner, second.feed, mail);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM adapter_runs WHERE binding_id=$1 FOR UPDATE", [first.binding]);
      expect(await processNextRun()).toEqual({ processed: true });
      expect(await runFor(second.binding)).toMatchObject({ status: "done" });
      expect(await runFor(first.binding)).toMatchObject({ status: "pending" });
    } finally { await client.query("ROLLBACK"); client.release(); }
    expect(await processNextRun()).toEqual({ processed: true });
  });

  it("fences simultaneous claims, an expired generation and a paused lease", async () => {
    const { owner, feed, binding } = await setup();
    await routeMail(owner, feed, mail);
    const { id } = await runFor(binding);
    const claims = await Promise.all([claim(owner, id), claim(owner, id)]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    const stale = claims.find(Boolean);
    await pool.query("UPDATE adapter_runs SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [id]);
    const next = await claim(owner, id);
    expect(next.generation).toBe(stale.generation + 1);
    await expect(upsertRecords(owner, stale, preview)).rejects.toThrow("fenced");
    await pauseBinding(owner, binding);
    await expect(upsertRecords(owner, next, preview)).rejects.toThrow("fenced");
    expect(await routeMail(owner, feed, mail)).toBe("paused");
    expect(await claim(owner, id)).toBeNull();
    expect(await runFor(binding)).toMatchObject({ status: "paused", checkpoint: {} });
    expect(await listRecords(owner)).toEqual([]);
  });

  it("rolls article insertion back with a failing record write", async () => {
    const { owner, feed, binding } = await setup();
    await routeMail(owner, feed, mail);
    const lease = await claim(owner, (await runFor(binding)).id);
    await expect(upsertRecords(owner, lease, { ...preview, identityKeys: ["invalid", "invalid"] })).rejects.toThrow();
    expect((await pool.query("SELECT id FROM articles WHERE user_id=$1", [owner])).rows).toEqual([]);
    expect(await listRecords(owner)).toEqual([]);
    expect((await runFor(binding)).status).toBe("running");
    await upsertRecords(owner, lease, preview);
  });

  it("replays a manual redirect, revalidates each hop, and never invokes a paid crawler on pause or failure", async () => {
    const { owner, feed, binding } = await setup(crawl as Definition);
    const redirected = url + "/page";
    const replay = await runRecorded({
      http: [
        { method: "GET", url, reply: { status: 302, headers: { location: redirected }, body: "" } },
        { method: "GET", url: redirected, reply: { status: 200, headers: {}, body: mail.text } },
      ]
    }, async inputs => {
      fetchHop.mockImplementation(async (dest, opts) => {
        expect(opts).toMatchObject({ credentials: "omit", method: "GET", redirect: "manual", maxRedirects: 0 });
        expect(opts.headers).toBeUndefined();
        const reply = await inputs.http("GET", dest);
        return new Response(reply.body, reply);
      });
      return sync(owner, feed);
    });
    expect(replay.transcript).toHaveLength(2);
    expect(replay.result).toMatchObject({ status: "success", inserted: 2 });
    expect(await sync(owner, feed)).toMatchObject({ status: "success", inserted: 0 });
    expect(fetchHop).toHaveBeenCalledTimes(2);
    await pauseBinding(owner, binding);
    expect(await sync(owner, feed)).toMatchObject({ status: "skipped" });
    expect(legacy.key).not.toHaveBeenCalled();
    const failed = await setup(crawl as Definition);
    fetchHop.mockImplementation(async () => new Response(null, { status: 302, headers: { location: "https://example.com/other" } }));
    expect(await sync(failed.owner, failed.feed)).toMatchObject({ status: "error" });
    expect(await runFor(failed.binding)).toMatchObject({ status: "failed", error_class: "policy" });
    expect(legacy.scrape).not.toHaveBeenCalled();
  });

  it("runs the ordinary crawler after a failed shadow fetch", async () => {
    const { owner, feed, binding } = await setup(crawl as Definition, { mode: "shadow" });
    fetchHop.mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect(await sync(owner, feed)).toMatchObject({ status: "success", inserted: 1 });
    expect(await runFor(binding)).toMatchObject({ shadow: true, status: "failed", error_class: "transport" });
    expect(await listRecords(owner)).toEqual([]);
    expect(legacy.scrape).toHaveBeenCalledOnce();
  });

  it("runs the ordinary crawler after a successful shadow preview without publishing adapter records", async () => {
    const { owner, feed, binding } = await setup(crawl as Definition, { mode: "shadow" });
    await runRecorded({ http: [{ method: "GET", url, reply: { status: 200, headers: {}, body: mail.text } }] }, async replay => {
      fetchHop.mockImplementation(async dest => {
        const reply = await replay.http("GET", dest);
        return new Response(reply.body, reply);
      });
      expect(await sync(owner, feed)).toMatchObject({ status: "success", inserted: 1 });
    });
    expect(await listRecords(owner)).toEqual([]);
    expect(await runFor(binding)).toMatchObject({ shadow: true, status: "done", counts: { items: 2, inserted: 0 } });
    expect(legacy.scrape).toHaveBeenCalledOnce();
  });

  it("keeps the per-run request cap across a failed fetch and a new lease generation", async () => {
    const { owner, feed, binding } = await setup({ ...crawl, network: { ...crawl.network, maxRequestsPerRun: 1 } } as Definition);
    await runRecorded({ http: [{ method: "GET", url, reply: { status: 503, body: "", headers: {} } }] }, async replay => {
      fetchHop.mockImplementation(async dest => {
        const reply = await replay.http("GET", dest);
        return new Response(reply.body, reply);
      });
      expect(await sync(owner, feed)).toMatchObject({ status: "error" });
      await pool.query("UPDATE adapter_runs SET available_at=now() WHERE binding_id=$1", [binding]);
      await expect(processNextRun()).rejects.toThrow("policy");
    });
    expect(fetchHop).toHaveBeenCalledOnce();
    expect(await runFor(binding)).toMatchObject({ generation: 2, status: "failed", counts: { requests: 1 } });
  });

  it.each(["owner", "definition", "destination"])("denies a saturated %s request budget before GET and caps retries", async scope => {
    const { owner, id, feed, binding } = await setup(crawl as Definition);
    const key = digestParts("get", scope, scope === "owner" ? owner : scope === "definition" ? id : new URL(url).origin);
    await pool.query(`INSERT INTO adapter_rate_limits VALUES ($1,date_trunc('minute',now())+interval '1 minute',120)
      ON CONFLICT (scope_key) DO UPDATE SET window_start=excluded.window_start,used=excluded.used`, [key]);
    try {
      expect(await sync(owner, feed)).toMatchObject({ status: "error" });
      expect(await runFor(binding)).toMatchObject({ error_class: "rate_limit", status: "pending", generation: 1 });
      expect(await processNextRun()).toEqual({ processed: false });
      for (let generation = 2; generation <= 3; generation++) {
        await pool.query("UPDATE adapter_runs SET available_at=now() WHERE binding_id=$1", [binding]);
        await expect(processNextRun()).rejects.toThrow("rate_limit");
      }
      expect(await runFor(binding)).toMatchObject({ generation: 3, status: "failed", counts: { attempts: 3 } });
      expect(await incidents(owner, binding)).toEqual([{ binding_id: binding, error_class: "rate_limit" }]);
      expect(fetchHop).not.toHaveBeenCalled();
      expect(legacy.key).not.toHaveBeenCalled();
    } finally { await pool.query("DELETE FROM adapter_rate_limits WHERE scope_key=$1", [key]); }
  });

  it("round-trips the operator migration and keeps the baseline DDL identical", async () => {
    const read = (path: string) => readFileSync(new URL("../../../../tools/" + path, import.meta.url), "utf8");
    const up = read("db/migrations/adapter-ingestion.up.sql");
    const records = read("db/migrations/adapter-records.up.sql");
    // Later migrations and installation layers may append after these blocks.
    expect(read("dev/schema.sql").includes(up + records)).toBe(true);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(read("db/migrations/adapter-listing-repin-fast.down.sql").replace(/^BEGIN;\n|COMMIT;\n$/g,""));
      await client.query(read("db/migrations/adapter-listing-history.down.sql").replace(/^BEGIN;\n|COMMIT;\n$/g,""));
      await client.query(read("db/migrations/adapter-listing-pages.down.sql").replace(/^BEGIN;\n|COMMIT;\n$/g,""));
      await client.query(read("db/migrations/adapter-issue-copy.down.sql"));
      await client.query(read("db/migrations/adapter-copy-head.down.sql"));
      await client.query(read("db/migrations/adapter-authoring.down.sql"));
      await client.query(read("db/migrations/adapter-records.down.sql"));
      await client.query(read("db/migrations/adapter-ingestion.down.sql"));
      expect((await client.query("SELECT to_regclass('adapter_records') name")).rows[0].name).toBeNull();
      await client.query(up);
      await client.query(records);
      await client.query(read("db/migrations/adapter-copy-head.up.sql"));
      await client.query(read("db/migrations/adapter-issue-copy.up.sql"));
      await client.query("SELECT copy_live_head FROM adapter_records LIMIT 0");
      expect((await client.query("SELECT to_regclass('adapter_records') name")).rows[0].name).toBe("adapter_records");
    } finally { await client.query("ROLLBACK"); client.release(); }
  });
});
