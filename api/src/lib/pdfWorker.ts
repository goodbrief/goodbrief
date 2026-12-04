import { storageBuckets } from "./storageBuckets.js";
import { randomUUID } from "node:crypto";
import { GoogleAuth } from "google-auth-library";
import { isPdfWorkerUrl } from "./cloudResources.js";
import { Storage } from "@google-cloud/storage";

const auth = new GoogleAuth();
const MAX_PDF = 100 * 1024 * 1024;
export class PdfOutputTooLarge extends Error {}

/** Private service boundary, never a local-parser fallback. A short-lived
 * signed capability grants access ONLY to this random temporary input object.
 * The worker identity has no GCS, DB, Firebase or Secret Manager permissions. */
export async function openPdf(bytes: Buffer) {
  const endpoint = process.env.PDF_WORKER_URL;
  if (!endpoint || !isPdfWorkerUrl(endpoint))
    throw new Error("Private PDF processor is not configured");
  if (bytes.length < 5 || bytes.length > MAX_PDF || bytes.subarray(0, 5).toString() !== "%PDF-")
    throw new Error("Invalid PDF input");
  const file = new Storage().bucket(storageBuckets.parserInputs()).file(`parser-inputs/${randomUUID()}.pdf`);
  await file.save(bytes, { resumable: false, contentType: "application/pdf",
    preconditionOpts: { ifGenerationMatch: 0 }, metadata: { cacheControl: "private, no-store" } });
  let closed = false;
  const close = async () => { if (!closed) { closed = true; await file.delete({ ignoreNotFound: true }); } };
  const call = async (operation: string, first?: number, last?: number): Promise<{ text?: string; pageCount?: number; dataBase64?: string }> => {
    if (closed) throw new Error("PDF input is closed");
    const [source] = await file.getSignedUrl({ version: "v4", action: "read", expires: Date.now() + 5 * 60_000 });
    const client = await auth.getIdTokenClient(endpoint);
    // Do not use the generic external-URL guard: this is a fixed IAM-protected
    // Cloud Run service. Limit both response time and bytes; never log payloads.
    const headers = await client.getRequestHeaders();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 110_000);
    try {
      const response = await fetch(`${endpoint}/parse`, {
        method: "POST", headers: { Authorization: headers.get("authorization") || "", "Content-Type": "application/json" },
        body: JSON.stringify({ source, operation, first, last }), signal: controller.signal,
      });
      if (!response.body) throw new Error("PDF processor returned no result");
      const reader = response.body.getReader(); const parts: Uint8Array[] = []; let size = 0;
      for (;;) {
        const part = await reader.read(); if (part.done) break;
        size += part.value.byteLength;
        if (size > 24 * 1024 * 1024) { await reader.cancel(); throw new Error("PDF processor response exceeds limit"); }
        parts.push(part.value);
      }
      const result = JSON.parse(Buffer.concat(parts).toString("utf8"));
      if (response.status === 413) throw new PdfOutputTooLarge("PDF output exceeds limit");
      if (!response.ok) throw new Error("PDF could not be processed within safety limits. Try a smaller document.");
      return result as { pageCount: number; text: string };
    } finally { clearTimeout(timer); }
  };
  return {
    close,
    inspect: async (): Promise<{pageCount: number; text: string}> => {
      const result = await call("inspect");
      if (!Number.isInteger(result.pageCount) || result.pageCount < 1 || result.pageCount > 300 || typeof result.text !== "string" || result.text.length > 8 * 1024 * 1024)
        throw new Error("Invalid PDF inspection result");
      return result as { pageCount: number; text: string };
    },
    text: async (): Promise<string> => {
      const result = await call("text");
      if (typeof result.text !== "string" || result.text.length > 8 * 1024 * 1024) throw new Error("Invalid PDF text result");
      return result.text;
    },
    binary: async (operation: "render" | "slice", first: number, last = first): Promise<Buffer> => {
      const result = await call(operation, first, last);
      if (typeof result.dataBase64 !== "string" || result.dataBase64.length > 16 * 1024 * 1024) throw new Error("Invalid PDF binary result");
      const data = Buffer.from(result.dataBase64, "base64");
      if (data.length === 0 || (operation === "slice" ? data.subarray(0,5).toString() !== "%PDF-" : data[0] !== 255 || data[1] !== 216))
        throw new Error("Invalid PDF binary signature");
      return data;
    },
  };
}
