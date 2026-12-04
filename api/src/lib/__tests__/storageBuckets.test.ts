import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { proxyBucket, storageBuckets } from "../storageBuckets.js";

const bindings = [
  ["STORAGE_BUCKET_ATTACHMENTS", storageBuckets.articleAttachments, "goodbrief-attachments"],
  ["STORAGE_BUCKET_IMPORTS", storageBuckets.imports, "goodbrief-imports"],
  ["STORAGE_BUCKET_PARSER_INPUTS", storageBuckets.parserInputs, "goodbrief-parser-inputs"],
  ["STORAGE_BUCKET_AUDIO", storageBuckets.audio, "goodbrief-podcast"],
  ["STORAGE_BUCKET_BACKUPS", storageBuckets.backups, "goodbrief-backups"],
  ["STORAGE_BUCKET_RECOVERY_VAULT", storageBuckets.recoveryVault, "goodbrief-recovery-vault"],
] as const;

beforeEach(() => {
  for (const [name] of bindings) vi.stubEnv(name, undefined);
  for (const name of ["GCS_ATTACHMENTS_BUCKET", "GCS_IMPORTS_BUCKET", "GCS_BUCKET"]) vi.stubEnv(name, undefined);
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("physical storage buckets", () => {
  it("keeps all six literal defaults for missing and empty settings", () => {
    for (const [name, read, literal] of bindings) {
      expect(read()).toBe(literal);
      vi.stubEnv(name, "");
      expect(read()).toBe(literal);
    }
    expect(storageBuckets.attachments()).toBe("goodbrief-attachments");
    expect(storageBuckets.notesAndImages()).toBe("goodbrief-attachments");
  });

  it("preserves the three historical attachment lookup orders and the import reader", () => {
    vi.stubEnv("GCS_BUCKET", "example-proxy");
    vi.stubEnv("GCS_IMPORTS_BUCKET", "example-import-reader");
    expect(storageBuckets.articleAttachments()).toBe("example-proxy");
    expect(storageBuckets.attachments()).toBe("goodbrief-attachments");
    vi.stubEnv("GCS_ATTACHMENTS_BUCKET", "example-publications");
    vi.stubEnv("STORAGE_BUCKET_ATTACHMENTS", "");
    vi.stubEnv("STORAGE_BUCKET_IMPORTS", "");
    expect(storageBuckets.articleAttachments()).toBe("example-publications");
    expect(storageBuckets.attachments()).toBe("example-publications");
    expect(storageBuckets.notesAndImages()).toBe("example-proxy");
    expect(proxyBucket("imports")).toBe("example-proxy");
    expect(storageBuckets.imports()).toBe("example-import-reader");

    vi.stubEnv("STORAGE_BUCKET_ATTACHMENTS", "example-attachments");
    vi.stubEnv("STORAGE_BUCKET_IMPORTS", "example-imports");
    expect(storageBuckets.articleAttachments()).toBe("example-attachments");
    expect(storageBuckets.attachments()).toBe("example-attachments");
    expect(storageBuckets.notesAndImages()).toBe("example-attachments");
    expect(storageBuckets.imports()).toBe("example-imports");
    expect(proxyBucket("imports")).toBe("example-imports");
  });

  it("validates every selected setting without disclosing its value or falling back", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const [name, read] of bindings) {
      for (const valid of ["a_1", "a-b.c_1", "0".repeat(63)]) {
        vi.stubEnv(name, valid);
        expect(read()).toBe(valid);
      }
      for (const invalid of ["ab", "a".repeat(64), "-abc", "abc.", "Mixed", "a/b", "abc\n", " abc",
        "goog-bucket", "a-google-bucket", "a-g00gle-bucket", "123.45.6.7", "999.000.12.4"]) {
        vi.stubEnv(name, invalid);
        expect(read).toThrow(`Invalid deployment setting ${name}: expected a 3-63 character bucket name`);
      }
    }
    vi.stubEnv("STORAGE_BUCKET_ATTACHMENTS", "");
    vi.stubEnv("GCS_ATTACHMENTS_BUCKET", "private/invalid");
    vi.stubEnv("GCS_BUCKET", "example-fallback");
    expect(storageBuckets.articleAttachments).toThrow("GCS_ATTACHMENTS_BUCKET: expected");
    expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining("private/invalid"));
  });
});
