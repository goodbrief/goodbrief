import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Context } from "hono";
import type { Pool } from "pg";
import { Webhook } from "svix";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
import { withInternalUserRequest } from "../../lib/internalUserRequest.js";
import { runDefinitionPreview } from "../preview.js";
import example from "../examples/classifieds.definition.json" with {type: "json"};
import {
  audit, bindFeed, createDefinition, getActiveBindingForFeed, listRecords, pauseBinding, saveVersion, upsertRecords,
  type BindingApproval
} from "../store.js";
import { claim } from "../leases.js";
import { digestParts } from "../budget.js";
import { processNextRun, routeMail } from "../worker.js";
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
vi.mock("../../lib/secrets.js", () => ({ getSecret: async name => name === "RESEND_WEBHOOK_SECRET" ? signingKey : name === "CRON_SECRET" ? cronCredential : undefined }));
vi.mock("../../feeds/dispatcher.js", () => ({ syncAllFeeds: async () => ({ total: 0, synced: 0, errors: 0, skipped: 0 }) }));
vi.mock("../../lib/articleAttachmentStorage.js", async orig => ({ ...await orig<object>(), cleanupArticleAttachments: async () => { } }));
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
async function runFor(binding: string) {
  return (await pool.query("SELECT * FROM adapter_runs WHERE binding_id=$1 ORDER BY started_at DESC", [binding])).rows[0];
}
async function publishMail(address: string, id = randomUUID()) {
  const { contentRoutes } = await import("../../routes/content.js");
  const date = new Date();
  const body = JSON.stringify({ data: { to: [address], from: mail.sender, subject: mail.subject, text: mail.text, message_id: mail.messageId } });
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
    vi.stubEnv("ADAPTER_ENGINE", "on");
    vi.clearAllMocks();
    legacy.prefs.mockResolvedValue({});
    legacy.scrape.mockImplementation(async () => Response.json({ data: { markdown: "Bulletin" } }));
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each([undefined, "", "off"])("gates webhook, consumer, crawler and MCP without reading the adapter schema (%s)", async value => {
    vi.stubEnv("ADAPTER_ENGINE", value);
    const ordinary = await source(), crawler = await source("crawler");
    expect(await (await publishMail(ordinary.address)).json()).toEqual({ success: true, title: "Bulletin" });
    expect(await processNextRun()).toEqual({ processed: false });
    expect(await sync(crawler.owner, crawler.feed)).toMatchObject({ status: "success", inserted: 1 });
    expect(legacy.scrape).toHaveBeenCalledOnce();
    expect(connect).not.toHaveBeenCalled();
    const sql = [...dbRead.mock.calls, ...dbWrite.mock.calls].map(([s]) => s).join("\n");
    expect(sql).toContain("newsletter_raw_emails");
    expect(sql).toContain("crawler_data_points");
    expect(sql).not.toMatch(/\b(?:feed_adapter_bindings|adapter_(?:definitions?|definition_versions|runs|records|audit_events|rate_limits))\b/);
    const { libraryResource } = await import("../../lib/mcpLibraryResources.js");
    expect(libraryResource("adapter_record")).toBeUndefined();
  });

  it("preserves ordinary ingestion for unbound feeds when enabled", async () => {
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
    expect(await routeMail(b.owner, a.feed, mail)).toBe("legacy");
    await routeMail(a.owner, a.feed, mail);
    const { id } = await runFor(a.binding);
    expect(await claim(b.owner, id)).toBeNull();
    const lease = await claim(a.owner, id);
    await expect(upsertRecords(b.owner, lease, preview)).rejects.toThrow("fenced");
    await upsertRecords(a.owner, lease, preview);
    expect(await listRecords(b.owner)).toEqual([]);
    const [first] = await listRecords(a.owner, 1);
    const second = await listRecords(a.owner, 1, first as { id: string; observed_at: string });
    expect(second).toHaveLength(1);
    expect(second[0].id).not.toBe(first.id);
    await expect(listRecords(a.owner, 0)).rejects.toThrow();
  });

  it("queues signed mail once and commits one escaped article per identity across issues", async () => {
    const { owner, feed, address, binding } = await setup();
    for (const res of await Promise.all([publishMail(address), publishMail(address)]))
      expect(await res.json()).toEqual({ success: true, queued: true });
    expect(await processNextRun()).toEqual({ processed: true });
    expect(await processNextRun()).toEqual({ processed: false });
    expect(await runFor(binding)).toMatchObject({ generation: 1, status: "done", checkpoint: {}, counts: { inserted: 2 } });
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

  it("publishes an opted-in issue once for its new identities and exposes an owner-only fixed MCP projection", async () => {
    const { owner, feed } = await setup(undefined, { publishMode: "issue", includeInSearch: true });
    await routeMail(owner, feed, mail);
    await processNextRun();
    const records = await listRecords(owner);
    expect(records).toHaveLength(2);
    expect(records[0].article_id).toBe(records[1].article_id);
    await routeMail(owner, feed, { ...mail, messageId: "issue-2" });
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

  it.each(["deployment", "binding"])("shadow %s counts results and preserves ordinary mail publication", async level => {
    const { owner, address, binding } = await setup(undefined, { mode: level === "binding" ? "shadow" : "active" });
    if (level === "deployment") vi.stubEnv("ADAPTER_ENGINE", "shadow");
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
    const failed = await setup(crawl as Definition, { mode: "shadow" });
    fetchHop.mockImplementation(async () => new Response(null, { status: 302, headers: { location: "https://example.com/other" } }));
    expect(await sync(failed.owner, failed.feed)).toMatchObject({ status: "error" });
    expect(await runFor(failed.binding)).toMatchObject({ status: "failed", error_class: "policy" });
    expect(legacy.scrape).not.toHaveBeenCalled();
  });

  it("runs the ordinary crawler after a successful shadow preview without publishing adapter records", async () => {
    vi.stubEnv("ADAPTER_ENGINE", "shadow");
    const { owner, feed, binding } = await setup(crawl as Definition);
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
      expect(await runFor(binding)).toMatchObject({ generation: 3, status: "failed", checkpoint: {} });
      expect(fetchHop).not.toHaveBeenCalled();
      expect(legacy.key).not.toHaveBeenCalled();
    } finally { await pool.query("DELETE FROM adapter_rate_limits WHERE scope_key=$1", [key]); }
  });

  it("round-trips the operator migration and keeps the baseline DDL identical", async () => {
    const read = (path: string) => readFileSync(new URL("../../../../tools/" + path, import.meta.url), "utf8");
    const up = read("db/migrations/adapter-ingestion.up.sql");
    // Later migrations and installation layers may append after this block.
    expect(read("dev/schema.sql").includes(up)).toBe(true);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(read("db/migrations/adapter-ingestion.down.sql"));
      expect((await client.query("SELECT to_regclass('adapter_records') name")).rows[0].name).toBeNull();
      await client.query(up);
      expect((await client.query("SELECT to_regclass('adapter_records') name")).rows[0].name).toBe("adapter_records");
    } finally { await client.query("ROLLBACK"); client.release(); }
  });
});
