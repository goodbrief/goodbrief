import type { Context, Next } from "hono";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { adminRoutes } from "../admin.js";
import { deleteUserAccount } from "../../lib/userDeletion.js";

const mocks = vi.hoisted(() => ({
  bucket: vi.fn(), file: vi.fn(), save: vi.fn(), getFiles: vi.fn(), listUsers: vi.fn(),
  logError: vi.fn(), query: vi.fn(), release: vi.fn(), deleteUser: vi.fn(),
}));
vi.mock("@google-cloud/storage", () => ({ Storage: class { bucket = mocks.bucket; } }));
vi.mock("../../lib/firebase.js", () => ({ getAuth: () => mocks }));
vi.mock("../../lib/db.js", () => ({ queryRows: async () => [], getPool: () => ({ connect: async () => mocks }) }));
vi.mock("../../lib/errorLogger.js", () => ({ logError: mocks.logError }));
vi.mock("../../lib/firebaseBackup.js", () => ({ collectAuthRecovery: async () => ({}) }));
vi.mock("../../lib/authRecoveryEncryption.js", () => ({ encryptAuthRecovery: async () => ({}) }));
vi.mock("../../middleware/auth.js", () => ({
  requireAuth: vi.fn(), requireAdmin: vi.fn(), requireScheduler: async (_c: Context, next: Next) => next(),
}));

beforeEach(() => {
  vi.resetAllMocks();
  for (const name of ["STORAGE_BUCKET_ATTACHMENTS", "STORAGE_BUCKET_IMPORTS", "STORAGE_BUCKET_AUDIO",
    "STORAGE_BUCKET_BACKUPS", "STORAGE_BUCKET_RECOVERY_VAULT", "GCS_ATTACHMENTS_BUCKET", "GCS_BUCKET"]) {
    vi.stubEnv(name, undefined);
  }
  mocks.bucket.mockReturnValue(mocks);
  mocks.file.mockReturnValue(mocks);
  mocks.listUsers.mockResolvedValue({ users: [] });
  mocks.query.mockResolvedValue({ rowCount: 0 });
  mocks.getFiles.mockResolvedValue([[]]);
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

it("writes the original directory and vault paths and reports the original gs URI", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2025-02-03T12:00:00Z"));
  for (const [directory, vault] of [[undefined, undefined], ["", ""], ["example-directory", "example-vault"]]) {
    vi.stubEnv("STORAGE_BUCKET_BACKUPS", directory);
    vi.stubEnv("STORAGE_BUCKET_RECOVERY_VAULT", vault);
    mocks.bucket.mockClear();
    mocks.file.mockClear();
    mocks.save.mockClear();
    const response = await adminRoutes.request("/backup-users", { method: "POST" });
    const path = `gs://${directory || "goodbrief-backups"}/firebase-auth/2025-02-03.json`;
    expect(await response.json()).toEqual({ user_count: 0, path });
    expect(mocks.logError).toHaveBeenLastCalledWith(expect.objectContaining({ message: `backup-users exported 0 Firebase users to ${path}` }));
    expect(mocks.bucket.mock.calls.flat()).toEqual([
      directory || "goodbrief-backups", vault || "goodbrief-recovery-vault", vault || "goodbrief-recovery-vault",
    ]);
    expect(mocks.file.mock.calls.flat()).toEqual(["firebase-auth/2025-02-03.json",
      expect.stringMatching(/^firebase-auth\/2025-02-03\/[a-f0-9-]{36}\.json$/),
      expect.stringMatching(/^auth-recovery\/2025-02-03\/[a-f0-9-]{36}\.json$/)]);
    for (const [, options] of mocks.save.mock.calls.slice(1)) expect(options.preconditionOpts).toEqual({ ifGenerationMatch: 0 });
  }
});

it("keeps the original deletion buckets, owner prefix, generations and backup result keys", async () => {
  for (const oldAttachments of [undefined, "example-old-attachments"]) {
    vi.stubEnv("GCS_ATTACHMENTS_BUCKET", oldAttachments);
    mocks.bucket.mockClear();
    mocks.getFiles.mockClear();
    const result = await deleteUserAccount("reader");
    expect(result.storage).toEqual({
      [oldAttachments || "goodbrief-attachments"]: 0, "goodbrief-podcast": 0,
      "goodbrief-backups/firebase-auth-records": 0, "goodbrief-backups/firebase-auth-files": 0,
    });
    expect(mocks.bucket.mock.calls.flat()).toEqual([oldAttachments || "goodbrief-attachments", "goodbrief-podcast", "goodbrief-backups"]);
    expect(mocks.getFiles.mock.calls.flat()).toEqual([
      { prefix: "reader/", versions: true }, { prefix: "reader/", versions: true }, { prefix: "firebase-auth/" },
    ]);
  }
});

it("erases configured upload and audio buckets and scrubs only the mutable backups", async () => {
  vi.stubEnv("STORAGE_BUCKET_ATTACHMENTS", "example-attachments");
  vi.stubEnv("STORAGE_BUCKET_AUDIO", "example-audio");
  vi.stubEnv("STORAGE_BUCKET_IMPORTS", "example-imports");
  vi.stubEnv("STORAGE_BUCKET_BACKUPS", "example-directory");
  vi.stubEnv("STORAGE_BUCKET_RECOVERY_VAULT", "example-vault");
  const remove = vi.fn();
  const backup = { download: async () => [Buffer.from('{"users":[{"uid":"reader"},{"uid":"other"}]}')],
    getMetadata: async () => [{ generation: "2" }], save: vi.fn() };
  mocks.getFiles.mockImplementation(async ({ prefix }) => prefix === "firebase-auth/" ? [[backup]] : [[{ delete: remove }]]);
  const result = await deleteUserAccount("reader");
  expect(mocks.bucket.mock.calls.flat()).toEqual(["example-attachments", "example-audio", "example-imports", "example-directory"]);
  expect(remove).toHaveBeenCalledTimes(3);
  expect(backup.save).toHaveBeenCalledWith(JSON.stringify({ users: [{ uid: "other" }], user_count: 1 }, null, 2),
    expect.objectContaining({ preconditionOpts: { ifGenerationMatch: 2 } }));
  expect(result.storage).toEqual({ "example-attachments": 1, "example-audio": 1, "example-imports": 1,
    "example-directory/firebase-auth-files": 1, "example-directory/firebase-auth-records": 1 });
});

it("rejects invalid backup bindings before directory export or account erasure", async () => {
  vi.stubEnv("STORAGE_BUCKET_RECOVERY_VAULT", "bad/value");
  expect((await adminRoutes.request("/backup-users", { method: "POST" })).status).toBe(500);
  expect(mocks.listUsers).not.toHaveBeenCalled();
  vi.stubEnv("STORAGE_BUCKET_BACKUPS", "bad/value");
  await expect(deleteUserAccount("reader")).rejects.toThrow("STORAGE_BUCKET_BACKUPS: expected");
  expect(mocks.bucket).not.toHaveBeenCalled();
  expect(mocks.deleteUser).not.toHaveBeenCalled();
});
