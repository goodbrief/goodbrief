import type { ContentfulStatusCode } from "hono/utils/http-status";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { requireAuth, requireCron } from "../middleware/auth.js";
import { query, queryOne, queryRows } from "../lib/db.js";
import {
  listPublicationAdapters,
  resolvePublicationAdapter,
  validatePublicationFeedConfig,
} from "../lib/publicationSources.js";
import { discoverPublicationCandidates, syncPublication } from "../feeds/adapters/publication.js";
import { processPublicationIssue, PUBLICATION_STALE_AFTER_SQL } from "../lib/publicationProcessing.js";
import { recordSyncOutcome } from "../feeds/status.js";
import { resolveFeedForSync } from "../feeds/resolve.js";
import { asLLMErrorResponse } from "../lib/llmErrors.js";
import { drainAttachmentOcr } from "../lib/attachmentOcr.js";

export const publicationRoutes = new Hono();
const MAX_PDF_BYTES = 100 * 1024 * 1024;
const PROMPT_MAX = 12000;

function cleanFileName(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 180);
  return /\.pdf$/i.test(cleaned) ? cleaned : `${cleaned || "issue"}.pdf`;
}

publicationRoutes.get("/adapters", requireAuth, async (c) => {
  return c.json({ adapters: listPublicationAdapters() });
});

publicationRoutes.post("/preview", requireAuth, async (c) => {
  try {
    const body = await c.req.json();
    const url = String(body?.url || "").trim();
    if (!/^https:\/\//i.test(url)) return c.json({ error: "Enter an HTTPS publication archive or RSS URL" }, 400);
    const adapter = resolvePublicationAdapter(url, body?.adapter_id);
    if (!adapter.discoverable) return c.json({ error: "This adapter does not discover remote issues" }, 400);
    const issues = await discoverPublicationCandidates({ url, extraction_config: { publication_adapter: adapter.id } });
    if (!issues.length) return c.json({ error: "No PDF issues found. Use an RSS feed with PDF enclosures or a supported publication preset." }, 422);
    return c.json({ adapter: listPublicationAdapters().find((item) => item.id === adapter.id), issues: issues.slice(0, 5) });
  } catch (error: unknown) {
    return c.json({ error: (error as Error)?.message || "Publication source could not be read" }, 422);
  }
});

publicationRoutes.post("/sources", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const body = await c.req.json();
    const url = String(body?.url || "").trim();
    if (!/^https:\/\//i.test(url)) return c.json({ error: "Enter an HTTPS publication archive or RSS URL" }, 400);
    let adapter;
    try { adapter = resolvePublicationAdapter(url, body?.adapter_id); }
    catch (error: unknown) { return c.json({ error: (error as Error)?.message || "Unsupported publication adapter" }, 400); }
    if (!adapter.discoverable) return c.json({ error: "This adapter does not discover remote issues" }, 400);
    if (body?.publication_prompt && String(body.publication_prompt).length > PROMPT_MAX) {
      return c.json({ error: `Publication instructions must be at most ${PROMPT_MAX} characters` }, 400);
    }
    const preview = await discoverPublicationCandidates({ url, extraction_config: { publication_adapter: adapter.id } });
    if (!preview.length) return c.json({ error: "No PDF issues found at this source" }, 422);
    const title = String(body?.title || "").trim() || adapter.defaultTitle || new URL(url).hostname.replace(/^www\./, "");
    const cfg = {
      publication_adapter: adapter.id,
      auto_process: body?.auto_process !== false,
      initial_issue_limit: Math.min(Math.max(Number(body?.initial_issue_limit) || 1, 1), 10),
      // Store only user overrides. Adapter defaults remain live registry
      // metadata, so improving a preset updates every inheriting source.
      publication_prompt: String(body?.publication_prompt || "").trim() || undefined,
      publication_model: String(body?.publication_model || "").trim() || undefined,
      min_hours_between_syncs: 24,
    };
    const configError = validatePublicationFeedConfig(url, cfg);
    if (configError) return c.json({ error: configError }, 400);
    const row = await queryOne(
      `INSERT INTO feeds (user_id, title, url, category, icon, feed_type, extraction_config, exclude_from_all, include_in_recaps)
       VALUES ($1, $2, $3, $4, '📚', 'publication', $5::jsonb, $6, $7)
       ON CONFLICT (user_id, url) DO UPDATE SET
         title = EXCLUDED.title, category = EXCLUDED.category,
         extraction_config = EXCLUDED.extraction_config,
         exclude_from_all = EXCLUDED.exclude_from_all,
         include_in_recaps = EXCLUDED.include_in_recaps
       RETURNING *`,
      [userId, title, url, String(body?.category || adapter.defaultCategory || "Publications"), JSON.stringify(cfg), body?.exclude_from_all === true, body?.include_in_recaps !== false],
    );
    return c.json(row);
  } catch (error: unknown) {
    console.error("publication source create error:", (error as Error)?.message || error);
    return c.json({ error: "Could not add publication" }, 500);
  }
});

