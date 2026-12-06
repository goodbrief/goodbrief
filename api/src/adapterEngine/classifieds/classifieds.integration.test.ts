import { randomUUID } from "node:crypto";
import * as network from "../../lib/ssrf.js";
import { Hono } from "hono";
import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
import { requireAuth } from "../../middleware/auth.js";
import { mcpRoutes } from "../../routes/mcp.js";
import { feedsRoutes } from "../../routes/feeds.js";
import { hashOpaque } from "../../lib/mcpAuth.js";
import { mountAuthoringRoutes } from "../authoring/routes.js";
import { mountClassifiedsRoutes } from "./routes.js";
import { saveVersion } from "../store.js";
import { readReaderListing } from "../listing/service.js";
import { computeListingView, validateDefinition } from "../index.js";
import template from "../examples/classifieds.definition.json" with { type: "json" };

let db: Pool;
vi.mock("../../lib/db.js", () => ({ getPool: () => db,
  query: (sql, args) => db.query(sql, args), queryOne: async (sql, args) => (await db.query(sql, args)).rows[0] }));
vi.mock("../../lib/firebase.js", () => ({ getAuth: () => ({
  getUser: async () => ({ disabled: false, emailVerified: true }),
  verifyIdToken: async (token: string) => {
    if (!token.startsWith("session.")) throw new Error("Invalid fixture session");
    return { uid: token.slice(8), email_verified: true, exp: Date.now() / 1000 + 3600 };
  },
}) }));
vi.mock("../../lib/accountSecurity.js", async orig => ({ ...await orig<object>(), securitySessionAllowed: async () => true }));
vi.mock("../../lib/firecrawl.js", async orig => ({ ...await orig<object>(), resolveUserFirecrawlKey: vi.fn() }));

const app = new Hono();
mountAuthoringRoutes(app, { requireAuth });
mountClassifiedsRoutes(app, { requireAuth });
app.route("/api/feeds", feedsRoutes);
app.route("/", mcpRoutes);

