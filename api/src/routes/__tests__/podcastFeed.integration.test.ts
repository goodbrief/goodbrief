import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { Pool } from "pg";
import { createServer, request as httpRequest } from "node:http";
import { getRequestListener } from "@hono/node-server";
const database = process.env.MCP_TEST_DATABASE_URL;
const state = vi.hoisted(() => ({ pool: null as Pool | null, getUser: vi.fn(async () => ({ disabled: false, emailVerified: true })), lookup: vi.fn(), rows: vi.fn(), sign: vi.fn() }));
vi.mock("../../lib/firebase.js", () => ({ getAuth: () => ({ getUser: state.getUser }) }));
vi.mock("../../lib/db.js", () => ({
  getPool: () => state.pool,
  query: (sql: string, args: unknown[]) => state.pool.query(sql, args),
  queryOne: (...args: unknown[]) => state.lookup(...args), queryRows: (...args: unknown[]) => state.rows(...args),
}));
vi.mock("../../lib/secrets.js", () => ({ getSecret: async () => "test-edge-token" }));
vi.mock("../../lib/podcastProcessing.js", () => ({ processPodcastEpisode: vi.fn(), publicProcessingError: () => "Processing failed" }));
vi.mock("../../lib/recapAudioStorage.js", async (original) => ({
  ...await original<typeof import("../../lib/recapAudioStorage.js")>(),
  signRecapAudioUrl: state.sign,
}));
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
const first = "00000000-0000-4000-8000-000000000004";
const second = "00000000-0000-4000-8000-000000000005";
const native = ["https://goodbrief-api-fixture", "run.app"].join(".");
const canonical = `https://api-app.goodbrief.co/api/podcast/${alice}`;
const edge = { "X-Edge-Token": "test-edge-token" };

