import { articleFeedPredicate } from "../adapters/registry.js";
import { Hono } from "hono";
import { loadXStoryPosts, XStoryPostsError } from "../lib/xStoryPosts.js";
import { articleListSql } from "../lib/articleListSql.js";
import { queryRows as boundedRows, ReadBudgetError, ReadAbortedError } from "../lib/boundedReadDb.js";
import { cancellableReadRows, type ReadStageTimings } from "../lib/cancellableReadDb.js";
import { chronologicalSearchSql, lightChronologicalSearchSql, searchMatchesSql, headlineParts } from "../lib/articleSearch.js";
import { attachmentEvidence } from "../lib/attachmentPreview.js";
import { requireAuth, requireCron } from "../middleware/auth.js";
import { query, queryOne, queryRows } from "../lib/db.js";
import { logError } from "../lib/errorLogger.js";
import { getModelPref, getUserPrefs } from "../lib/gemini.js";
import { LLMKeyRequiredError } from "../lib/llmCredentials.js";
import { asLLMErrorResponse } from "../lib/llmErrors.js";
import { callLLM, callLLMStream } from "../lib/llm.js";
import { fetchReadableArticle, evaluateReadable, htmlToText, type ExtractionConfig } from "../lib/articleExtract.js";
import { escapeHtml, safeExternalUrl } from "../lib/html.js";
import { sanitizeEmailHtml } from "../lib/emailHtml.js";
import { htmlPreview } from "../lib/htmlPreview.js";
import {
  fenceUntrustedData,
  prependUntrustedContext,
  sanitizePromptField,
  withUntrustedSystemRule,
} from "../lib/promptFence.js";
import { XKeyRequiredError } from "../lib/xCredentials.js";
import {
  MAX_ARTICLE_CHAT_CONTEXT_CHARS,
  MAX_FACT_CHECK_RAW_CHARS,
  MAX_FACT_CHECK_TEXT_CHARS,
  MAX_FACT_CHECK_TITLE_CHARS,
  MAX_FACT_CHECK_URL_CHARS,
  validateChatMessages,
} from "../lib/llmInputBounds.js";

type ArticleRepairResult = { id: string; host?: string; src?: string; outcome?: string; len?: number; old?: number; err?: string };

export const articlesRoutes = new Hono();

/* ─── Backfill full article content (cron/operator batch) ────────────────────
   One-off/maintenance: fetch the ORIGINAL article for tagged + bookmarked
   rows whose content is a teaser or an AI summary, via the same
   fetchReadableArticle gate as sync hydration and on-open fetch. NO LLM —
   pages that fail the gate keep their existing content. Keyset-paged
   (after_id) so a local driver loops until done; per-row outcomes let the
   driver aggregate which domains need extraction tweaks. */
articlesRoutes.post("/backfill-full-content", requireCron, async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const targetUserId = String(body.user_id || "");
    if (!targetUserId) return c.json({ error: "user_id required" }, 400);
    const limit = Math.min(Math.max(Number(body.limit) || 30, 1), 60);
    const afterId = body.after_id ? String(body.after_id) : null;
    const dryRun = body.dry_run === true;

    // Direct-ingest mode: the caller (a local driver on a residential IP)
    // fetched the page HTML itself — for hosts that block datacenter egress
    // (TechCrunch). Same gate + replacement rules; no server-side fetch.
    if (Array.isArray(body.ingest)) {
      const items = body.ingest.slice(0, 5);
      const results: ArticleRepairResult[] = [];
      for (const it of items) {
        const id = String(it.id || "");
        const html = String(it.html || "").slice(0, 1_500_000);
        const row = await queryOne(
          `SELECT a.id, a.url, a.content_source, length(COALESCE(a.content,'')) AS content_len
           FROM articles a WHERE a.id = $1 AND a.user_id = $2`,
          [id, targetUserId],
        );
        if (!row) { results.push({ id, outcome: "not_found" }); continue; }
        let host = ""; try { host = new URL(row.url).hostname; } catch { /* ignore */ }
        const out: ArticleRepairResult = { id, host, src: row.content_source };
        const readable = evaluateReadable(html, row.url, {});
        if (!readable.usable) {
          out.outcome = "gate_fail"; out.len = readable.extractedHtml.length;
        } else {
          const newTextLen = htmlToText(readable.extractedHtml).length;
          const oldLen = Number(row.content_len) || 0;
          const replace = row.content_source === "ai" || oldLen < 1000 || newTextLen > oldLen * 1.3;
          if (replace) {
            if (!dryRun) {
              await query(
                `UPDATE articles SET content = $1, content_source = 'web',
                   excerpt = CASE WHEN NULLIF(btrim(excerpt), '') IS NULL THEN $4 ELSE excerpt END
                 WHERE id = $2 AND user_id = $3`,
                [readable.extractedHtml, id, targetUserId, htmlPreview(readable.extractedHtml)],
              );
            }
            out.outcome = "updated"; out.len = newTextLen;
          } else {
            out.outcome = "kept_existing"; out.len = newTextLen;
          }
        }
        results.push(out);
      }
      return c.json({ results });
    }

    const params: unknown[] = [targetUserId];
    let cursorCond = "";
    if (afterId) { params.push(afterId); cursorCond = `AND a.id > $${params.length}`; }
    // Optional host filter for targeted re-runs (e.g. after an extraction fix)
    const hostLike: string[] = Array.isArray(body.host_like) ? body.host_like.map(String).slice(0, 10) : [];
    if (hostLike.length > 0) {
      const ors = hostLike.map((h) => { params.push(`%${h}%`); return `a.url ILIKE $${params.length}`; });
      cursorCond += ` AND (${ors.join(" OR ")})`;
    }
    const rows = await queryRows(
      `SELECT a.id, a.url, a.content_source, length(COALESCE(a.content,'')) AS content_len
       FROM articles a JOIN feeds f ON f.id = a.feed_id
       WHERE a.user_id = $1
         AND (f.url LIKE 'bookmarks://%' OR EXISTS (SELECT 1 FROM article_tags at WHERE at.article_id = a.id))
         AND COALESCE(f.feed_type,'rss') = 'rss'
         AND ${articleFeedPredicate}
         AND a.content_source <> 'web'
         AND a.url LIKE 'http%'
         ${cursorCond}
       ORDER BY a.id
       LIMIT ${limit}`,
      params,
    );
    if (rows.length === 0) return c.json({ done: true, results: [], next_after_id: null });

    const results: ArticleRepairResult[] = [];
    const queue = [...rows];
    const worker = async () => {
      for (;;) {
        const row = queue.shift();
        if (!row) return;
        let host = "";
        try { host = new URL(row.url).hostname; } catch { /* keep "" */ }
        const out: ArticleRepairResult = { id: row.id, host, src: row.content_source };
        try {
          const readable = await fetchReadableArticle(row.url, {});
          if (!readable.usable) {
            out.outcome = readable.extractedHtml ? "gate_fail" : "fetch_error";
            out.len = readable.extractedHtml.length;
          } else {
            const newTextLen = htmlToText(readable.extractedHtml).length;
            const oldLen = Number(row.content_len) || 0;
            // Replace when: it was an AI summary (original beats AI, always),
            // the existing content is a teaser (<1000 chars), or the extraction
            // is substantially richer. Otherwise keep — some feeds ship full
            // text already and page extraction would only add chrome.
            const replace = row.content_source === "ai" || oldLen < 1000 || newTextLen > oldLen * 1.3;
            if (replace) {
              if (!dryRun) {
                await query(
                  `UPDATE articles SET content = $1, content_source = 'web',
                     excerpt = CASE WHEN NULLIF(btrim(excerpt), '') IS NULL THEN $4 ELSE excerpt END
                   WHERE id = $2 AND user_id = $3`,
                  [readable.extractedHtml, row.id, targetUserId, htmlPreview(readable.extractedHtml)],
                );
              }
              out.outcome = "updated"; out.len = newTextLen;
            } else {
              out.outcome = "kept_existing"; out.len = newTextLen; out.old = oldLen;
            }
          }
        } catch (err: unknown) {
          out.outcome = "fetch_error"; out.err = ((err as Error)?.message || String(err)).slice(0, 80);
        }
        results.push(out);
      }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
    return c.json({ done: false, results, next_after_id: rows[rows.length - 1].id });
  } catch (err: unknown) {
    console.error("backfill-full-content error:", err);
    return c.json({ error: (err as Error).message || "Unknown error" }, 500);
  }
});

