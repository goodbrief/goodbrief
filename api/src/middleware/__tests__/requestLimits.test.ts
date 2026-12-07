import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { requestLimits, feedSearchLimit, requestBodyLimit } from "../requestLimits.js";
describe("request safety budgets", () => {
  it("bounds bodies even without a Content-Length header", async () => {
    const app = new Hono(); app.use("*", requestLimits); app.post("/", c => c.json({ ok: true }));
    const body = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(4 * 1024 * 1024 + 1)); c.close(); } });
    const response = await app.fetch(new Request("http://test/", { method: "POST", body, duplex: "half" } as RequestInit));
    expect(response.status).toBe(413);
  });
  it("retains explicit multipart limits but never allows 100 MB through API JSON", () => {
    expect(requestBodyLimit("/api/storage/upload")).toBeGreaterThan(25 * 1024 * 1024);
    expect(requestBodyLimit("/api/articles/x/attachments/upload-url")).toBe(4 * 1024 * 1024);
    expect(requestBodyLimit("/api/public/enterprise-interest")).toBe(8 * 1024);
  });
  it("rejects oversized chunked enterprise interest bodies at the global boundary", async () => {
    const app = new Hono(); app.use("*", requestLimits);
    app.post("/api/public/enterprise-interest", c => c.json({ ok: true }));
    const body = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(8 * 1024 + 1)); c.close(); } });
    const response = await app.fetch(new Request("http://test/api/public/enterprise-interest", { method: "POST", body, duplex: "half" } as RequestInit));
    expect(response.status).toBe(413);
  });
  it("rejects oversized chunked authentication bodies at the global boundary", async () => {
    const app = new Hono(); app.use("*", requestLimits);
    app.post("/api/auth/security/passkeys/authenticate/verify", c => c.json({ ok: true }));
    const body = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(32 * 1024 + 1)); c.close(); } });
    const response = await app.fetch(new Request("http://test/api/auth/security/passkeys/authenticate/verify", { method: "POST", body, duplex: "half" } as RequestInit));
    expect(response.status).toBe(413);
  });
  it("requires a user for feed search and bounds that user's requests", async () => {
    const anonymous = new Hono(); anonymous.use("*", feedSearchLimit); anonymous.get("/", c => c.text("ok"));
    expect((await anonymous.request("/")).status).toBe(403);
    const app = new Hono(); app.use("*", async (c, next) => { c.set("userId", "search-budget-test"); await next(); });
    app.use("*", feedSearchLimit); app.get("/", c => c.text("ok"));
    for (let i = 0; i < 30; i++) expect((await app.request("/")).status).toBe(200);
    expect((await app.request("/")).status).toBe(429);
  });
});
