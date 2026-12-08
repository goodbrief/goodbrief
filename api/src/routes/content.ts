import { digestParts } from "../adapterEngine/identity.js";
import { storageBuckets } from "../lib/storageBuckets.js";
import type { FeedRow } from "../feeds/types.js";
import { adapters } from "../adapters/registered.js";
import { newsletterFor } from "../adapters/registry.js";
import { sanitizeEmailHtml } from "../lib/emailHtml.js";
import { isSourceStopped } from "../feeds/following.js";
import { Hono } from "hono";
import { requireAuth, requireCron } from "../middleware/auth.js";
import { query, queryOne, queryRows } from "../lib/db.js";
import { internalRequestOwner } from "../lib/internalUserRequest.js";
import { logError } from "../lib/errorLogger.js";
import { getSecret } from "../lib/secrets.js";
import { getUserPrefs } from "../lib/gemini.js";
import { asLLMErrorResponse } from "../lib/llmErrors.js";
import { callLLM } from "../lib/llm.js";
import { randomUUID } from "crypto";
import { DEFAULT_FEATURE_PROMPTS } from "../lib/featurePrompts.js";
import { getModelPreference } from "../lib/aiModels.js";
import { newsletterPreview } from "../lib/htmlPreview.js";
import { normalizePreviewText, stripInvisibleUnicode, truncatePreview } from "../lib/previewText.js";
import { escapeHtml } from "../lib/html.js";
import { decryptProviderKey } from "../lib/providerKeyEncryption.js";
import { readPrivateObject } from "../lib/boundedStorage.js";
import { serializeNoteAttachments, stripNoteAttachmentComments, type NoteAttachment } from "../lib/noteAttachments.js";
import { UNTRUSTED_DATA_RULE } from "../lib/promptFence.js";

export const MAX_PDF_IMPORT_BYTES = 25 * 1024 * 1024;

export const contentRoutes = new Hono();

/* ═══════════════════════════════════════════════════════════════════════════
   PROCESS NEWSLETTER — Resend webhook, verified by Svix signature
   ═══════════════════════════════════════════════════════════════════════════ */

function extractImageFromHtml(html: string): string | null {
  const match = html.match(/<img[^>]+src=["']([^"']+)["']/i);
  return match?.[1] || null;
}

function headerMessageId(headers?: Record<string, unknown>): string | undefined {
  if (!headers || typeof headers !== "object") return;
  const entry = Object.entries(headers).find(([name]) => name.toLowerCase() === "message-id");
  if (typeof entry?.[1] === "string") return entry[1];
}

async function newsletterFeedForRecipients(toList: string[]): Promise<FeedRow | null> {
  const recipients = toList.filter(addr => typeof addr === "string").map(addr => {
    const trimmed = addr.trim();
    return trimmed.match(/<([^>]+)>/)?.[1] ?? trimmed;
  });
  const folded = recipients.map(addr => addr.toLowerCase());
  // Keep the historical indexed lookup, including legacy address formats and feed types.
  const exact = await queryOne<FeedRow & { recipient_position: number }>(
    `SELECT *, array_position($1::text[], newsletter_address) AS recipient_position
     FROM feeds WHERE newsletter_address = ANY($1::text[]) ORDER BY recipient_position LIMIT 1`,
    [folded],
  );
  const earlier = exact ? recipients.slice(0, exact.recipient_position - 1) : recipients;

  // Compare domains without changing the stored local part. For each recipient,
  // try its original local part before the case-folded spelling used by older callers.
  const mailboxes = earlier.filter(addr => addr.includes("@")).flatMap(addr => [addr, addr.toLowerCase()]);
  if (!mailboxes.length) return exact;
  const prefixes = mailboxes.map(addr => addr.slice(0, addr.lastIndexOf("@") + 1));
  const domainMatches = await queryRows<FeedRow>(
    `SELECT * FROM (
       SELECT f.* FROM unnest($1::text[], $2::text[]) WITH ORDINALITY AS r(address, local_prefix, position)
       JOIN feeds f ON lower(f.newsletter_address) = lower(r.address)
                   AND starts_with(f.newsletter_address, r.local_prefix)
       WHERE f.feed_type = 'newsletter'
       ORDER BY r.position FETCH FIRST ROW WITH TIES
     ) AS first_recipient LIMIT 2`,
    [mailboxes, prefixes],
  );
  if (domainMatches.length === 1) return domainMatches[0];
  if (exact || domainMatches.length) return exact;

  const localParts = folded.filter(addr => /^[^@\s<>]+@[^@\s<>]+$/.test(addr)).map(addr => addr.split("@")[0]);
  if (!localParts.length) return null;
  const migrated = await queryRows<FeedRow>(
    `SELECT * FROM feeds WHERE feed_type = 'newsletter'
       AND split_part(newsletter_address, '@', 1) = ANY($1::text[])
       AND newsletter_address ~ '^[^@[:space:]<>]+@[^@[:space:]<>]+$'
     LIMIT 2`,
    [localParts],
  );
  return migrated.length === 1 ? migrated[0] : null;
}