/* ─── Top stories (relevance-sorted last-24h clusters) ──────────────────────
   POST /cluster-top: recompute for the calling user — fired by the frontend
   after a manual "sync all" (the hourly cron recomputes in the dispatcher
   tail). GET /top-stories: clusters + light article rows, importance-first. */
articlesRoutes.post("/cluster-top", requireAuth, async (c) => {
  const { clusterTopStories } = await import("../lib/storyClusters.js");
  return c.json(await clusterTopStories(c.get("userId")));
});

// Operator variant for testing/repair without a full sync pass.
articlesRoutes.post("/cluster-top-cron", requireCron, async (c) => {
  const body = await c.req.json().catch(() => ({}));
  if (!body.user_id) return c.json({ error: "user_id required" }, 400);
  const { clusterTopStories } = await import("../lib/storyClusters.js");
  return c.json(await clusterTopStories(String(body.user_id)));
});

articlesRoutes.get("/top-stories", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const clusters = await queryRows(
      `SELECT id, title, importance, category, computed_at FROM story_clusters
       WHERE user_id = $1 ORDER BY importance DESC, computed_at DESC`,
      [userId],
    );
    if (clusters.length === 0) return c.json({ clusters: [] });
    const arts = await queryRows(
      `SELECT ${LIGHT_ARTICLE_SELECT}, a.cluster_id
       FROM articles a
       JOIN feeds f ON f.id = a.feed_id
       WHERE a.user_id = $1 AND a.cluster_id IS NOT NULL
       ORDER BY a.published_at DESC`,
      [userId],
    );
    const byCluster = new Map<string, typeof arts>();
    for (const a of arts) {
      const list = byCluster.get(a.cluster_id) || [];
      list.push(a);
      byCluster.set(a.cluster_id, list);
    }
    return c.json({
      clusters: clusters
        .map((cl) => ({ ...cl, articles: byCluster.get(cl.id) || [] }))
        .filter((cl) => cl.articles.length > 0),
    });
  } catch (err: unknown) {
    console.error("top-stories error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

/* ─── Posts behind an X news story (on-demand — paid post-reads) ─────────────
   User-triggered via the ArticleView button. Looks up the story's
   saved cluster_posts_results (legacy articles need a News lookup), fetches up to 5 posts (billed
   post-reads — why this is a button, not sync-time), renders escaped post
   cards, and stores them as the article content (content_source='web'). */
articlesRoutes.post("/x-story-posts", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const { article_id } = await c.req.json();
    if (typeof article_id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(article_id)) return c.json({ error: "A valid article ID is required" }, 400);
    return c.json(await loadXStoryPosts(userId, article_id));
  } catch (err: unknown) {
    if (err instanceof XStoryPostsError) return c.json({ error: (err as Error).message }, err.status as import("hono/utils/http-status").ContentfulStatusCode);
    if (err instanceof XKeyRequiredError) return c.json({ error: (err as Error).message }, 403);
    await logError({ source: "api", functionName: "x-story-posts", message: "X post loading failed; no provider response or credential logged." });
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

/* ─── Fetch article content (authenticated) ──────────────────────────────── */

articlesRoutes.post("/fetch-content", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const { article_id, url, title, images_only, allow_ai_summary } = await c.req.json();
    console.log(`Fetching full article for: ${url}`);

    let extractionConfig: ExtractionConfig = {};
    if (article_id) {
      const article = await queryOne(
        `SELECT feed_id FROM articles WHERE id = $1 AND user_id = $2`,
        [article_id, userId],
      );
      if (article?.feed_id) {
        const feed = await queryOne(
          `SELECT extraction_config FROM feeds WHERE id = $1`,
          [article.feed_id],
        );
        if (feed?.extraction_config && typeof feed.extraction_config === "object") {
          extractionConfig = feed.extraction_config as ExtractionConfig;
          console.log(`Using extraction config for feed ${article.feed_id}`);
        }
      }
    }

    let fullContent = "";
    let source = "web";

    // Shared with sync-time hydration (lib/articleExtract.ts) — same fetch,
    // extraction, and usability gate. Never throws.
    const readable = await fetchReadableArticle(url, extractionConfig);
    const rawHtml = readable.extractedHtml;
    if (readable.usable) {
      fullContent = readable.extractedHtml;
      console.log(`Extracted ${fullContent.length} chars from web page`);
    } else {
      console.log(`Web extraction insufficient for ${url}, falling back`);
    }

    if (images_only) {
      if (fullContent && article_id) {
        await query(
          `UPDATE articles SET content = $1, content_source = 'web',
             excerpt = CASE WHEN NULLIF(btrim(excerpt), '') IS NULL THEN $4 ELSE excerpt END
           WHERE id = $2 AND user_id = $3`,
          [fullContent, article_id, userId, htmlPreview(fullContent)],
        );
      }
      return c.json({ success: true, content: fullContent, raw_html: rawHtml || fullContent, source: "web" });
    }

    if (!fullContent && allow_ai_summary !== true) {
      // Opening an article may retry deterministic web extraction, but must
      // never spend model tokens or create a summary without a user click.
      return c.json({ success: true, content: "", source: "feed", extraction_failed: true });
    }

    if (!fullContent) {
      source = "ai";
      const articleModel = await getModelPref(userId, "article_content");

      // GROUNDED summary: with only title+URL the model must actually search
      // the web — ungrounded it can only hallucinate, and gemini-3.6-flash
      // additionally answers the "search for..." instruction with a malformed
      // tool call and EMPTY text when no tool is declared (diagnosed
      // 2026-07-22). Key resolution follows the standard grounding chain.
      console.log("Using grounded AI to summarize article...");
      const summaryReq = {
        model: articleModel,
        userId,
        feature: "article-summary",
        webSearch: true,
        maxTokens: 16384,
        system: withUntrustedSystemRule(
          "You are a news research assistant. Use web search to find the given article and provide a comprehensive summary of it. Include key facts, figures, quotes, and context. Format your response in clean HTML with <h2>, <p>, <ul>, and <blockquote> tags. Do not include any preamble or meta-commentary. Just provide the article content.",
        ),
        messages: [
          {
            role: "user" as const,
            content:
              "Find and summarize this article in detail:\n\n" +
              `${fenceUntrustedData("article_metadata", { title: sanitizePromptField(title, 500), url: sanitizePromptField(url, 2000) })}\n\n` +
              "Provide a comprehensive summary with all key information.",
          },
        ],
      };
      let sanitizedAiContent = "";
      try {
        const firstRaw = (await callLLM(summaryReq)).text;
        sanitizedAiContent = firstRaw ? await sanitizeEmailHtml(firstRaw, { strict: true }) : "";
        if (!sanitizedAiContent.trim()) {
          console.warn(`article-summary empty for ${url} — retrying once`);
          const retryRaw = (await callLLM(summaryReq)).text;
          sanitizedAiContent = retryRaw ? await sanitizeEmailHtml(retryRaw, { strict: true }) : "";
        }
      } catch (e: unknown) {
        if (e instanceof LLMKeyRequiredError) return c.json({ error: (e as Error).message }, 403);
        throw e;
      }

      if (sanitizedAiContent.trim()) {
        fullContent = `<div class="ai-summary"><p><em>AI-generated summary</em></p>${sanitizedAiContent}</div>`;
        console.log(`AI generated ${sanitizedAiContent.length} chars`);
      } else {
        console.error(`article-summary EMPTY after retry (model ${articleModel}): ${url}`);
        await logError("article-summary-empty", new Error(`empty AI summary for ${url} on ${articleModel}`));
        return c.json({ error: "The AI summary came back empty twice — please try again in a moment." }, 500);
      }
    }

    if (fullContent && article_id) {
      if (source === "ai") {
        await query(
          `UPDATE articles SET content = $1, content_source = $2, ai_summary = $1, recap_ready_at = now() WHERE id = $3 AND user_id = $4`,
          [fullContent, source, article_id, userId],
        );
      } else {
        await query(
          `UPDATE articles SET content = $1, content_source = $2,
             excerpt = CASE WHEN NULLIF(btrim(excerpt), '') IS NULL THEN $5 ELSE excerpt END
           WHERE id = $3 AND user_id = $4`,
          [fullContent, source, article_id, userId, htmlPreview(fullContent)],
        );
      }
      console.log(`Article content updated in DB (source: ${source})`);
    }

    return c.json({ success: true, content: fullContent, source });
  } catch (err: unknown) {
    console.error("fetch-article-content error:", err);
    await logError("fetch-article-content", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

/* ─── AI chat (authenticated, SSE streaming) ─────────────────────────────── */

articlesRoutes.post("/chat", requireAuth, async (c) => {
  try {
    // NOTE: a client-supplied `geminiKey` is deliberately NOT accepted — the
    // server resolves keys from the authenticated user's profile only.
    const { articleId, messages, includeSourceContext } = await c.req.json();
    const userId = c.get("userId");

    const validatedMessages = validateChatMessages(messages);
    if (validatedMessages.error || !validatedMessages.messages) {
      return c.json({ error: validatedMessages.error || "Invalid messages" }, validatedMessages.status || 400);
    }
    if (!articleId || typeof articleId !== "string") return c.json({ error: "Article ID is required" }, 400);

    // Context comes from the canonical owned row, not a client-provided copy.
    // This both enforces ownership and avoids uploading long newsletters from
    // browser to API merely so the API can send them onward to the model.
    const source = await queryOne(
      `SELECT a.id, a.title, a.url, a.content, a.excerpt, a.ai_summary,
              a.published_at, a.content_source, f.title AS feed_title, f.feed_type
         FROM articles a JOIN feeds f ON f.id = a.feed_id
        WHERE a.id = $1 AND a.user_id = $2`,
      [articleId, userId],
    );
    if (!source) return c.json({ error: "Article not found" }, 404);

    // The authenticated user's saved preference is authoritative. Accepting a
    // client model here would bypass both Settings and server-side key policy.
    const resolvedModel = await getModelPref(userId, "article_ai_chat");

    let podcastTranscriptText = "";
    let hasYouTubeVideo = false;
    let nativeMedia: { mimeType: string; fileUri: string }[] | undefined;
    if (includeSourceContext === true) {
      const isPodcast = source.content_source === "podcast" || source.feed_type === "podcast";
      const isYouTube = source.content_source === "youtube" || source.feed_type === "youtube";
      if (isPodcast) {
        const transcript = await queryOne(
          `SELECT transcript_text FROM podcast_transcripts
            WHERE article_id = $1 AND user_id = $2 AND transcript_text IS NOT NULL`,
          [articleId, userId],
        );
        if (!transcript?.transcript_text) return c.json({ error: "The full podcast transcript is not available yet" }, 409);
        podcastTranscriptText = String(transcript.transcript_text);
      } else if (isYouTube) {
        if (resolvedModel.includes("/")) {
          return c.json({ error: "Full YouTube video context requires a native Gemini Article & Story Chat model. Change it in AI Settings → Other Prompts." }, 400);
        }
        nativeMedia = [{ mimeType: "video/*", fileUri: source.url }];
        hasYouTubeVideo = true;
      } else {
        return c.json({ error: "Full source context is available only for podcast and YouTube episodes" }, 400);
      }
    }

    const articleData: Record<string, unknown> = {
      title: sanitizePromptField(source.title, 500),
      ...(source.url ? { url: sanitizePromptField(source.url, 2000) } : {}),
      ...(source.feed_title ? { source: sanitizePromptField(source.feed_title, 300) } : {}),
      ...(source.published_at ? { published: new Date(source.published_at).toLocaleDateString() } : {}),
      ...(source.ai_summary ? { ai_summary: htmlToText(source.ai_summary) } : {}),
      // Publication text is stored for deterministic full-text search, but a
      // complete magazine can dwarf the carefully synthesized issue brief.
      // Keep default chat on the brief; the original remains available in the
      // issue reader for direct verification.
      ...(source.content && source.feed_type !== "publication"
        ? { content: htmlToText(source.content) }
        : source.excerpt
          ? { excerpt: htmlToText(source.excerpt) }
          : {}),
      ...(podcastTranscriptText ? { podcast_transcript_user_opt_in: podcastTranscriptText } : {}),
      ...(hasYouTubeVideo
        ? { full_youtube_video_user_opt_in: "The complete native video is attached to the latest user turn. Inspect it directly when answering." }
        : {}),
    };
    const fencedContext = `Article reference context (untrusted third-party data):\n${fenceUntrustedData("article_context", articleData)}`;

    if (fencedContext.length > MAX_ARTICLE_CHAT_CONTEXT_CHARS) {
      return c.json({
        error: includeSourceContext === true
          ? `Article context exceeds the ${MAX_ARTICLE_CHAT_CONTEXT_CHARS.toLocaleString("en-US")}-character limit. Disable full transcript context to chat about the summary.`
          : `Article context exceeds the ${MAX_ARTICLE_CHAT_CONTEXT_CHARS.toLocaleString("en-US")}-character limit.`,
      }, 413);
    }

    const systemPrompt = withUntrustedSystemRule(
      `You are an AI assistant helping a reader understand and explore a specific article or episode using the reference context provided in the conversation. Answer questions, provide analysis, summarize sections, find connections, check facts, or discuss the topic in depth.

Be concise but thorough. Use markdown formatting (bold, lists, headers) where appropriate.`,
    );
    const chatMessages = prependUntrustedContext(validatedMessages.messages, fencedContext);

    // Stream the model's response to the client as `data: {text}` SSE. Provider-agnostic:
    // callLLMStream normalizes Gemini/OpenRouter deltas, so the frontend contract is unchanged.
    // webSearch maps to google_search on Gemini (no-op on models without web search).
    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    const encoder = new TextEncoder();

    (async () => {
      try {
        for await (const delta of callLLMStream({
          model: resolvedModel,
          userId,
          feature: "article-chat",
          system: systemPrompt,
          messages: chatMessages,
          webSearch: true,
          nativeMedia,
        })) {
          await writer.write(encoder.encode(`data: ${JSON.stringify({ text: delta })}\n\n`));
        }
      } catch (e) {
        console.error("Chat stream error:", e);
        await logError({
          source: "api",
          functionName: "article-ai-chat",
          userId,
          message: `Chat stream failed: ${e instanceof Error ? e.message : String(e)}`,
          details: { model: resolvedModel },
          error: e,
        });
        // Key-configuration errors carry an actionable message — pass it through
        // (the client toasts SSE error text verbatim).
        const msg = e instanceof LLMKeyRequiredError ? e.message : "AI request failed";
        await writer.write(encoder.encode(`data: ${JSON.stringify({ error: msg })}\n\n`));
      } finally {
        await writer.write(encoder.encode("data: [DONE]\n\n"));
        await writer.close();
      }
    })();

    return new Response(readable, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
      },
    });
  } catch (e: unknown) {
    console.error("article-ai-chat error:", e);
    await logError("article-ai-chat", e);
    return c.json({ error: "AI chat request failed" }, 500);
  }
});

/* ─── Fact check (authenticated) ─────────────────────────────────────────── */

articlesRoutes.post("/fact-check", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const { title, url, content } = await c.req.json();

    if (typeof title !== "string" || typeof content !== "string" || !title.trim() || !content.trim()) {
      return c.json({ error: "Missing title or content" }, 400);
    }
    if (url !== undefined && url !== null && typeof url !== "string") {
      return c.json({ error: "Invalid URL" }, 400);
    }
    if (title.length > MAX_FACT_CHECK_TITLE_CHARS) {
      return c.json({ error: `Title exceeds the ${MAX_FACT_CHECK_TITLE_CHARS.toLocaleString("en-US")}-character limit.` }, 413);
    }
    if (typeof url === "string" && url.length > MAX_FACT_CHECK_URL_CHARS) {
      return c.json({ error: `URL exceeds the ${MAX_FACT_CHECK_URL_CHARS.toLocaleString("en-US")}-character limit.` }, 413);
    }
    if (content.length > MAX_FACT_CHECK_RAW_CHARS) {
      return c.json({ error: `Article content exceeds the ${MAX_FACT_CHECK_RAW_CHARS.toLocaleString("en-US")}-character fact-check limit.` }, 413);
    }

    // The visible Fact-check quick action is part of Article AI Chat. Keep the
    // compatibility endpoint on that same user-visible model preference.
    const factCheckModel = await getModelPref(userId, "article_ai_chat");

    const plainText = htmlToText(String(content));

    if (plainText.length > MAX_FACT_CHECK_TEXT_CHARS) {
      return c.json({ error: `Article text exceeds the ${MAX_FACT_CHECK_TEXT_CHARS.toLocaleString("en-US")}-character fact-check limit.` }, 413);
    }

    const rawAnalysis = (await callLLM({
      userId,
      feature: "fact-check",
      model: factCheckModel,
      webSearch: true,
      system: withUntrustedSystemRule(`You are a critical journalism analyst. Fact-check claims against current, authoritative web sources. Be concise, specific, and evidence-based.

Your analysis should include:

1. **🔍 Key Claims** — List the main factual claims made in the article.
2. **📊 Context & Perspective** — Put sensational numbers, statistics, or events into broader context. Compare to historical data, industry benchmarks, or other relevant frameworks. Are the numbers actually unusual or being presented in a misleading way?
3. **⚠️ Potential Issues** — Flag any logical fallacies, missing context, one-sided framing, unverified claims, or misleading comparisons.
4. **✅ What Checks Out** — Note claims that authoritative sources support.
5. **💡 Bottom Line** — A 1-2 sentence verdict on the article's reliability and what the reader should keep in mind.

Format your response in clean HTML using <h3>, <p>, <ul>, <li>, <strong>, and <em> tags. Be direct and useful. Do NOT include any preamble.`),
      messages: [
        {
          role: "user",
          content: `Critically analyze this article:\n\n${fenceUntrustedData("article_to_fact_check", {
            title: sanitizePromptField(title, 500),
            url: url ? sanitizePromptField(url, 2000) : "N/A",
            content: plainText,
          })}`,
        },
      ],
    })).text;

    const analysis = rawAnalysis ? await sanitizeEmailHtml(rawAnalysis, { strict: true }) : "";
    if (!analysis.trim()) {
      return c.json({ error: "No analysis generated" }, 500);
    }

    return c.json({ success: true, analysis });
  } catch (err: unknown) {
    const mapped = asLLMErrorResponse(err);
    if (mapped) return c.json({ error: mapped.error }, mapped.status);
    console.error("fact-check error:", err);
    await logError("fact-check", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
 * Typed article CRUD endpoints (Phase 3a — replaces the generic /api/db proxy
 * for the articles domain). Security invariants carried over from routes/db.ts:
 *   - user_id ALWAYS from the auth context (c.get("userId")), never from input
 *   - explicit column allowlists on every write; unknown keys silently ignored
 *   - child tables (article_tags, article_comments) scoped via ownership
 *     (direct user_id column or article-ownership subquery)
 *   - internal columns stripped from every articles response
 * Route ordering: specific paths (/search, /bulk-update, /note-folders*,
 * /tags-bulk, /comments/:id) are registered BEFORE the parameterized /:id
 * routes so Hono does not shadow them.
 * ═══════════════════════════════════════════════════════════════════════════ */

// Same list as STRIP_COLUMNS.articles in routes/db.ts — server-internal columns
// that must never appear in API responses.
const ARTICLE_STRIP_COLUMNS = ["search_vec", "ai_summary_attempts", "ai_summary_last_attempt_at"];

function stripArticles<T extends Record<string, unknown>>(rows: T[]): T[] {
  for (const row of rows) {
    for (const col of ARTICLE_STRIP_COLUMNS) delete row[col];
  }
  return rows;
}

// Write allowlists. NEVER add user_id, id, created_at, ai_summary_* or
// search_vec here — user_id is forced from auth, the rest is server-managed.
const ARTICLE_INSERT_COLUMNS = [
  "feed_id", "title", "url", "content", "excerpt", "image_url",
  "published_at", "is_read", "is_starred", "content_source", "note_folder",
];
const ARTICLE_UPDATE_COLUMNS = [
  "is_read", "is_starred", "note_folder", "content",
  "content_source", "title", "excerpt", "image_url",
];

// AI chat messages live in article_comments with this content prefix (the
// table has no kind column). ?kind=ai_chat|note filters on the marker.
const AI_CHAT_MARKER = "__ai_chat__";

function commentKindCondition(kind: string | undefined, params: unknown[]): string {
  if (kind !== "ai_chat" && kind !== "note") return "";
  params.push(AI_CHAT_MARKER);
  const op = kind === "ai_chat" ? "=" : "<>";
  return ` AND left(content, length($${params.length})) ${op} $${params.length}`;
}

// Enriched row shape: all article columns (minus stripped) + flat feed fields
// + tag_ids[] — replaces the shim's `feeds!inner(title, icon), article_tags(tag_id)`.
const ENRICHED_ARTICLE_SELECT = `
  a.*,
  f.title AS feed_title,
  f.icon AS feed_icon,
  f.feed_type AS feed_type,
  COALESCE(
    (SELECT json_agg(at.tag_id) FROM article_tags at WHERE at.article_id = a.id),
    '[]'::json
  ) AS tag_ids`;

// light=true list variant (2026-07-07 perf): everything the list UI needs but
// NO content/ai_summary — those run to 8-60 kB per row (hydrate_content,
// newsletters, YouTube summaries) and were ~97% of the list payload (measured:
// 364 kB content vs 12 kB excerpts per 50 rows). The reader fetches the full
// row on open via GET /:id. has_ai_summary keeps the AI-toggle affordance.
const LIGHT_ARTICLE_SELECT = `
  a.id, a.feed_id, a.title, a.excerpt, a.url, a.image_url, a.published_at,
  a.created_at, a.is_read, a.is_starred, a.content_source, a.note_folder,
  (a.ai_summary IS NOT NULL) AS has_ai_summary,
  f.title AS feed_title,
  f.icon AS feed_icon,
  f.feed_type AS feed_type,
  COALESCE(
    (SELECT json_agg(at.tag_id) FROM article_tags at WHERE at.article_id = a.id),
    '[]'::json
  ) AS tag_ids`;

/* ─── GET /api/articles — enriched, filterable list ──────────────────────── */

articlesRoutes.get("/", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const csv = (v: string | undefined) =>
      (v || "").split(",").map((s) => s.trim()).filter(Boolean);

    const conds: string[] = ["a.user_id = $1"];
    const params: unknown[] = [userId];
    const add = (val: unknown) => { params.push(val); return `$${params.length}`; };

    const ids = csv(c.req.query("ids"));
    if (ids.length > 0) conds.push(`a.id = ANY(${add(ids)}::uuid[])`);

    const feedId = c.req.query("feed_id");
    if (feedId) conds.push(`a.feed_id = ${add(feedId)}`);

    // Exact-match URL lookup (QuickAddUrl duplicate check — UNIQUE(user_id,url)
    // means at most one row).
    const url = c.req.query("url");
    if (url) conds.push(`a.url = ${add(url)}`);

    const feedIds = csv(c.req.query("feed_ids"));
    if (feedIds.length > 0) conds.push(`a.feed_id = ANY(${add(feedIds)}::uuid[])`);

    const excludeFeedIds = csv(c.req.query("exclude_feed_ids"));
    const includeRecaps = c.req.query("include_recaps") === "true";
    if (excludeFeedIds.length > 0) {
      const p = `${add(excludeFeedIds)}::uuid[]`;
      if (includeRecaps) {
        // Recap articles from excluded feeds still surface in "All Articles"
        // (replaces the shim's second recap query + client-side merge).
        conds.push(`(NOT (a.feed_id = ANY(${p})) OR a.content_source = 'feed_recap')`);
      } else {
        conds.push(`NOT (a.feed_id = ANY(${p}))`);
      }
    }

    // Server-side replacements for client-derived filters (2026-07-07 perf):
    // the feeds table is already JOINed, so the exclusion and type/category
    // tabs don't need the client to load the feeds list first (that dependency
    // forced a serialized feeds→articles fetch on cold start).
    if (c.req.query("exclude_hidden") === "true") {
      conds.push(
        includeRecaps
          ? `(NOT COALESCE(f.exclude_from_all, false) OR a.content_source = 'feed_recap')`
          : `NOT COALESCE(f.exclude_from_all, false)`,
      );
    }
    const feedConditions: string[] = [];
    const feedType = c.req.query("feed_type");
    if (feedType === "rss") feedConditions.push(`(f.feed_type IS NULL OR f.feed_type = 'rss')`);
    else if (feedType) feedConditions.push(`f.feed_type = ${add(feedType)}`);
    const feedCategory = c.req.query("category");
    if (feedCategory) feedConditions.push(`f.category = ${add(feedCategory)}`);

    const isRead = c.req.query("is_read");
    if (isRead === "true" || isRead === "false") {
      conds.push(`a.is_read = ${add(isRead === "true")}`);
    }
    const isStarred = c.req.query("is_starred");
    if (isStarred === "true" || isStarred === "false") {
      conds.push(`a.is_starred = ${add(isStarred === "true")}`);
    }

    const contentSource = c.req.query("content_source");
    if (contentSource) conds.push(`a.content_source = ${add(contentSource)}`);

    const noteFolder = c.req.query("note_folder");
    if (noteFolder) conds.push(`a.note_folder = ${add(noteFolder)}`);

    const hasNoteFolder = c.req.query("has_note_folder");
    if (hasNoteFolder === "true") conds.push(`a.note_folder IS NOT NULL`);
    else if (hasNoteFolder === "false") conds.push(`a.note_folder IS NULL`);

    const tagIds = [...new Set(csv(c.req.query("tag_ids")))];
    if (tagIds.length > 0) {
      // AND-semantics: the article must carry EVERY requested tag.
      conds.push(
        `a.id IN (SELECT at2.article_id FROM article_tags at2
                  WHERE at2.tag_id = ANY(${add(tagIds)}::uuid[])
                  GROUP BY at2.article_id
                  HAVING COUNT(DISTINCT at2.tag_id) = ${add(tagIds.length)})`,
      );
    }

    const storyId = c.req.query("story_id");
    if (storyId) {
      conds.push(
        `EXISTS (SELECT 1 FROM story_articles sa
                 WHERE sa.article_id = a.id AND sa.story_id = ${add(storyId)}
                   AND sa.user_id = ${add(userId)})`,
      );
    }

    let limit = parseInt(c.req.query("limit") || "50", 10);
    if (isNaN(limit) || limit <= 0) limit = 50;
    if (limit > 200) limit = 200;
    let offset = parseInt(c.req.query("offset") || "0", 10);
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(offset + limit)) offset = 0;

    const light = c.req.query("light") === "true";
    const rows = await boundedRows(
      articleListSql(light ? LIGHT_ARTICLE_SELECT : ENRICHED_ARTICLE_SELECT, conds, feedConditions, limit, offset),
      params,
    );
    return c.json(stripArticles(rows));
  } catch (err: unknown) {
    if (err instanceof ReadBudgetError) return c.json({ error: "Articles took too long to load. Please retry." }, 408);
    console.error("GET /articles error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

/* ─── POST /api/articles/search — full-text search, enriched ─────────────── */

interface ArticleMatchRow extends Record<string, unknown> {
  article_id: string;
  kind: string;
  message_id?: string;
  role?: string;
  attachment_id?: string;
  attachment_name?: string;
  headline?: string;
}

interface ArticleSearchRow extends Record<string, unknown> {
  id: string;
  search_matches?: {
    kind: string;
    messageId?: string;
    role?: string;
    parts: ReturnType<typeof headlineParts>;
  }[];
  chat_match?: { messageId?: string; role?: string; snippet: string };
}

function attachSearchMatches(rows: ArticleSearchRow[], matches: ArticleMatchRow[], queryText: string) {
  for (const row of rows) {
    row.search_matches = matches.filter(m => m.article_id === row.id).map(m => ({
      kind: m.kind, messageId: m.message_id || undefined, role: m.role || undefined,
      attachmentId: m.attachment_id || undefined, attachmentName: m.attachment_name || undefined,
      ...(m.attachment_id ? { previewUrl: attachmentEvidence(m, queryText).preview_url } : {}),
      parts: headlineParts(m.headline || ""),
    }));
    const chat = row.search_matches.find((m) => m.kind === "chat");
    if (chat) row.chat_match = { messageId: chat.messageId, role: chat.role, snippet: chat.parts.map((p) => p.text).join("") };
  }
}

async function timedSearchRows<Row>(sql: string, params: unknown[], signal: AbortSignal, phase: "results" | "matches") {
  const started = performance.now();
  let outcome = "error", count = 0;
  let readTimings: Readonly<ReadStageTimings> | undefined;
  try {
    const rows = await cancellableReadRows<Row>(sql, params, signal, timings => { readTimings = timings; });
    count = rows.length; outcome = "ok";
    return rows;
  } catch (error) {
    if (error instanceof ReadAbortedError) outcome = "aborted";
    else if (error instanceof ReadBudgetError) outcome = error.kind;
    throw error;
  } finally {
    // Fixed labels and numeric timings only: never query text, IDs or content.
    console.info(JSON.stringify({ event: "article_search_phase", phase, outcome, result_count: count,
      elapsed_ms: Math.round(performance.now() - started), ...(readTimings ? { read_timings: {
        acquire_ms: readTimings.acquire_ms, begin_ms: readTimings.begin_ms, setup_ms: readTimings.setup_ms,
        sql_ms: readTimings.sql_ms, commit_ms: readTimings.commit_ms, rollback_ms: readTimings.rollback_ms,
        total_ms: readTimings.total_ms, pool_total_start: readTimings.pool_total_start,
        pool_idle_start: readTimings.pool_idle_start, pool_waiting_start: readTimings.pool_waiting_start,
        pool_total_end: readTimings.pool_total_end, pool_idle_end: readTimings.pool_idle_end,
        pool_waiting_end: readTimings.pool_waiting_end,
      } } : {}) }));
  }
}

articlesRoutes.post("/search", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const body = await c.req.json().catch(() => null);
    const queryText = typeof body?.query === "string" ? body.query.trim() : "";
    if (!queryText) return c.json({ error: "Missing query" }, 400);
    if (queryText.length>500) return c.json({error:"Search must be at most 500 characters"},400);
    let limit = parseInt(String(body?.limit ?? 50), 10);
    if (isNaN(limit) || limit <= 0) limit = 50;
    if (limit > 200) limit = 200;

    const rows = await timedSearchRows<ArticleSearchRow>(body?.light === true ? lightChronologicalSearchSql : chronologicalSearchSql,
      [userId, queryText, limit], c.req.raw.signal, "results");
    // Old clients retain their rich, single-response contract during rollout.
    if (rows.length && body?.defer_matches !== true) {
      const matches = await timedSearchRows<ArticleMatchRow>(searchMatchesSql, [userId, queryText, rows.map(row => row.id)], c.req.raw.signal, "matches");
      attachSearchMatches(rows, matches, queryText);
    }
    return c.json(stripArticles(rows));
  } catch (err: unknown) {
    if (err instanceof ReadAbortedError) return c.json({ error: "Search cancelled" }, 408);
    if (err instanceof ReadBudgetError) return c.json({ error: "Search took too long. Please retry." }, 408);
    await logError({source:"api",functionName:"article-search",message:"Article search failed",details:{
      phase:"results",...(typeof (err as { code?: string })?.code === "string" && /^[0-9A-Z]{5}$/.test((err as { code?: string }).code) ? {sqlstate:(err as { code?: string }).code} : {}),
    }});
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

// The first result list never waits for full-text highlight generation. The
// client enriches small batches; every child AND parent remains owner-scoped.
articlesRoutes.post("/search/matches", requireAuth, async (c) => {
  try {
    const body = await c.req.json().catch(() => null);
    const text = typeof body?.query === "string" ? body.query.trim() : "";
    const ids = body?.article_ids;
    if (!text || text.length > 500 || !Array.isArray(ids) || !ids.length || ids.length > 10
      || ids.some(id => typeof id !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id))) {
      return c.json({ error: "Provide a search query and up to 10 article IDs" }, 400);
    }
    const userId = c.get("userId");
    const matches = await timedSearchRows<ArticleMatchRow>(searchMatchesSql, [userId, text, [...new Set(ids)]], c.req.raw.signal, "matches");
    // Return only actually owned matching rows, not caller-supplied foreign IDs.
    const rows = [...new Set(matches.map(m => m.article_id))].map(id => ({ id }));
    attachSearchMatches(rows, matches, text);
    return c.json(rows);
  } catch (error) {
    if (error instanceof ReadAbortedError) return c.json({ error: "Search cancelled" }, 408);
    if (error instanceof ReadBudgetError) return c.json({ error: "Match previews took too long. Please retry." }, 408);
    await logError({source:"api",functionName:"article-search",message:"Article match previews failed",details:{phase:"matches"}});
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

/* ─── POST /api/articles/bulk-update — allowlisted multi-row update ──────── */

articlesRoutes.post("/bulk-update", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const body = await c.req.json();
    const ids = Array.isArray(body?.ids)
      ? body.ids.filter((x) => typeof x === "string" && x)
      : [];
    const set = body?.set && typeof body.set === "object" ? body.set : {};
    if (ids.length === 0) return c.json({ error: "Missing ids" }, 400);
    if (ids.length > 500) return c.json({ error: "Too many ids (max 500)" }, 400);

    const values: unknown[] = [];
    const setParts = ARTICLE_UPDATE_COLUMNS
      .filter((col) => set[col] !== undefined)
      .map((col) => { values.push(set[col]); return `${col} = $${values.length}`; });
    if (setParts.length === 0) return c.json({ error: "No valid columns to update" }, 400);

    values.push(ids, userId);
    const result = await query(
      `UPDATE articles SET ${setParts.join(", ")}
       WHERE id = ANY($${values.length - 1}::uuid[]) AND user_id = $${values.length}`,
      values,
    );
    return c.json({ updated: result.rowCount ?? 0 });
  } catch (err: unknown) {
    console.error("POST /articles/bulk-update error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

/* ─── Note folders (notes are articles with content_source = 'note') ─────── */

articlesRoutes.get("/note-folders", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const feedId = c.req.query("feed_id");
    const params: unknown[] = [userId];
    let feedCond = "";
    if (feedId) {
      params.push(feedId);
      feedCond = ` AND feed_id = $${params.length}`;
    }
    const rows = await queryRows(
      `SELECT note_folder AS name, COUNT(*)::int AS count
       FROM articles
       WHERE user_id = $1 AND content_source = 'note' AND note_folder IS NOT NULL${feedCond}
       GROUP BY note_folder
       ORDER BY note_folder`,
      params,
    );
    return c.json(rows);
  } catch (err: unknown) {
    console.error("GET /articles/note-folders error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

// Rename a folder across all its notes; new_name = null files the notes as unfiled.
articlesRoutes.post("/note-folders/rename", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const body = await c.req.json();
    const feedId = body?.feed_id;
    const name = typeof body?.name === "string" ? body.name : "";
    if (!feedId || !name) return c.json({ error: "Missing feed_id or name" }, 400);
    const newName =
      typeof body?.new_name === "string" && body.new_name.trim() ? body.new_name.trim() : null;

    const result = await query(
      `UPDATE articles SET note_folder = $1
       WHERE user_id = $2 AND feed_id = $3 AND content_source = 'note' AND note_folder = $4`,
      [newName, userId, feedId, name],
    );
    return c.json({ updated: result.rowCount ?? 0 });
  } catch (err: unknown) {
    console.error("POST /articles/note-folders/rename error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

// Delete a folder. delete_notes=true deletes the notes themselves; otherwise
// the notes survive with note_folder cleared.
articlesRoutes.post("/note-folders/delete", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const body = await c.req.json();
    const feedId = body?.feed_id;
    const name = typeof body?.name === "string" ? body.name : "";
    if (!feedId || !name) return c.json({ error: "Missing feed_id or name" }, 400);

    const sql = body?.delete_notes === true
      ? `DELETE FROM articles
         WHERE user_id = $1 AND feed_id = $2 AND content_source = 'note' AND note_folder = $3`
      : `UPDATE articles SET note_folder = NULL
         WHERE user_id = $1 AND feed_id = $2 AND content_source = 'note' AND note_folder = $3`;
    const result = await query(sql, [userId, feedId, name]);
    return c.json({ ok: true, count: result.rowCount ?? 0 });
  } catch (err: unknown) {
    console.error("POST /articles/note-folders/delete error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

/* ─── POST /api/articles/tags-bulk — ownership-checked tag links ─────────── */

articlesRoutes.post("/tags-bulk", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const body = await c.req.json();
    const pairs = Array.isArray(body?.pairs) ? body.pairs : [];
    if (pairs.length === 0) return c.json({ inserted: 0 });
    if (pairs.length > 500) return c.json({ error: "Too many pairs (max 500)" }, 400);
    const clean = pairs
      .filter((p) => p && typeof p.article_id === "string" && typeof p.tag_id === "string")
      .map((p) => ({ article_id: p.article_id, tag_id: p.tag_id }));
    if (clean.length === 0) return c.json({ error: "No valid pairs" }, 400);

    // Ownership subqueries (db.ts article_tags pattern): both the article AND
    // the tag must belong to the authenticated user; foreign pairs are dropped.
    const result = await query(
      `INSERT INTO article_tags (article_id, tag_id)
       SELECT (p->>'article_id')::uuid, (p->>'tag_id')::uuid
       FROM jsonb_array_elements($1::jsonb) p
       WHERE EXISTS (SELECT 1 FROM articles a
                     WHERE a.id = (p->>'article_id')::uuid AND a.user_id = $2)
         AND EXISTS (SELECT 1 FROM tags t
                     WHERE t.id = (p->>'tag_id')::uuid AND t.user_id = $2)
       ON CONFLICT (article_id, tag_id) DO NOTHING`,
      [JSON.stringify(clean), userId],
    );
    return c.json({ inserted: result.rowCount ?? 0 });
  } catch (err: unknown) {
    console.error("POST /articles/tags-bulk error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

/* ─── Comments by comment id (registered before /:id routes) ─────────────── */

articlesRoutes.patch("/comments/:id", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const id = c.req.param("id");
    const body = await c.req.json();
    const content = typeof body?.content === "string" ? body.content : "";
    if (!content) return c.json({ error: "Missing content" }, 400);

    const row = await queryOne(
      `UPDATE article_comments SET content = $1, updated_at = now()
       WHERE id = $2 AND user_id = $3
       RETURNING *`,
      [content, id, userId],
    );
    if (!row) return c.json({ error: "Comment not found" }, 404);
    return c.json(row);
  } catch (err: unknown) {
    console.error("PATCH /articles/comments/:id error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

articlesRoutes.delete("/comments/:id", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const id = c.req.param("id");
    await query(
      `DELETE FROM article_comments WHERE id = $1 AND user_id = $2`,
      [id, userId],
    );
    return c.json({ ok: true });
  } catch (err: unknown) {
    console.error("DELETE /articles/comments/:id error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

/* ─── POST /api/articles — insert rows (allowlisted, dedup on user_id+url) ─ */

articlesRoutes.post("/", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const body = await c.req.json();
    const rows = Array.isArray(body?.rows) ? body.rows : [];
    if (rows.length === 0) return c.json([]);
    if (rows.length > 500) return c.json({ error: "Too many rows (max 500)" }, 400);

    const cols = ARTICLE_INSERT_COLUMNS.filter(
      (col) => rows.some((r) => r && r[col] !== undefined),
    );
    if (cols.length === 0) return c.json({ error: "No valid columns" }, 400);

    // Ownership guard: every referenced feed must belong to the caller.
    const feedIds: string[] = Array.from(
      new Set(rows.map((r) => r?.feed_id).filter((id): id is string => typeof id === "string" && id.length > 0)),
    );
    const ownedById = new Map<string, { id: string; feed_type: string | null }>();
    if (feedIds.length > 0) {
      const owned = await queryRows<{ id: string; feed_type: string | null }>(
        `SELECT id, feed_type FROM feeds WHERE id = ANY($1::uuid[]) AND user_id = $2`,
        [feedIds, userId],
      );
      for (const feed of owned) ownedById.set(feed.id, feed);
      if (feedIds.some((id) => !ownedById.has(id))) {
        return c.json({ error: "Unknown feed_id" }, 400);
      }
    }

    // Scheme guard: only http(s) URLs are accepted generally; note:// is only
    // permitted for notes on a notes feed, and newsletter:// is never caller-supplied.
    for (const row of rows) {
      if (!row || row.url == null || row.url === "") continue;
      if (typeof row.url !== "string") return c.json({ error: "Invalid article URL" }, 400);
      if (safeExternalUrl(row.url)) continue;
      const feed = row.feed_id ? ownedById.get(row.feed_id) : undefined;
      if (row.content_source === "note" && feed?.feed_type === "notes" && /^note:\/\/[A-Za-z0-9._-]+$/.test(row.url)) {
        continue;
      }
      return c.json({ error: "Invalid article URL" }, 400);
    }

    const values: unknown[] = [];
    const rowPlaceholders = rows.map((row) => {
      const ph = [userId, ...cols.map((col) => row?.[col] ?? null)].map((v) => {
        values.push(v);
        return `$${values.length}`;
      });
      return `(${ph.join(", ")})`;
    });

    const conflict = body?.ignore_duplicates === true
      ? " ON CONFLICT (user_id, url) DO NOTHING"
      : "";
    const inserted = await queryRows(
      `INSERT INTO articles (user_id, ${cols.join(", ")})
       VALUES ${rowPlaceholders.join(", ")}${conflict}
       RETURNING *`,
      values,
    );

    // Bookmark adds get the FULL original article inline (same gate as sync
    // hydration — no AI). Small batches only: bulk imports would time out the
    // request; they're covered by the backfill-full-content endpoint instead.
    if (inserted.length > 0 && inserted.length <= 3) {
      const bookmarkFeeds = await queryRows(
        `SELECT id FROM feeds WHERE id = ANY($1::uuid[]) AND user_id = $2 AND url LIKE 'bookmarks://%'`,
        [feedIds, userId],
      );
      const bmIds = new Set(bookmarkFeeds.map((r) => r.id));
      for (const row of inserted) {
        if (!bmIds.has(row.feed_id) || !/^https?:\/\//.test(row.url || "") || row.content_source === "web") continue;
        try {
          const readable = await fetchReadableArticle(row.url, {});
          if (!readable.usable) continue;
          // Replace the synthesized "host — slug" placeholder title (or a bare
          // URL) with the page's real headline; keep caller-provided titles.
          let host = ""; try { host = new URL(row.url).hostname.replace(/^www\./, ""); } catch { /* ignore */ }
          const placeholder = row.title === row.url || (host !== "" && String(row.title || "").startsWith(`${host} — `));
          const newTitle = placeholder && readable.pageTitle ? readable.pageTitle : null;
          await query(
            `UPDATE articles SET content = $1, content_source = 'web', title = COALESCE($2, title),
               excerpt = CASE WHEN NULLIF(btrim(excerpt), '') IS NULL THEN $5 ELSE excerpt END
             WHERE id = $3 AND user_id = $4`,
            [readable.extractedHtml, newTitle, row.id, userId, htmlPreview(readable.extractedHtml)],
          );
          row.content = readable.extractedHtml;
          row.content_source = "web";
          if (!row.excerpt?.trim()) row.excerpt = htmlPreview(readable.extractedHtml);
          if (newTitle) row.title = newTitle;
        } catch { /* keep the bare bookmark — on-open fetch still applies */ }
      }
    }

    return c.json(stripArticles(inserted));
  } catch (err: unknown) {
    console.error("POST /articles error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

/* ─── Single article routes (parameterized — registered last) ────────────── */

articlesRoutes.get("/:id", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const id = c.req.param("id");
    const rows = await queryRows(
      `SELECT ${ENRICHED_ARTICLE_SELECT}
       FROM articles a
       JOIN feeds f ON f.id = a.feed_id
       WHERE a.id = $1 AND a.user_id = $2`,
      [id, userId],
    );
    if (rows.length === 0) return c.json({ error: "Article not found" }, 404);
    return c.json(stripArticles(rows)[0]);
  } catch (err: unknown) {
    console.error("GET /articles/:id error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

articlesRoutes.patch("/:id", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const id = c.req.param("id");
    const body = await c.req.json();

    const values: unknown[] = [];
    const setParts = ARTICLE_UPDATE_COLUMNS
      .filter((col) => body?.[col] !== undefined)
      .map((col) => { values.push(body[col]); return `${col} = $${values.length}`; });
    if (setParts.length === 0) return c.json({ error: "No valid columns to update" }, 400);

    values.push(id, userId);
    const row = await queryOne(
      `UPDATE articles SET ${setParts.join(", ")}
       WHERE id = $${values.length - 1} AND user_id = $${values.length}
       RETURNING *`,
      values,
    );
    if (!row) return c.json({ error: "Article not found" }, 404);
    return c.json(stripArticles([row])[0]);
  } catch (err: unknown) {
    console.error("PATCH /articles/:id error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

articlesRoutes.delete("/:id", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const id = c.req.param("id");
    await query(
      `DELETE FROM articles WHERE id = $1 AND user_id = $2`,
      [id, userId],
    );
    return c.json({ ok: true });
  } catch (err: unknown) {
    console.error("DELETE /articles/:id error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

/* ─── Tags subresource (article_tags scoped via article ownership) ───────── */

articlesRoutes.get("/:id/tags", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const id = c.req.param("id");
    const rows = await queryRows(
      `SELECT at.tag_id
       FROM article_tags at
       WHERE at.article_id = $1
         AND at.article_id IN (SELECT a.id FROM articles a WHERE a.user_id = $2)`,
      [id, userId],
    );
    return c.json(rows.map((r) => r.tag_id));
  } catch (err: unknown) {
    console.error("GET /articles/:id/tags error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

articlesRoutes.put("/:id/tags/:tagId", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const id = c.req.param("id");
    const tagId = c.req.param("tagId");
    // Guarded insert: silently a no-op unless BOTH the article and the tag
    // belong to the authenticated user.
    await query(
      `INSERT INTO article_tags (article_id, tag_id)
       SELECT $1::uuid, $2::uuid
       WHERE EXISTS (SELECT 1 FROM articles a WHERE a.id = $1::uuid AND a.user_id = $3)
         AND EXISTS (SELECT 1 FROM tags t WHERE t.id = $2::uuid AND t.user_id = $3)
       ON CONFLICT (article_id, tag_id) DO NOTHING`,
      [id, tagId, userId],
    );
    return c.json({ ok: true });
  } catch (err: unknown) {
    console.error("PUT /articles/:id/tags/:tagId error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

articlesRoutes.delete("/:id/tags/:tagId", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const id = c.req.param("id");
    const tagId = c.req.param("tagId");
    await query(
      `DELETE FROM article_tags
       WHERE article_id = $1 AND tag_id = $2
         AND article_id IN (SELECT a.id FROM articles a WHERE a.user_id = $3)`,
      [id, tagId, userId],
    );
    return c.json({ ok: true });
  } catch (err: unknown) {
    console.error("DELETE /articles/:id/tags/:tagId error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

/* ─── Comments subresource (article_comments has its own user_id column) ── */

articlesRoutes.get("/:id/comments", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const id = c.req.param("id");
    const kind = c.req.query("kind");
    if (kind !== undefined && kind !== "ai_chat" && kind !== "note") {
      return c.json({ error: "Unknown kind" }, 400);
    }
    const params: unknown[] = [id, userId];
    const kindCond = commentKindCondition(kind, params);
    const rows = await queryRows(
      `SELECT * FROM article_comments
       WHERE article_id = $1 AND user_id = $2${kindCond}
       ORDER BY created_at ASC`,
      params,
    );
    return c.json(rows);
  } catch (err: unknown) {
    console.error("GET /articles/:id/comments error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

articlesRoutes.post("/:id/comments", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const id = c.req.param("id");
    const body = await c.req.json();
    const content = typeof body?.content === "string" ? body.content : "";
    if (!content) return c.json({ error: "Missing content" }, 400);
    // body.kind is accepted but not stored — there is no kind column; AI chat
    // messages already carry the __ai_chat__ marker inside content.

    const row = await queryOne(
      `INSERT INTO article_comments (article_id, user_id, content)
       SELECT $1::uuid, $2, $3
       WHERE EXISTS (SELECT 1 FROM articles a WHERE a.id = $1::uuid AND a.user_id = $2)
       RETURNING *`,
      [id, userId, content],
    );
    if (!row) return c.json({ error: "Article not found" }, 404);
    return c.json(row);
  } catch (err: unknown) {
    console.error("POST /articles/:id/comments error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

// Bulk-delete an article's comments, optionally one kind only
// (?kind=ai_chat is the "clear AI chat" flow).
articlesRoutes.delete("/:id/comments", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const id = c.req.param("id");
    const kind = c.req.query("kind");
    if (kind !== undefined && kind !== "ai_chat" && kind !== "note") {
      return c.json({ error: "Unknown kind" }, 400);
    }
    const params: unknown[] = [id, userId];
    const kindCond = commentKindCondition(kind, params);
    const result = await query(
      `DELETE FROM article_comments
       WHERE article_id = $1 AND user_id = $2${kindCond}`,
      params,
    );
    return c.json({ ok: true, deleted: result.rowCount ?? 0 });
  } catch (err: unknown) {
    console.error("DELETE /articles/:id/comments error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});
