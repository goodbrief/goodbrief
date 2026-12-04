import type { UserPreferences } from "./userPreferences.js";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { GoogleAuth } from "google-auth-library";
import { SAVED_KEY, SECRET_KEY_FIELDS } from "./keySettings.js";

// Versioned strings preserve existing JSON presence checks and atomic sentinel
// merges. Never accept a caller-supplied envelope through the key editor.
export const KEY_ENVELOPE_PREFIX = "gbkey:v1:";
const auth = new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/cloud-platform"] });
type Envelope = { wrapped: string; iv: string; tag: string; data: string };
export class KeyEncryptionError extends Error {
  constructor() { super("Saved credential encryption is unavailable. Please retry later."); this.name = "KeyEncryptionError"; }
}
function keyName(): string {
  const name = process.env.PROVIDER_KEYS_KMS_KEY || "";
  if (!/^projects\/[a-z0-9-]+\/locations\/[a-z0-9-]+\/keyRings\/[a-zA-Z0-9_-]+\/cryptoKeys\/[a-zA-Z0-9_-]+$/.test(name)) throw new KeyEncryptionError();
  return name;
}
function context(user: string, field: string): Buffer {
  if (!user || ![...SECRET_KEY_FIELDS.map(k => `api_keys.${k}`), "newsletter_config.resend_api_key"].includes(field)) throw new KeyEncryptionError();
  return Buffer.from(JSON.stringify(["goodbrief-provider-key", 1, user, field]));
}
// Do not propagate Gaxios errors: request configs may contain decrypted keys.
async function kms(operation: "encrypt" | "decrypt", value: Buffer, aad: Buffer): Promise<Buffer> {
  try {
    const client = await auth.getClient();
    const { data } = await client.request<{ plaintext?: string; ciphertext?: string }>({
      url: `https://cloudkms.googleapis.com/v1/${keyName()}:${operation}`,
      method: "POST", timeout: 10_000, retry: false,
      data: { [operation === "encrypt" ? "plaintext" : "ciphertext"]: value.toString("base64"), additionalAuthenticatedData: aad.toString("base64") },
    });
    const result = data[operation === "encrypt" ? "ciphertext" : "plaintext"];
    if (typeof result !== "string" || !result) throw new Error();
    return Buffer.from(result, "base64");
  } catch { throw new KeyEncryptionError(); }
}

// Only unwrapped data-encryption keys are cached, for five minutes, bounded to
// 128 entries. Cache includes owner/purpose/key resource; no DB/global fallback.
const deks = new Map<string, { bytes: Buffer; expires: number }>();
export function clearProviderKeyCache(): void { for (const v of deks.values()) v.bytes.fill(0); deks.clear(); }
async function unwrap(wrapped: string, aad: Buffer): Promise<Buffer> {
  const cacheKey = JSON.stringify([keyName(), aad.toString("base64"), wrapped]);
  const now = Date.now();
  for (const [k, v] of deks) if (v.expires <= now) { v.bytes.fill(0); deks.delete(k); }
  const hit = deks.get(cacheKey); if (hit) return Buffer.from(hit.bytes);
  const bytes = await kms("decrypt", Buffer.from(wrapped, "base64"), aad);
  if (bytes.length !== 32) { bytes.fill(0); throw new KeyEncryptionError(); }
  if (deks.size >= 128) { const first = deks.keys().next().value!; deks.get(first)!.bytes.fill(0); deks.delete(first); }
  deks.set(cacheKey, { bytes: Buffer.from(bytes), expires: now + 300_000 });
  return bytes;
}
export async function encryptProviderKey(user: string, field: string, value: string): Promise<string> {
  if (!value || value === SAVED_KEY) return value;
  if (value.startsWith("gbkey:")) throw new KeyEncryptionError();
  const aad = context(user, field), dek = randomBytes(32), iv = randomBytes(12);
  try {
    const cipher = createCipheriv("aes-256-gcm", dek, iv); cipher.setAAD(aad);
    const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    const wrapped = await kms("encrypt", dek, aad);
    const envelope: Envelope = { wrapped: wrapped.toString("base64"), iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
    return KEY_ENVELOPE_PREFIX + Buffer.from(JSON.stringify(envelope)).toString("base64url");
  } catch { throw new KeyEncryptionError(); } finally { dek.fill(0); }
}
export async function decryptProviderKey(user: string, field: string, value: string): Promise<string> {
  return readStoredProviderKey(user, field, value, process.env.REQUIRE_ENCRYPTED_PROVIDER_KEYS === "true");
}
async function readStoredProviderKey(user: string, field: string, value: string, requireEnvelope: boolean): Promise<string> {
  if (!value) return value;
  if (!value.startsWith("gbkey:")) {
    if (requireEnvelope) throw new KeyEncryptionError();
    return value;
  }
  let dek: Buffer | undefined;
  try {
    if (!value.startsWith(KEY_ENVELOPE_PREFIX) || value.length > 100_000) throw new Error();
    const envelope: Envelope = JSON.parse(Buffer.from(value.slice(KEY_ENVELOPE_PREFIX.length), "base64url").toString());
    if (![envelope.wrapped, envelope.iv, envelope.tag, envelope.data].every(v => typeof v === "string" && v.length > 0)) throw new Error();
    const aad = context(user, field);
    const iv = Buffer.from(envelope.iv, "base64"), tag = Buffer.from(envelope.tag, "base64");
    if (iv.length !== 12 || tag.length !== 16) throw new Error();
    dek = await unwrap(envelope.wrapped, aad);
    const decipher = createDecipheriv("aes-256-gcm", dek, iv); decipher.setAAD(aad); decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(envelope.data, "base64")), decipher.final()]).toString("utf8");
  } catch { throw new KeyEncryptionError(); } finally { dek?.fill(0); }
}
export async function decryptPreferenceKeys(user: string, preferences: UserPreferences) {
  return readStoredPreferenceKeys(user, preferences, process.env.REQUIRE_ENCRYPTED_PROVIDER_KEYS === "true");
}
// Only the operator migration can read legacy rows after strict mode. It
// validates all existing envelopes and compares recovered values before writing.
export async function decryptPreferenceKeysForMigration(user: string, preferences: UserPreferences) {
  return readStoredPreferenceKeys(user, preferences, false);
}
async function readStoredPreferenceKeys(user: string, preferences: UserPreferences, requireEnvelope: boolean) {
  const result = structuredClone(preferences || {});
  for (const k of SECRET_KEY_FIELDS) if (typeof result.api_keys?.[k] === "string") result.api_keys[k] = await readStoredProviderKey(user, `api_keys.${k}`, result.api_keys[k], requireEnvelope);
  if (typeof result.newsletter_config?.resend_api_key === "string") result.newsletter_config.resend_api_key = await readStoredProviderKey(user, "newsletter_config.resend_api_key", result.newsletter_config.resend_api_key, requireEnvelope);
  return result;
}
export async function encryptKeySettings(user: string, keys: Record<string, unknown>): Promise<Record<string, unknown>> {
  const result = { ...keys };
  for (const k of SECRET_KEY_FIELDS) if (typeof result[k] === "string") result[k] = await encryptProviderKey(user, `api_keys.${k}`, result[k]);
  return result;
}
