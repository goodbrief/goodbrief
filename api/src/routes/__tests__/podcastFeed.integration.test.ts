import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { Pool } from "pg";
import { createServer, request as httpRequest } from "node:http";
import { getRequestListener } from "@hono/node-server";
const database = process.env.MCP_TEST_DATABASE_URL;
const state = vi.hoisted(() => ({ pool: null as Pool | null, lookup: vi.fn(), rows: vi.fn() }));
vi.mock("../../lib/db.js", () => ({
  getPool: () => state.pool,
  query: (sql: string, args: unknown[]) => state.pool.query(sql, args),
  queryOne: (...args: unknown[]) => state.lookup(...args), queryRows: (...args: unknown[]) => state.rows(...args),
}));
vi.mock("../../lib/secrets.js", () => ({ getSecret: async () => "test-edge-token" }));
vi.mock("../../lib/podcastProcessing.js", () => ({ processPodcastEpisode: vi.fn(), publicProcessingError: () => "Processing failed" }));
vi.mock("../../middleware/auth.js", async () => ({
  ...(await vi.importActual<typeof import("../../middleware/auth.js")>("../../middleware/auth.js")),
  verifySchedulerOIDC: async () => false,
}));
import { edgeGate } from "../../middleware/edgeGate.js";
import { podcastRoutes } from "../podcast.js";
const app = new Hono().use("*", edgeGate).route("/api/podcast", podcastRoutes);
const alice = "00000000-0000-4000-8000-000000000001";
const bob = "00000000-0000-4000-8000-000000000002";
const revoked = "00000000-0000-4000-8000-000000000003";
const native = ["https://goodbrief-api-fixture", "run.app"].join(".");
const canonical = `https://api-app.goodbrief.co/api/podcast/${alice}`;
const edge = { "X-Edge-Token": "test-edge-token" };

