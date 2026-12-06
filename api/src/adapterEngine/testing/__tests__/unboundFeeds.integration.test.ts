import { digestParts } from "../../identity.js";
import { randomBytes, randomUUID } from "node:crypto";
import type { Hono } from "hono";
import type { Pool } from "pg";
import { Webhook } from "svix";
import { afterEach, describe, expect, it, vi } from "vitest";
import { classifieds, crawlFixture, typedAlert, type MailFixture } from "./e2eFixtures.js";
import { useSchemaDatabase } from "./preAdapterDatabase.js";
import { checkLibrary, checkMetricLookups } from "./preAdapterReaders.js";

const owner = randomUUID(), session = randomUUID(), cron = randomUUID();
const signingKey = randomBytes(32).toString("base64");
const ordinary = randomUUID(), recipient = "bulletin@example.com";
const delivered = Date.now();
const headers = { Authorization: "Bearer " + session, "Content-Type": "application/json" };

vi.mock("../../../lib/secrets.js", () => ({
  getSecret: async key => ({ RESEND_WEBHOOK_SECRET: signingKey, CRON_SECRET: cron })[key],
}));
vi.mock("../../../lib/firebase.js", () => ({ getAuth: () => ({ getUser: async () => ({ disabled: false, emailVerified: true }), verifyIdToken: async token => {
  if (token !== session) throw new Error("Unknown fixture session");
  return { uid: owner, email_verified: true, exp: Math.floor(Date.now() / 1000) + 3600 };
} }) }));
const { scrape, extract } = vi.hoisted(() => ({ scrape: vi.fn(), extract: vi.fn() }));
vi.mock("../../../lib/firecrawl.js", async original => ({ ...await original<object>(),
  resolveUserFirecrawlKey: async () => "fixture", scrapeFirecrawl: scrape }));
vi.mock("../../../lib/llm.js", async original => ({ ...await original<object>(), callLLM: extract }));

type Fixture = ReturnType<ReturnType<typeof useSchemaDatabase>>;
async function withApp<T>(fixture: Fixture,
  exercise: (app: Hono, pool: Pool) => Promise<T>) {
  vi.stubEnv("DATABASE_URL", fixture.runtimeUrl);
  vi.stubEnv("APP_ORIGIN", "https://example.com");
  vi.resetModules(); // Load the application with this fixture’s runtime connection.
  vi.doMock("../../../adapters/registered.js", async () => ({
    adapters: [(await import("../../../adapters/examples/classifieds/index.js")).classifieds],
  }));
  const { getPool } = await import("../../../lib/db.js");
  const pool = getPool();
  try {
    const { app } = await import("../../../app.js");
    expect((await pool.query("SELECT current_user")).rows).toEqual([{ current_user: fixture.runtime }]);
    return await exercise(app, pool);
  } finally {
    await pool.end();
  }
}

async function seedMail(pool: Pool) {
  await pool.query("INSERT INTO profiles(user_id,approved,preferences) VALUES ($1,true,$2)",
    [owner, { top_stories_enabled: true }]);
  await pool.query(`INSERT INTO feeds(id,user_id,title,url,feed_type,newsletter_address)
    VALUES ($1,$2,'Workshop','https://example.com/bulletin','newsletter',$3)`, [ordinary, owner, recipient]);
}

function deliver(app: Hono, to: string, mail: MailFixture) {
  const date = new Date(), id = randomUUID();
  const body = JSON.stringify({ data: { to: [to], from: mail.from, subject: mail.subject,
    html: mail.html, text: mail.text, message_id: mail.name, created_at: date.toISOString() } });
  return app.request("/api/content/newsletter", { method: "POST", body, headers: {
    "svix-id": id, "svix-timestamp": String(Math.floor(+date / 1000)),
    "svix-signature": new Webhook(signingKey).sign(id, date, body),
  } });
}
async function json(response: Response | Promise<Response>) {
  const res = await response;
  expect(res.status).toBe(200);
  return res.json();
}

function consume(app: Hono) {
  return json(app.request("/api/content/classifieds/process-next", { method: "POST", headers: { Authorization: "Bearer " + cron } }));
}

