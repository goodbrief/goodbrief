import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptAuthRecovery } from "../authRecoveryEncryption.js";
import type { AuthRecoverySnapshot } from "../firebaseBackup.js";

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
