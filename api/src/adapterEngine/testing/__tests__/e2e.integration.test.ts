// With MCP_TEST_DATABASE_URL set to a disposable local mcp_test database, run from api/:
// npm test -- src/adapterEngine/testing/e2e.integration.test.ts --reporter=verbose
import { randomBytes, randomUUID } from "node:crypto";
import { Context } from "hono";
import pg, { type Pool } from "pg";
import { Webhook } from "svix";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../../../test/baselineDatabase.js";
import { adapterEngineMode } from "../../../lib/cloudResources.js";
import { chronologicalSearchSql } from "../../../lib/articleSearch.js";
import { bindFeed, createDefinition, listRecords, pauseBinding, readListingPopulation, resolveObservation, saveVersion } from "../../store.js";
import { computeListingView } from "../../listing/compute.js";
import { processNextRun, routeMail } from "../../worker.js";
import type { Definition } from "../../types.js";
import { runRecorded } from "../replay.js";
import { record, verifyScenario, writeReport } from "./e2eReport.js";
import { recordedRedirect } from "./savedSearchRedirects.js";
import { reader } from "./e2eReader.js";
import { classifieds, crawlDefinition, crawlFixture, mailCorpora, savedAlerts, savedDefinition,
  typedAlert, type MailFixture } from "./e2eFixtures.js";
import listingAlert from "../../examples/listing-alert.definition.json" with { type: "json" };
import classifiedsDefinition from "../../examples/classifieds.definition.json" with { type: "json" };
import { validateDefinition } from "../../validate.js";
import { issueDefinition, typedDefinition } from "./newsletterFixtures.js";

let pool: Pool;
vi.mock("../../../lib/db.js", () => ({
  getPool: () => pool, query: (s, p) => pool.query(s, p),
  queryRows: async (s, p) => (await pool.query(s, p)).rows,
  queryOne: async (s, p) => (await pool.query(s, p)).rows[0] ?? null,
}));
vi.mock("../../../adapters/registered.js", async () => ({
  adapters: [(await import("../../../adapters/examples/classifieds/index.js")).classifieds],
}));
const signingKey = randomBytes(32).toString("base64"), cronKey = randomUUID();
vi.mock("../../../lib/secrets.js", () => ({ getSecret: async name =>
  ({ RESEND_WEBHOOK_SECRET: signingKey, CRON_SECRET: cronKey })[name] }));
const sessions = new Map<string, string>();
vi.mock("../../../lib/firebase.js", () => ({ getAuth: () => ({ getUser: async () => ({ disabled: false, emailVerified: true }), verifyIdToken: async token => {
  const uid = sessions.get(token);
  if (!uid) throw new Error("Unknown fixture session");
  return { uid, email_verified: true, exp: Math.floor(Date.now() / 1000) + 3600 };
} }) }));
const { hop, scrape } = vi.hoisted(() => ({ hop: vi.fn(), scrape: vi.fn() }));
vi.mock("../../../lib/ssrf.js", async original => ({ ...await original<object>(), safeFetch: hop,
  assertSafeUrl: vi.fn(async (url: string) => { expect(new URL(url).origin).toBe("https://listings.example.com"); return url; }) }));
vi.mock("../../../lib/firecrawl.js", async original => ({ ...await original<object>(),
  resolveUserFirecrawlKey: async () => "fixture", scrapeFirecrawl: scrape }));