describe.skipIf(!database)("Personal podcast RSS behind the edge proxy", () => {
  beforeAll(async () => {
    const target = new URL(database!);
    if (!["localhost", "127.0.0.1"].includes(target.hostname) || target.pathname !== "/mcp_test") throw new Error("Disposable CI database required");
    state.pool = new Pool({ connectionString: database, options: "-c search_path=podcast_feed_test,public" });
    await state.pool.query(`CREATE SCHEMA podcast_feed_test;
      CREATE TABLE profiles(user_id text PRIMARY KEY,podcast_feed_token text);
      CREATE TABLE digests(id text PRIMARY KEY,user_id text,digest_type text,created_at timestamptz,audio_url text,
        audio_duration_seconds int,audio_file_size int,content text);
      INSERT INTO profiles VALUES('alice','${alice}'),('bob','${bob}');
      INSERT INTO digests VALUES('alice-episode','alice','morning',now(),'https://storage.googleapis.com/test/alice.wav',90,100,'{}'),
        ('bob-episode','bob','evening',now(),'https://storage.googleapis.com/test/bob.mp3',60,200,'{}');`);
    state.lookup.mockImplementation(async (sql, args) => (await state.pool.query(sql, args)).rows[0] || null);
    state.rows.mockImplementation(async (sql, args) => (await state.pool.query(sql, args)).rows);
  });
  afterAll(async () => { if (state.pool) { await state.pool.query("DROP SCHEMA podcast_feed_test CASCADE"); await state.pool.end(); } });
  beforeEach(() => { vi.stubEnv("EDGE_GATE", "enforce"); vi.stubEnv("NODE_ENV", "production"); vi.stubEnv("API_BASE_URL", "https://api-app.goodbrief.co"); state.lookup.mockClear(); state.rows.mockClear(); });
  afterEach(() => vi.unstubAllEnvs());

  it("publishes canonical self/migration links despite an internal request URL or forged forwarded host", async () => {
    const response = await app.request(`${native}/api/podcast/${alice}`, { headers: { ...edge, "X-Forwarded-Host": "attacker.example", Forwarded: "host=attacker.example" } });
    expect(response.status).toBe(200);
    const xml = await response.text();
    expect(xml).toContain(`<atom:link href="${canonical}"`);
    expect(xml).toContain(`<itunes:new-feed-url>${canonical}</itunes:new-feed-url>`);
    expect(xml).not.toContain("run.app"); expect(xml).not.toContain("attacker.example");
    expect(xml).toContain('<guid isPermaLink="false">alice-episode</guid>');
    expect(xml).not.toContain("bob-episode"); expect(xml).not.toContain(bob);
    expect(xml).toContain('type="audio/wav"');
    expect(response.headers.get("Cache-Control")).toBe("private, max-age=900");
    expect(response.headers.get("X-Robots-Tag")).toContain("noindex");
  });
  it.each([["GET", "https:"], ["HEAD", "https:"], ["GET", "http:"], ["HEAD", "http:"]])("redirects legacy %s over %s without looking up a token or serving any content", async (method, scheme) => {
    const response = await app.request(`${native.replace("https:", scheme)}/api/podcast/${alice}?next=https://attacker.example`, { method });
    expect(response.status).toBe(301); expect(response.headers.get("Location")).toBe(canonical);
    expect(response.headers.get("Cache-Control")).toMatch(/^private/);
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(await response.text()).not.toContain("<rss");
    expect(state.lookup).not.toHaveBeenCalled(); expect(state.rows).not.toHaveBeenCalled();
  });
  it("does not disclose whether a legacy token exists; the canonical feed still checks it", async () => {
    expect((await app.request(`${native}/api/podcast/${revoked}`)).status).toBe(301);
    expect(state.lookup).not.toHaveBeenCalled();
    expect((await app.request(`https://api-app.goodbrief.co/api/podcast/${revoked}`, { headers: edge })).status).toBe(404);
    expect(state.rows).not.toHaveBeenCalled();
  });
  it("repairs a real Node HTTP request after upstream TLS termination", async () => {
    const server = createServer(getRequestListener(app.fetch));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Expected disposable loopback server");
      const result = await new Promise<{ status: number; location: string }>((resolve, reject) => {
        const request = httpRequest({ hostname: "127.0.0.1", port: address.port, path: `/api/podcast/${alice}`,
          headers: { Host: new URL(native).host, "X-Forwarded-Proto": "https", "X-Forwarded-Host": "attacker.example" } },
        response => { response.resume(); resolve({ status: response.statusCode, location: response.headers.location }); });
        request.on("error", reject); request.end();
      });
      expect(result).toEqual({ status: 301, location: canonical });
      expect(state.lookup).not.toHaveBeenCalled(); expect(state.rows).not.toHaveBeenCalled();
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });
  it("preserves actual token revocation through the legacy redirect", async () => {
    await state.pool.query("UPDATE profiles SET podcast_feed_token=$1 WHERE user_id='alice'", [revoked]);
    try {
      const legacy = await app.request(`${native}/api/podcast/${alice}`);
      expect(legacy.status).toBe(301); expect(legacy.headers.get("Location")).toBe(canonical);
      expect((await app.request(canonical, { headers: edge })).status).toBe(404);
      const replacement = await app.request(`${native}/api/podcast/${revoked}`, { headers: edge });
      expect(replacement.status).toBe(200);
      const xml = await replacement.text();
      expect(xml).toContain(`<atom:link href="https://api-app.goodbrief.co/api/podcast/${revoked}"`);
      expect(xml).toContain('<guid isPermaLink="false">alice-episode</guid>');
      expect(xml).not.toContain(bob);
    } finally {
      await state.pool.query("UPDATE profiles SET podcast_feed_token=$1 WHERE user_id='alice'", [alice]);
    }
  });
  it.each([
    ["GET", "/api/articles"], ["GET", "/health"], ["GET", "/api/podcast/token"],
    ["POST", "/api/podcast/generate-token"], ["POST", "/api/podcast/process-pending"],
    ["POST", `/api/podcast/${alice}`], ["GET", "/api/podcast/not-a-uuid"],
  ])("keeps all non-feed access blocked: %s %s", async (method, path) => {
    const response = await app.request(native + path, { method });
    expect(response.status).toBe(404); expect(response.headers.get("Location")).toBeNull();
    expect(state.lookup).not.toHaveBeenCalled(); expect(state.rows).not.toHaveBeenCalled();
  });
  it("does not redirect a canonical URL back to itself without an edge credential", async () => {
    const response = await app.request(canonical);
    expect(response.status).toBe(404); expect(response.headers.get("Location")).toBeNull();
    expect(state.lookup).not.toHaveBeenCalled();
  });
  it.each([
    { "X-Edge-Token": "wrong-edge-token" }, { "X-Edge-Token": "" },
    { Authorization: "Bearer wrong-service-token" }, { Authorization: "" }, { Authorization: "Basic invalid" },
  ])("does not redirect a failed proxy/service credential into a canonical feed loop: %j", async (headers) => {
    for (const scheme of ["http:", "https:"]) {
      const response = await app.request(`${native.replace("https:", scheme)}/api/podcast/${alice}`, { headers });
      expect(response.status).toBe(404); expect(response.headers.get("Location")).toBeNull();
    }
    expect(state.lookup).not.toHaveBeenCalled(); expect(state.rows).not.toHaveBeenCalled();
  });
});