async function client(scope = "articles:read", writes = ["sources"]) {
  const owner = randomUUID(), clientId = randomUUID(), access = randomUUID();
  await db.query("INSERT INTO profiles(user_id,approved) VALUES ($1,true)", [owner]);
  await db.query("INSERT INTO mcp_user_settings(user_id,enabled) VALUES ($1,true)", [owner]);
  await db.query("INSERT INTO mcp_oauth_clients(client_id,client_name,redirect_uris) VALUES ($1,'Fixture','[]')", [clientId]);
  await db.query(`INSERT INTO mcp_oauth_tokens(user_id,client_id,access_token_hash,refresh_token_hash,
    scope,write_permissions,access_expires_at,refresh_expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,now()+interval '1 hour',now()+interval '1 day')`,
    [owner, clientId, hashOpaque(access), hashOpaque(randomUUID()), scope, writes]);
  async function request(path: string, body?: unknown, method = body === undefined ? "GET" : "POST") {
    const res = await app.request(path, { method, headers: { authorization: "Bearer " + (path === "/mcp" ? access : "session." + owner),
      "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
  }
  async function tool(name: string, args: unknown) {
    return (await request("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).data.result;
  }
  return { owner, request, tool };
}
type Client = Awaited<ReturnType<typeof client>>;
const email = { title: " Cars ", kind: "email", category: "Vehicles" };
const cars = [{ title: "Compact", price: 10000, mileage: 50000, registration: "2020-06", firstYear: 2020, key: "compact" },
  { title: "Saloon", price: 18000, mileage: 60000, registration: "2024-07", firstYear: 2024, key: "saloon" }];
const numeric = ["price", "mileage", "firstYear"];
const listing = { version: 1, label: "Cars", card: { title: "title", price: "price" }, statistics: {
  ratios: [{ name: "perKm", numerator: "price", denominator: "mileage" }],
  blocks: [{ kind: "summary", label: "Inventory", measures: [...numeric, "perKm"].map(field => ({
    label: field, step: { helper: "mean", params: { field } },
  })) }],
} };
const candidate = { ...template, fields: [...template.fields, ...numeric.slice(0, 2).map(name => ({ name, type: "integer" })),
  { name: "registration", type: "month" },
  { name: "firstYear", type: "integer", derive: { helper: "datePart", params: { field: "registration", part: "year" } } }],
  extract: { json: { items: "$[*]", columns: Object.keys(cars[0]).filter(field => field !== "firstYear").map(field => ({ field, path: "$." + field })) } },
  view: { listing } };
const sample = { kind: "newsletter", subject: "Car alerts", sender: "cars@example.com", body: JSON.stringify(cars) };
const samples = { positive: [sample], negative: [{ ...sample, sender: "other@other.example.com" }] };

async function proposal(c: Client, patch = {}) {
  const { data, status } = await c.request("/api/adapter-authoring/proposals", { candidate, samples, baseRevision: 0, ...patch });
  expect(status, data.error).toBe(201);
  return data;
}
function activation(feed: string, p: Record<string, unknown>) {
  return { feed_id: feed, proposal_id: p.proposalId, candidate_digest: p.candidateDigest,
    fixture_digest: p.fixtureDigest, base_revision: p.baseRevision };
}
async function replay(c: Client, proposalId: string) {
  return (await c.tool("test_adapter_proposal", { proposalId })).structuredContent.result.passed;
}
describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("classifieds REST and MCP", () => {
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, pool => { db = pool; });
  beforeEach(() => {
    vi.stubEnv("INBOUND_EMAIL_DOMAIN", "example.com");
    vi.stubEnv("ADAPTER_ENGINE", "on");
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

  it("lists empty sources, addresses and cursor pages only for the credential owner", async () => {
    const c = await client(), other = await client();
    const { status, data: source } = await c.request("/api/classifieds", email);
    expect(status).toBe(201);
    expect(source).toMatchObject({ title: "Cars", kind: "email", status: "needs_setup", listing_count: 0,
      inbound_address: expect.stringMatching(/^newsletter-.*@example\.com$/), accepted_sender: null, last_delivery_at: null, binding: null });
    expect((await db.query("SELECT exclude_from_all,include_in_recaps FROM feeds WHERE id=$1", [source.feed_id])).rows)
      .toEqual([{ exclude_from_all: true, include_in_recaps: false }]);
    const checkUrl = vi.spyOn(network, "assertSafeUrl").mockResolvedValue("https://example.com/cars");
    const crawl = (await c.tool("create_classifieds_source", { title: "Auctions", kind: "crawl", url: "https://example.com/cars" })).structuredContent;
    expect(checkUrl).toHaveBeenCalledWith("https://example.com/cars");
    checkUrl.mockRestore();
    expect((await c.request("/api/feeds/" + crawl.feed_id, { url: "https://localhost" }, "PATCH")).status).toBe(400);
    expect((await c.tool("source_update", { feed_id: crawl.feed_id, url: "http://example.com" })).isError).toBe(true);
    expect(crawl).toMatchObject({ inbound_address: null, kind: "crawl", status: "needs_setup" });
    const first = (await c.request("/api/classifieds?limit=1&include_total=true")).data;
    expect(first).toMatchObject({ total_count: 2, has_more: true, next_cursor: first.sources[0].feed_id });
    const next = (await c.tool("list_classifieds_sources", { cursor: first.next_cursor, limit: 1 })).structuredContent;
    expect(next).toMatchObject({ has_more: false, next_cursor: null });
    expect([...first.sources, ...next.sources]).toEqual(expect.arrayContaining([source, crawl]));
    expect((await other.tool("list_classifieds_sources", { feed_id: source.feed_id, include_total: true })).structuredContent)
      .toMatchObject({ total_count: 0, sources: [] });
    expect((await c.request("/api/feeds/" + source.feed_id, { extraction_config_patch: { paused: true } }, "PATCH")).status).toBe(200);
    expect((await c.request("/api/classifieds?feed_id=" + source.feed_id)).data.sources[0].status).toBe("paused");
  });

  it("serializes the 25th slot across the generic feed route and classifieds creation", async () => {
    const c = await client();
    for (let i = 0; i < 24; i++) expect((await c.request("/api/classifieds", email)).status).toBe(201);
    const responses = await Promise.all([c.request("/api/classifieds", email), c.request("/api/feeds",
      { title: "Alerts", feed_type: "newsletter", feed_subtype: "classifieds" })]);
    expect(responses.filter(r => r.status === 409)).toMatchObject([{ data: { error: expect.stringContaining("25") } }]);
    expect((await c.tool("source_add", { title: "Cars", feed_type: "crawler", feed_subtype: "classifieds",
      url: "https://example.com/cars" })).content[0].text).toContain("create_classifieds_source");
    expect((await c.request("/api/classifieds?include_total=true")).data.total_count).toBe(25);
    expect((await (await client()).request("/api/classifieds", email)).status).toBe(201);
  });

  it("rejects malformed arguments, unsafe crawler destinations, and oversized requests", async () => {
    const c = await client();
    for (const args of [{ ...email, owner: c.owner }, { ...email, title: " " }, { ...email, title: "x".repeat(201) },
      { ...email, category: "x".repeat(121) }, { ...email, title: "\0" }, { ...email, url: "https://example.com" },
      { ...email, kind: "crawl" }, ...["http://example.com", "https://localhost", "https://127.0.0.1", "https://" + "x".repeat(4000)]
        .map(url => ({ ...email, kind: "crawl", url }))]) {
      expect((await c.tool("create_classifieds_source", args)).isError).toBe(true);
    }
    for (const args of [{ limit: 0 }, { limit: 101 }, { limit: "1" }, { extra: true },
      { cursor: "x".repeat(4001) }, { include_total: "true" }, { feed_id: 1 }])
      expect((await c.tool("list_classifieds_sources", args)).isError).toBe(true);
    for (const args of [null, [], "wrong"]) {
      const response = await c.request("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "list_classifieds_sources", arguments: args } });
      expect(response).toMatchObject({ status: 400, data: { error: { code: -32602 } } });
    }
    for (const query of ["?limit=nan", "?owner=x", "?__proto__=x", "?limit=1&limit=2", "?include_total=yes"])
      expect((await c.request("/api/classifieds" + query)).status).toBe(400);
    expect((await c.request("/api/classifieds", { ...email, title: "x".repeat(40000) })).status).toBe(413);
    expect((await c.request("/api/classifieds")).data.sources).toEqual([]);
    expect((await app.request("/api/classifieds")).status).toBe(401);
  });

  it("activates a tested listing, audits its owner and computes car statistics in preview and SQL", async () => {
    const c = await client(), p = await proposal(c);
    expect(await replay(c, p.proposalId)).toBe(true);
    const source = (await c.tool("create_classifieds_source", email)).structuredContent;
    const args = activation(source.feed_id, p);
    const response = await c.tool("activate_classifieds_source", args);
    expect(response.structuredContent).toMatchObject({ version: { version: 1, digest: p.candidateDigest } });
    const { bindingId, version } = response.structuredContent;
    const audits = (await db.query("SELECT actor,action,digest FROM adapter_audit_events WHERE definition_id=$1", [p.definitionId])).rows;
    expect(audits).toContainEqual({ actor: c.owner, action: "confirm_mcp", digest: p.candidateDigest });
    expect((await c.tool("activate_classifieds_source", args)).isError).toBe(true);
    for (const [i, car] of cars.entries()) {
      await db.query(`INSERT INTO adapter_records(user_id,feed_id,binding_id,listing_version_id,identity_key,fields)
        VALUES($1,$2,$3,$4,$5,$6)`, [c.owner, source.feed_id, bindingId, version.id, String(i).repeat(64), car]);
    }
    await db.query("INSERT INTO newsletter_raw_emails(user_id,feed_id) VALUES ($1,$2)", [c.owner, source.feed_id]);
    const current = (await c.request("/api/classifieds")).data.sources[0];
    expect(current).toMatchObject({ status: "active", listing_count: 2, accepted_sender: "example.com",
      last_delivery_at: expect.any(String), binding: { id: bindingId, definition_id: p.definitionId, mode: "active",
        publish_mode: "issue", version: 1, paused: false } });
    expect((await db.query("SELECT include_in_search FROM feed_adapter_bindings WHERE id=$1", [bindingId])).rows[0].include_in_search).toBe(false);
    const def = validateDefinition(candidate);
    const expected = computeListingView(def.view.listing, cars, {}, { now: 0, timeZone: "UTC", fields: def.fields }).statistics;
    expect(expected[0]).toMatchObject({ values: [14000, 55000, 2022, 0.25].map(value => ({ value })) });
    expect(expected[0]).toMatchObject({ values: [{ display: undefined }, { display: undefined }, { display: { format: "year" } }, { display: undefined }] });
    expect(JSON.parse((await readReaderListing(c.owner, bindingId, {}, "statistics")).body)).toEqual(expected);
  });

  it("counts default grid listings for both populations, including unresolved and deduplicated observations", async () => {
    const c = await client();
    const sources = [];
    for (const population of ["observations", "latestPerListing"]) {
      const observations = population === "observations";
      const view = { ...listing, population, dedup: { label: "Unique", defaultEnabled: true, step: {
        helper: "dedupByFields", params: { fields: ["title"], dateField: "listed", keep: "earliest", order: "dateDesc" }
      } } };
      const definition = validateDefinition({ ...candidate, name: population, fields: [
        ...candidate.fields, { name: "listed", type: "text", fromInput: "receivedAt" },
      ], view: { listing: view } });
      const p = await proposal(c, { candidate: definition });
      expect(await replay(c, p.proposalId)).toBe(true);
      const { data: source } = await c.request("/api/classifieds", { ...email, title: population });
      const { bindingId, version } = (await c.tool("activate_classifieds_source", {
        ...activation(source.feed_id, p), publish_mode: "item",
      })).structuredContent;
      if (observations) {
        await db.query(`INSERT INTO adapter_record_observations(user_id,binding_id,definition_version_id,observation_key,input_id,card_index,observed_at,fields)
          SELECT $1,$2,$3,lpad(i::text,64,'0'),'delivery',i,now(),jsonb_build_object('title','Vehicle '||i%2)
          FROM generate_series(1,3) i`, [c.owner, bindingId, version.id]);
      } else {
        await db.query(`INSERT INTO adapter_records(user_id,feed_id,binding_id,listing_version_id,identity_key,fields)
          VALUES($1,$2,$3,$4,repeat('a',64),'{"title":"Apartment"}')`, [c.owner, source.feed_id, bindingId, version.id]);
      }
      const page = JSON.parse((await readReaderListing(c.owner, { feedId: source.feed_id })).body);
      expect(page).toMatchObject({ dedup: true, total: observations ? 2 : 1 });
      if (observations) expect(page.rawTotal).toBe(3);
      sources.push({ feed_id: source.feed_id, listing_count: page.total });
    }
    const manager = (await c.request("/api/classifieds")).data;
    expect(manager.sources).toMatchObject(sources.sort((a, b) => a.feed_id.localeCompare(b.feed_id)));
    expect(manager.sources.every(source => !("pin" in source) && !("record_count" in source))).toBe(true);
    const mcp = await c.tool("list_classifieds_sources", {});
    expect(mcp.structuredContent).toEqual(manager);
  });

  it("confirms a classifieds binding through the session receipt", async () => {
    const c = await client(), p = await proposal(c);
    expect(await replay(c, p.proposalId)).toBe(true);
    const source = (await c.request("/api/classifieds", email)).data;
    const intent = { proposalId: p.proposalId, baseRevision: 0, candidateDigest: p.candidateDigest, fixtureDigest: p.fixtureDigest,
      operation: "confirm", binding: { feedId: source.feed_id, mode: "shadow", publishMode: "item", includeInSearch: false } };
    const { receipt } = (await c.request("/api/adapter-authoring/receipts", intent)).data;
    expect((await c.request("/api/adapter-authoring/confirm", { intent, receipt })).status).toBe(200);
    expect((await c.request("/api/adapter-authoring/confirm", { intent, receipt })).status).toBe(409);
    expect((await c.request("/api/classifieds")).data.sources[0]).toMatchObject({ status: "shadow", binding: { publish_mode: "item" } });
    const edit = await proposal(c, { definitionId: p.definitionId, baseRevision: 1 });
    expect(await replay(c, edit.proposalId)).toBe(true);
    expect((await c.request("/api/classifieds")).data.sources[0].review_proposal_id).toBe(edit.proposalId);
    await db.query("UPDATE adapter_definitions SET status='paused' WHERE user_id=$1 AND id=$2", [c.owner, p.definitionId]);
    expect((await c.request("/api/classifieds")).data.sources[0].status).toBe("paused");
  });

  it("requires article scope and source consent at discovery and execution", async () => {
    for (const [scope, writes] of [["articles:read", []], ["recaps:read", ["sources"]], ["articles:read", ["library"]]] as const) {
      const c = await client(scope, [...writes]);
      const discovered = (await c.request("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" })).data.result.tools;
      expect(discovered.some(t => t.name === "list_classifieds_sources")).toBe(scope === "articles:read");
      for (const name of ["create_classifieds_source", "activate_classifieds_source"]) {
        expect(discovered.some(t => t.name === name)).toBe(false);
        expect((await c.tool(name, {})).content[0].text).toMatch(/Missing (OAuth scope|write permission)/);
      }
    }
  });

  it("rejects foreign feeds and proposals, missing or failed tests, stale heads and mismatched digests atomically", async () => {
    const c = await client(), other = await client(), p = await proposal(c);
    const source = (await c.request("/api/classifieds", email)).data;
    const args = activation(source.feed_id, p);
    const activate = async (patch = {}) => (await c.tool("activate_classifieds_source", { ...args, ...patch })).content[0].text;
    expect(await activate()).toMatch(/passing stored/);
    const failed = await proposal(c, { samples: { ...samples, negative: [sample] } });
    expect(await replay(c, failed.proposalId)).toBe(false);
    expect(await activate(activation(source.feed_id, failed))).toMatch(/passing stored/);
    expect(await replay(c, p.proposalId)).toBe(true);
    expect(await activate({ feed_id: (await other.request("/api/classifieds", email)).data.feed_id })).toMatch(/feed unavailable/);
    expect(await activate({ proposal_id: randomUUID() })).toMatch(/unavailable/);
    expect(await activate({ proposal_id: (await proposal(other)).proposalId })).toMatch(/unavailable/);
    const ordinary = (await c.request("/api/feeds", { title: "Ordinary", feed_type: "newsletter" })).data;
    expect(await activate({ feed_id: ordinary.id })).toMatch(/classifieds source is required/);
    for (const patch of [{ base_revision: 1 }, { candidate_digest: "a".repeat(64) }, { fixture_digest: "b".repeat(64) }])
      expect(await activate(patch)).toMatch(/conflict/);
    for (const patch of [{ mode: null }, { publish_mode: "items" }, { extra: true }, { include_in_search: "true" }, { feed_id: "bad" }])
      expect(await activate(patch)).toMatch(/Invalid classifieds/);
    await proposal(c, { definitionId: p.definitionId });
    expect(await activate()).toMatch(/conflict/);
    expect((await db.query("SELECT 1 FROM adapter_definition_versions WHERE user_id=$1", [c.owner])).rowCount).toBe(0);
  });

  it("rechecks the locked definition head even when an unsuperseded proposal has matching digests", async () => {
    const c = await client(), p = await proposal(c);
    expect(await replay(c, p.proposalId)).toBe(true);
    const source = (await c.request("/api/classifieds", email)).data;
    await saveVersion(c.owner, p.definitionId, 0, candidate);
    const args = activation(source.feed_id, p);
    for (const base_revision of [0, 1])
      expect((await c.tool("activate_classifieds_source", { ...args, base_revision })).content[0].text).toMatch(/conflict/);
    expect((await c.request("/api/classifieds")).data.sources[0].binding).toBeNull();
  });

  it("rejects a passing non-listing candidate for classifieds in both approval paths", async () => {
    const c = await client(), p = await proposal(c, { candidate: { ...candidate, view: template.view } });
    expect(await replay(c, p.proposalId)).toBe(true);
    const source = (await c.request("/api/classifieds", email)).data;
    expect((await c.tool("activate_classifieds_source", activation(source.feed_id, p))).content[0].text).toContain("view.listing");
    const intent = { operation: "confirm", proposalId: p.proposalId, baseRevision: p.baseRevision, candidateDigest: p.candidateDigest,
      fixtureDigest: p.fixtureDigest, binding: { feedId: source.feed_id, mode: "active", publishMode: "issue", includeInSearch: false } };
    expect((await c.request("/api/adapter-authoring/receipts", intent)).status).toBe(422);
    expect((await db.query("SELECT 1 FROM feed_adapter_bindings WHERE user_id=$1", [c.owner])).rowCount).toBe(0);
  });
});
