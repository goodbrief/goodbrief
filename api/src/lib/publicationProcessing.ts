import { storageBuckets } from "./storageBuckets.js";
import type { UserPreferences } from "./userPreferences.js";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { openPdf, PdfOutputTooLarge } from "./pdfWorker.js";
import { withAttachmentWork } from "./attachmentWork.js";
import { readPrivateObject } from "./boundedStorage.js";
import { callLLM } from "./llm.js";
import { getModelPreference } from "./aiModels.js";
import { DEFAULT_FEATURE_PROMPTS } from "./featurePrompts.js";
import { query, queryOne } from "./db.js";
import { logError } from "./errorLogger.js";
import { processingFailureReason, reportProcessingFailure, resolveProcessingFailure } from "./processingFailures.js";
import { resolvePublicationAdapter } from "./publicationSources.js";
import { normalizePreviewText, truncatePreview } from "./previewText.js";
import { UNTRUSTED_DATA_RULE } from "./promptFence.js";

const MAX_PDF_BYTES = 100 * 1024 * 1024;
const PAGES_PER_CHUNK = 14;
// A healthy chunk call completes well inside this window, and updated_at is
// refreshed after every completed chunk. Recover promptly when a Cloud Run
// rollout or instance termination interrupts an otherwise valid long job.
export const PUBLICATION_STALE_AFTER_SQL = "30 minutes";
// Keep the raw PDF below the common inline-request ceiling after base64 and
// JSON overhead. Page count alone is not enough for image-heavy magazines.
const MAX_CHUNK_BYTES = 12 * 1024 * 1024;
export const MAX_PUBLICATION_CHUNKS = 30;

export class PublicationInputBudgetError extends Error {
  constructor(detail: string) {
    super(`Publication analysis could not be prepared safely: ${detail}`);
    this.name = "PublicationInputBudgetError";
  }
}

export interface PublicationSummary {
  issue_title: string;
  issue_label: string;
  executive_summary: string;
  key_metrics: Array<{ label: string; value: string; context: string; page: string }>;
  dossier: { title: string; thesis: string; chapters: Array<{ title: string; pages: string; summary: string; key_points: string[] }> };
  sections: Array<{ title: string; section_type: string; pages: string; summary: string; key_points: string[] }>;
  highlighted_companies: Array<{ name: string; ticker: string; context: string; investment_case: string; risks: string; pages: string }>;
  visual_findings: Array<{ title: string; visual_type: string; pages: string; evidence: string; takeaway: string }>;
  bottom_line: string;
}

export const PUBLICATION_SUMMARY_SCHEMA = {
  type: "object",
  properties: {
    issue_title: { type: "string" },
    issue_label: { type: "string" },
    executive_summary: { type: "string" },
    key_metrics: { type: "array", items: { type: "object", properties: {
      label: { type: "string" }, value: { type: "string" }, context: { type: "string" }, page: { type: "string" },
    }, required: ["label", "value", "context", "page"] } },
    dossier: { type: "object", properties: {
      title: { type: "string" }, thesis: { type: "string" },
      chapters: { type: "array", items: { type: "object", properties: {
        title: { type: "string" }, pages: { type: "string" }, summary: { type: "string" },
        key_points: { type: "array", items: { type: "string" } },
      }, required: ["title", "pages", "summary", "key_points"] } },
    }, required: ["title", "thesis", "chapters"] },
    sections: { type: "array", items: { type: "object", properties: {
      title: { type: "string" }, section_type: { type: "string" }, pages: { type: "string" },
      summary: { type: "string" }, key_points: { type: "array", items: { type: "string" } },
    }, required: ["title", "section_type", "pages", "summary", "key_points"] } },
    highlighted_companies: { type: "array", items: { type: "object", properties: {
      name: { type: "string" }, ticker: { type: "string" }, context: { type: "string" },
      investment_case: { type: "string" }, risks: { type: "string" }, pages: { type: "string" },
    }, required: ["name", "ticker", "context", "investment_case", "risks", "pages"] } },
    visual_findings: { type: "array", items: { type: "object", properties: {
      title: { type: "string" }, visual_type: { type: "string" }, pages: { type: "string" },
      evidence: { type: "string" }, takeaway: { type: "string" },
    }, required: ["title", "visual_type", "pages", "evidence", "takeaway"] } },
    bottom_line: { type: "string" },
  },
  required: ["issue_title", "issue_label", "executive_summary", "key_metrics", "dossier", "sections", "highlighted_companies", "visual_findings", "bottom_line"],
} as const;

