import { randomBytes, randomUUID } from "node:crypto";
import type { Hono } from "hono";
import type { Pool } from "pg";
import { Webhook } from "svix";
import { afterEach, describe, expect, it, vi } from "vitest";
import { classifieds, crawlFixture, typedAlert, type MailFixture } from "./e2eFixtures.js";
import { traceSql, useSchemaDatabase } from "./preAdapterDatabase.js";
import { checkLibrary, checkMetricLookups } from "./preAdapterReaders.js";

const owner = randomUUID(), session = randomUUID(), cron = randomUUID();
const signingKey = randomBytes(32).toString("base64");
const ordinary = randomUUID(), recipient = "bulletin@example.com";
const delivered = Date.now();
const headers = { Authorization: "Bearer " + session, "Content-Type": "application/json" };

vi.mock("../../../lib/secrets.js", () => ({
  getSecret: async key => ({ RESEND_WEBHOOK_SECRET: signingKey, CRON_SECRET: cron })[key],
}));
vi.mock("../../../lib/firebase.js", () => ({ getAuth: () => ({ verifyIdToken: async token => {
  if (token !== session) throw new Error("Unknown fixture session");
  return { uid: owner, email_verified: true, exp: Math.floor(Date.now() / 1000) + 3600 };
} }) }));
const { scrape, extract } = vi.hoisted(() => ({ scrape: vi.fn(), extract: vi.fn() }));
vi.mock("../../../lib/firecrawl.js", async original => ({ ...await original<object>(),
  resolveUserFirecrawlKey: async () => "fixture", scrapeFirecrawl: scrape }));
vi.mock("../../../lib/llm.js", async original => ({ ...await original<object>(), callLLM: extract }));

type Fixture = ReturnType<ReturnType<typeof useSchemaDatabase>>;
async function withApp<T>(fixture: Fixture, mode: string | undefined,
  exercise: (app: Hono, pool: Pool, trace: ReturnType<typeof traceSql>) => Promise<T>) {
  vi.stubEnv("ADAPTER_ENGINE", mode);
  expect(Object.hasOwn(process.env, "ADAPTER_ENGINE")).toBe(mode !== undefined);
  vi.stubEnv("DATABASE_URL", fixture.runtimeUrl);
  vi.stubEnv("APP_ORIGIN", "https://example.org");
  vi.resetModules(); // App routes and library resources are selected at module evaluation.
  vi.doMock("../../../adapters/registered.js", async () => ({
    adapters: [(await import("../../../adapters/examples/classifieds/index.js")).classifieds],
  }));
  const trace = traceSql();
  const { getPool } = await import("../../../lib/db.js");
  const pool = getPool();
  try {
    const { app } = await import("../../../app.js");
    expect((await pool.query("SELECT current_user")).rows).toEqual([{ current_user: fixture.runtime }]);
    return await exercise(app, pool, trace);
  } finally {
    await pool.end();
    trace.restore();
  }
}