contentRoutes.post("/newsletter", async (c) => {
  let stage: "verify" | "resolve-source" | "load-content" | "persist" = "verify";
  try {
    const rawBody = await c.req.text();
    const svixHeaders = {
      "svix-id": c.req.header("svix-id") ?? "",
      "svix-timestamp": c.req.header("svix-timestamp") ?? "",
      "svix-signature": c.req.header("svix-signature") ?? "",
    };

    // Svix webhook signature verification
    const { Webhook } = await import("svix");
    const webhookSecret = await getSecret("RESEND_WEBHOOK_SECRET");
    try {
      new Webhook(webhookSecret).verify(rawBody, svixHeaders);
    } catch {
      console.error("Webhook signature verification failed");
      return c.json({ error: "Unauthorized" }, 401);
    }

    stage = "resolve-source";
    const payload = JSON.parse(rawBody);
    const emailData = payload.data || payload;

    const {
      email_id: emailId,
      from: fromEmail,
      to: toAddresses,
      subject,
      created_at: emailDate,
    } = emailData;

    const toList: string[] = Array.isArray(toAddresses)
      ? toAddresses
      : typeof toAddresses === "string"
        ? [toAddresses]
        : [];

    if (toList.length === 0) {
      return c.json({ error: "No recipient" }, 400);
    }

    const feed = await newsletterFeedForRecipients(toList);
    if (!feed) {
      console.warn("Newsletter delivery did not match a source");
      return c.json({ error: "No matching feed" }, 404);
    }

    // ACK without downloading/storing new mail; the publisher subscription is unchanged.
    if (isSourceStopped(feed)) return c.json({ success: true, skipped: true, reason: "Source stopped" });

    // Fetch email content from Resend API
    stage = "load-content";
    let htmlBody = "";
    let textBody = "";

    const profile = await queryOne(
      `SELECT preferences FROM profiles WHERE user_id = $1`,
      [feed.user_id],
    );
    const savedResendKey = (profile?.preferences)?.newsletter_config?.resend_api_key;
    const customResendKey = typeof savedResendKey === "string" ? await decryptProviderKey(feed.user_id, "newsletter_config.resend_api_key", savedResendKey) : undefined;
    const resendApiKey = customResendKey || await getSecret("RESEND_API_KEY");

    let contentUnavailable = false;
    let emailHeaders: Record<string, string> | null = null;
    let messageId: string | null = null;

    if (emailId && resendApiKey) {
      try {
        const contentRes = await fetch(`https://api.resend.com/emails/receiving/${emailId}`, {
          headers: { Authorization: `Bearer ${resendApiKey}` },
        });
        if (contentRes.ok) {
          const emailContent = (await contentRes.json());
          htmlBody = emailContent.html || "";
          textBody = emailContent.text || "";
          // Extract headers if available
          if (emailContent.headers && typeof emailContent.headers === "object") {
            emailHeaders = emailContent.headers;
            messageId = headerMessageId(emailHeaders) || null;
          }
          // Resend also provides message_id at top level sometimes
          if (!messageId && emailContent.message_id) messageId = emailContent.message_id;
        } else {
          contentUnavailable = true;
          console.warn("Newsletter content fetch failed", { status: contentRes.status });
        }
      } catch {
        contentUnavailable = true;
        console.warn("Newsletter content fetch or decoding failed");
      }
    } else {
      htmlBody = emailData.html || "";
      textBody = emailData.text || "";
    }

    let publishedAt: string;
    let useReceiptTime = true;
    try {
      const d = new Date(emailDate || new Date());
      useReceiptTime = !emailDate || isNaN(d.getTime());
      publishedAt = isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
    } catch {
      publishedAt = new Date().toISOString();
    }

    stage = "persist";
    const mailMessageId = messageId || emailData.message_id || headerMessageId(emailData.headers);
    const eventId = svixHeaders["svix-id"];
    const deliveryId = mailMessageId || emailId || eventId
      || digestParts(feed.id, subject || "", emailDate || "", htmlBody, textBody);
    const { routeMail } = await import("../adapterEngine/worker.js");
    const delivery = await routeMail(feed.user_id, feed.id, {
      contentUnavailable, observedAt: publishedAt, eventId, messageId: deliveryId,
      sender: fromEmail || "", subject: subject || "", html: htmlBody, text: textBody,
    });
    if (delivery === "queued") return c.json({ success: true, queued: true });
    if (delivery === "paused") return c.json({ success: true, skipped: true, reason: "Adapter binding paused" });
    if (useReceiptTime && delivery?.receivedAt && Number.isFinite(Date.parse(delivery.receivedAt))) {
      publishedAt = new Date(delivery.receivedAt).toISOString();
    }
    // Structured newsletter workers claim the queued row after webhook acknowledgement.
    if (newsletterFor(feed.feed_subtype)) {
      await query(
        `INSERT INTO newsletter_raw_emails (feed_id, user_id, subject, html_body, text_body, email_date, status, listing_count, message_id, headers, from_email, resend_email_id)
         VALUES ($1, $2, $3, $4, $5, $6, 'pending', 0, $7, $8, $9, $10)
         ON CONFLICT DO NOTHING`,
        [feed.id, feed.user_id, subject, htmlBody, textBody, publishedAt, messageId,
         emailHeaders ? JSON.stringify(emailHeaders) : null, fromEmail || null, emailId || null],
      );
      return c.json({ success: true, queued: true });
    }

    const prefix = `newsletter://${feed.id}/`;
    const keyKind = mailMessageId ? "message" : emailId ? "receiving" : eventId ? "event" : "content";
    const articleUrl = prefix + digestParts(keyKind, deliveryId);
    const previousRunUrl = delivery ? prefix + delivery.shadowRunId : null;
    const archiveMessageId = typeof mailMessageId === "string" && mailMessageId.length <= 1024 && !mailMessageId.includes("\0")
      ? mailMessageId : null;

    const content = htmlBody
      ? await sanitizeEmailHtml(htmlBody)
      : textBody
        ? `<div style="white-space: pre-wrap;">${escapeHtml(stripInvisibleUnicode(textBody))}</div>`
        : "<p>Empty email</p>";

    const articleTitle = stripInvisibleUnicode(subject || "Untitled Newsletter") || "Untitled Newsletter";
    const excerpt = htmlBody ? newsletterPreview(htmlBody) : truncatePreview(normalizePreviewText(textBody || ""));
    const imageUrl = htmlBody ? extractImageFromHtml(htmlBody) : null;

    // Keep a previously published URL when the archive or run identifies its article.
    const insertedArticle = await queryOne(
      `INSERT INTO articles (feed_id, user_id, title, excerpt, content, url, image_url, published_at, content_source)
       VALUES ($1, $2, $3, $4, $5, COALESCE(
         (SELECT a.url FROM newsletter_raw_emails r JOIN articles a
            ON a.id=r.article_id AND a.feed_id=r.feed_id AND a.user_id=r.user_id
          WHERE r.feed_id=$1 AND r.user_id=$2 AND (r.message_id=$9 OR r.resend_email_id=$10)
            AND a.content_source='newsletter'
          ORDER BY r.created_at,r.id LIMIT 1),
         (SELECT url FROM articles WHERE user_id=$2 AND feed_id=$1 AND url=$11 AND content_source='newsletter'),
         $6), $7, $8, 'newsletter')
       ON CONFLICT (user_id, url) DO UPDATE SET title = EXCLUDED.title, content = EXCLUDED.content
       RETURNING id, published_at`,
      [feed.id, feed.user_id, articleTitle, excerpt, content, articleUrl, imageUrl, publishedAt,
        archiveMessageId, emailId || null, previousRunUrl],
    );

    // Store raw email for all newsletters (for future reprocessing / deduplication)
    try {
      await query(
        `INSERT INTO newsletter_raw_emails (feed_id, article_id, user_id, subject, html_body, text_body, email_date, status, listing_count, message_id, headers, from_email, resend_email_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'done', $8, $9, $10, $11, $12)
         ON CONFLICT DO NOTHING`,
        [feed.id, insertedArticle.id, feed.user_id, subject, htmlBody, textBody, insertedArticle.published_at, 0,
         archiveMessageId, emailHeaders ? JSON.stringify(emailHeaders) : null, fromEmail || null, emailId || null],
      );
    } catch {
      console.warn("Newsletter recovery copy could not be stored");
    }

    return c.json({ success: true, title: articleTitle });
  } catch {
    // SQL, JSON and provider exceptions may contain mail content or credentials.
    // Keep the failed stage in the existing operational alert pipeline.
    await logError({ functionName: "process-newsletter", message: "Newsletter processing failed", details: { stage } });
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

function validRun(id: string, generation: number) {
  return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) &&
    Number.isInteger(generation) && generation >= 1 && generation <= 2147483647;
}
contentRoutes.post("/adapter-engine/runs/:id/reprocess", requireAuth, async c => {
  const owner = c.get("userId");
  if (!owner || c.get("isCron") || internalRequestOwner(c.req.raw))
    return c.json({ error: "An authenticated owner session is required" }, 403);
  const id = c.req.param("id");
  const generation = Number(c.req.query("generation"));
  if (!validRun(id, generation))
    return c.json({ error: "Invalid run or generation" }, 400);
  const { reprocessRun } = await import("../adapterEngine/reprocess.js");
  try {
    if (!await reprocessRun(owner, id, generation)) return c.json({ error: "Run unavailable for replay" }, 409);
    return c.json({ queued: true }, 202);
  } catch (error) {
    const { RunFailure } = await import("../adapterEngine/failures.js");
    if (error instanceof RunFailure && error.category === "rate_limit") return c.json({ error: "Replay rate limit reached" }, 429);
    return c.json({ error: "Could not queue replay" }, 500);
  }
});

contentRoutes.post("/adapter-engine/process-next", requireCron, async c => {
  const { processNextRun } = await import("../adapterEngine/worker.js");
  const id = c.req.query("repairRun");
  const generation = Number(c.req.query("generation"));
  if ((id !== undefined || c.req.query("generation") !== undefined) && !validRun(id ?? "", generation))
    return c.json({ error: "Invalid run or generation" }, 400);
  try { return c.json(await processNextRun(id ? { id, generation } : undefined)); }
  catch { return c.json({ error: "Adapter queue processing failed" }, 500); }
});

/* ═══════════════════════════════════════════════════════════════════════════
   PROCESS NOTES IMPORT (authenticated)
   ═══════════════════════════════════════════════════════════════════════════ */

const MIME_MAP: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", pdf: "application/pdf",
};

function isAttachment(filename: string): boolean {
  if (filename.startsWith("._") || filename === ".DS_Store") return false;
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  return ext in MIME_MAP;
}

function isNote(filename: string): boolean {
  if (filename.startsWith("._") || filename.startsWith(".")) return false;
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  return ext === "md" || ext === "markdown" || ext === "txt";
}

function sanitizeText(text: string): string {
  return text.replaceAll("\0", "").replace(/[\uD800-\uDFFF]/g, "").replace(/\\u0000/g, "");
}

function stripBase64Images(text: string): string {
  return text.replace(/!\[([^\]]*)\]\(data:[^;]+;base64,[^)]{0,2000000}\)/g, "![$1]([embedded image removed])");
}