async function ordinaryNewsletter(app: Hono, pool: Pool) {
  await seedMail(pool);
  const messages = [classifieds[0], typedAlert];
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    for (const [i, mail] of messages.entries()) {
      vi.setSystemTime(delivered + i);
      expect(await json(deliver(app, recipient, mail))).toEqual({ success: true, title: mail.subject });
    }
  } finally { vi.useRealTimers(); }
  // Ordinary mail is archived synchronously. The legacy consumer has nothing to claim.
  expect(await consume(app)).toEqual({ processed: false });
  const rows = await json(app.request("/api/articles?feed_id=" + ordinary, { headers }));
  expect(rows).toMatchObject([...messages].reverse().map(({ subject, name }) => ({
    title: subject, content_source: "newsletter", url: "newsletter://" + ordinary + "/" + digestParts("message", name),
  })));
  expect(rows[1].content).toContain("Task lamp");
  expect(rows[0].content).toContain("Pending");
  const archived = await pool.query(`SELECT article_id,status,listing_count FROM newsletter_raw_emails
    WHERE feed_id=$1 AND user_id=$2 ORDER BY email_date DESC`, [ordinary, owner]);
  expect(archived.rows).toEqual(rows.map(row => ({ article_id: row.id, status: "done", listing_count: 0 })));
  return rows[1].id;
}

async function checkCron(app: Hono, pool: Pool) {
  const feed = randomUUID();
  await pool.query(`INSERT INTO feeds(id,user_id,title,url,feed_type,extraction_config)
    VALUES ($1,$2,'Availability',$3,'crawler','{"frequency":"hourly"}')`, [feed, owner, crawlFixture.url]);
  scrape.mockImplementationOnce(async (_key, { url }) => {
    expect(url).toBe(crawlFixture.url);
    return Response.json({ data: { markdown: crawlFixture.html } });
  });
  expect(await json(app.request("/api/feeds/sync-all", { method: "POST", headers: { Authorization: "Bearer " + cron } })))
    .toMatchObject({ synced: 1, errors: 0 });
  expect(scrape).toHaveBeenCalledTimes(1);
  expect(await json(app.request("/api/articles?feed_id=" + feed, { headers })))
    .toMatchObject([{ content_source: "crawler", content: crawlFixture.html }]);
}

async function checkQueue(app: Hono, pool: Pool) {
  const address = "classifieds@example.com";
  await pool.query(`INSERT INTO feeds(user_id,title,url,feed_type,feed_subtype,newsletter_address)
    VALUES ($1,'Listings','https://example.com/listings','newsletter','listing_bulletin',$2)`, [owner, address]);
  expect(await json(deliver(app, address, classifieds[0]))).toEqual({ success: true, queued: true });
  expect(await consume(app)).toEqual({ processed: true, listings: classifieds[0].expected.asReceived.length });
  expect(await consume(app)).toEqual({ processed: false });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("unbound feeds under runtime grants", () => {
  const current = useSchemaDatabase("current");
  it("serves ordinary ingestion, search and the registered consumer", async () => {
    const external = vi.fn(() => { throw new Error("Unexpected external request"); });
    vi.stubGlobal("fetch", external);
    await withApp(current(), async (app, pool) => {
      const article = await ordinaryNewsletter(app, pool);
      const title = classifieds[0].subject;
      expect(await json(app.request("/api/articles/search", { method: "POST", headers, body: JSON.stringify({ query: title }) })))
        .toMatchObject([{ id: article, title }]);
      await checkCron(app, pool);
      expect(await json(app.request("/api/articles/cluster-top", { method: "POST", headers })))
        .toEqual({ status: "skipped", reason: "only 3 articles in window" });
      await checkLibrary(app, pool, owner, ordinary, article, title);
      extract.mockImplementation(async ({ feature, messages, responseSchema }) => {
        expect(feature).toBe("story-extract");
        expect(messages[0].content).toContain(article);
        const point = { found: false, source_index: 1, verified: true, dimension: "Lamps" };
        return { text: JSON.stringify(responseSchema.properties.points ? { points: [point] } : point) };
      });
      await checkMetricLookups(pool, owner, title);
      expect(extract).toHaveBeenCalledTimes(2);
      await checkQueue(app, pool);
    });
    expect(external).not.toHaveBeenCalled();
  }, 30_000);
});
