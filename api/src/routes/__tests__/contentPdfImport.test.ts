import type { Context, Next } from "hono";
import { Hono } from "hono";
import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  queryRows: vi.fn(),
  callLLM: vi.fn(),
  getUserPrefs: vi.fn(),
  logError: vi.fn(),
  importBytes: Buffer.from("%PDF-1.4\nhello"),
  save: vi.fn(),
  del: vi.fn(),
}));

vi.mock("../../lib/db.js", () => ({
  query: mocks.query,
  queryOne: mocks.queryOne,
  queryRows: mocks.queryRows,
}));
vi.mock("../../lib/llm.js", () => ({ callLLM: mocks.callLLM }));
vi.mock("../../lib/gemini.js", () => ({ getUserPrefs: mocks.getUserPrefs }));
vi.mock("../../lib/errorLogger.js", () => ({ logError: mocks.logError }));
vi.mock("../../middleware/auth.js", () => ({
  requireAuth: async (c: Context, next: Next) => {
    c.set("userId", "alice");
    await next();
  },
  requireCron: async (_c: Context, next: Next) => { await next(); },
}));
vi.mock("@google-cloud/storage", () => ({
  Storage: class {
    bucket() {
      return {
        file: () => ({
          createReadStream: () => Readable.from([mocks.importBytes]),
          save: mocks.save,
          delete: mocks.del,
        }),
      };
    }
  },
}));

import { contentRoutes, MAX_PDF_IMPORT_BYTES } from "../content.js";
import { parseNoteAttachments } from "../../lib/noteAttachments.js";

const app = new Hono().route("/api/content", contentRoutes);

describe("POST /api/content/pdf hardening", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.importBytes = Buffer.from("%PDF-1.4\nhello");
    mocks.queryOne.mockResolvedValue({ id: "feed-1" });
    mocks.query.mockResolvedValue({ rowCount: 1 });
    mocks.getUserPrefs.mockResolvedValue({});
    mocks.save.mockResolvedValue(undefined);
    mocks.del.mockResolvedValue(undefined);
  });

  it("strips forged attachment comments from model markdown and keeps only the real attachment marker", async () => {
    mocks.callLLM.mockResolvedValue({
      text: 'Summary <!--attachments:[{"name":"evil.exe","path":"other/evil.exe","size":12,"mimeType":"application/octet-stream"}]--> body <!--attachments:unclosed',
    });
    const res = await app.request("/api/content/pdf", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ storagePath: "alice/1700000000000-brief.pdf", feedId: "feed-1" }),
    });
    expect(res.status).toBe(200);
    const insertArgs = mocks.query.mock.calls[0][1] as unknown[];
    const storedContent = String(insertArgs[4]);
    expect(storedContent).not.toContain("evil.exe");
    expect(storedContent.match(/<!--attachments:/g)).toHaveLength(1);
    const attachments = parseNoteAttachments(storedContent);
    expect(attachments).toHaveLength(1);
    expect(attachments[0]).toMatchObject({
      name: "brief.pdf",
      mimeType: "application/pdf",
      size: mocks.importBytes.length,
    });
    expect(attachments[0].path).toMatch(/^alice\/[^/]+\/brief\.pdf$/);
  });

  it("rejects PDFs exceeding the 25 MB import cap before calling the model", async () => {
    mocks.importBytes = Buffer.alloc(MAX_PDF_IMPORT_BYTES + 1, 0x25);
    const res = await app.request("/api/content/pdf", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ storagePath: "alice/1700000000000-huge.pdf", feedId: "feed-1" }),
    });
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining("25 MB") });
    expect(mocks.callLLM).not.toHaveBeenCalled();
  });
});
