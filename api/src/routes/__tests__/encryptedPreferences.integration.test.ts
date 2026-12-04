import type { Context, Next } from "hono";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { randomBytes } from "node:crypto";
const url = process.env.MCP_TEST_DATABASE_URL;
const state = vi.hoisted(() => ({ pool: null as Pool | null, failure: false, wrapped: new Map<string, Record<string, string>>() }));
vi.mock("google-auth-library", () => ({ GoogleAuth: class { async getClient() { return { request: async ({ url, data }: { url: string; data: Record<string, string> }) => {
  if (state.failure) throw new Error("simulated KMS failure");
  if (url.endsWith(":encrypt")) {
    const id = Buffer.from(String(state.wrapped.size)).toString("base64"); state.wrapped.set(id, data);
    return { data: { ciphertext: id } };
  }
  const value = state.wrapped.get(data.ciphertext);
  if (!value || value.additionalAuthenticatedData !== data.additionalAuthenticatedData) throw new Error("AAD mismatch");
  return { data: { plaintext: value.plaintext } };
} }; } } }));
vi.mock("../../lib/db.js", () => ({
  getPool: () => state.pool,
  query: (sql: string, args: unknown[]) => state.pool.query(sql, args),
  queryRows: async (sql: string, args: unknown[]) => (await state.pool.query(sql, args)).rows,
  queryOne: async (sql: string, args: unknown[]) => (await state.pool.query(sql, args)).rows[0] || null,
}));
vi.mock("../../middleware/auth.js", () => ({
  requireAuth: async (c: Context, next: Next) => { c.set("userId", c.req.header("Authorization") === "bob" ? "bob" : "alice"); await next(); },
  requireAuthUnverified: async (c: Context) => c.json({ error: "Unused" }, 403),
}));
import { authRoutes } from "../auth.js";
import { migrateProviderKeys } from "../../lib/providerKeyMigration.js";
import { clearProviderKeyCache, decryptProviderKey, KEY_ENVELOPE_PREFIX } from "../../lib/providerKeyEncryption.js";
import { getUserAIPreferences, resolveLLMCredential } from "../../lib/llmCredentials.js";
import { resolveUserXBearerToken } from "../../lib/xCredentials.js";
import { SAVED_KEY } from "../../lib/keySettings.js";
const patch = (body: unknown, user = "alice") => authRoutes.request("/preferences", { method: "PATCH", headers: { Authorization: user, "Content-Type": "application/json" }, body: JSON.stringify(body) });
const stored = async (user = "alice") => (await state.pool.query("SELECT preferences FROM profiles WHERE user_id=$1", [user])).rows[0].preferences;
describe.skipIf(!url)("encrypted profile API and migration with real PostgreSQL", () => {
  beforeAll(async () => {
    const target = new URL(url!);
    if (!["localhost", "127.0.0.1"].includes(target.hostname) || target.pathname !== "/mcp_test") throw new Error("Disposable CI database required");
    vi.stubEnv("PROVIDER_KEYS_KMS_KEY", "projects/test-project/locations/europe-west6/keyRings/test/cryptoKeys/test");
    state.pool = new Pool({ connectionString: url, options: "-c search_path=encrypted_preferences_test,public" });
    await state.pool.query(`CREATE SCHEMA encrypted_preferences_test; CREATE TABLE profiles(user_id text PRIMARY KEY,display_name text,preferences jsonb NOT NULL);
      INSERT INTO profiles VALUES('alice','Alice','{"api_keys":{"gemini":"legacy-a","gemini_free_tier":true},"theme":"dark","newsletter_config":{"resend_api_key":"legacy-mail","inbound_email_domain":"example.test"}}'),
        ('bob','Bob','{"api_keys":{"gemini":"legacy-b"},"theme":"light"}');`);
  });
  afterAll(async () => { clearProviderKeyCache(); vi.unstubAllEnvs(); if (state.pool) { await state.pool.query("DROP SCHEMA encrypted_preferences_test CASCADE"); await state.pool.end(); } });
  it("migrates without changing settings or values and is idempotent", async () => {
    const original = await stored();
    const previous = process.env.REQUIRE_ENCRYPTED_PROVIDER_KEYS;
    vi.stubEnv("REQUIRE_ENCRYPTED_PROVIDER_KEYS", "true");
    try {
      await expect(getUserAIPreferences("alice")).rejects.toThrow("Saved credential encryption is unavailable");
      expect(await migrateProviderKeys(state.pool, false)).toEqual({ profiles: 2, encrypted: 0, legacy: 3 });
      expect(await stored()).toEqual(original);
      expect(await migrateProviderKeys(state.pool, true)).toEqual({ profiles: 2, encrypted: 0, legacy: 3 });
      expect(JSON.stringify(await stored())).not.toContain("legacy-a");
      clearProviderKeyCache();
      const decoded = await getUserAIPreferences("alice");
      expect(decoded).toEqual(original);
      const credential = { userId: "alice", provider: "gemini" as const };
      expect((await resolveLLMCredential(credential)).key).toBe("legacy-a");
      expect((await resolveLLMCredential(credential, decoded)).key).toBe("legacy-a");
      expect(await migrateProviderKeys(state.pool, true)).toEqual({ profiles: 2, encrypted: 3, legacy: 0 });
      expect(await migrateProviderKeys(state.pool, false)).toEqual({ profiles: 2, encrypted: 3, legacy: 0 });
    } finally { vi.stubEnv("REQUIRE_ENCRYPTED_PROVIDER_KEYS", previous); }
  });
  it("API replacements encrypt, masked reads stay masked and body owner cannot target another profile", async () => {
    const bob = await stored("bob");
    expect((await patch({ api_keys: { gemini: "rotated-test-key", openrouter: "or-test" }, user_id: "bob" })).status).toBe(200);
    const saved = await stored(); expect(saved.api_keys.gemini).toMatch(/^gbkey:v1:/);
    expect(await stored("bob")).toEqual(bob);
    const response = await authRoutes.request("/api-keys", { headers: { Authorization: "alice" } });
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ api_keys: { gemini: SAVED_KEY, openrouter: SAVED_KEY } });
    expect((await resolveLLMCredential({ userId: "alice", provider: "gemini" })).key).toBe("rotated-test-key");
    expect((await resolveLLMCredential({ userId: "bob", provider: "gemini" })).key).toBe("legacy-b");
  });
  it("preserves encrypted saved sentinels atomically alongside concurrent unrelated preferences", async () => {
    const before = await stored();
    const responses = await Promise.all([patch({ api_keys: { gemini: SAVED_KEY, openrouter: "" } }), patch({ theme: "system" })]);
    expect(responses.map(r => r.status)).toEqual([200, 200]);
    const after = await stored(); expect(after.api_keys.gemini).toBe(before.api_keys.gemini); expect(after.api_keys.openrouter).toBeUndefined(); expect(after.theme).toBe("system");
    expect((await getUserAIPreferences("alice")).api_keys.gemini).toBe("rotated-test-key");
  });
  it("rejects submitted encrypted blobs instead of treating them as provider keys", async () => {
    expect((await patch({ api_keys: { gemini: (await stored("bob")).api_keys.gemini } })).status).toBe(400);
    expect((await patch({ newsletter_config: { resend_api_key: "gbkey:v9:bad" } })).status).toBe(400);
  });
  it("rejects invalid API time zones without changing preferences and clears only the owner zone", async () => {
    const original = await stored(), other = await stored("bob");
    for (const clear of [null, ""]) {
      expect((await patch({time_zone:"America/New_York"})).status).toBe(200);
      for (const value of ["Invalid/Zone", "+03:00", "−08:00", " ", 42, false]) {
        const response = await patch({time_zone:value, theme:"rejected"});
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({error:expect.stringContaining("time_zone")});
      }
      expect(await stored()).toEqual({...original,time_zone:"America/New_York"});
      expect((await patch({time_zone:clear})).status).toBe(200);
      expect(await stored()).toEqual({...original,time_zone:null});
      expect(await stored("bob")).toEqual(other);
    }
  });
  it("persists recap novelty settings for the owner only and rejects non-boolean switches", async () => {
    const bob = await stored("bob");
    const recaps = { morning: { enabled: true, deduplicate: true, periodMode: "since_last_run" }, evening: { enabled: true, deduplicate: false } };
    expect((await patch({ recaps, user_id: "bob" })).status).toBe(200);
    expect((await stored()).recaps).toEqual(recaps);
    expect(await stored("bob")).toEqual(bob);
    expect((await patch({ recaps: { morning: { deduplicate: "true" } } })).status).toBe(400);
    expect((await stored()).recaps).toEqual(recaps);
  });
  it("encrypts newsletter replacements and supports explicit clears without KMS", async () => {
    expect((await patch({ newsletter_config: { resend_api_key: "new-mail" } })).status).toBe(200);
    const saved = await stored(); expect(saved.newsletter_config.resend_api_key).toMatch(/^gbkey:v1:/);
    expect(await decryptProviderKey("alice", "newsletter_config.resend_api_key", saved.newsletter_config.resend_api_key)).toBe("new-mail");
    state.failure = true;
    try { expect((await patch({ api_keys: {}, newsletter_config: { resend_api_key: "" } })).status).toBe(200); }
    finally { state.failure = false; }
  });
  it("persists market source choices for the owner without touching other settings or profiles", async () => {
    const before = await stored(), bob = await stored("bob");
    const market_watchlist = { tickers: [{ symbol: "^TEST", label: "Test index", type: "index", offHoursMode: "custom", futuresSymbol: "TEST=F" }], timeframe: "1d", showMinMax: false };
    expect((await patch({ market_watchlist, user_id: "bob" })).status).toBe(200);
    const after = await stored();
    expect(after.market_watchlist).toEqual(market_watchlist);
    expect(after.api_keys).toEqual(before.api_keys);
    expect(after.recaps).toEqual(before.recaps);
    expect(after.theme).toEqual(before.theme);
    expect(await stored("bob")).toEqual(bob);
    expect((await patch({ market_watchlist: { ...market_watchlist, tickers: [{ ...market_watchlist.tickers[0], futuresSymbol: "https://internal/" }] } })).status).toBe(400);
    expect((await stored()).market_watchlist).toEqual(market_watchlist);
  });
  it("rolls back the current profile if migration encryption fails; never overwrites settings", async () => {
    const fixture = { theme: "dark", api_keys: { gemini: randomBytes(8).toString("hex") } };
    await state.pool.query("UPDATE profiles SET preferences=$1 WHERE user_id='alice'", [fixture]);
    state.failure = true; clearProviderKeyCache();
    try { await expect(migrateProviderKeys(state.pool, true)).rejects.toThrow("current profile rolled back"); }
    finally { state.failure = false; }
    expect(await stored()).toEqual(fixture);
    await migrateProviderKeys(state.pool, true);
    expect((await stored()).api_keys.gemini.startsWith(KEY_ENVELOPE_PREFIX)).toBe(true);
  });
  it("uses the decoded owner-bound X key without attempting to decrypt it twice", async () => {
    const previous = process.env.REQUIRE_ENCRYPTED_PROVIDER_KEYS;
    vi.stubEnv("REQUIRE_ENCRYPTED_PROVIDER_KEYS", "true");
    try {
      expect((await patch({ api_keys: { x_bearer: "synthetic-x-token" } })).status).toBe(200);
      const decoded = await getUserAIPreferences("alice");
      expect(await resolveUserXBearerToken("alice")).toBe("synthetic-x-token");
      expect(await resolveUserXBearerToken("alice", decoded)).toBe("synthetic-x-token");
    } finally { vi.stubEnv("REQUIRE_ENCRYPTED_PROVIDER_KEYS", previous); }
  });
});
