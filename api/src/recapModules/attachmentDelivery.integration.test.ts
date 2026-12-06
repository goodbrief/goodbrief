import {write} from "./store.js";
import type { Pool } from "pg";
import type { MiddlewareHandler } from "hono";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../test/baselineDatabase.js";
import { articleAttachmentRoutes } from "../routes/articleAttachments.js";
import { insertEdition, createModule } from "./service.js";
import { digestsRoutes, sendDigestEmail } from "../routes/digests.js";
import { recapAttachmentPath } from "../lib/recapAttachmentPath.js";
import { cachedVisuals } from "./imageSelector.js";
import { moduleVisuals } from "./runtime.js";
import type { ImageSelector } from "./types.js";

const state = vi.hoisted(() => ({ db: null as Pool, download: vi.fn(), file: vi.fn(), metadata: vi.fn() }));
vi.mock("../lib/db.js", () => ({
  getPool: () => state.db,
  query: (sql: string, params: unknown[]) => state.db.query(sql, params),
  queryRows: async (sql: string, params: unknown[]) => (await state.db.query(sql, params)).rows,
  queryOne: async (sql: string, params: unknown[]) => (await state.db.query(sql, params)).rows[0],
}));
vi.mock("../lib/articleAttachmentStorage.js", () => ({ articleAttachmentBucket: () => ({ file: state.file }) }));
vi.mock("../lib/llm.js", () => ({ callLLM: async () => ({ text: "- Sample finding [[1]]" }) }));
vi.mock("../lib/gemini.js", () => ({ getUserPrefs: async () => ({ time_zone: "UTC" }) }));
vi.mock("../lib/processingFailures.js", () => ({ reportProcessingFailure: vi.fn(), resolveProcessingFailure: vi.fn(), flushProcessingFailureEmails: vi.fn() }));
vi.mock("../lib/secrets.js", () => ({ getSecret: async () => "fixture" }));
vi.mock("../middleware/auth.js", () => ({
  requireAuth: (async (c, next) => {
    const user = c.req.header("X-Fixture-Owner");
    if (!user) return c.json({ error: "Unauthenticated" }, 401);
    c.set("userId", user);
    c.set("userEmail", "reader@example.com");
    c.set("isCron", false);
    await next();
  }) satisfies MiddlewareHandler,
}));