export function resolvePublicationAIConfig(
  preferences: UserPreferences,
  sourceUrl: string,
  extractionConfig: { publication_model?: string; publication_prompt?: string; [key: string]: unknown } | null | undefined,
): { model: string; basePrompt: string; sourcePrompt?: string } {
  const config = extractionConfig || {};
  const adapter = resolvePublicationAdapter(sourceUrl, config.publication_adapter);
  return {
    model: config.publication_model?.trim() || getModelPreference(preferences, "publication_summary"),
    basePrompt: preferences?.custom_prompts?.publication_summary?.trim() || DEFAULT_FEATURE_PROMPTS.publication_summary,
    sourcePrompt: config.publication_prompt?.trim() || adapter.defaultPrompt?.trim() || undefined,
  };
}

function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]!);
}

function list(items: string[]): string {
  return items?.length ? `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>` : "";
}

/** A compact HTML twin for scheduled recaps, article chat, exports, and any
 * client that has not opted into the richer publication JSON renderer. */
export function publicationSummaryHtml(summary: PublicationSummary): string {
  const metrics = summary.key_metrics?.length
    ? `<h2>Key figures</h2><table><thead><tr><th>Metric</th><th>Value</th><th>Context</th><th>Page</th></tr></thead><tbody>${summary.key_metrics.map((m) => `<tr><td>${escapeHtml(m.label)}</td><td><strong>${escapeHtml(m.value)}</strong></td><td>${escapeHtml(m.context)}</td><td>${escapeHtml(m.page)}</td></tr>`).join("")}</tbody></table>`
    : "";
  const dossier = summary.dossier?.title
    ? `<h2>${escapeHtml(summary.dossier.title)}</h2><p>${escapeHtml(summary.dossier.thesis)}</p>${(summary.dossier.chapters || []).map((chapter) => `<h3>${escapeHtml(chapter.title)} <small>${escapeHtml(chapter.pages)}</small></h3><p>${escapeHtml(chapter.summary)}</p>${list(chapter.key_points)}`).join("")}`
    : "";
  const sections = (summary.sections || []).map((section) => `<h2>${escapeHtml(section.title)}</h2><p><small>${escapeHtml(section.section_type)} · ${escapeHtml(section.pages)}</small></p><p>${escapeHtml(section.summary)}</p>${list(section.key_points)}`).join("");
  const companies = summary.highlighted_companies?.length
    ? `<h2>Highlighted companies</h2>${summary.highlighted_companies.map((company) => `<h3>${escapeHtml(company.name)}${company.ticker ? ` <small>${escapeHtml(company.ticker)}</small>` : ""}</h3><p>${escapeHtml(company.context)}</p><p><strong>Case:</strong> ${escapeHtml(company.investment_case)}</p><p><strong>Risks:</strong> ${escapeHtml(company.risks)} <small>${escapeHtml(company.pages)}</small></p>`).join("")}`
    : "";
  const visuals = summary.visual_findings?.length
    ? `<h2>Tables, charts and graphics</h2>${summary.visual_findings.map((visual) => `<h3>${escapeHtml(visual.title)}</h3><p><small>${escapeHtml(visual.visual_type)} · ${escapeHtml(visual.pages)}</small></p><p>${escapeHtml(visual.evidence)}</p><p><strong>Takeaway:</strong> ${escapeHtml(visual.takeaway)}</p>`).join("")}`
    : "";
  return `<h2>Issue overview</h2><p>${escapeHtml(summary.executive_summary)}</p>${metrics}${dossier}${sections}${companies}${visuals}<h2>Bottom line</h2><p>${escapeHtml(summary.bottom_line)}</p>`;
}