async function seedMail(pool: Pool) {
  await pool.query("INSERT INTO profiles(user_id,approved,preferences) VALUES ($1,true,$2)",
    [owner, { top_stories_enabled: true }]);
  await pool.query(`INSERT INTO feeds(id,user_id,title,url,feed_type,newsletter_address)
    VALUES ($1,$2,'Workshop','https://example.org/bulletin','newsletter',$3)`, [ordinary, owner, recipient]);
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
  expect(rows).toMatchObject([...messages].reverse().map(({ subject }, i) => ({
    title: subject, content_source: "newsletter", url: "newsletter://" + ordinary + "/" + (delivered + 1 - i),
  })));
  expect(rows[1].content).toContain("Task lamp");
  expect(rows[0].content).toContain("Pending");
  const archived = await pool.query(`SELECT article_id,status,listing_count FROM newsletter_raw_emails
    WHERE feed_id=$1 AND user_id=$2 ORDER BY email_date DESC`, [ordinary, owner]);
  expect(archived.rows).toEqual(rows.map(row => ({ article_id: row.id, status: "done", listing_count: 0 })));
  // The same feed, owner and delivery clock keep even the newsletter:// locator comparable.
  return { article: rows[1].id, bytes: Buffer.from(JSON.stringify(rows.map(({ id, created_at, ...visible }) => visible))) };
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
    VALUES ($1,'Listings','https://example.org/listings','newsletter','classifieds',$2)`, [owner, address]);
  expect(await json(deliver(app, address, classifieds[0]))).toEqual({ success: true, queued: true });
  expect(await consume(app)).toEqual({ processed: true, listings: classifieds[0].expected.asReceived.length });
  expect(await consume(app)).toEqual({ processed: false });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("API without adapter migrations", () => {
  describe.each([{ label: "off", mode: "off" }, { label: "empty", mode: "" }, { label: "absent", mode: undefined }])(
    "ADAPTER_ENGINE $label", ({ mode }) => {
      const previous = useSchemaDatabase("previous");
      const current = mode === "off" ? useSchemaDatabase("current") : undefined;
      it("serves ordinary ingestion and readers without adapter SQL", async () => {
        const external = vi.fn(() => { throw new Error("Unexpected external request"); });
        vi.stubGlobal("fetch", external);
        const bytes = await withApp(previous(), mode, async (app, pool, trace) => {
          expect(await json(app.request("/health"))).toEqual({ status: "ok" });
          for (const [method, path] of [["GET", "/api/adapter-records"], ["POST", "/api/adapter-authoring/proposals"],
            ["POST", "/api/content/adapter-engine/process-next"]]) {
            expect((await app.request(path, { method, headers })).status).toBe(404);
          }
          const mail = await ordinaryNewsletter(app, pool);
          const title = classifieds[0].subject;
          expect(await json(app.request("/api/articles/search", { method: "POST", headers, body: JSON.stringify({ query: title }) })))
            .toMatchObject([{ id: mail.article, title }]);
          await checkCron(app, pool);
          expect(await json(app.request("/api/articles/cluster-top", { method: "POST", headers })))
            .toEqual({ status: "skipped", reason: "only 3 articles in window" });
          await checkLibrary(app, pool, owner, ordinary, mail.article, title);
          extract.mockImplementation(async ({ feature, messages, responseSchema }) => {
            expect(feature).toBe("story-extract");
            expect(messages[0].content).toContain(mail.article);
            const point = { found: false, source_index: 1, verified: true, dimension: "Lamps" };
            return { text: JSON.stringify(responseSchema.properties.points ? { points: [point] } : point) };
          });
          await checkMetricLookups(pool, owner, title);
          expect(extract).toHaveBeenCalledTimes(2);
          await checkQueue(app, pool);
          expect(trace.adapterQueries()).toEqual([]);
          expect(trace.errorCodes()).toEqual([]);
          return mail.bytes;
        });
        if (current) {
          await withApp(current(), "off", async (app, pool, trace) => {
            expect((await ordinaryNewsletter(app, pool)).bytes.equals(bytes)).toBe(true);
            expect(trace.adapterQueries()).toEqual([]);
            expect(trace.errorCodes()).toEqual([]);
          });
        }
        expect(external).not.toHaveBeenCalled();
      }, 30_000);
    });

  describe("controls on the previous schema", () => {
    const previous = useSchemaDatabase("previous");
    it("detects a deliberate adapter-table query and its PostgreSQL error", async () => {
      await withApp(previous(), "off", async (_app, pool, trace) => {
        const sql = "SELECT id FROM public.adapter_proposals LIMIT 1";
        await expect(pool.query(sql)).rejects.toMatchObject({ code: "42P01" });
        expect(trace.adapterQueries()).toEqual([sql]);
        expect(trace.errorCodes()).toEqual(["42P01"]);
      });
    });
    it("returns a delivery error before publishing or archiving mail in shadow mode", async () => {
      await withApp(previous(), "shadow", async (app, pool, trace) => {
        await seedMail(pool);
        const res = await deliver(app, recipient, classifieds[0]);
        expect(res.status).toBe(500);
        expect(await res.json()).toEqual({ error: "An unexpected error occurred." });
        expect(trace.adapterQueries()).toEqual([expect.stringContaining("feed_adapter_bindings")]);
        expect(trace.errorCodes()).toEqual(["42P01"]);
        expect((await pool.query("SELECT id FROM articles UNION ALL SELECT id FROM newsletter_raw_emails")).rows).toEqual([]);
        expect((await pool.query("SELECT details->>'stage' AS stage FROM error_logs WHERE function_name='process-newsletter'")).rows)
          .toEqual([{ stage: "persist" }]);
      });
    });
  });
});
