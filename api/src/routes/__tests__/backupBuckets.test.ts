import type { MiddlewareHandler } from "hono";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { adminRoutes } from "../admin.js";
import { deleteUserAccount } from "../../lib/userDeletion.js";

const mocks = vi.hoisted(() => ({
  bucket: vi.fn(), file: vi.fn(), save: vi.fn(), getFiles: vi.fn(), listUsers: vi.fn(),
  scheduler: vi.fn<MiddlewareHandler>(), encrypt: vi.fn(),
  logError: vi.fn(), query: vi.fn(), release: vi.fn(), deleteUser: vi.fn(),
}));
vi.mock("@google-cloud/storage", () => ({ Storage: class { bucket = mocks.bucket; } }));
vi.mock("../../lib/firebase.js", () => ({ getAuth: () => mocks }));
vi.mock("../../lib/db.js", () => ({ queryRows: async () => [], getPool: () => ({ connect: async () => mocks }) }));
vi.mock("../../lib/errorLogger.js", () => ({ logError: mocks.logError }));
vi.mock("../../lib/firebaseBackup.js", () => ({ collectAuthRecovery: async () => ({}) }));
vi.mock("../../lib/authRecoveryEncryption.js", () => ({ encryptAuthRecovery: mocks.encrypt }));
vi.mock("../../middleware/auth.js", () => ({
  requireAuth: vi.fn(), requireAdmin: vi.fn(), requireScheduler: mocks.scheduler,
}));

beforeEach(() => {
  vi.resetAllMocks();
  for (const name of ["BACKUP_API_ENABLED", "STORAGE_BUCKET_ATTACHMENTS", "STORAGE_BUCKET_IMPORTS", "STORAGE_BUCKET_AUDIO",
    "STORAGE_BUCKET_BACKUPS", "STORAGE_BUCKET_RECOVERY_VAULT", "GCS_ATTACHMENTS_BUCKET", "GCS_BUCKET"]) {
    vi.stubEnv(name, undefined);
  }
  mocks.scheduler.mockImplementation(async (_c, next) => next());
  mocks.encrypt.mockResolvedValue({ format: "goodbrief-auth-recovery-kms-v1", chunks: ["dGVzdA=="] });
  mocks.bucket.mockReturnValue(mocks);
  mocks.file.mockReturnValue(mocks);
  mocks.listUsers.mockResolvedValue({ users: [] });
  mocks.query.mockResolvedValue({ rowCount: 0 });
  mocks.getFiles.mockResolvedValue([[]]);
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); vi.restoreAllMocks(); });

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

it.each([undefined, "", "true"])("keeps the scheduled backup response and audit with BACKUP_API_ENABLED=%s", async value => {
  vi.stubEnv("BACKUP_API_ENABLED", value);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2025-02-03T12:00:00Z"));
  const response = await adminRoutes.request("/backup-users", {
    method: "POST", headers: { "x-forwarded-for": "192.0.2.1", "x-real-ip": "192.0.2.2" },
  });
  const path = "firebase-auth/2025-02-03.json";
  const uri = `gs://goodbrief-backups/${path}`;
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ user_count: 0, path: uri });
  expect(mocks.logError).toHaveBeenCalledExactlyOnceWith({
    source: "api", functionName: "audit-backup-users", level: "warn",
    message: `backup-users exported 0 Firebase users to ${uri}`,
    details: { user_count: 0, path, request_ip: "192.0.2.1" },
  });
});