export async function pdfChunks(processor: Pick<Awaited<ReturnType<typeof openPdf>>, "binary">, sourcePath: string, sourceBytes: number, pageCount: number, workDir: string): Promise<Array<{ path: string; pages: string }>> {
  if (pageCount <= PAGES_PER_CHUNK && sourceBytes <= MAX_CHUNK_BYTES)
    return [{ path: sourcePath, pages: `1-${pageCount}` }];
  const chunks: Array<{ path: string; pages: string }> = [];
  let total = 0;
  const assertChunkBudget = () => {
    if (chunks.length >= MAX_PUBLICATION_CHUNKS) {
      throw new PublicationInputBudgetError(
        `document exceeds the ${MAX_PUBLICATION_CHUNKS}-chunk visual analysis limit; split the PDF or use native text indexing and OCR`,
      );
    }
  };
  const append = async (first: number, last: number): Promise<void> => {
    assertChunkBudget();
    let bytes: Buffer;
    try { bytes = await processor.binary("slice", first, last); }
    catch (error) {
      if (!(error instanceof PdfOutputTooLarge) || first === last) throw error;
      const middle = Math.floor((first + last) / 2);
      await append(first, middle); await append(middle + 1, last); return;
    }
    assertChunkBudget();
    total += bytes.length;
    if (total > 200 * 1024 * 1024) throw new Error("Expanded publication exceeds the processing limit");
    const path = join(workDir, `chunk-${first}-${last}.pdf`);
    await writeFile(path, bytes, { mode: 0o600 });
    chunks.push({ path, pages: `${first}-${last}` });
  };
  for (let first = 1; first <= pageCount; first += PAGES_PER_CHUNK)
    await append(first, Math.min(pageCount, first + PAGES_PER_CHUNK - 1));
  return chunks;
}

function parseJson(text: string): PublicationSummary {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const parsed = JSON.parse(cleaned);
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.sections)) {
    throw new Error("Publication analysis returned an invalid structured result");
  }
  return parsed as PublicationSummary;
}