publicationRoutes.post("/sources/:feedId/sync", requireAuth, async (c) => {
  const userId = c.get("userId");
  const feedId = c.req.param("feedId");
  const feed = await resolveFeedForSync(feedId, userId, false);
  if (!feed || feed.feed_type !== "publication") return c.json({ error: "Publication not found" }, 404);
  const result = await syncPublication(feed, { isCron: false });
  await recordSyncOutcome(feed.id, result);
  if (result.status === "error") return c.json({ error: result.message }, (result.httpStatus || 502) as ContentfulStatusCode);
  return c.json(result);
});

publicationRoutes.post("/upload-url", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const body = await c.req.json();
    const size = Number(body?.size_bytes || 0);
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_PDF_BYTES) {
      return c.json({ error: "PDF must be between 1 byte and 100 MB" }, 400);
    }
    const fileName = cleanFileName(String(body?.file_name || "issue.pdf"));
    const path = `${userId}/publication-imports/${randomUUID()}/${fileName}`;
    const { Storage } = await import("@google-cloud/storage");
    const storage = new Storage();
    const file = storage.bucket(process.env.GCS_ATTACHMENTS_BUCKET || "goodbrief-attachments").file(path);
    const headers={'Content-Type':'application/pdf','x-goog-content-length-range':`${size},${size}`,'x-goog-if-generation-match':'0'};
    const [url] = await file.getSignedUrl({
      version: "v4", action: "write", expires: Date.now() + 15 * 60 * 1000,
      contentType: "application/pdf",
      extensionHeaders:{'x-goog-content-length-range':headers['x-goog-content-length-range'],'x-goog-if-generation-match':'0'},
    });
    return c.json({ url, path, headers, method:'PUT', content_type: "application/pdf", expires_in: 900 });
  } catch (error: unknown) {
    console.error("publication upload-url error:", (error as Error)?.message || error);
    return c.json({ error: "Could not prepare upload" }, 500);
  }
});

