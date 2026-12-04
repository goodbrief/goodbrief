import { storageBuckets } from "../../lib/storageBuckets.js";
import { isSourceStopped } from "../following.js";
import { randomUUID } from "node:crypto";
import { query, queryRows } from "../../lib/db.js";
import { processPublicationIssue, PUBLICATION_STALE_AFTER_SQL } from "../../lib/publicationProcessing.js";
import { safeFetch } from "../../lib/ssrf.js";
import {
  parsePublicationSource,
  resolvePublicationAdapter,
  selectPublicationCandidatesForSync,
  shouldThrottlePublicationSync,
  type PublicationCandidate,
} from "../../lib/publicationSources.js";
import type { FeedRow, SyncContext, SyncResult } from "../types.js";

const MAX_PDF_BYTES = 100 * 1024 * 1024;

async function responseBuffer(response: Response): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_PDF_BYTES) {
      await reader.cancel();
      throw new Error("PDF exceeds the 100 MB publication limit");
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}

function safeFileName(candidate: PublicationCandidate): string {
  try {
    const url = new URL(candidate.pdfUrl);
    // Publisher download endpoints often expose the real file path in a query
    // parameter (Swissquote: ?filename=magazines/.../SQ3_EN_Epaper.pdf).
    const publisherPath = url.searchParams.get("filename") || url.pathname;
    const fromUrl = decodeURIComponent(publisherPath.split("/").pop() || "issue.pdf");
    const cleaned = fromUrl.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
    return /\.pdf$/i.test(cleaned) ? cleaned : `${cleaned || "issue"}.pdf`;
  } catch {
    return "issue.pdf";
  }
}

export async function discoverPublicationCandidates(feed: Pick<FeedRow, "url" | "extraction_config">): Promise<PublicationCandidate[]> {
  const response = await safeFetch(feed.url, {
    headers: { "User-Agent": "GoodBrief Publications/1.0" },
    timeoutMs: 30_000,
    maxBytes: 15 * 1024 * 1024,
  });
  if (!response.ok) throw new Error(`Publication source returned ${response.status}`);
  const body = await response.text();
  const adapter = resolvePublicationAdapter(feed.url, feed.extraction_config?.publication_adapter);
  return parsePublicationSource(adapter.id, body, feed.url);
}