const owner = "sample-owner", other = "other-owner";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const article = id(1), foreignArticle = id(2);
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jO3sAAAAASUVORK5CYII=", "base64");
const path = (image: number, parent = article) => recapAttachmentPath(parent, id(image));
const request = (url: string, user = owner) => articleAttachmentRoutes.request(url.slice("/api/articles".length), {
  headers: user ? { "X-Fixture-Owner": user } : {},
});
const selector: ImageSelector = { from: ["attachments"], max_per_item: 4, max_total: 4, dedupe: "url", mode: "gallery" };

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("stored newsletter image delivery", () => {
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, db => { state.db = db; });
  beforeAll(async () => {
    await state.db.query("INSERT INTO profiles(user_id) VALUES($1),($2)", [owner, other]);
    for (const [user, parent] of [[owner, article], [other, foreignArticle]]) {
      const feed = await state.db.query("INSERT INTO feeds(user_id,title,feed_type,url) VALUES($1,'Sample','newsletter','https://example.test/sample') RETURNING id", [user]);
      // Inside the morning window even when generation runs before the 07:00 UTC cutoff.
      await state.db.query(`INSERT INTO articles(id,user_id,feed_id,title,url,published_at,created_at)
        VALUES($1,$2,$3,'Sample','https://example.test/story',$4,$4)`, [parent, user, feed.rows[0].id, "2026-11-11T02:00:00Z"]);
    }
    async function insert(n: number, user: string, parent: string, mime: string, size = png.length, blobId = n) {
      await state.db.query(`INSERT INTO article_attachments (id,user_id,article_id,file_name,mime_type,size_bytes,storage_path,indexing_status)
        VALUES($1,$2,$3,'sample.png',$4,$5,$6,'no_text')`, [id(n), user, parent, mime, size, `${user}/article-attachments/${id(blobId)}`]);
    }
    await insert(3, owner, article, "image/png");
    await insert(4, other, foreignArticle, "image/png");
    await insert(5, owner, foreignArticle, "image/png");
    await insert(6, owner, article, "image/svg+xml");
    await insert(7, owner, article, "image/png", 4 * 1024 * 1024 + 1);
    await insert(8, owner, article, "image/png", png.length, 9);
    const edition = await write(owner, "ui", store => insertEdition(store, { key: "morning", label: "Sample edition", email_enabled: true }, "ui"));
    await createModule(owner, edition.id, { key: "sample_gallery", title: "Sample gallery",
      kind: "images", renderer: "image_gallery", image_selector: selector,
      inputs: { sources: { feed_types: ["newsletter"] }, record_types: ["article"], claim: "shared" } }, "ui");
  });
  beforeEach(() => {
    vi.resetAllMocks();
    state.metadata.mockResolvedValue([{ size: png.length, generation: "1" }]);
    state.file.mockReturnValue({ download: state.download, getMetadata: state.metadata });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("selects matching stored images for articles and individual attachment records, without public caching", async () => {
    const sections = [{ key: "sample_gallery", selector, indexes: [0, 1] }];
    const pool = [{ id: article }, { id: foreignArticle }];
    const visuals = await moduleVisuals(owner, sections, pool);
    expect(visuals.notes).toEqual([]);
    expect(visuals.visuals).toEqual([{ imageUrl: path(3), imageUrls: [path(3)], gallery: [{ url: path(3), alt: "sample.png" }] }, {}]);
    expect(await moduleVisuals(owner, sections, [
      { id: id(3), record_type: "attachment", parent_article_id: article },
      { id: id(6), record_type: "attachment", parent_article_id: article },
    ])).toEqual(visuals);
    const cache = vi.fn();
    const selected = await cachedVisuals(selector, [{ id: article, attachments: [
      { url: "https://example.test/untrusted" }, { url: path(3) },
    ] }], cache);
    expect(selected.visuals.get(article)?.imageUrls).toEqual([path(3)]);
    expect(cache).not.toHaveBeenCalled();
    expect(state.file).not.toHaveBeenCalled();
  });

  it("requires the authenticated parent, child, canonical path, allowed type and size before touching storage", async () => {
    expect((await request(path(3), "")).status).toBe(401);
    expect((await request(path(3), other)).status).toBe(404);
    for (const url of [path(4, foreignArticle), path(4), path(5, foreignArticle), path(6), path(7), path(8), path(99)]) {
      const res = await request(url);
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
    }
    expect(state.file).not.toHaveBeenCalled();
  });

  it("serves verified private raster bytes and rejects mismatched or missing objects", async () => {
    state.download.mockResolvedValueOnce([png]).mockResolvedValueOnce([Buffer.alloc(png.length)])
      .mockResolvedValueOnce([Buffer.concat([png, Buffer.alloc(1)])]).mockRejectedValueOnce(new Error("Missing fixture"));
    const response = await request(path(3));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(png);
    expect(state.download).toHaveBeenCalledWith({ start: 0, end: png.length - 1, decompress: false });
    expect(state.file).toHaveBeenLastCalledWith(`${owner}/article-attachments/${id(3)}`, { generation: "1" });
    state.metadata.mockResolvedValueOnce([{ size: png.length + 1, generation: "2" }]);
    for (let i = 0; i < 4; i++) expect((await request(path(3))).status).toBe(404);
  });

  it.each(["2026-11-11T06:00:00Z", "2026-11-11T23:00:00Z"])("publishes a newsletter gallery and sends its inline image at %s", async now => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(now));
    state.download.mockResolvedValueOnce([png]);
    const send = vi.fn().mockResolvedValue(new Response());
    vi.stubGlobal("fetch", send);
    const generated = await digestsRoutes.request("/generate", {
      method: "POST", headers: { "X-Fixture-Owner": owner, "Content-Type": "application/json" },
      body: JSON.stringify({ digestType: "morning", force: true }),
    });
    const result = (await generated.json()).results[0];
    expect(result).toMatchObject({ status: "ok", articleCount: 1 });
    const saved = await state.db.query("SELECT content FROM digests WHERE user_id=$1 AND id=$2", [owner, result.digestId]);
    const ref = JSON.parse(saved.rows[0].content).refs[0];
    expect(ref).toMatchObject({ articleId: article, gallery: [{ url: path(3), alt: "sample.png" }] });
    const mail = JSON.parse(send.mock.calls[0][1].body);
    expect(mail.html).toContain('src="cid:recap-image-1"');
    expect(mail.attachments[0].content).toBe(png.toString("base64"));
  });

  it("respects an empty module image selection when the newsletter also has a cached cover", async () => {
    const send = vi.fn().mockResolvedValue(new Response());
    vi.stubGlobal("fetch", send);
    const ref = { ref: 1, articleId: article, title: "Sample", source: "Sample", url: "" };
    const articles = [{ id: article, feed_type: "newsletter", image_url: "https://example.test/api/storage/cached-image/sample.png" }];
    await sendDigestEmail(owner, "morning", "- Sample [[1]]", [ref], articles, new Date(0), {},
      "reader@example.com", undefined, false, false, []);
    const mail = JSON.parse(send.mock.calls[0][1].body);
    expect(mail.html).not.toContain("<img");
    expect(mail.attachments).toBeUndefined();
    expect(state.file).not.toHaveBeenCalled();
  });

  it.each(["gallery", "thumbnails"])("embeds only rendered %s images once and still sends when an image disappears", async mode => {
    const send = vi.fn().mockResolvedValue(new Response());
    vi.stubGlobal("fetch", send);
    state.download.mockResolvedValueOnce([png]).mockRejectedValueOnce(new Error("Missing fixture"));
    const urls = [path(3), path(4, foreignArticle)];
    const ref = { ref: 1, articleId: article, title: "Sample", source: "Sample", url: "",
      ...(mode === "gallery" ? { gallery: urls.map(url => ({ url, caption: "Sample caption" })) } : { imageUrls: urls }) };
    const deliver = () => sendDigestEmail(owner, "morning", "- Sample [[1]]\nAnother citation [[1]]", [
      ref, { ...ref, ref: 2, imageUrls: [path(10)] },
    ], [], new Date(0), {}, "reader@example.com");
    await deliver();
    const mail = JSON.parse(send.mock.calls[0][1].body);
    expect(mail.attachments).toEqual([{ content_id: "recap-image-1", content_type: "image/png",
      content: png.toString("base64"), filename: "recap-image-1.png" }]);
    expect(mail.html.match(/src="cid:recap-image-1"/g)).toHaveLength(2);
    expect(mail.html).not.toContain("/attachments/");
    expect(state.metadata).toHaveBeenCalledTimes(1);
    expect(state.download).toHaveBeenCalledTimes(1);
    await deliver();
    const missing = JSON.parse(send.mock.calls[1][1].body);
    expect(missing.html).toContain("Another citation");
    expect(missing.html).not.toContain("<img");
    expect(missing.attachments).toBeUndefined();
  });
});
