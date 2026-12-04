import type { Pool } from "pg";
import type { Context, Next } from "hono";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
import { Hono } from "hono";
import { Readable } from "node:stream";
const url = process.env.MCP_TEST_DATABASE_URL;
const state = vi.hoisted(() => ({ pool: null as Pool | null, file: vi.fn() }));
vi.mock("../../lib/db.js", () => ({
  getPool: () => state.pool,
  query: (sql: string, args: unknown[]) => state.pool.query(sql, args),
  queryRows: async (sql: string, args: unknown[]) => (await state.pool.query(sql, args)).rows,
  queryOne: async (sql: string, args: unknown[]) => (await state.pool.query(sql, args)).rows[0] || null,
}));
// Auth decoding alone is replaced. Ownership SQL, route handlers, MCP gates,
// OCR job controls and upload capability checks are production implementations.
vi.mock("../../middleware/auth.js", () => ({
  requireAuth: async (c: Context, next: Next) => {
    const user = c.req.header("Authorization");
    if (!["alice", "bob"].includes(user)) return c.json({ error: "Unauthenticated" }, 401);
    c.set("userId", user); await next();
  },
  requireAuthUnverified: async (c: Context) => c.json({ error: "Not exercised" }, 403),
  requireCron: async (c: Context) => c.json({ error: "Forbidden" }, 403),
  requireScheduler: async (c: Context) => c.json({ error: "Forbidden" }, 403),
}));
vi.mock("../../lib/articleAttachmentStorage.js", () => ({ articleAttachmentBucket: () => ({ file: state.file }), cleanupArticleAttachments: vi.fn() }));
import { articlesRoutes } from "../articles.js";
import { feedsRoutes } from "../feeds.js";
import { storiesRoutes } from "../stories.js";
import { articleAttachmentRoutes } from "../articleAttachments.js";
import { executeMcpTool } from "../../lib/mcpTools.js";
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const app = new Hono().route("/articles", articleAttachmentRoutes).route("/articles", articlesRoutes).route("/feeds", feedsRoutes).route("/stories", storiesRoutes);
const request = (path: string, method = "GET", body?: unknown, user = "alice") => app.request(path, {
  method, headers: { Authorization: user, "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const rights = new Set(["library", "stories", "sources", "delivery", "ai_actions", "destructive"]);
describe.skipIf(!url)("HTTP and MCP cross-tenant boundary with real PostgreSQL", () => {
  useBaselineDatabase(url, db => { state.pool = db; });
  beforeAll(async () => {
    await state.pool.query("INSERT INTO profiles(user_id) VALUES ('alice'), ('bob')");
    for (const [user, base] of [["alice", 100], ["bob", 200]] as const) {
      await state.pool.query("INSERT INTO feeds(id,user_id,title,url,icon,feed_type,extraction_config) VALUES($1,$2,'Private source','agent-news://test',null,'agent_news','{}')", [uid(base), user]);
      await state.pool.query("INSERT INTO articles(id,user_id,feed_id,title,url,content) VALUES($1,$2,$3,'Private article','https://example.test','private text')", [uid(base + 1), user, uid(base)]);
      await state.pool.query("INSERT INTO stories(id,user_id,name,metric_config) VALUES($1,$2,'Private story','{}')", [uid(base + 2), user]);
      await state.pool.query("INSERT INTO article_comments(id,user_id,article_id,content) VALUES($1,$2,$3,'Private note')", [uid(base + 3), user, uid(base + 1)]);
      await state.pool.query(`INSERT INTO article_attachments(id,user_id,article_id,file_name,mime_type,size_bytes,storage_path,extracted_text,indexing_status,ocr_status,ocr_state)
        VALUES($1,$2,$3,'file.txt','text/plain',4,$4,'private file','indexed','queued','{"model":"private-model","pages":[]}')`, [uid(base + 4), user, uid(base + 1), `${user}/article-attachments/${uid(base + 4)}`]);
    }
    state.file.mockImplementation(() => ({ createReadStream: () => Readable.from([Buffer.from("text")]), getSignedUrl: async () => ["https://storage.googleapis.com/test-only"] }));
  });
  it("allows the owner to read article and bytes; denies anonymous requests", async () => {
    expect((await request(`/articles/${uid(201)}`, "GET", undefined, "bob")).status).toBe(200);
    expect((await request(`/articles/${uid(201)}/attachments/${uid(204)}/download`, "GET", undefined, "bob")).status).toBe(200);
    expect((await request(`/articles/${uid(201)}`, "GET", undefined, "")).status).toBe(401);
    state.file.mockClear();
  });
  it("rejects foreign article reads and edits despite spoofed owner; deletes cannot mutate it", async () => {
    expect((await request(`/articles/${uid(201)}`)).status).toBe(404);
    expect((await request(`/articles/${uid(201)}`, "PATCH", { user_id: "bob", title: "attacker" })).status).toBe(404);
    expect((await request(`/articles/${uid(201)}`, "DELETE")).status).toBe(200); // idempotent no-op, verified below
    expect((await state.pool.query("SELECT title,user_id FROM articles WHERE id=$1", [uid(201)])).rows[0]).toEqual({ title: "Private article", user_id: "bob" });
  });
  it("keeps foreign sources and stories unchanged through UI and MCP", async () => {
    expect((await request(`/feeds/${uid(200)}`, "PATCH", { title: "attacker", user_id: "bob" })).status).toBe(404);
    expect((await request(`/feeds/${uid(200)}`, "DELETE")).status).toBe(200);
    expect((await request(`/stories/${uid(202)}`, "PATCH", { name: "attacker", user_id: "bob" })).status).toBe(404);
    expect((await request(`/stories/${uid(202)}`, "DELETE")).status).toBe(404);
    for (const [name, args] of [
      ["update_feed", { feed_id: uid(200), title: "attacker" }], ["delete_feed", { feed_id: uid(200), confirm: true }],
      ["update_story", { story_id: uid(202), name: "attacker" }], ["delete_story", { story_id: uid(202), confirm: true }],
      ["update_article", { article_id: uid(201), title: "attacker" }], ["delete_article", { article_id: uid(201), confirm: true }],
      ["update_article_note", { note_id: uid(203), content: "attacker" }], ["delete_article_note", { note_id: uid(203), confirm: true }],
    ] as const) await expect(executeMcpTool("alice", new Set(), name, { ...args, user_id: "bob" }, rights)).rejects.toThrow(/not found/i);
    expect((await state.pool.query("SELECT title FROM feeds WHERE id=$1", [uid(200)])).rows[0].title).toBe("Private source");
    expect((await state.pool.query("SELECT name FROM stories WHERE id=$1", [uid(202)])).rows[0].name).toBe("Private story");
    expect((await state.pool.query("SELECT content FROM article_comments WHERE id=$1", [uid(203)])).rows[0].content).toBe("Private note");
  });
  it("blocks foreign file list, preview, bytes, reindex, deletion and upload capability before storage", async () => {
    state.file.mockClear();
    const base = `/articles/${uid(201)}/attachments`, file = `${base}/${uid(204)}`;
    for (const [path, method, body] of [
      [base, "GET", undefined], [file + "/preview", "GET", undefined], [file + "/download", "GET", undefined],
      [file + "/reindex", "POST", {}], [file, "DELETE", undefined],
      [base + "/upload-url", "POST", { file_name: "a.txt", size_bytes: 4, user_id: "bob" }],
    ] as const) expect((await request(path, method, body)).status).toBe(404);
    // Mixing own parent with a foreign attachment must fail too.
    expect((await request(`/articles/${uid(101)}/attachments/${uid(204)}/download`)).status).toBe(404);
    expect(state.file).not.toHaveBeenCalled();
    expect((await state.pool.query("SELECT count(*)::int AS n FROM article_attachments WHERE id=$1", [uid(204)])).rows[0].n).toBe(1);
  });
  it("signs only validated raster types on the authenticated owner's Agent News article and bound storage path", async () => {
    const article = uid(301);
    await state.pool.query(`INSERT INTO articles(id, user_id, feed_id, title, url, content_source)
      VALUES($1,'alice',$2,'Report','https://example.com/report','agent_news')`, [article, uid(100)]);
    const path = (id: string) => `alice/article-attachments/${id}`;
    const route = (id: string, parent = article) => `/articles/${parent}/attachments/${id}/inline-image`;
    for (const [n, type] of ["image/png", "image/jpeg", "image/webp", "image/svg+xml", "application/pdf", "image/png", "image/png"].entries()) {
      const id = uid(310 + n);
      await state.pool.query(`INSERT INTO article_attachments(id,user_id,article_id,file_name,mime_type,size_bytes,storage_path,indexing_status)
        VALUES ($1,'alice',$2,'image',$3,8,$4,'no_text')`, [id, n === 6 ? uid(101) : article, type, n === 5 ? path(uid(399)) : path(id)]);
    }
    const sign = vi.fn().mockResolvedValue(["https://example.com/image"]);
    state.file.mockReturnValueOnce({ getSignedUrl: sign }).mockReturnValueOnce({ getSignedUrl: sign })
      .mockReturnValueOnce({ getSignedUrl: sign });
    const before = Date.now();
    for (const [n, type] of ["image/png", "image/jpeg", "image/webp"].entries()) {
      const id = uid(310 + n);
      const response = await request(route(id));
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(await response.json()).toEqual({ url: "https://example.com/image" });
      expect(state.file).toHaveBeenLastCalledWith(path(id));
      expect(sign).toHaveBeenLastCalledWith({ version: "v4", action: "read", responseType: type,
        responseDisposition: "inline", expires: expect.any(Number) });
      const expires = sign.mock.lastCall![0].expires;
      expect(expires).toBeGreaterThanOrEqual(before + 300_000);
      expect(expires).toBeLessThanOrEqual(Date.now() + 300_000);
    }

    state.file.mockClear();
    expect((await app.request(route(uid(310)))).status).toBe(401);
    expect((await request(route(uid(310)), "GET", undefined, "bob")).status).toBe(404);
    for (const url of [route(uid(310), uid(101)), route(uid(313)), route(uid(314)), route(uid(315)),
      route(uid(316), uid(101)), route(uid(999)), route("missing")]) {
      expect((await request(url)).status).toBe(404);
    }
    expect(state.file).not.toHaveBeenCalled();
  });
  it("cannot inspect, start, process or cancel another user's OCR job", async () => {
    for (const [action, method] of [["status", "GET"], ["start", "POST"], ["process", "POST"], ["cancel", "POST"]] as const)
      expect((await request(`/articles/${uid(201)}/attachments/${uid(204)}/ocr/${action}`, method)).status).toBe(404);
    expect((await state.pool.query("SELECT ocr_status FROM article_attachments WHERE id=$1", [uid(204)])).rows[0].ocr_status).toBe("queued");
  });
  it("MCP delivery cannot create upload URLs or publish into a foreign article/channel", async () => {
    await expect(executeMcpTool("alice", new Set(), "deliver_content", { feed_id: uid(200), delivery_id: "attack", title: "attack", content_markdown: "attack", user_id: "bob" }, rights)).rejects.toThrow(/not found/i);
    await expect(executeMcpTool("alice", new Set(), "prepare_agent_news_attachment", { article_id: uid(201), file_name: "a.txt", size_bytes: 4 }, rights)).rejects.toThrow(/not found/i);
    await expect(executeMcpTool("alice", new Set(), "complete_agent_news_attachment", { article_id: uid(201), upload_id: uid(204), file_name: "a.txt" }, rights)).rejects.toThrow();
    expect(state.file).not.toHaveBeenCalled();
  });
});