describe.skipIf(!database)("Personal podcast RSS behind the edge proxy", () => {
  beforeAll(async () => {
    const target = new URL(database!);
    if (!["localhost", "127.0.0.1"].includes(target.hostname) || target.pathname !== "/mcp_test") throw new Error("Disposable CI database required");
    state.pool = new Pool({ connectionString: database, options: "-c search_path=podcast_feed_test,public" });
    await state.pool.query(`CREATE SCHEMA podcast_feed_test;
      CREATE TABLE profiles(user_id text PRIMARY KEY,podcast_feed_token text,preferences jsonb,approved boolean DEFAULT true);
      CREATE TABLE mcp_oauth_codes(user_id text, used_at timestamptz);
      CREATE TABLE mcp_oauth_tokens(user_id text, revoked_at timestamptz);
      CREATE TABLE digests(id text PRIMARY KEY,user_id text,digest_type text,created_at timestamptz,content text);
      CREATE TABLE recap_audio(id text PRIMARY KEY,digest_id text,kind text,audio_url text,duration_seconds int,file_size int);
      INSERT INTO profiles VALUES('alice','${alice}'),('bob','${bob}');
      INSERT INTO digests VALUES('${first}','alice','morning','2026-03-08T04:30:00Z','{}'),
        ('${second}','bob','evening',now(),'{}');
      INSERT INTO recap_audio VALUES('${first}','${first}','read_aloud','https://storage.googleapis.com/goodbrief-podcast/alice/episode.wav',90,100),
        ('${second}','${second}','read_aloud','gs://goodbrief-podcast/bob/episode.mp3',60,200);`);
    state.lookup.mockImplementation(async (sql, args) => (await state.pool.query(sql, args)).rows[0] || null);
    state.rows.mockImplementation(async (sql, args) => (await state.pool.query(sql, args)).rows);
  });
  afterAll(async () => { if (state.pool) { await state.pool.query("DROP SCHEMA podcast_feed_test CASCADE"); await state.pool.end(); } });
  beforeEach(() => { vi.stubEnv("EDGE_GATE", "enforce"); vi.stubEnv("NODE_ENV", "production"); vi.stubEnv("API_BASE_URL", "https://api-app.goodbrief.co"); state.lookup.mockClear(); state.rows.mockClear(); });
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    [undefined, "March 8, 2026"],
    ["", "March 8, 2026"],
    ["America/New_York", "March 7, 2026"],
  ])("dates podcast titles in the install zone with SCHEDULE_TIME_ZONE=%s", async (zone, expected) => {
    vi.stubEnv("SCHEDULE_TIME_ZONE", zone);
    vi.resetModules();
    const { podcastRoutes } = await import("../podcast.js");
    const feed = new Hono().use("*", edgeGate).route("/api/podcast", podcastRoutes);
    const response = await feed.request(canonical, { headers: edge });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain(`<title>Morning Briefing - ${expected}</title>`);
  });

  it("uses the feed owner's saved zone for episode titles and restores the previous XML when cleared", async () => {
    const read = async () => (await app.request(canonical, { headers: edge })).text();
    const original = await read();
    await state.pool.query("UPDATE profiles SET preferences=$1 WHERE user_id='alice'", [{time_zone:"America/New_York"}]);
    expect(await read()).toContain("<title>Morning Briefing - March 7, 2026</title>");
    await state.pool.query("UPDATE profiles SET preferences=$1 WHERE user_id='alice'", [{time_zone:null}]);
    expect(await read()).toBe(original);
  });
  it("publishes canonical self/migration links despite an internal request URL or forged forwarded host", async () => {
    const response = await app.request(`${native}/api/podcast/${alice}`, { headers: { ...edge, "X-Forwarded-Host": "attacker.example", Forwarded: "host=attacker.example" } });
    expect(response.status).toBe(200);
    const xml = await response.text();
    expect(xml).toContain(`<atom:link href="${canonical}"`);
    expect(xml).toContain(`<itunes:new-feed-url>${canonical}</itunes:new-feed-url>`);
    expect(xml).not.toContain("run.app"); expect(xml).not.toContain("attacker.example");
    expect(xml).toContain(`<guid isPermaLink="false">${first}</guid>`);
    expect(xml).not.toContain(second); expect(xml).not.toContain(bob);
    expect(xml).not.toContain("storage.googleapis.com");
    expect(xml).toContain('type="audio/wav"');
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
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
      expect(xml).toContain(`<guid isPermaLink="false">${first}</guid>`);
      expect(xml).not.toContain(bob);
    } finally {
      await state.pool.query("UPDATE profiles SET podcast_feed_token=$1 WHERE user_id='alice'", [alice]);
    }
  });
  it("checks the current feed and episode before signing audio for HEAD or GET", async () => {
    const signedUrl = "https://storage.example.com/signed?X-Goog-Signature=test-signature";
    const spies = [
      vi.spyOn(console, "log").mockImplementation(() => {}),
      vi.spyOn(console, "info").mockImplementation(() => {}),
      vi.spyOn(console, "warn").mockImplementation(() => {}),
      vi.spyOn(console, "error").mockImplementation(() => {}),
    ];
    state.sign.mockReset().mockResolvedValue(signedUrl);
    try {
      const feed = await app.request(canonical, { headers: edge });
      const xml = await feed.text();
      const enclosure = xml.match(/<enclosure url="([^"]+)"/)?.[1];
      expect(enclosure).toContain(`/audio/${first}/`);
      expect(enclosure).not.toContain(alice);

      for (const [method, extra] of [["HEAD", {}], ["GET", { Range: "bytes=0-1" }]] as const) {
        const res = await app.request(enclosure!, { method, headers: { ...edge, ...extra } });
        expect(res.status).toBe(302);
        expect(res.headers.get("Location")).toBe(signedUrl);
        expect(res.headers.get("Cache-Control")).toBe("private, no-store, no-transform");
        expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
        expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow, noarchive");
        expect(await res.text()).toBe("");
      }
      expect(state.sign).toHaveBeenLastCalledWith("alice/episode.wav");

      state.sign.mockClear();
      expect((await app.request(enclosure!.replace(first, second), { headers: edge })).status).toBe(404);
      expect(state.sign).not.toHaveBeenCalled();

      await state.pool.query("UPDATE recap_audio SET audio_url=$1 WHERE id=$2", ["gs://goodbrief-podcast/bob/episode.wav", first]);
      try {
        expect((await app.request(enclosure!, { headers: edge })).status).toBe(404);
        expect(state.sign).not.toHaveBeenCalled();
      } finally {
        await state.pool.query("UPDATE recap_audio SET audio_url=$1 WHERE id=$2", ["https://storage.googleapis.com/goodbrief-podcast/alice/episode.wav", first]);
      }

      state.sign.mockRejectedValueOnce(new Error(`signing detail ${signedUrl}`));
      const failed = await app.request(enclosure!, { headers: edge });
      expect(failed.status).toBe(503);
      expect(failed.headers.get("Location")).toBeNull();
      expect(failed.headers.get("Cache-Control")).toBe("private, no-store, no-transform");

      state.sign.mockClear();
      await state.pool.query("UPDATE profiles SET podcast_feed_token=$1 WHERE user_id='alice'", [revoked]);
      try {
        expect((await app.request(enclosure!, { headers: edge })).status).toBe(404);
        expect(state.sign).not.toHaveBeenCalled();
      } finally {
        await state.pool.query("UPDATE profiles SET podcast_feed_token=$1 WHERE user_id='alice'", [alice]);
      }

      const logged = spies.flatMap(spy => spy.mock.calls.flatMap(args => args.map(String)));
      for (const entry of logged) expect(entry).not.toContain(signedUrl);
    } finally {
      spies.forEach(spy => spy.mockRestore());
    }
  });
  it.each(["unapproved", "disabled", "unverified", "unavailable", "cleanup pending"])("checks the %s owner for RSS and audio", async condition => {
    const feed = await app.request(canonical, { headers: edge });
    const enclosure = (await feed.text()).match(/<enclosure url="([^"]+)"/)?.[1];
    expect(enclosure).toBeTruthy();
    state.sign.mockClear();
    state.rows.mockClear();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 31_000);
    try {
      await state.pool.query(`INSERT INTO mcp_oauth_codes(user_id) VALUES ('alice'), ('bob');
        INSERT INTO mcp_oauth_tokens(user_id) VALUES ('alice'), ('bob')`);
      if (condition === "unapproved") await state.pool.query("UPDATE profiles SET approved=false WHERE user_id='alice'");
      if (condition === "disabled") state.getUser.mockResolvedValue({ disabled: true, emailVerified: true });
      if (condition === "unverified") state.getUser.mockResolvedValue({ disabled: false, emailVerified: false });
      if (condition === "cleanup pending") {
        await state.pool.query("ALTER TABLE mcp_oauth_tokens ADD CONSTRAINT fixture_retirement_pending CHECK (revoked_at IS NULL)");
        state.getUser.mockResolvedValue({ disabled: true, emailVerified: true });
      }
      if (condition === "unavailable") state.getUser.mockRejectedValue(new Error("lookup unavailable"));
      const expected = condition === "unavailable" || condition === "cleanup pending" ? 503 : 404;
      for (const method of ["GET", "HEAD"]) {
        expect((await app.request(canonical, { headers: edge, method })).status).toBe(expected);
        expect((await app.request(enclosure!, { headers: edge, method })).status).toBe(expected);
      }
      expect(state.rows).not.toHaveBeenCalled();
      expect(state.sign).not.toHaveBeenCalled();
      const expectedOwners = condition === "disabled" || condition === "unverified" ? ["bob"] : ["alice", "bob"];
      const codes = await state.pool.query("SELECT user_id FROM mcp_oauth_codes WHERE used_at IS NULL ORDER BY user_id");
      const tokens = await state.pool.query("SELECT user_id FROM mcp_oauth_tokens WHERE revoked_at IS NULL ORDER BY user_id");
      expect(codes.rows.map(row => row.user_id)).toEqual(expectedOwners);
      expect(tokens.rows.map(row => row.user_id)).toEqual(expectedOwners);
    } finally {
      if (condition === "cleanup pending") await state.pool.query("ALTER TABLE mcp_oauth_tokens DROP CONSTRAINT fixture_retirement_pending");
      await state.pool.query("TRUNCATE mcp_oauth_codes, mcp_oauth_tokens; UPDATE profiles SET approved=true");
      state.getUser.mockResolvedValue({ disabled: false, emailVerified: true });
      vi.useRealTimers();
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