type Mode = ReturnType<typeof adapterEngineMode>;
function gate(mode: Mode) {
  vi.stubEnv("ADAPTER_ENGINE", mode);
  vi.resetModules(); // Content routes and MCP collections are registered at startup.
}
async function source(kind = "newsletter", subtype: string | null = null) {
  const owner = randomUUID(), feed = randomUUID(), token = randomUUID(), address = feed + "@example.org";
  sessions.set(token, owner);
  await pool.query("INSERT INTO profiles(user_id,approved) VALUES ($1,true)", [owner]);
  await pool.query(`INSERT INTO feeds(id,user_id,title,url,feed_type,feed_subtype,newsletter_address)
    VALUES ($1,$2,'Workshop', $3,$4,$5,$6)`, [feed, owner, crawlFixture.url, kind, subtype, address]);
  return { owner, feed, token, address };
}
type Source = Awaited<ReturnType<typeof source>>;
async function bind(s: Source, def: Definition, mode: "active" | "shadow", publishMode: "issue" | "item", includeInSearch = false) {
  const id = await createDefinition(s.owner, def.name, def.kind);
  const version = await saveVersion(s.owner, id, 0, def);
  const session = new Context(new Request("https://example.org/confirm"));
  session.set("userId", s.owner);
  session.set("isCron", false);
  return bindFeed(s.owner, { feedId: s.feed, confirmed: true, versionId: version.id, mode, publishMode, includeInSearch }, session);
}
async function deliver(s: Source, mail: MailFixture) {
  const { contentRoutes } = await import("../../../routes/content.js");
  const body = JSON.stringify({ data: { to: [s.address], from: mail.from, subject: mail.subject,
    html: mail.html, text: mail.text, message_id: mail.name, created_at: mail.date } });
  const date = new Date(), id = randomUUID();
  const res = await contentRoutes.request("/newsletter", { method: "POST", body, headers: {
    "svix-id": id, "svix-timestamp": String(Math.floor(+date / 1000)),
    "svix-signature": new Webhook(signingKey).sign(id, date, body),
  } });
  expect(res.status).toBe(200);
  return res.json();
}
async function runs(s: Source) {
  return (await pool.query("SELECT * FROM adapter_runs WHERE user_id=$1 ORDER BY started_at,id", [s.owner])).rows;
}
async function articles(s: Source) {
  return (await pool.query(`SELECT url,title,content,excerpt,image_url,published_at,is_read,is_starred,
    ai_summary,note_folder,content_source FROM articles WHERE user_id=$1 AND feed_id=$2 ORDER BY published_at,title`,
    [s.owner, s.feed])).rows;
}
async function ordinaryMail(s: Source, mail: readonly MailFixture[], shadow = false) {
  const rows = await articles(s);
  expect(rows.map(r => r.title)).toEqual(mail.map(f => f.subject));
  // newsletter:// is a per-delivery internal locator. The shadow locator is a run UUID.
  expect(new Set(rows.map(r => r.url)).size).toBe(mail.length);
  for (const [index, row] of rows.entries()) {
    const prefix = "newsletter://" + s.feed + "/";
    if (shadow) {
      expect(row.url.startsWith(prefix)).toBe(true);
      expect(row.url.slice(prefix.length)).toMatch(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    } else expect(row.url).toBe(prefix + Date.parse(mail[index].date));
  }
  return Buffer.from(JSON.stringify(rows.map(({ url: _url, ...visible }) => visible)));
}
function sqlText(q: string | { text: string }) { return typeof q === "string" ? q : q.text; }
async function noAdapterSql(work: () => Promise<void>) {
  // Observe the driver below both pool.query and checked-out transaction clients.
  const spy = vi.spyOn(pg.Client.prototype, "query");
  try {
    await work();
    const sql = spy.mock.calls.map(([q]) => sqlText(q)).join("\n");
    expect(sql).toContain("articles");
    expect(sql).not.toMatch(/\b(?:feed_adapter_bindings|adapter_(?:definitions|definition_versions|runs|records|record_values|record_observations|audit_events|rate_limits))\b/i);
  } finally { spy.mockRestore(); }
}

async function replay(s: Source, run: { id: string; generation: number }) {
  const { contentRoutes } = await import("../../../routes/content.js");
  return contentRoutes.request(`/adapter-engine/runs/${run.id}/reprocess?generation=${run.generation}`,
    { method: "POST", headers: { Authorization: "Bearer " + s.token } });
}

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("adapter engine end to end", () => {
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, db => { pool = db; });
  beforeEach(() => {
    gate("on");
    vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected external fetch"); }));
    hop.mockReset().mockRejectedValue(new Error("Unexpected crawler request"));
    scrape.mockReset().mockRejectedValue(new Error("Unexpected ordinary scrape"));
  });
  afterEach(() => {
    const externalFetch = globalThis.fetch;
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    expect(vi.mocked(externalFetch).mock.calls.length).toBe(0);
  });
  afterAll(writeReport);

  it.each(mailCorpora)("preserves ordinary $name across unbound, off and shadow ingestion", async corpus => {
    hop.mockImplementation(recordedRedirect);
    vi.useFakeTimers({ toFake: ["Date"] });
    async function deliverCorpus(s: Source) {
      for (const mail of corpus.mail) {
        vi.setSystemTime(new Date(mail.date));
        expect(await deliver(s, mail)).toEqual({ success: true, title: mail.subject });
      }
    }
    gate("off");
    const baseline = await source();
    await deliverCorpus(baseline);
    const bytes = await ordinaryMail(baseline, corpus.mail);
    for (const mode of ["shadow", "on"] as const) {
      gate(mode);
      const unbound = await source();
      await deliverCorpus(unbound);
      expect((await ordinaryMail(unbound, corpus.mail)).equals(bytes)).toBe(true);
      expect(await runs(unbound)).toEqual([]);
    }
    for (const mode of ["off", "shadow"] as const) {
      gate("on");
      const s = await source();
      await bind(s, corpus.definition, mode === "off" ? "active" : "shadow", "issue");
      gate(mode);
      const api = await reader(pool, s.owner, s.token);
      const ingest = async () => {
        await deliverCorpus(s);
        expect(await processNextRun()).toEqual({ processed: false });
        expect((await ordinaryMail(s, corpus.mail, mode === "shadow")).equals(bytes)).toBe(true);
        if (mode === "off") {
          expect((await api.records()).status).toBe(404);
          expect((await api.discover()).tools.map(t => t.name)).not.toContain("list_adapter_records");
          expect((await api.tool("search", { query: "Example" })).isError).toBeUndefined();
        }
      };
      if (mode === "off") await noAdapterSql(ingest);
      else await ingest();
      expect(hop).toHaveBeenCalledTimes(mode === "shadow" && corpus.definition === savedDefinition ? savedAlerts.flatMap(m => m.items).length : 0);
      const jobs = await runs(s);
      expect(jobs).toHaveLength(mode === "off" ? 0 : corpus.mail.length);
      const ordinary = await articles(s);
      for (const mail of corpus.mail) {
        const job = jobs.find(j => j.checkpoint.inputId === mail.name);
        if (mode === "shadow") {
          expect(job).toMatchObject({ status: "done", shadow: true, counts: { inserted: 0, articlesInserted: 0 },
            checkpoint: { preview: { warnings: [], rejected: [], items: mail.items } } });
        }
        record(corpus[mode], { fixture: mail.name, outcome: job?.checkpoint.preview.outcome ?? "ordinary",
          items: job?.counts.items ?? 0, identityKeys: new Set(job?.checkpoint.preview.identityKeys.filter(Boolean)).size,
          articles: ordinary.filter(a => a.published_at.toISOString() === mail.date).length });
      }
      verifyScenario(corpus[mode]);
      if (mode === "shadow") {
        expect(await listRecords(s.owner)).toEqual([]);
        expect(await (await api.records("/search?q=Series")).json()).toMatchObject({ records: [] });
        for (const name of ["list_adapter_records", "list_library_records", "search_adapter_records"]) {
          const args = name === "search_adapter_records" ? { q: "Series" } : name === "list_library_records" ? { collection: "adapter_record" } : {};
          expect(await api.tool(name, args)).toMatchObject({ structuredContent: { records: [] } });
        }
        const search = await api.tool("search", { query: corpus.mail[0].items[0].title, types: ["adapter_record"] });
        expect(search.structuredContent.results).toEqual([]);
        expect((await pool.query("SELECT id FROM adapter_record_observations WHERE user_id=$1", [s.owner])).rows).toEqual([]);
      }
    }
  }, 30_000);

  it.each(["issue", "item"] as const)("publishes and replays the saved alerts in %s mode", async mode => {
    const s = await source(), other = await source();
    hop.mockImplementation(recordedRedirect);
    const optIn = mode === "item";
    const binding = await bind(s, savedDefinition, "active", mode, optIn);
    for (const mail of savedAlerts) {
      expect(await deliver(s, mail)).toEqual({ success: true, queued: true });
      expect(await processNextRun()).toEqual({ processed: true });
      const job = (await runs(s)).find(j => j.checkpoint.inputId === mail.name);
      expect(job).toMatchObject({ status: "done", shadow: false, counts: { extracted: mail.items.length, resolved: mail.items.length, unresolved: 0, retried: 0, rejected: 0, warnings: 0 } });
      const observations = (await readListingPopulation(s.owner, binding, { population: "observations" }))
        .filter(o => o.inputId === mail.name).sort((a, b) => a.cardIndex - b.cardIndex);
      expect(observations.map(o => o.fields)).toMatchObject(mail.items);
      record(mode, { fixture: mail.name, items: job.counts.items, identityKeys: new Set(observations.map(o => o.identityKey)).size,
        articles: job.counts.articlesInserted, outcome: job.counts.empty ? "matchedEmpty" : "matched" });
      if (mode === "issue") {
        const children = (await listRecords(s.owner)).filter(r => r.article_id === job.id);
        expect(children.map(r => r.fields.title).sort()).toEqual(mail.items.map(i => i.title).sort());
        const article = (await articles(s)).find(a => a.title === mail.subject);
        expect(article.content_source).toBe("adapter_record");
        if (!mail.items.length) expect(article.content).toBe("<p>No items in this issue.</p>");
        for (const item of mail.items) expect(article.content).toContain(item.title);
      }
    }
    verifyScenario(mode);
    const expectedItems = savedAlerts.flatMap(f => f.items);
    const current = new Map(expectedItems.map(i => [i.listingId, i]));
    for (const population of ["latestPerListing", "observations"] as const) {
      const rows = await readListingPopulation(s.owner, binding, { population });
      const items = population === "observations" ? expectedItems : [...current.values()];
      const view = computeListingView(savedDefinition.view.listing, rows.map(r => r.fields), {}, { now: 0, timeZone: "UTC" });
      expect(view.total).toBe(items.length);
      expect(view.cards.map(c => c.title).sort()).toEqual(items.map(i => i.title).sort());
      expect(new Set(rows.map(r => r.identityKey)).size).toBe(current.size);
    }
    const euro5 = await readListingPopulation(s.owner, binding, { population: "observations",
      filters: [{ field: "emissionClassShort", op: "eq", value: "Euro 5" }] });
    expect(euro5.map(o => o.inputId).sort()).toEqual(["daily-2", "weekly"]);
    const cards = computeListingView(savedDefinition.view.listing, euro5.map(o => o.fields), {}, { now: 0, timeZone: "UTC" }).cards;
    expect(cards.map(c => c.badges)).toEqual([["Diesel", "Euro 5"], ["Diesel", "Euro 5"]]);
    const history = await readListingPopulation(s.owner, binding, { population: "observations" });
    for (const listingId of current.keys()) {
      const keys = history.filter(r => r.fields.listingId === listingId).map(o => o.identityKey);
      expect(keys[0]).toMatch(/^[0-9a-f]{64}$/);
      expect(new Set(keys).size).toBe(1);
    }
    const alpha = history.filter(r => r.fields.hero === expectedItems[0].hero);
    expect(alpha.find(o => o.inputId === "daily-2").fields.price).toEqual({ amount: 72413, currency: "EUR" });
    const filtered = await readListingPopulation(s.owner, binding, { population: "observations",
      filters: [{ field: "price", op: "eq", value: { amount: 72413, currency: "EUR" } }] });
    expect(filtered.map(o => o.inputId)).toEqual(["daily-2"]);

    const snapshot = async () => ({
      articles: await articles(s), records: await listRecords(s.owner),
      observations: await readListingPopulation(s.owner, binding, { population: "observations" }),
      slots: (await pool.query("SELECT * FROM adapter_record_values WHERE user_id=$1 ORDER BY observation_id,field_name", [s.owner])).rows,
    });
    const before = await snapshot();
    for (const article of before.articles) {
      expect(article.content).not.toMatch(/https:\/\/(?:track|media)\.example\.com/);
    }
    expect(before.records.every(r => r.fields.detailLink && r.fields.link && r.fields.hero)).toBe(true);
    if (mode === "item") {
      expect(before.articles.map(a => a.title).sort()).toEqual([...current.values()].map(i => i.title).sort());
      expect(before.articles.every(a => a.content_source === "adapter_article")).toBe(true);
    }
    expect(before.articles).toHaveLength(mode === "item" ? current.size : savedAlerts.length);
    expect(before.records).toHaveLength(mode === "item" ? current.size : expectedItems.length);
    const job = (await runs(s)).find(r => r.checkpoint.inputId === savedAlerts[0].name);
    hop.mockClear();
    expect(await deliver(s, savedAlerts[0])).toMatchObject({ queued: true });
    expect(await processNextRun()).toEqual({ processed: false });
    expect((await replay(other, job)).status).toBe(409);
    expect((await replay(s, job)).status).toBe(202);
    expect(await processNextRun()).toEqual({ processed: true });
    expect((await replay(s, job)).status).toBe(409);
    expect(hop).not.toHaveBeenCalled();
    expect(await snapshot()).toEqual(before);
    expect(await runs(s)).toHaveLength(savedAlerts.length);

    await bind(other, savedDefinition, "active", mode, true);
    expect(await deliver(other, savedAlerts[1])).toEqual({ success: true, queued: true });
    expect(await processNextRun()).toEqual({ processed: true });
    await expect(readListingPopulation(other.owner, binding, { population: "observations" })).rejects.toThrow("Binding unavailable");
    const api = await reader(pool, s.owner, s.token), stranger = await reader(pool, other.owner, other.token);
    const page = await (await api.records()).json();
    expect(page.records.map(r => r.title).sort()).toEqual(before.records.map(r => r.fields.title).sort());
    const found = await (await api.records("/search?q=Roadster")).json();
    expect(found.records.length).toBe(optIn ? 1 : 2);
    const row = found.records[0];
    expect(await (await api.records("/" + row.id)).json()).toEqual(row);
    expect((await api.tool("list_adapter_records")).structuredContent).toEqual(page);
    expect((await api.tool("search_adapter_records", { q: "Roadster" })).structuredContent).toEqual(found);
    expect((await api.tool("fetch_adapter_record", { id: row.id })).structuredContent).toEqual(row);
    expect((await stranger.records("/" + row.id)).status).toBe(404);
    expect((await stranger.tool("fetch_adapter_record", { id: row.id })).isError).toBe(true);
    const otherPage = (await stranger.tool("list_adapter_records")).structuredContent;
    expect(otherPage.records.map(r => r.feed_id)).toEqual([other.feed, other.feed]);
    expect((await api.records("/" + otherPage.records[0].id)).status).toBe(404);
    const collection = { collection: "adapter_record", feed_id: s.feed };
    const library = (await api.tool("list_library_records", collection)).structuredContent;
    expect(library.records.map(r => r.id).sort()).toEqual(before.records.map(r => r.id).sort());
    expect((await stranger.tool("list_library_records", collection)).structuredContent.records).toEqual([]);
    const search = await api.tool("search", { query: "Roadster", include_total: true });
    expect(search.structuredContent.total_count).toBe(optIn ? 2 : 0);
    expect(search.structuredContent.results.map(r => r.feed_id)).toEqual(optIn ? [s.feed, s.feed] : []);
    expect((await pool.query(chronologicalSearchSql, [s.owner, "Roadster", 10])).rowCount).toBe(optIn ? 1 : 0);

    hop.mockClear();
    const pending = { ...savedAlerts[0], name: "pending" };
    expect(await deliver(s, pending)).toMatchObject({ queued: true });
    await pauseBinding(s.owner, binding);
    expect((await runs(s)).find(r => r.status === "paused")).toMatchObject({ checkpoint: {} });
    expect(await processNextRun()).toEqual({ processed: false });
    expect(await deliver(s, { ...pending, name: "after-pause" })).toMatchObject({ skipped: true });
    expect(hop).not.toHaveBeenCalled();
    expect(await snapshot()).toEqual(before);
  }, 30_000);

  it("uses the definition name when an issue subject contains a transport URL", async () => {
    const s = await source();
    await bind(s, savedDefinition, "active", "issue");
    hop.mockImplementation(recordedRedirect);
    const mail = { ...savedAlerts[0], subject: "1 listing " + savedAlerts[0].items[0].detailLink };
    expect(await deliver(s, mail)).toMatchObject({ queued: true });
    expect(await processNextRun()).toEqual({ processed: true });
    expect((await articles(s)).map(a => a.title)).toEqual([savedDefinition.name]);
  });

  it("delivers through a terminal shadow rate limit and reuses verified links on owner replay", async () => {
    const s = await source();
    const binding = await bind(s, savedDefinition, "shadow", "item");
    const mail = savedAlerts[1];
    hop.mockImplementation(recordedRedirect).mockImplementationOnce(recordedRedirect)
      .mockResolvedValueOnce(new Response(null, { status: 429 }));
    expect(await deliver(s, mail)).toEqual({ success: true, title: mail.subject });
    const [failed] = await runs(s);
    expect(failed).toMatchObject({ status: "failed", error_class: "rate_limit", counts: { resolved: 1, unresolved: 1, retried: 1 } });
    expect(await articles(s)).toMatchObject([{ content_source: "newsletter", title: mail.subject }]);
    expect(await deliver(s, mail)).toEqual({ success: true, title: mail.subject });
    expect(await processNextRun()).toEqual({ processed: false });
    expect((await replay(s, failed)).status).toBe(202);
    expect(await processNextRun()).toEqual({ processed: true });
    expect(hop.mock.calls.map(([url]) => url)).toEqual([mail.items[0].detailLink, mail.items[1].detailLink, mail.items[1].detailLink]);
    const [done] = await runs(s);
    expect(done).toMatchObject({ status: "done", shadow: true, counts: { attempts: 1, requests: 3, resolved: 2, unresolved: 0, retried: 0 },
      checkpoint: { preview: { items: mail.items, statistics: { inventory: 2, observations: 2 } } } });
    expect(await listRecords(s.owner)).toEqual([]);
    expect(await readListingPopulation(s.owner, binding, { population: "observations" })).toEqual([]);
    expect(await articles(s)).toMatchObject([{ content_source: "newsletter", title: mail.subject }]);
    hop.mockClear();
    expect((await replay(s, done)).status).toBe(202);
    expect(await processNextRun()).toEqual({ processed: true });
    expect((await runs(s))[0].checkpoint.preview).toEqual(done.checkpoint.preview);
    expect(hop).not.toHaveBeenCalled();
  });

  it("checkpoints verified cards, backs off twice, and publishes only verified identities on exhaustion", async () => {
    const s = await source();
    const binding = await bind(s, savedDefinition, "active", "item");
    const mail = savedAlerts.find(mail => mail.name === "weekly");
    const [verified, unavailable, refused] = mail.items;
    hop.mockImplementation((url, options) => {
      if (url === unavailable.detailLink) return new Response(null, { status: 503 });
      if (url === refused.detailLink) return new Response(null, { status: 404 });
      return recordedRedirect(url, options);
    });
    await deliver(s, mail);
    for (const attempt of [1, 2]) {
      await expect(processNextRun()).rejects.toThrow("transport");
      const [run] = await runs(s);
      expect(run).toMatchObject({ status: "pending", error_class: "transport",
        counts: { attempts: attempt, resolved: 1, unresolved: 2, retried: 1, linkFailures: { transport: 1, policy: 1 } } });
      const delay = (await pool.query("SELECT extract(epoch FROM available_at-now())::int AS seconds FROM adapter_runs WHERE user_id=$1 AND id=$2",
        [s.owner, run.id])).rows[0].seconds;
      expect(delay).toBeGreaterThan(attempt * 60 - 5);
      expect(delay).toBeLessThanOrEqual(attempt * 60);
      expect(await listRecords(s.owner)).toEqual([]);
      expect(await readListingPopulation(s.owner, binding, { population: "observations" })).toEqual([]);
      await pool.query("UPDATE adapter_runs SET available_at=now() WHERE user_id=$1 AND id=$2", [s.owner, run.id]);
    }
    expect(await processNextRun()).toEqual({ processed: true });
    const [run] = await runs(s);
    expect(run).toMatchObject({ status: "done", counts: {
      attempts: 3, requests: 5, resolved: 1, unresolved: 2, retried: 1, linkFailures: { transport: 1, policy: 1 },
    } });
    expect(hop.mock.calls.map(([url]) => url)).toEqual([
      verified.detailLink, unavailable.detailLink, refused.detailLink, unavailable.detailLink, unavailable.detailLink,
    ]);
    expect(await listRecords(s.owner)).toMatchObject([{ fields: { listingId: verified.listingId } }]);
    const history = await readListingPopulation(s.owner, binding, { population: "observations" });
    expect(history.filter(row => row.identityKey === null).map(row => row.cardIndex).sort()).toEqual([1, 2]);

    // A later delivery wins even when an older pending observation is attached and replayed.
    const newer = { ...mail, name: "later", date: "2041-03-01T12:00:00Z" };
    hop.mockImplementation(recordedRedirect);
    await deliver(s, newer);
    expect(await processNextRun()).toEqual({ processed: true });
    const pending = history.find(row => row.cardIndex === 1);
    await resolveObservation(s.owner, binding, pending.id, unavailable.listingId);
    hop.mockClear();
    expect((await replay(s, run)).status).toBe(202);
    expect(await processNextRun()).toEqual({ processed: true });
    expect(hop.mock.calls.map(([url]) => url)).toEqual([refused.detailLink]);
    const latest = await readListingPopulation(s.owner, binding, { population: "latestPerListing" });
    expect(latest).toHaveLength(3);
    expect(latest.every(row => row.inputId === newer.name)).toBe(true);
    expect((await readListingPopulation(s.owner, binding, { population: "observations" })).map(row => row.id))
      .toEqual(expect.arrayContaining(history.map(row => row.id)));
  });

  it("keeps the GET budget spent across claims while retaining the transient outcome", async () => {
    const s = await source();
    await bind(s, { ...savedDefinition, network: { ...savedDefinition.network, maxRequestsPerRun: 1 } }, "active", "item");
    hop.mockResolvedValue(new Response(null, { status: 503 }));
    await deliver(s, savedAlerts[0]);
    for (const attempt of [1, 2]) {
      await expect(processNextRun()).rejects.toThrow("transport");
      const [run] = await runs(s);
      expect(run.counts).toMatchObject({ attempts: attempt, requests: 1, retried: 1 });
      await pool.query("UPDATE adapter_runs SET available_at=now() WHERE user_id=$1 AND id=$2", [s.owner, run.id]);
    }
    expect(await processNextRun()).toEqual({ processed: true });
    expect((await runs(s))[0]).toMatchObject({ status: "done",
      counts: { requests: 1, attempts: 3, unresolved: 1, linkFailures: { transport: 1 } } });
    expect(hop).toHaveBeenCalledTimes(1);
    expect(await listRecords(s.owner)).toEqual([]);
  });

  it("retains a verified canonical link when the newer winner has only an owner-attached ID", async () => {
    const s = await source();
    const binding = await bind(s, savedDefinition, "active", "item");
    const first = savedAlerts[0];
    hop.mockImplementation(recordedRedirect);
    await deliver(s, first);
    await processNextRun();
    const [original] = await listRecords(s.owner);
    const canonical = original.fields.$canonicalUrl;
    expect(canonical).toBe("https://listings.example.com/listing?item=" + first.items[0].listingId);
    hop.mockResolvedValue(new Response(null, { status: 404 }));
    await deliver(s, { ...first, name: "second", date: "2041-03-01T12:00:00Z" });
    await processNextRun();
    const pending = (await readListingPopulation(s.owner, binding, { population: "observations" })).find(o => !o.identityKey);
    await resolveObservation(s.owner, binding, pending.id, first.items[0].listingId);
    expect(await listRecords(s.owner)).toMatchObject([{ id: original.id, article_id: original.article_id, fields: { $canonicalUrl: canonical } }]);
    expect((await articles(s))[0].content.match(/href="[^"]+"/g)).toEqual([`href="${canonical}"`]);
  });

  it.each(["on", "shadow"] as const)("records unexpected zero in %s without publishing an adapter issue", async mode => {
    const s = await source();
    await bind(s, validateDefinition(listingAlert), "active", "issue");
    gate(mode);
    const mail = { name: "empty", from: "mail@" + listingAlert.match.senderDomain, subject: "2 listings",
      html: "No listings today", date: "2040-03-01T00:00:00.000Z" };
    if (mode === "shadow") {
      expect(await deliver(s, mail)).toEqual({ success: true, title: mail.subject });
      expect(await runs(s)).toMatchObject([{ shadow: true, status: "failed", error_class: "unexpected_zero", counts: { attempts: 1 } }]);
      expect(await processNextRun()).toEqual({ processed: false });
      expect(await articles(s)).toMatchObject([{ content_source: "newsletter", title: mail.subject }]);
      expect(await listRecords(s.owner)).toEqual([]);
      expect(hop).not.toHaveBeenCalled();
      return;
    }
    expect(await deliver(s, mail)).toEqual({ success: true, queued: true });
    for (const attempt of [1, 2, 3]) {
      await expect(processNextRun()).rejects.toThrow("unexpected_zero");
      const [run] = await runs(s);
      expect(run).toMatchObject({ status: attempt < 3 ? "pending" : "failed", error_class: "unexpected_zero", counts: { attempts: attempt } });
      if (attempt < 3) {
        const { rows: [row] } = await pool.query("SELECT extract(epoch FROM available_at-now()) AS delay FROM adapter_runs WHERE id=$1", [run.id]);
        expect(Number(row.delay)).toBeGreaterThan(attempt * 60 - 5);
        await pool.query("UPDATE adapter_runs SET available_at=now() WHERE id=$1", [run.id]);
      }
    }
    expect(await articles(s)).toEqual([]);
    expect(await listRecords(s.owner)).toEqual([]);
    expect(hop).not.toHaveBeenCalled();
  });

  it.each(["active", "shadow"] as const)("hands marked %s deliveries to ordinary ingestion exactly once", async mode => {
    const s = await source();
    const binding = await bind(s, validateDefinition(listingAlert), mode, "issue");
    const mail = { name: "digest", from: "mail@" + listingAlert.match.senderDomain, subject: "Digest",
      date: "2040-01-01T12:00:00Z", html: "<p>Monthly editorial bulletin</p>" };
    // Some direct deliveries have no observed date. The pin and the stored input still decide replay.
    const disposition = await routeMail(s.owner, s.feed, { sender: mail.from, subject: mail.subject,
      html: mail.html, text: "", messageId: mail.name });
    expect(disposition).toEqual({ shadowRunId: expect.any(String), receivedAt: null });
    expect(await routeMail(s.owner, s.feed, { sender: mail.from, subject: "1 rental listing",
      html: "", text: "", messageId: mail.name })).toEqual(disposition);
    for (let i = 0; i < 2; i++) expect(await deliver(s, mail)).toEqual({ success: true, title: "Digest" });
    const [run] = await runs(s);
    expect(run).toMatchObject({ status: "done", checkpoint: { notApplicable: true }, counts: { inserted: 0, articlesInserted: 0 } });
    if (mode === "shadow") expect(run.checkpoint.preview.outcome).toBe("notApplicable");
    expect(await readListingPopulation(s.owner, binding, { population: "observations" })).toEqual([]);
    expect(await articles(s)).toMatchObject([{ content_source: "newsletter", title: "Digest" }]);
    expect((await replay(s, run)).status).toBe(202);
    expect(await processNextRun()).toEqual({ processed: true });
    expect(await articles(s)).toHaveLength(1);
    expect(hop).not.toHaveBeenCalled();
  });

  it("publishes an offline verified card and retains the forbidden card without its tracker", async () => {
    const s = await source();
    const def = validateDefinition(listingAlert);
    const binding = await bind(s, { ...def, fields: def.fields.map(f => f.name === "detailLink" ? { ...f, filterable: true } : f) }, "active", "issue");
    const wrapper = (id: string) => "https://example.org/CL0/" + encodeURIComponent("https://example.com/rent/" + id + "?campaign=sample") + "/1/example=";
    const card = (id: string, title: string) => `<article><h2>${title}</h2><a href="${wrapper(id)}">Details</a>
      <span class="rooms">3,5 rooms</span><span class="area">85 m2</span><span class="price">On request</span>
      <span class="address">${id === "manage" ? "//example.org/CL0/sample-display" : "0001 Étoile"}</span></article>`;
    const mail = { name: "rental", from: "mail@" + listingAlert.match.senderDomain, subject: "2 rental listings",
      date: "2040-01-01T12:00:00Z", html: card("one", "First card") + card("manage", "&lt;Pending card&gt;") };
    await deliver(s, mail);
    await processNextRun();
    const [article] = await articles(s);
    expect(article.content.match(/href="[^"]+"/g)).toEqual(['href="https://example.com/rent/one"']);
    expect(article.content).toContain("&lt;Pending card&gt;");
    expect(article.content).not.toContain("example.org/CL0/");
    expect((await runs(s))[0].counts).toMatchObject({ resolved: 1, unresolved: 1, inserted: 1, articlesInserted: 1 });
    expect(await readListingPopulation(s.owner, binding, { population: "latestPerListing",
      filters: [{ field: "transaction", op: "eq", value: "rent" }] })).toMatchObject([{ fields: { rooms: 3.5, price: "On request" } }]);
    expect(await readListingPopulation(s.owner, binding, { population: "latestPerListing",
      filters: [{ field: "price", op: "gte", value: { amount: 0, currency: "CHF" } }] })).toEqual([]);
    expect(await readListingPopulation(s.owner, binding, { population: "observations",
      filters: [{ field: "detailLink", op: "eq", value: wrapper("manage") }] })).toMatchObject([{ identityKey: null }]);
    expect(hop).not.toHaveBeenCalled();
  });

  it("discovers only owned feeds with both a listing pin and published records", async () => {
    const s = await source(), other = await source(), ordinary = await source();
    const binding = await bind(s, savedDefinition, "active", "issue");
    const plain = { ...savedDefinition };
    delete plain.view;
    await bind(ordinary, plain, "active", "issue");
    const path = "/api/adapter-records/listings";
    async function get(token: string, suffix = "") {
      const { app } = await import("../../../app.js");
      return app.request(path + suffix, { headers: { Authorization: "Bearer " + token } });
    }
    expect(await (await get(s.token)).json()).toEqual({ bindings: [] });
    expect((await get(s.token, "/" + binding)).status).toBe(404);
    hop.mockImplementation(recordedRedirect);
    for (const target of [s, ordinary]) {
      await deliver(target, savedAlerts[0]);
      expect(await processNextRun()).toEqual({ processed: true });
    }
    for (const mode of ["on", "shadow"] as const) {
      gate(mode);
      expect(await (await get(s.token)).json()).toEqual({ bindings: [{ feedId: s.feed, bindingId: binding }] });
      expect(await (await get(other.token)).json()).toEqual({ bindings: [] });
      expect(await (await get(ordinary.token)).json()).toEqual({ bindings: [] });
      expect((await get(other.token, "?userId=" + s.owner)).status).toBe(400);
      expect((await get(other.token, "/" + binding)).status).toBe(404);
      expect((await get(cronKey)).status).toBe(401);
      const detail = await get(s.token, "/" + binding);
      expect(detail.status).toBe(200);
      const data = await detail.json();
      expect(data.listing).toEqual(savedDefinition.view.listing);
      expect(data.records.map(row => row.title).sort()).toEqual(savedAlerts[0].items.map(row => row.title).sort());
      expect(data.records.every(row => row.$canonicalUrl && !Object.hasOwn(row, "link") && !Object.hasOwn(row, "detailLink"))).toBe(true);
    }
    gate("off");
    expect((await get(s.token)).status).toBe(404);
    expect((await get(s.token, "/" + binding)).status).toBe(404);
  });

  it("repairs only pending cards within a fresh bounded pass and serves typed literal search", async () => {
    const s = await source(), other = await source();
    const def = validateDefinition(listingAlert);
    const binding = await bind(s, def, "active", "issue");
    function card(i: number) {
      return `<article><h2>Sample_% &lt;room&gt;</h2><a href="https://example.org/go/${i}">Details</a>
        <span class="price">${10 + i}</span><span class="rooms">2½ rooms</span><span class="area">40 m²</span><span class="address">Sample Lane<br>0123 Port_%</span></article>`;
    }
    const mail = { name: "alert", from: "mail@" + listingAlert.match.senderDomain, subject: "3 rental listings", html: [1, 2, 3].map(card).join(""), date: new Date().toISOString() };
    const respond = (url: string) => url.startsWith("https://example.org/go/")
      ? new Response(null, { status: 302, headers: { location: "https://example.com/listing/" + url.at(-1) + "?ignore=tracking" } })
      : new Response("ok");
    hop.mockImplementation(respond);
    await deliver(s, mail);
    await processNextRun();
    const [original] = await runs(s);
    expect(original.counts).toMatchObject({ requests: 4, resolved: 2, unresolved: 1 });
    const [beforeRepair] = await articles(s);
    expect(beforeRepair.content.match(/<dd>Pending<\/dd>/g)).toHaveLength(1);
    expect(beforeRepair.content.match(/href=/g)).toHaveLength(2);
    const observations = () => readListingPopulation(s.owner, binding, { population: "observations" });
    const originalIds = (await observations()).map(o => o.id);
    const cards = (await observations()).map(o => o.fields);
    const view = { now: 0, timeZone: "UTC", network: def.network };
    expect(computeListingView(def.view.listing, cards, {}, view).cards.map(c => c.link).sort())
      .toEqual(["https://example.com/listing/1", "https://example.com/listing/2", null].sort());
    expect((await replay(other, original)).status).toBe(409);
    const { contentRoutes } = await import("../../../routes/content.js");
    const repair = () => contentRoutes.request(`/adapter-engine/process-next?repairRun=${original.id}&generation=${original.generation}`,
      { method: "POST", headers: { Authorization: "Bearer " + cronKey } });
    // A repair is driven by the saved observation, even after the original message body is gone.
    await pool.query("UPDATE adapter_runs SET checkpoint=checkpoint #- '{input,body}' WHERE user_id=$1 AND id=$2",
      [s.owner, original.id]);
    hop.mockClear();
    const replies = await Promise.all(Array.from({ length: 8 }, repair));
    const processed = await Promise.all(replies.map(r => r.json()));
    expect(processed.filter(r => r.processed)).toHaveLength(1);
    expect(processed.filter(r => r.processed === false)).toHaveLength(7);
    expect(hop.mock.calls.map(([url]) => url)).toEqual(["https://example.org/go/3", "https://example.com/listing/3?ignore=tracking"]);
    expect((await observations()).map(o => o.id)).toEqual(originalIds);
    expect((await runs(s))[0].checkpoint.deliveryCounts).toEqual(original.counts);
    expect((await readListingPopulation(s.owner, binding, { population: "latestPerListing",
      filters: [{ field: "city", op: "contains", value: "rt_%" }] })).length).toBe(3);
    const [issue] = await articles(s);
    expect(issue.url).toBe(beforeRepair.url);
    expect(issue.content).not.toContain("<dd>Pending</dd>");
    expect(issue.content.match(/href="[^"]+"/g)).toEqual([1, 2, 3].map(i => `href="https://example.com/listing/${i}"`));
    expect(issue.content).toContain("&lt;room&gt;");
    expect(issue.content).not.toContain("<room>");
    const records = await listRecords(s.owner);
    expect(records).toHaveLength(3);
    expect(records.every(r => r.fields.$canonicalUrl.endsWith("/" + r.fields.listingId))).toBe(true);
    expect(records.every(r => r.fields.detailLink.startsWith("https://example.org/go/"))).toBe(true);
    const { app } = await import("../../../app.js");
    const search = (params: URLSearchParams, token = s.token) => app.request("/api/adapter-records/search?" + params,
      { headers: { Authorization: "Bearer " + token } });
    const filters = [{ field: "price", op: "gte", value: 12 }, { field: "rooms", op: "lte", value: 2.5 },
      { field: "area", op: "gte", value: 40 }, { field: "city", op: "contains", value: "RT_%" }, { field: "transaction", op: "eq", value: "rent" }];
    const params = new URLSearchParams({ binding_id: binding, filters: JSON.stringify(filters), q: "e_%", limit: "1" });
    const page = await (await search(params)).json();
    expect(page).toMatchObject({ has_more: true, records: [{ feed_id: s.feed, binding_id: binding,
      fields: { area: 40, rooms: 2.5, city: "Port_%", price: { currency: "CHF" } } }] });
    expect(page.records[0].canonical_url).toMatch(/^https:\/\/example\.com\/listing\/[23]$/);
    expect(page.records[0].fields).not.toHaveProperty("detailLink");
    params.set("cursor", page.next_cursor);
    const next = await (await search(params)).json();
    expect(next).toMatchObject({ has_more: false, records: [{ feed_id: s.feed }] });
    expect(page.records[0].id).not.toBe(next.records[0].id);
    params.set("filters", "[]");
    expect((await search(params)).status).toBe(400);
    params.delete("cursor");
    expect((await search(params, other.token)).status).toBe(404);
    params.set("q", "ample%");
    expect(await (await search(params)).json()).toMatchObject({ records: [] });
    params.delete("q");
    params.delete("binding_id");
    params.set("feed_id", s.feed);
    params.set("filters", JSON.stringify([{ field: "price", op: "eq", value: 12 }]));
    expect(await (await search(params)).json()).toMatchObject({ has_more: false, records: [{ fields: { price: { amount: 12 } } }] });
    params.set("filters", JSON.stringify([{ field: "detailLink", op: "contains", value: "go" }]));
    expect((await search(params)).status).toBe(400);
    // With the gate disabled the production search mount and the targeted repair route vanish.
    gate("off");
    const off = (await import("../../../app.js")).app;
    expect((await off.request("/api/adapter-records/search?q=test")).status).toBe(404);
    expect((await off.request("/api/content/adapter-engine/process-next?repairRun=" + original.id, { method: "POST" })).status).toBe(404);
  });

  it("preserves the public classifieds consumer and publishes C1 issue children and C4 typed observations", async () => {
    gate("off");
    const legacy = await source("newsletter", "classifieds");
    const { contentRoutes } = await import("../../../routes/content.js");
    for (const mail of classifieds) {
      await noAdapterSql(async () => {
        expect(await deliver(legacy, mail)).toMatchObject({ queued: true });
        const next = await contentRoutes.request("/classifieds/process-next", {
          method: "POST", headers: { Authorization: "Bearer " + cronKey },
        });
        // The public parser's as-received golden ignores these example.com links.
        expect(await next.json()).toEqual({ processed: true, listings: mail.expected.asReceived.length });
        expect(await articles(legacy)).toHaveLength(mail.expected.asReceived.length);
      });
    }

    gate("on");
    const plain = await source();
    await bind(plain, validateDefinition(classifiedsDefinition), "active", "item");
    expect(await deliver(plain, classifieds[0])).toMatchObject({ queued: true });
    expect(await processNextRun()).toEqual({ processed: true });
    expect((await listRecords(plain.owner)).map(r => r.fields).sort((a,b) => a.key.localeCompare(b.key)))
      .toEqual([...classifieds[0].expected.publisherRecords].sort((a,b) => a.key.localeCompare(b.key)));
    const issue = await source();
    await bind(issue, issueDefinition, "active", "issue");
    for (const mail of classifieds) {
      expect(await deliver(issue, mail)).toMatchObject({ queued: true });
      expect(await processNextRun()).toEqual({ processed: true });
      const job = (await runs(issue)).find(r => r.checkpoint.inputId === mail.name);
      const records = (await listRecords(issue.owner)).filter(r => r.article_id === job.id);
      expect(records.map(r => ({ title: r.fields.title, key: new URL(r.fields.link).pathname.split("/").at(-1) }))
        .sort((a, b) => a.key.localeCompare(b.key))).toEqual([...mail.expected.publisherRecords].sort((a, b) => a.key.localeCompare(b.key)));
      expect(job.status).toBe("done");
      record("classifieds", { fixture: mail.name, items: job.counts.items, identityKeys: new Set(records.map(r => r.identity_key)).size,
        articles: job.counts.articlesInserted, outcome: job.counts.empty ? "matchedEmpty" : "matched" });
    }
    verifyScenario("classifieds");
    const typed = await source();
    const binding = await bind(typed, typedDefinition, "active", "item");
    expect(await deliver(typed, typedAlert)).toMatchObject({ queued: true });
    expect(await processNextRun()).toEqual({ processed: true });
    const history = await readListingPopulation(typed.owner, binding, { population: "observations" });
    expect(history.filter(o => o.identityKey === null)).toMatchObject([{ fields: { title: "Pending" } }]);
    expect(await readListingPopulation(typed.owner, binding, { population: "latestPerListing" })).toMatchObject([
      { fields: { title: "Lamp", price: { amount: 20, currency: "EUR" }, available: "true", listed: "2026-03-02" } },
    ]);
    const [job] = await runs(typed);
    expect(job.status).toBe("done");
    record("typed", { fixture: typedAlert.name, items: history.length, identityKeys: new Set(history.map(o => o.identityKey).filter(Boolean)).size,
      articles: job.counts.articlesInserted, outcome: job.counts.empty ? "matchedEmpty" : "matched" });
    verifyScenario("typed");
  });

  it("runs the feed-sync crawler with recorded transport and replays the stored body", async () => {
    const baseline = await source("crawler");
    const clock = new Date();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(clock);
    async function sync(s: Source) {
      const { feedsRoutes } = await import("../../../routes/feeds.js");
      const res = await feedsRoutes.request("/crawl", { method: "POST",
        headers: { Authorization: "Bearer " + s.token, "Content-Type": "application/json" },
        body: JSON.stringify({ feed_id: s.feed }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ success: true, inserted: 1 });
    }
    for (const mode of ["baseline", "off", "shadow", "on"] as const) {
      const s = mode === "baseline" ? baseline : await source("crawler");
      if (mode !== "baseline") {
        gate("on");
        await bind(s, crawlDefinition, mode === "shadow" ? "shadow" : "active", "item");
      }
      gate(mode === "baseline" ? "off" : mode);
      const { url, html } = crawlFixture;
      const result = await runRecorded({ http: [{ method: "GET", url, reply: { status: 200, headers: {}, body: html } }] }, async transport => {
        hop.mockImplementation(async (dest, options) => {
          expect(options).toMatchObject({ method: "GET", credentials: "omit", redirect: "manual", maxRedirects: 0 });
          expect(options.headers).toBeUndefined();
          const reply = await transport.http("GET", dest);
          return new Response(reply.body, reply);
        });
        scrape.mockImplementation(async (_key, { url: dest }) => Response.json({
          data: { markdown: (await transport.http("GET", dest)).body },
        }));
        if (mode === "off") await noAdapterSql(() => sync(s));
        else await sync(s);
      });
      expect(result.transcript.map(e => e.kind)).toEqual(mode === "shadow" ? ["http", "http"] : ["http"]);
      if (mode !== "on") expect(await articles(s)).toEqual(await articles(baseline));
      if (mode === "baseline") continue;
      const jobs = await runs(s);
      if (mode === "off") expect(jobs).toEqual([]);
      if (mode === "shadow") expect(jobs).toMatchObject([{ status: "done", shadow: true,
        checkpoint: { preview: { items: crawlFixture.changed.records, outcome: "matched" } } }]);
      const records = mode === "off" ? [] : await listRecords(s.owner);
      expect(records.map(r => r.fields)).toEqual(mode === "on" ? crawlFixture.changed.records : []);
      if (mode === "on") {
        hop.mockClear().mockRejectedValue(new Error("Replay attempted a fresh GET"));
        expect((await replay(s, jobs[0])).status).toBe(202);
        expect(await processNextRun()).toEqual({ processed: true });
        expect(hop).not.toHaveBeenCalled();
        expect(await listRecords(s.owner)).toEqual(records);
      }
      record("crawl", { fixture: mode, items: jobs[0]?.counts.items ?? 0, articles: (await articles(s)).length,
        identityKeys: mode === "shadow" ? new Set(jobs[0].checkpoint.preview.identityKeys).size : new Set(records.map(r => r.identity_key)).size,
        outcome: jobs[0]?.counts.items ? "matched" : "ordinary" });
    }
    verifyScenario("crawl");
  }, 30_000);
});
