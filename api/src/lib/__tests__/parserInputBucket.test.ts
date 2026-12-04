import { afterEach, expect, it, vi } from "vitest";
import { openPdf } from "../pdfWorker.js";

const gcs = vi.hoisted(() => ({ bucket: vi.fn(), file: vi.fn(), save: vi.fn(), delete: vi.fn(), getSignedUrl: vi.fn() }));
vi.mock("@google-cloud/storage", () => ({ Storage: class { bucket = gcs.bucket; } }));
vi.mock("google-auth-library", () => ({ GoogleAuth: class {
  async getIdTokenClient() { return { getRequestHeaders: async () => new Headers() }; }
} }));

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("stages, signs and removes one parser input in the original or overridden bucket", async () => {
  const domain = "run.app";
  vi.stubEnv("PDF_WORKER_URL", `https://goodbrief-parser-123.europe-west6.${domain}`);
  vi.stubEnv("GCP_REGION", "");
  vi.stubEnv("PDF_WORKER_SERVICE", "");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ text: "fixture" })));
  gcs.bucket.mockReturnValue(gcs);
  gcs.file.mockReturnValue(gcs);
  gcs.getSignedUrl.mockResolvedValue(["fixture"]);
  for (const value of [undefined, "", "example-parser-inputs"]) {
    vi.stubEnv("STORAGE_BUCKET_PARSER_INPUTS", value);
    const pdf = await openPdf(Buffer.from("%PDF-fixture"));
    expect(gcs.bucket).toHaveBeenLastCalledWith(value || "goodbrief-parser-inputs");
    expect(gcs.file).toHaveBeenLastCalledWith(expect.stringMatching(/^parser-inputs\/[a-f0-9-]{36}\.pdf$/));
    expect(gcs.save).toHaveBeenCalledWith(expect.any(Buffer), expect.objectContaining({ preconditionOpts: { ifGenerationMatch: 0 } }));
    expect(await pdf.text()).toBe("fixture");
    expect(gcs.getSignedUrl).toHaveBeenLastCalledWith(expect.objectContaining({ version: "v4", action: "read" }));
    await pdf.close();
    expect(gcs.delete).toHaveBeenLastCalledWith({ ignoreNotFound: true });
  }
  gcs.bucket.mockClear();
  vi.stubEnv("STORAGE_BUCKET_PARSER_INPUTS", "invalid/bucket");
  await expect(openPdf(Buffer.from("%PDF-fixture"))).rejects.toThrow("STORAGE_BUCKET_PARSER_INPUTS: expected");
  expect(gcs.bucket).not.toHaveBeenCalled();
});