function rewriteAttachmentRefs(text: string, pathMap: Map<string, string>): string {
  return text.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (match, alt, src) => {
    const basename = src.split("/").pop() ?? src;
    const storagePath = pathMap.get(basename) ?? pathMap.get(src);
    return storagePath ? `![${alt}](attachment://note-attachments/${storagePath})` : match;
  });
}

function extractTitle(filename: string, text: string): string {
  const lines = text.trim().split("\n");
  const firstLine = lines[0].replace(/^#+\s*/, "").trim();
  return firstLine || filename.replace(/\.[^.]+$/, "");
}

const MAX_CONTENT = 200_000;

async function flushNoteBatch(batch: unknown[][]): Promise<number> {
  if (batch.length === 0) return 0;
  const values: unknown[] = [];
  const placeholders: string[] = [];
  let idx = 1;
  for (const row of batch) {
    placeholders.push(`($${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++})`);
    values.push(...row);
  }
  await query(
    `INSERT INTO articles (user_id, feed_id, title, content, excerpt, url, content_source, is_read, is_starred, note_folder)
     VALUES ${placeholders.join(", ")}`,
    values,
  );
  return batch.length;
}

contentRoutes.post("/notes", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const { storagePath, feedId, folder = null } = await c.req.json();

    if (!storagePath || !feedId) {
      return c.json({ error: "Missing storagePath or feedId" }, 400);
    }

    if (!storagePath.startsWith(`${userId}/`)) {
      return c.json({ error: "Unauthorized" }, 403);
    }

    const feedCheck = await queryOne(
      `SELECT id FROM feeds WHERE id = $1 AND user_id = $2`,
      [feedId, userId],
    );
    if (!feedCheck) return c.json({ error: "Unauthorized" }, 403);

    // Download from GCS
    const { Storage } = await import("@google-cloud/storage");
    const storage = new Storage();
    const bucket = storage.bucket(storageBuckets.imports());
    const [fileBuffer] = await bucket.file(storagePath).download();

    const ext = storagePath.split(".").pop()?.toLowerCase();
    let imported = 0;
    let total = 0;

    if (ext === "zip") {
      const JSZip = (await import("jszip")).default;
      const zip = await JSZip.loadAsync(fileBuffer);

      const sessionId = randomUUID();
      const attachmentPrefix = `${userId}/${sessionId}`;
      const pathMap = new Map<string, string>();

      const attachmentBucket = storage.bucket(storageBuckets.attachments());

      for (const [path, entry] of Object.entries(zip.files)) {
        if (entry.dir) continue;
        const filename = path.split("/").pop() ?? path;
        if (!isAttachment(filename)) continue;

        const fileExt = filename.split(".").pop()!.toLowerCase();
        const mimeType = MIME_MAP[fileExt] ?? "application/octet-stream";
        const destPath = `${attachmentPrefix}/${filename}`;

        try {
          const bytes = await entry.async("nodebuffer") as Buffer;
          await attachmentBucket.file(destPath).save(bytes, { contentType: mimeType });
          pathMap.set(filename, destPath);
        } catch (e: unknown) {
          console.error(`Failed to upload attachment ${filename}:`, (e as Error).message);
        }
      }

      console.log(`Uploaded ${pathMap.size} attachments, processing notes\u2026`);

      const BATCH_SIZE = 10;
      let batch: unknown[][] = [];

      for (const [path, entry] of Object.entries(zip.files)) {
        if (entry.dir) continue;
        const filename = path.split("/").pop() ?? path;
        if (!isNote(filename)) continue;

        const rawText = await entry.async("text") as string;
        if (!rawText.trim()) continue;

        let text = rewriteAttachmentRefs(rawText, pathMap);
        text = stripBase64Images(text);
        text = sanitizeText(text);

        const title = extractTitle(filename, text);
        const truncated = text.slice(0, MAX_CONTENT);

        batch.push([
          userId, feedId, title.slice(0, 500), truncated,
          truncatePreview(normalizePreviewText(truncated.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/#+\s*/g, ""))),
          `note://${randomUUID()}`, "note", false, false, folder,
        ]);
        total++;

        if (batch.length >= BATCH_SIZE) {
          imported += await flushNoteBatch(batch);
          batch = [];
        }
      }

      imported += await flushNoteBatch(batch);
    } else if (isNote(storagePath)) {
      let text = fileBuffer.toString("utf-8");
      text = stripBase64Images(text);
      text = sanitizeText(text);

      if (text.trim()) {
        const filename = storagePath.split("/").pop() ?? storagePath;
        const title = extractTitle(filename, text);
        const truncated = text.slice(0, MAX_CONTENT);
        total = 1;
        imported = await flushNoteBatch([[
          userId, feedId, title.slice(0, 500), truncated,
          truncatePreview(normalizePreviewText(truncated.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/#+\s*/g, ""))),
          `note://${randomUUID()}`, "note", false, false, folder,
        ]]);
      }
    } else {
      return c.json({ error: "Unsupported file type: " + ext }, 400);
    }

    // Clean up import file
    await bucket.file(storagePath).delete().catch(() => {});

    return c.json({ imported, total });
  } catch (err: unknown) {
    console.error("process-notes-import error:", err);
    return c.json({ error: (err as Error).message || "Unknown error" }, 500);
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   PROCESS PDF IMPORT (authenticated)
   ═══════════════════════════════════════════════════════════════════════════ */

contentRoutes.post("/pdf", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const { storagePath, feedId, folder } = await c.req.json();

    if (typeof storagePath !== "string" || typeof feedId !== "string" || !storagePath || !feedId) {
      return c.json({ error: "storagePath and feedId required" }, 400);
    }

    if (!storagePath.startsWith(`${userId}/`) || /(^|\/)\.\.(\/|$)|\\|\0/.test(storagePath)) {
      return c.json({ error: "Unauthorized" }, 403);
    }

    const feedCheck = await queryOne(
      `SELECT id FROM feeds WHERE id = $1 AND user_id = $2`,
      [feedId, userId],
    );
    if (!feedCheck) return c.json({ error: "Unauthorized" }, 403);

    // Download PDF from GCS with a hard byte bound before base64 encoding
    const { Storage } = await import("@google-cloud/storage");
    const storage = new Storage();
    const bucket = storage.bucket(storageBuckets.imports());
    let fileBuffer: Buffer;
    try {
      fileBuffer = await readPrivateObject(bucket.file(storagePath), MAX_PDF_IMPORT_BYTES);
    } catch (e: unknown) {
      if ((e as Error)?.message === "Private file exceeds its size limit") {
        return c.json({
          error: `PDF exceeds the ${MAX_PDF_IMPORT_BYTES / (1024 * 1024)} MB import limit. Use publication analysis or attach the PDF directly for larger files.`,
        }, 413);
      }
      throw e;
    }

    const base64 = fileBuffer.toString("base64");
    const rawFileName = storagePath.split("/").pop() || "document.pdf";
    const cleanFileName = rawFileName.replace(/^\d{13}-/, "");
    const noteTitle = cleanFileName.replace(/\.pdf$/i, "");
    const noteId = randomUUID();

    // Load user's custom prompt + model
    const prefs = await getUserPrefs(userId);
    const model = getModelPreference(prefs, "pdf_import");
    const prompt = prefs.custom_prompts?.pdf_import?.trim() || DEFAULT_FEATURE_PROMPTS.pdf_import;

    // Provider-agnostic: callLLM attaches the PDF as an inlineData part on
    // Gemini or a `file` content part on OpenRouter (verified 2026-08-02 —
    // even a text-only model read the document correctly), and owns key
    // resolution, the tripwire, caps and usage recording.
    let markdown = "";
    try {
      const r = await callLLM({
        model,
        userId,
        feature: "pdf-import",
        system: UNTRUSTED_DATA_RULE,
        files: [{ filename: cleanFileName, mimeType: "application/pdf", dataBase64: base64 }],
        messages: [{ role: "user", content: prompt }],
      });
      markdown = r.text;
    } catch (e: unknown) {
      const mapped = asLLMErrorResponse(e);
      if (mapped) return c.json({ error: mapped.error }, mapped.status);
      console.error("pdf-import LLM error:", (e as Error)?.message || e);
      await logError("pdf-import", e);
      return c.json({ error: "The AI could not read this PDF. Please try again." }, 500);
    }
    if (!markdown) {
      console.error(`pdf-import EMPTY (model ${model}) for ${storagePath}`);
      await logError("pdf-import", new Error(`Empty PDF import result on ${model}`));
      return c.json({ error: "The AI returned no content for this PDF." }, 500);
    }

    const safeMarkdown = stripNoteAttachmentComments(markdown);

    // Save original PDF to attachments bucket
    const attachmentBucket = storage.bucket(storageBuckets.attachments());
    const attachmentPath = `${userId}/${noteId}/${cleanFileName}`;
    const attachments: NoteAttachment[] = [];

    try {
      await attachmentBucket.file(attachmentPath).save(fileBuffer, {
        contentType: "application/pdf",
      });
      attachments.push({
        name: cleanFileName,
        path: attachmentPath,
        size: fileBuffer.length,
        mimeType: "application/pdf",
      });
    } catch (e: unknown) {
      console.warn("PDF attachment upload failed:", (e as Error).message);
    }

    const fullContent = serializeNoteAttachments(safeMarkdown, attachments);

    await query(
      `INSERT INTO articles (id, user_id, feed_id, title, content, excerpt, url, content_source, is_read, is_starred, note_folder)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'note', false, false, $8)`,
      [
        noteId, userId, feedId, noteTitle, fullContent,
        truncatePreview(normalizePreviewText(safeMarkdown.replace(/[#*`>[\]]/g, ""))),
        `note://${noteId}`, folder || null,
      ],
    );

    // Clean up temp import file
    await bucket.file(storagePath).delete().catch(() => {});

    return c.json({ imported: 1, title: noteTitle });
  } catch (err: unknown) {
    console.error("process-pdf-import error:", err);
    return c.json({ error: (err as Error).message || "Unknown error" }, 500);
  }
});

for (const adapter of adapters) adapter.contentRoutes?.(contentRoutes, { requireAuth, requireCron });