async function ingest(feed: FeedRow, candidate: PublicationCandidate): Promise<string> {
  const response = await safeFetch(candidate.pdfUrl, {
    headers: { "User-Agent": "GoodBrief Publications/1.0", Accept: "application/pdf" },
    timeoutMs: 120_000,
    maxBytes: MAX_PDF_BYTES,
  });
  if (!response.ok) throw new Error(`Issue PDF returned ${response.status}`);
  const pdf = await responseBuffer(response);
  if (pdf.length < 5 || pdf.subarray(0, 5).toString("ascii") !== "%PDF-") {
    throw new Error("Publication source did not return a PDF");
  }
  const articleId = randomUUID();
  const fileName = safeFileName(candidate);
  const storagePath = `${feed.user_id}/publications/${articleId}/${fileName}`;
  const { Storage } = await import("@google-cloud/storage");
  const storage = new Storage();
  const bucket = storage.bucket(storageBuckets.attachments());
  await bucket.file(storagePath).save(pdf, {
    contentType: "application/pdf",
    preconditionOpts: { ifGenerationMatch: 0 },
  });
  try {
    await query(
      `INSERT INTO articles
         (id, feed_id, user_id, title, excerpt, content, url, image_url, published_at, content_source, is_read, is_starred)
       VALUES ($1, $2, $3, $4, $5, '', $6, $7, $8, 'publication', false, false)`,
      [articleId, feed.id, feed.user_id, candidate.title, candidate.description || "PDF publication issue", candidate.pdfUrl, candidate.coverImageUrl || null, candidate.publishedAt],
    );
    await query(
      `INSERT INTO publication_issues
         (article_id, user_id, feed_id, source_url, storage_path, file_name, size_bytes, issue_number, cover_image_url)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [articleId, feed.user_id, feed.id, candidate.pdfUrl, storagePath, fileName, pdf.length, candidate.issueNumber || null, candidate.coverImageUrl || null],
    );
  } catch (error) {
    await query(`DELETE FROM articles WHERE id = $1 AND user_id = $2`, [articleId, feed.user_id]).catch(() => undefined);
    await bucket.file(storagePath).delete().catch(() => undefined);
    throw error;
  }
  return articleId;
}

export async function syncPublication(feed: FeedRow, ctx: SyncContext): Promise<SyncResult> {
  if (ctx.isCron && isSourceStopped(feed)) return { status: "skipped", reason: "Source stopped; history retained" };
  try {
    const cfg = feed.extraction_config || {};
    const minHours = Number(cfg.min_hours_between_syncs) || 24;
    if (ctx.isCron && shouldThrottlePublicationSync(minHours, feed.sync_last_success_at)) {
      return { status: "skipped", reason: `min_hours_between_syncs=${minHours}` };
    }
    const candidates = await discoverPublicationCandidates(feed);
    if (!candidates.length) return { status: "error", message: "No PDF issues found at this publication source", httpStatus: 502 };
    const existing = await queryRows<{ source_url: string; published_at: string | Date }>(
      `SELECT pi.source_url, a.published_at
         FROM publication_issues pi
         JOIN articles a ON a.id = pi.article_id
        WHERE pi.user_id = $1 AND pi.feed_id = $2`,
      [feed.user_id, feed.id],
    );
    // Historical import is explicit and bounded at source creation. Every
    // later sync advances from the known frontier and must never interpret old
    // unseen archive entries as new releases.
    const initialLimit = Math.min(Math.max(Number(cfg.initial_issue_limit) || 1, 1), 10);
    const selected = selectPublicationCandidatesForSync(
      candidates,
      existing.map((row) => ({ sourceUrl: row.source_url, publishedAt: row.published_at })),
      initialLimit,
    );
    let inserted = 0;
    let summarized = 0;
    for (const candidate of selected) {
      const articleId = await ingest(feed, candidate);
      inserted++;
      // Scheduled discovery must stay inside sync-all's 5-minute envelope.
      // The dedicated long-timeout publication processor drains cron-created
      // pending issues; an explicit user sync still completes the brief now.
      if (cfg.auto_process !== false && !ctx.isCron) {
        try {
          await processPublicationIssue(articleId, feed.user_id, { interactive: !ctx.isCron });
          summarized++;
        } catch (error: unknown) {
          // The issue and original PDF remain available with failed/pending
          // state. The typed processing error is already logged/mailed to the
          // affected BYOK owner by the shared LLM path.
          console.warn(`Publication ${articleId} processing failed: ${(error as Error)?.message || error}`);
        }
      }
    }
    // A quota/key/transient failure must not strand an automatically-managed
    // issue forever. Retry one pending/failed (or stale in-progress) issue on
    // each later source check; the shared automatic LLM path handles route
    // fallback/backoff and owner-directed missing-key alerts.
    if (cfg.auto_process !== false && !ctx.isCron) {
      const retryable = await queryRows<{ article_id: string }>(
        `SELECT article_id FROM publication_issues
          WHERE user_id = $1 AND feed_id = $2
            AND (
              status IN ('pending','failed')
              OR (status IN ('extracting','summarizing') AND updated_at < now() - interval '${PUBLICATION_STALE_AFTER_SQL}')
            )
            AND updated_at < now() - interval '1 hour'
          ORDER BY updated_at ASC LIMIT 1`,
        [feed.user_id, feed.id],
      );
      if (retryable[0]) {
        try {
          await processPublicationIssue(retryable[0].article_id, feed.user_id, { interactive: !ctx.isCron });
          summarized++;
        } catch (error: unknown) {
          console.warn(`Publication retry ${retryable[0].article_id} failed: ${(error as Error)?.message || error}`);
        }
      }
    }
    return { status: "success", fetched: candidates.length, inserted, extra: { summarized } };
  } catch (error: unknown) {
    return { status: "error", message: (error as Error)?.message || String(error), credentialError: error, httpStatus: 502 };
  }
}
