import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptAuthRecovery } from "../authRecoveryEncryption.js";
import { collectAuthRecovery, type AuthRecoverySnapshot } from "../firebaseBackup.js";

const project = "example-project";
const key = "projects/example-project/locations/global/keyRings/recovery/cryptoKeys/auth-backup";
const object = "auth-recovery/2099-01-02/00000000-0000-4000-8000-000000000001.json";
const snapshot = (): AuthRecoverySnapshot => ({
  format: "goodbrief-auth-recovery-v1", project, exported_at: "2099-01-02T00:00:00Z",
  user_count: 1, hash_config: { signerKey: "synthetic-marker" }, users: [{ displayName: "é".repeat(30_000) }],
});

describe("auth recovery KMS protection", () => {
  beforeEach(() => { vi.stubEnv("GCP_PROJECT", project); vi.stubEnv("AUTH_RECOVERY_KMS_KEY", key); });
  afterEach(() => vi.unstubAllEnvs());

  it("splits a larger record below the KMS limit and binds every chunk to the exact object", async () => {
    const parts: Buffer[] = [];
    const encrypt = vi.fn(async (resource: string, data: string, aad: string) => {
      expect(resource).toBe(key);
      const bytes = Buffer.from(data, "base64");
      expect(bytes.length).toBeLessThanOrEqual(48 * 1024);
      expect(JSON.parse(Buffer.from(aad, "base64").toString())).toEqual([
        "goodbrief-auth-recovery-kms-v1", project, object, 2, parts.length,
      ]);
      parts.push(bytes);
      return Buffer.from(`ciphertext-${parts.length}`).toString("base64");
    });
    const input = snapshot();
    const result = await encryptAuthRecovery(input, object, encrypt);
    expect(JSON.parse(Buffer.concat(parts).toString())).toEqual(input);
    expect(result).toEqual({
      format: "goodbrief-auth-recovery-kms-v1",
      chunks: ["Y2lwaGVydGV4dC0x", "Y2lwaGVydGV4dC0y"],
    });
    expect(JSON.stringify(result)).not.toContain("synthetic-marker");
  });

  it("recovers the native synthetic user records and SCRYPT settings using the original vault path", async () => {
    const hashConfig = { algorithm: "SCRYPT", signerKey: "dGVzdA==", saltSeparator: "", rounds: 8, memoryCost: 14 };
    const users = [
      { localId: "reader", passwordHash: "dGVzdA==", salt: "dGVzdA==", emailVerified: false },
      { localId: "blocked", disabled: true, providerUserInfo: [{ providerId: "password" }] },
    ];
    const exported = await collectAuthRecovery(async url => url.endsWith("/config")
      ? { signIn: { hashConfig } } : { users });
    // A local KMS double releases a chunk only with its original authenticated data.
    const sealed = new Map<string, { data: string; aad: string }>();
    const envelope = await encryptAuthRecovery(exported, object, async (_key, data, aad) => {
      const ciphertext = Buffer.from(`synthetic-chunk-${sealed.size}`).toString("base64");
      sealed.set(ciphertext, { data, aad });
      return ciphertext;
    });
    const parts = envelope.chunks.map((ciphertext, index) => {
      const chunk = sealed.get(ciphertext)!;
      const aad = Buffer.from(JSON.stringify([envelope.format, project, object, envelope.chunks.length, index]));
      expect(chunk.aad).toBe(aad.toString("base64"));
      return Buffer.from(chunk.data, "base64");
    });
    expect(JSON.parse(Buffer.concat(parts).toString("utf8"))).toEqual({
      format: "goodbrief-auth-recovery-v1", project, exported_at: exported.exported_at,
      user_count: 2, hash_config: hashConfig, users,
    });
  });

  it("fails closed without the separate key or for an unexpected snapshot object", async () => {
    const encrypt = vi.fn();
    await expect(encryptAuthRecovery(snapshot(), "unexpected/object", encrypt)).rejects.toThrow("encryption unavailable");
    vi.stubEnv("PROVIDER_KEYS_KMS_KEY", key);
    await expect(encryptAuthRecovery(snapshot(), object, encrypt)).rejects.toThrow("encryption unavailable");
    vi.stubEnv("AUTH_RECOVERY_KMS_KEY", "");
    await expect(encryptAuthRecovery(snapshot(), object, encrypt)).rejects.toThrow("encryption unavailable");
    expect(encrypt).not.toHaveBeenCalled();
  });

  it("withholds provider exceptions and never returns a partially encrypted snapshot", async () => {
    const encrypt = vi.fn().mockResolvedValueOnce("dGVzdA==").mockRejectedValueOnce(new Error("synthetic-marker"));
    await expect(encryptAuthRecovery(snapshot(), object, encrypt)).rejects.toThrow(/^Authentication recovery encryption unavailable$/);
    expect(encrypt).toHaveBeenCalledTimes(2);
  });
});