export async function processPublicationIssue(articleId: string, userId: string, opts?: { interactive?: boolean }): Promise<PublicationSummary> {
  const issue = await queryOne(
    `SELECT pi.*, a.title AS article_title, f.title AS publication_title, f.url AS publication_source_url, f.extraction_config,
            p.preferences
       FROM publication_issues pi
       JOIN articles a ON a.id = pi.article_id AND a.user_id = pi.user_id
       JOIN feeds f ON f.id = pi.feed_id
       JOIN profiles p ON p.user_id = pi.user_id
      WHERE pi.article_id = $1 AND pi.user_id = $2`,
    [articleId, userId],
  );
  if (!issue) throw new Error("Publication issue not found");
  const claimed = await queryOne(
    `UPDATE publication_issues
        SET status = 'extracting', error = NULL, updated_at = now()
      WHERE article_id = $1 AND user_id = $2
        AND (
          status IN ('pending', 'failed')
          OR (status IN ('extracting', 'summarizing') AND updated_at < now() - interval '${PUBLICATION_STALE_AFTER_SQL}')
        )
      RETURNING article_id`,
    [articleId, userId],
  );
  if (!claimed) throw new Error("Publication issue is already being processed or complete");
  const workDir = await mkdtemp(join(tmpdir(), "goodbrief-publication-"));
  const pdfPath = join(workDir, basename(issue.file_name || "issue.pdf"));
  let processor: Awaited<ReturnType<typeof openPdf>> | undefined;
  try {
    const { pageCount, text, chunks } = await withAttachmentWork(MAX_PDF_BYTES, async () => {
    const { Storage } = await import("@google-cloud/storage");
    const storage = new Storage();
    const bucket = storage.bucket(storageBuckets.attachments());
    const pdf = await readPrivateObject(bucket.file(issue.storage_path), MAX_PDF_BYTES);
    await writeFile(pdfPath, pdf);
    processor = await openPdf(pdf);
    const { pageCount, text } = await processor.inspect();
    const chunks = await pdfChunks(processor, pdfPath, pdf.length, pageCount, workDir);
    await processor.close();
    return { pageCount, text, chunks };
    });
    await query(
      `UPDATE articles SET content = $1, excerpt = COALESCE(NULLIF(excerpt, ''), $2) WHERE id = $3 AND user_id = $4`,
      [text, truncatePreview(normalizePreviewText(text), 300), articleId, userId],
    );
    await query(`UPDATE publication_issues SET page_count = $1, status = 'summarizing', updated_at = now() WHERE article_id = $2`, [pageCount || null, articleId]);

    const prefs = issue.preferences || {};
    const { model, basePrompt, sourcePrompt } = resolvePublicationAIConfig(
      prefs,
      issue.publication_source_url || "",
      issue.extraction_config,
    );
    const outputLanguage = prefs.recap_output_language?.trim() || "the publication's language";
    const notes: string[] = [];
    console.log(`[publication] ${articleId}: ${pageCount} pages split into ${chunks.length} visual-analysis chunk(s)`);
    for (const chunk of chunks) {
      const bytes = await readFile(chunk.path);
      const response = await callLLM({
        model,
        userId,
        feature: "publication-summary",
        system: UNTRUSTED_DATA_RULE,
        executionMode: opts?.interactive ? "interactive" : "automatic",
        files: [{ filename: `${issue.file_name} pages ${chunk.pages}.pdf`, mimeType: "application/pdf", dataBase64: bytes.toString("base64") }],
        maxTokens: 12000,
        messages: [{ role: "user", content: `${basePrompt}\n\nThis is source-PDF page range ${chunk.pages}. Produce exhaustive, page-referenced analysis notes for the final issue synthesis. Inspect every table, chart, infographic, diagram, caption and image; copy exact numeric values with units and periods. Do not merely transcribe prose.\n\n${sourcePrompt ? `SOURCE-SPECIFIC INSTRUCTIONS:\n${sourcePrompt}\n\n` : ""}Write in ${outputLanguage}.` }],
      });
      if (!response.text.trim()) throw new Error(`No analysis returned for pages ${chunk.pages}`);
      notes.push(`--- SOURCE PDF PAGES ${chunk.pages} ---\n${response.text}`);
      await query(
        `UPDATE publication_issues SET updated_at = now() WHERE article_id = $1 AND user_id = $2 AND status = 'summarizing'`,
        [articleId, userId],
      );
      console.log(`[publication] ${articleId}: visual analysis complete for pages ${chunk.pages}`);
    }
    console.log(`[publication] ${articleId}: synthesizing ${notes.length} page-range analyses`);
    const synthesis = await callLLM({
      model,
      userId,
      feature: "publication-summary",
      system: UNTRUSTED_DATA_RULE,
      executionMode: opts?.interactive ? "interactive" : "automatic",
      responseSchema: PUBLICATION_SUMMARY_SCHEMA,
      maxTokens: 16000,
      messages: [{ role: "user", content: `${basePrompt}\n\nCreate the final structured issue brief from the exhaustive page-range notes below. Cover every substantive article and recurring section. Do not lose tables, charts, figures, companies, risks, units, time periods, or page references. Do not invent facts absent from the notes.\n\nPublication: ${issue.publication_title}\nIssue: ${issue.issue_number || "unknown"}\nOutput language: ${outputLanguage}\n${sourcePrompt ? `\nSOURCE-SPECIFIC INSTRUCTIONS:\n${sourcePrompt}\n` : ""}\n${notes.join("\n\n")}` }],
    });
    const summary = parseJson(synthesis.text);
    const html = publicationSummaryHtml(summary);
    await query(
      `WITH completed AS (UPDATE publication_issues
          SET status = 'complete', summary_json = $1::jsonb, error = NULL,
              processed_at = now(), updated_at = now(), page_count = $2
        WHERE article_id = $3 AND user_id = $4 RETURNING article_id,user_id)
       UPDATE articles a SET ai_summary=$5, excerpt=$6, recap_ready_at=now()
         FROM completed c WHERE a.id=c.article_id AND a.user_id=c.user_id`,
      [JSON.stringify(summary), pageCount || null, articleId, userId,
        html, truncatePreview(normalizePreviewText(summary.executive_summary), 500)],
    );
    await resolveProcessingFailure(userId, `publication:${articleId}`);
    return summary;
  } catch (error: unknown) {
    await query(
      `UPDATE publication_issues SET status = 'failed', error = $1, updated_at = now() WHERE article_id = $2 AND user_id = $3`,
      [processingFailureReason(error), articleId, userId],
    ).catch(() => undefined);
    await logError({ source: opts?.interactive ? "api" : "cron", functionName: "publication-summary", userId, message: (error as Error)?.message || String(error), error, details: { article_id: articleId } });
    await reportProcessingFailure({ userId, job: `publication:${articleId}`, articleId,
      title: issue.article_title || issue.publication_title, stage: "PDF issue analysis and summary",
      error, automatic: opts?.interactive === false,
      outcome: error instanceof PublicationInputBudgetError ? "stopped" : "retrying" });
    throw error;
  } finally {
    await processor?.close().catch(() => undefined);
    await rm(workDir, { recursive: true, force: true });
  }
}
