import type { Context, Next } from "hono";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { contentRoutes } from "../content.js";
import { storageRoutes } from "../storage.js";

const gcs = vi.hoisted(() => ({ bucket: vi.fn(), file: vi.fn(), save: vi.fn(), exists: vi.fn(), download: vi.fn(), delete: vi.fn(), getSignedUrl: vi.fn() }));
vi.mock("@google-cloud/storage", () => ({ Storage: class { bucket = gcs.bucket; } }));
vi.mock("../../middleware/auth.js", () => ({
  requireCron: vi.fn(),
  requireAuth: async (c: Context, next: Next) => { c.set("userId", "reader"); await next(); },
}));

vi.mock("../../lib/db.js", () => ({ query: vi.fn(), queryOne: async () => ({ id: "notes" }) }));

beforeEach(() => {
  vi.resetAllMocks();
  gcs.bucket.mockReturnValue(gcs);
  gcs.file.mockReturnValue(gcs);
  gcs.exists.mockResolvedValue([true]);
  gcs.getSignedUrl.mockResolvedValue(["fixture"]);
  for (const name of ["GCS_BUCKET", "STORAGE_BUCKET_ATTACHMENTS", "STORAGE_BUCKET_IMPORTS"]) vi.stubEnv(name, undefined);
  vi.stubEnv("GCS_IMPORTS_BUCKET", "example-import-reader");
  vi.stubEnv("GCS_ATTACHMENTS_BUCKET", "example-publications");
});
afterEach(() => vi.unstubAllEnvs());

async function uploadAndSign(alias: string, physical: string) {
  const form = new FormData();
  form.set("file", new File(["example"], "note.txt"));
  form.set("path", "note.txt");
  form.set("bucket", alias);
  const response = await storageRoutes.request("/upload", { method: "POST", body: form });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ path: "reader/note.txt", fullPath: "reader/note.txt" });
  expect(gcs.bucket).toHaveBeenLastCalledWith(physical);
  expect(gcs.file).toHaveBeenLastCalledWith("reader/note.txt");
  expect(gcs.save).toHaveBeenCalledWith(Buffer.from("example"), expect.objectContaining({ preconditionOpts: { ifGenerationMatch: 0 } }));

  gcs.bucket.mockClear();
  gcs.file.mockClear();
  const signed = await storageRoutes.request(`/signed-url?bucket=${alias}&path=reader/note.txt`);
  expect(signed.status).toBe(200);
  expect(gcs.bucket).toHaveBeenLastCalledWith(physical);
  expect(gcs.file).toHaveBeenLastCalledWith("reader/note.txt");
  expect(gcs.getSignedUrl).toHaveBeenCalledWith(expect.objectContaining({ version: "v4", action: "read" }));
  gcs.bucket.mockClear();
  expect((await storageRoutes.request(`/signed-url?bucket=${alias}&path=other/note.txt`)).status).toBe(403);
  expect(gcs.bucket).not.toHaveBeenCalled();
}

it("uploads and signs both historical aliases in the original bucket and owner path", async () => {
  for (const alias of ["imports", "note-attachments"]) {
    vi.stubEnv("GCS_BUCKET", undefined);
    await uploadAndSign(alias, "goodbrief-attachments");
    vi.stubEnv("GCS_BUCKET", "example-old-uploads");
    await uploadAndSign(alias, "example-old-uploads");
  }
});

it("uploads and signs using the explicit binding for each alias", async () => {
  vi.stubEnv("STORAGE_BUCKET_ATTACHMENTS", "example-attachments");
  vi.stubEnv("STORAGE_BUCKET_IMPORTS", "example-imports");
  await uploadAndSign("imports", "example-imports");
  await uploadAndSign("note-attachments", "example-attachments");
  expect((await storageRoutes.request("/signed-url?bucket=example-imports&path=reader/note.txt")).ok).toBe(false);
  expect(gcs.bucket).not.toHaveBeenCalled();
});

it("processes and removes an owned note from the original or configured import reader", async () => {
  gcs.download.mockResolvedValue([Buffer.from("fixture note")]);
  gcs.delete.mockResolvedValue(undefined);
  for (const [legacy, override, expected] of [
    [undefined, undefined, "goodbrief-imports"],
    ["example-old-imports", "", "example-old-imports"],
    ["example-old-imports", "example-new-imports", "example-new-imports"],
  ] as const) {
    vi.stubEnv("GCS_IMPORTS_BUCKET", legacy);
    vi.stubEnv("STORAGE_BUCKET_IMPORTS", override);
    const response = await contentRoutes.request("/notes", {
      method: "POST", body: JSON.stringify({ storagePath: "reader/note.txt", feedId: "notes" }),
    });
    expect(await response.json()).toEqual({ imported: 1, total: 1 });
    expect(gcs.bucket).toHaveBeenLastCalledWith(expected);
    expect(gcs.file).toHaveBeenLastCalledWith("reader/note.txt");
    expect(gcs.delete).toHaveBeenCalled();
  }
});
