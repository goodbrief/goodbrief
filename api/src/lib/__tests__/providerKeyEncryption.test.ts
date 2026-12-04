import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
const state = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("google-auth-library", () => ({ GoogleAuth: class { async getClient() { return { request: state.request }; } } }));
import { clearProviderKeyCache, decryptProviderKey, decryptPreferenceKeys, encryptProviderKey, encryptKeySettings, KEY_ENVELOPE_PREFIX } from "../providerKeyEncryption.js";
import { keySettingsView, SAVED_KEY, validateKeySettings } from "../keySettings.js";
const master = randomBytes(32);
beforeEach(() => {
  clearProviderKeyCache(); vi.stubEnv("PROVIDER_KEYS_KMS_KEY", "projects/test-project/locations/europe-west6/keyRings/test/cryptoKeys/test");
  state.request.mockReset().mockImplementation(async ({ url, data }: { url: string; data: Record<string, string> }) => {
    const aad = Buffer.from(data.additionalAuthenticatedData, "base64");
    if (url.endsWith(":encrypt")) {
      const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", master, iv); cipher.setAAD(aad);
      const bytes = Buffer.concat([cipher.update(Buffer.from(data.plaintext, "base64")), cipher.final()]);
      return { data: { ciphertext: Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString("base64") } };
    }
    const input = Buffer.from(data.ciphertext, "base64"), decipher = createDecipheriv("aes-256-gcm", master, input.subarray(0, 12));
    decipher.setAAD(aad); decipher.setAuthTag(input.subarray(12, 28));
    return { data: { plaintext: Buffer.concat([decipher.update(input.subarray(28)), decipher.final()]).toString("base64") } };
  });
});
afterEach(() => { clearProviderKeyCache(); vi.unstubAllEnvs(); });
describe("KMS-bound provider credentials", () => {
  it("round trips after cache loss without storing plaintext; encryptions are randomized", async () => {
    const first = await encryptProviderKey("alice", "api_keys.gemini", "private-test-key");
    const second = await encryptProviderKey("alice", "api_keys.gemini", "private-test-key");
    expect(first).toMatch(/^gbkey:v1:/); expect(first).not.toBe(second); expect(first).not.toContain("private-test-key");
    expect(await decryptProviderKey("alice", "api_keys.gemini", first)).toBe("private-test-key");
    clearProviderKeyCache();
    expect(await decryptProviderKey("alice", "api_keys.gemini", first)).toBe("private-test-key");
    expect(keySettingsView({ gemini: first })).toEqual({ gemini: SAVED_KEY });
  });
  it("rejects cross-account and cross-purpose copies even with a warmed cache", async () => {
    const value = await encryptProviderKey("alice", "api_keys.gemini", "test-only");
    await decryptProviderKey("alice", "api_keys.gemini", value);
    await expect(decryptProviderKey("bob", "api_keys.gemini", value)).rejects.toThrow("encryption is unavailable");
    await expect(decryptProviderKey("alice", "api_keys.openrouter", value)).rejects.toThrow("encryption is unavailable");
  });
  it("rejects tampered bytes, future versions and client envelopes", async () => {
    const value = await encryptProviderKey("alice", "api_keys.gemini", "test-only");
    const parsed = JSON.parse(Buffer.from(value.slice(KEY_ENVELOPE_PREFIX.length), "base64url").toString());
    parsed.data = Buffer.from("tampered").toString("base64");
    await expect(decryptProviderKey("alice", "api_keys.gemini", KEY_ENVELOPE_PREFIX + Buffer.from(JSON.stringify(parsed)).toString("base64url"))).rejects.toThrow();
    await expect(decryptProviderKey("alice", "api_keys.gemini", "gbkey:v2:unknown")).rejects.toThrow();
    expect(() => validateKeySettings({ gemini: value })).toThrow();
    await expect(encryptProviderKey("bob", "api_keys.gemini", value)).rejects.toThrow();
  });
  it("keeps legacy reads, clear/sentinel semantics and public settings; decrypts every provider plus newsletter", async () => {
    const keys = { gemini: "g", gemini_grounding: "paid", openrouter: "o", xai: "x", x_bearer: "b", youtube: "y", firecrawl: "f", brightdata: "bd", gemini_free_tier: true };
    const encrypted = await encryptKeySettings("alice", keys);
    const stored = { api_keys: encrypted, newsletter_config: { resend_api_key: await encryptProviderKey("alice", "newsletter_config.resend_api_key", "mail") } };
    expect(await decryptPreferenceKeys("alice", stored)).toEqual({ api_keys: keys, newsletter_config: { resend_api_key: "mail" } });
    expect(await decryptProviderKey("alice", "api_keys.gemini", "legacy")).toBe("legacy");
    expect(await encryptKeySettings("alice", { gemini: SAVED_KEY, xai: "", openrouter: null })).toEqual({ gemini: SAVED_KEY, xai: "", openrouter: null });
    expect(stored.api_keys.gemini).toMatch(/^gbkey:/);
  });
  it("fails closed with a safe error if KMS or configuration is unavailable", async () => {
    state.request.mockRejectedValue({ config: { data: "sensitive-payload" } });
    await expect(encryptProviderKey("alice", "api_keys.gemini", "private-test-key")).rejects.toThrow("Saved credential encryption is unavailable");
    vi.stubEnv("PROVIDER_KEYS_KMS_KEY", "");
    await expect(encryptProviderKey("alice", "api_keys.gemini", "test-only")).rejects.toThrow();
  });
  it("requires authenticated envelopes for both individual and grouped reads in strict mode", async () => {
    vi.stubEnv("REQUIRE_ENCRYPTED_PROVIDER_KEYS", "true");
    const field = "newsletter_config.resend_api_key";
    const saved = await encryptProviderKey("alice", field, "test-mail-key");
    expect(await decryptProviderKey("alice", field, saved)).toBe("test-mail-key");
    await expect(decryptProviderKey("alice", field, "legacy-mail")).rejects.toThrow("Saved credential encryption is unavailable");
    await expect(decryptPreferenceKeys("alice", { api_keys: { gemini: "legacy-gemini" } })).rejects.toThrow("Saved credential encryption is unavailable");
    await expect(decryptPreferenceKeys("alice", { newsletter_config: { resend_api_key: "legacy-mail" } })).rejects.toThrow("Saved credential encryption is unavailable");
    expect(await decryptPreferenceKeys("alice", { api_keys: { gemini: "", gemini_free_tier: true } })).toEqual({ api_keys: { gemini: "", gemini_free_tier: true } });
  });
  it("bounds the DEK cache and expires entries", async () => {
    const saved = await encryptProviderKey("alice", "api_keys.gemini", "test");
    await decryptProviderKey("alice", "api_keys.gemini", saved);
    const calls = state.request.mock.calls.length;
    await decryptProviderKey("alice", "api_keys.gemini", saved); expect(state.request).toHaveBeenCalledTimes(calls);
    const now = Date.now(); vi.spyOn(Date, "now").mockReturnValue(now + 300_001);
    await decryptProviderKey("alice", "api_keys.gemini", saved); expect(state.request).toHaveBeenCalledTimes(calls + 1);
    vi.restoreAllMocks();
  });
});