publicationRoutes.post("/import", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const body = await c.req.json();
    const path = String(body?.storage_path || "");
    if (!path.startsWith(`${userId}/publication-imports/`)) return c.json({ error: "Invalid publication upload" }, 403);
    const { Storage } = await import("@google-cloud/storage");
    const storage = new Storage();
    const file = storage.bucket(process.env.GCS_ATTACHMENTS_BUCKET || "goodbrief-attachments").file(path);
    const [metadata] = await file.getMetadata();
    const size = Number(metadata.size || 0);
    if (!size || size > MAX_PDF_BYTES || metadata.contentType !== "application/pdf") return c.json({ error: "Uploaded object is not a valid PDF" }, 400);
    const feed = body?.feed_id
      ? await queryOne(`SELECT * FROM feeds WHERE id = $1 AND user_id = $2 AND feed_type = 'publication'`, [body.feed_id, userId])
      : await queryOne(
          `INSERT INTO feeds (user_id, title, url, category, icon, feed_type, extraction_config, include_in_recaps)
           VALUES ($1, 'Manual publications', $2, 'Publications', '📚', 'publication', '{"manual":true,"paused":true,"publication_adapter":"manual_upload"}'::jsonb, true)
           ON CONFLICT (user_id, url) DO UPDATE SET title = EXCLUDED.title RETURNING *`,
          [userId, `publication://manual/${userId}`],
        );
    if (!feed) return c.json({ error: "Publication collection not found" }, 404);
    const articleId = randomUUID();
    const title = String(body?.title || "").trim() || cleanFileName(path.split("/").pop() || "Issue").replace(/\.pdf$/i, "");
    const sourceUrl = String(body?.source_url || "").trim() || `publication://manual/${articleId}`;
    await query(
      `INSERT INTO articles (id, feed_id, user_id, title, excerpt, content, url, published_at, content_source, is_read, is_starred)
       VALUES ($1, $2, $3, $4, 'PDF publication issue', '', $5, COALESCE($6::timestamptz, now()), 'publication', false, false)`,
      [articleId, feed.id, userId, title, sourceUrl, body?.published_at || null],
    );
    await query(
      `INSERT INTO publication_issues (article_id, user_id, feed_id, source_url, storage_path, file_name, size_bytes, issue_number)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [articleId, userId, feed.id, sourceUrl, path, cleanFileName(path.split("/").pop() || "issue.pdf"), size, String(body?.issue_number || "").trim() || null],
    );
    const summary = await processPublicationIssue(articleId, userId, { interactive: true });
    return c.json({ article_id: articleId, feed_id: feed.id, summary });
  } catch (error: unknown) {
    const mapped = asLLMErrorResponse(error);
    if (mapped) return c.json({ error: mapped.error }, mapped.status);
    console.error("publication import error:", (error as Error)?.message || error);
    return c.json({ error: "Publication import failed" }, 500);
  }
});

publicationRoutes.get("/issues/:articleId", requireAuth, async (c) => {
  const userId = c.get("userId");
  const row = await queryOne(
    `SELECT pi.article_id, pi.feed_id, pi.source_url, pi.storage_path, pi.file_name,
            pi.size_bytes, pi.page_count, pi.issue_number, pi.cover_image_url,
            pi.status, pi.summary_json, pi.error, pi.processed_at,
            a.title, a.published_at, a.ai_summary, f.title AS publication_title
       FROM publication_issues pi
       JOIN articles a ON a.id = pi.article_id
       JOIN feeds f ON f.id = pi.feed_id
      WHERE pi.article_id = $1 AND pi.user_id = $2`,
    [c.req.param("articleId"), userId],
  );
  if (!row) return c.json({ error: "Publication issue not found" }, 404);
  return c.json(row);
});

publicationRoutes.post("/issues/:articleId/process", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const summary = await processPublicationIssue(c.req.param("articleId"), userId, { interactive: true });
    return c.json({ summary });
  } catch (error: unknown) {
    const mapped = asLLMErrorResponse(error);
    if (mapped) return c.json({ error: mapped.error }, mapped.status);
    if (/already being processed or complete/i.test(String((error as Error)?.message || error))) {
      return c.json({ error: "Publication issue is already being processed or complete" }, 409);
    }
    console.error("publication process error:", (error as Error)?.message || error);
    return c.json({ error: "Publication processing failed" }, 500);
  }
});

/** Long-running automatic issue analysis stays outside sync-all so a visual
 * PDF cannot consume the feed scheduler's 5-minute request envelope. One issue
 * per pass is deliberate: Cloud Run has 1 GiB and processing buffers the PDF. */
publicationRoutes.post("/process-pending", requireCron, async (c) => {
  await drainAttachmentOcr();
  const rows = await queryRows<{ article_id: string; user_id: string }>(
    `SELECT pi.article_id, pi.user_id
       FROM publication_issues pi
       JOIN feeds f ON f.id = pi.feed_id
       JOIN articles a ON a.id = pi.article_id
      WHERE f.feed_type = 'publication'
        AND NOT EXISTS (SELECT 1 FROM source_health_work h WHERE h.user_id=pi.user_id AND h.work_key='publication:'||pi.article_id
          AND (h.state='suspended' OR h.next_retry_at>now()))
        AND COALESCE(f.extraction_config->>'auto_process', 'true') <> 'false'
        AND ((f.extraction_config->>'paused') IS DISTINCT FROM 'true'
          OR f.extraction_config->>'manual' = 'true')
        AND (
          pi.status = 'pending'
          OR (pi.status = 'failed' AND pi.updated_at < now() - interval '1 hour')
          OR (pi.status IN ('extracting','summarizing') AND pi.updated_at < now() - interval '${PUBLICATION_STALE_AFTER_SQL}')
        )
      ORDER BY CASE WHEN pi.status = 'pending' THEN 0 ELSE 1 END,
               a.published_at DESC
      LIMIT 1`,
  );
  if (!rows[0]) return c.json({ processed: 0, failed: 0 });
  try {
    await processPublicationIssue(rows[0].article_id, rows[0].user_id, { interactive: false });
    return c.json({ processed: 1, failed: 0, article_id: rows[0].article_id });
  } catch (error: unknown) {
    // processPublicationIssue persists failure state and emits the owner-aware
    // alert. Return a completed drain pass so Scheduler does not immediately
    // retry the same item outside our one-hour failure backoff.
    return c.json({ processed: 0, failed: 1, article_id: rows[0].article_id, reason: asLLMErrorResponse(error)?.error || "Publication processing failed" });
  }
});
