import { afterEach, describe, expect, it, vi } from "vitest";
import { openPdf } from "../pdfWorker.js";

const file = vi.hoisted(() => ({ save: vi.fn(), delete: vi.fn() }));
vi.mock("@google-cloud/storage", () => ({
  Storage: class { bucket() { return { file: () => file }; } },
}));

const bytes = Buffer.from("%PDF-fixture");
const domain = "run.app";
const originalUrl = `https://goodbrief-parser-123.europe-west6.${domain}`;
const legacyUrl = `https://goodbrief-parser-fixture-xy.a.${domain}`;

async function accepts(url: string) {
  vi.stubEnv("PDF_WORKER_URL", url);
  const pdf = await openPdf(bytes);
  await pdf.close();
}

async function rejects(url: string) {
  file.save.mockClear();
  vi.stubEnv("PDF_WORKER_URL", url);
  await expect(openPdf(bytes)).rejects.toThrow("Private PDF processor is not configured");
  expect(file.save).not.toHaveBeenCalled();
}

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("private PDF worker", () => {
  it("accepts and rejects the original PDF worker URLs by default", async () => {
    for (const unset of [undefined, ""]) {
      vi.stubEnv("PDF_WORKER_SERVICE", unset);
      vi.stubEnv("GCP_REGION", unset);
      await accepts(originalUrl);
      await accepts(legacyUrl);
      for (const url of [
        "", originalUrl.replace("https:", "http:"), originalUrl.replace("parser", "worker"),
        originalUrl.replace("europe-west6", "us-central1"), originalUrl.replace("123", "fixture"),
        originalUrl + ".example.com", originalUrl + "/", originalUrl + ":443",
        originalUrl + "?fixture", originalUrl + "#fixture", originalUrl + "@example.com",
        originalUrl.replace("123.", "123x"), legacyUrl.replace(".a.", ".b."),
      ]) await rejects(url);
    }
  });

  it("uses the configured parser name and numbered hostname region", async () => {
    vi.stubEnv("PDF_WORKER_SERVICE", "example-parser");
    vi.stubEnv("GCP_REGION", "us-central1");
    await accepts(`https://example-parser-123.us-central1.${domain}`);
    await accepts(`https://example-parser-fixture-xy.a.${domain}`);
    await rejects(originalUrl);
    await rejects(legacyUrl);
    await rejects(`https://example-parser-123.europe-west6.${domain}`);
    await rejects(`https://goodbrief-parser-123.us-central1.${domain}`);
  });

  it.each([["PDF_WORKER_SERVICE", "bad.*"], ["GCP_REGION", "us-central1\n"]])(
    "rejects both hostname forms for invalid %s", async (name, value) => {
      const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
      vi.stubEnv(name, value);
      await rejects(originalUrl);
      await rejects(legacyUrl);
      expect(diagnostic).toHaveBeenCalledTimes(1);
      expect(diagnostic).toHaveBeenCalledWith(expect.stringContaining(`${name}: expected ^`));
      expect(diagnostic.mock.calls.flat().join(" ")).not.toContain(value);
    },
  );
});