it("writes identical directory and recovery objects from the scheduled route and standalone job", async () => {
  vi.useFakeTimers();
  const timestamp = "2025-02-03T12:00:00.000Z";
  vi.setSystemTime(new Date(timestamp));
  const directoryId = "00000000-0000-4000-8000-000000000001";
  const recoveryId = "00000000-0000-4000-8000-000000000002";
  const uuid = vi.spyOn(crypto, "randomUUID");
  const user = { uid: "reader", emailVerified: false, disabled: true,
    metadata: { creationTime: timestamp }, providerData: [{ providerId: "password" }] };
  mocks.listUsers.mockImplementation(async (_limit, token) => token
    ? { users: [user] } : { users: [], pageToken: "page-two" });

  const calls = () => ({
    buckets: mocks.bucket.mock.calls.slice(), files: mocks.file.mock.calls.slice(),
    writes: mocks.save.mock.calls.slice(), encryption: mocks.encrypt.mock.calls.slice(),
    pages: mocks.listUsers.mock.calls.slice(),
  });
  uuid.mockReturnValueOnce(directoryId).mockReturnValueOnce(recoveryId);
  const response = await adminRoutes.request("/backup-users", { method: "POST" });
  expect(await response.json()).toEqual({ user_count: 1, path: "gs://goodbrief-backups/firebase-auth/2025-02-03.json" });
  const api = calls();
  const payload = JSON.stringify({ exported_at: timestamp, user_count: 1, users: [{
    uid: "reader", email: null, email_verified: false, display_name: null, disabled: true,
    created_at: timestamp, last_sign_in: null, providers: ["password"],
  }] }, null, 2);
  const recoveryPath = `auth-recovery/2025-02-03/${recoveryId}.json`;
  const vaultOptions = { contentType: "application/json", preconditionOpts: { ifGenerationMatch: 0 },
    metadata: { cacheControl: "private, no-store" } };
  expect(api).toEqual({
    buckets: [["goodbrief-backups"], ["goodbrief-recovery-vault"], ["goodbrief-recovery-vault"]],
    files: [["firebase-auth/2025-02-03.json"], [`firebase-auth/2025-02-03/${directoryId}.json`], [recoveryPath]],
    writes: [[payload, { contentType: "application/json", metadata: { cacheControl: "no-store" } }],
      [payload, vaultOptions], ['{"format":"goodbrief-auth-recovery-kms-v1","chunks":["dGVzdA=="]}', vaultOptions]],
    encryption: [[{}, recoveryPath]], pages: [[1000, undefined], [1000, "page-two"]],
  });

  vi.clearAllMocks();
  vi.stubEnv("BACKUP_API_ENABLED", "false");
  uuid.mockReturnValueOnce(directoryId).mockReturnValueOnce(recoveryId);
  await import("../../jobs/backup.js");
  expect(calls()).toEqual(api);
  expect(mocks.logError).not.toHaveBeenCalled();
});

it.each([
  ["false", 404, "API backups disabled"],
  ["FALSE", 500, "Invalid deployment setting BACKUP_API_ENABLED: expected true or false"],
  [" ", 500, "Invalid deployment setting BACKUP_API_ENABLED: expected true or false"],
] as const)("refuses BACKUP_API_ENABLED=%j before any backup work", async (value, status, error) => {
  vi.stubEnv("BACKUP_API_ENABLED", value);
  const response = await adminRoutes.request("/backup-users", { method: "POST" });
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error });
  expect(mocks.scheduler).toHaveBeenCalledOnce();
  expect(mocks.listUsers).not.toHaveBeenCalled();
  expect(mocks.bucket).not.toHaveBeenCalled();
  expect(mocks.encrypt).not.toHaveBeenCalled();
});

it("requires Scheduler authentication before considering the route setting", async () => {
  const { requireScheduler } = await vi.importActual<typeof import("../../middleware/auth.js")>("../../middleware/auth.js");
  mocks.scheduler.mockImplementation(requireScheduler);
  for (const value of [undefined, "false", "invalid"]) {
    vi.stubEnv("BACKUP_API_ENABLED", value);
    expect((await adminRoutes.request("/backup-users", { method: "POST" })).status).toBe(401);
  }
  expect(mocks.listUsers).not.toHaveBeenCalled();
});

it("preserves the scheduled failure response and logs only the failed stage", async () => {
  mocks.encrypt.mockRejectedValue(new Error("synthetic private field"));
  const response = await adminRoutes.request("/backup-users", { method: "POST" });
  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({ error: "Backup failed" });
  expect(mocks.logError).toHaveBeenCalledExactlyOnceWith({
    functionName: "backup-users", message: "Backup failed", details: { stage: "encrypt-credentials" },
  });
  expect(mocks.save).toHaveBeenCalledTimes(2);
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
  vi.stubEnv("BACKUP_API_ENABLED", "false");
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
