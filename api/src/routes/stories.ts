import type { ContentfulStatusCode } from "hono/utils/http-status";
import { publicApiOrigin } from "../lib/publicOrigins.js";
import { Hono } from "hono";
import { randomUUID } from 'node:crypto';
import { proposeStoryChange, proposeStoryDraft } from '../lib/storyChatControl.js';
import { saveStory, listStoryRuns } from '../lib/storyService.js';
import { storyPolicy, UUID } from '../lib/storyPolicy.js';
import { dispatchStoryRun, needsStoryDeliveryUpgrade, STORY_DELIVERY_VERSION } from '../lib/storyDispatch.js';
import { queueStoryRun, executeStoryRun, dispatchStoryResearch } from '../lib/storyResearch.js';
import {saveMetricObservation,observationEligibility} from '../lib/metricObservations.js';
import { requireAuth, requireCron } from "../middleware/auth.js";
import { query, queryOne, queryRows } from "../lib/db.js";
import { getPool } from "../lib/db.js";
import { logError } from "../lib/errorLogger.js";
import { getModelPref, getUserPrefs, getYouTubeSummaryPrompt, callGemini, callGeminiStream } from "../lib/gemini.js";
import { LLMKeyRequiredError } from "../lib/llmCredentials.js";
import { getSecret } from "../lib/secrets.js";
import { decodeEntities, htmlToTextForAI } from "../lib/xml.js";
import { callLLM, callLLMStream, callLLMWithRetry, geminiNativeUrl, isRetryableLLMError } from "../lib/llm.js";
import { asLLMErrorResponse } from "../lib/llmErrors.js";
import { resolveProcessingFailure } from "../lib/processingFailures.js";
import { recordYouTubeSummaryFailure, youtubeSummaryFailure } from '../lib/youtubeSummaryFailure.js';
import { safeFetch, SsrfError } from "../lib/ssrf.js";
import { adapters } from "../adapters/registered.js";
import { DEFAULT_FEATURE_PROMPTS } from "../lib/featurePrompts.js";
import { getModelPreference } from "../lib/aiModels.js";
import { normalizeMetricDimensions, validateMetricPoint, type GroundedMetricSource, type MetricFrequency } from "../lib/metricStory.js";
import { shouldRunSince } from "../feeds/schedule.js";
import { LLMBudgetError } from "../lib/llmUsage.js";
import { syncEpochMetric } from "../lib/epochMetricSync.js";
import { metricDatasets, metricDataset, validateDataset, validateDatasetCollection, cleanDataset } from "../lib/metricDatasets.js";
import { metricSchedule, metricDatasetDue, metricAutomaticResult } from "../lib/metricSchedule.js";
import { FirecrawlKeyRequiredError, resolveUserFirecrawlKey, scrapeFirecrawl } from "../lib/firecrawl.js";
import { BrightDataKeyRequiredError, fetchTextViaBrightData, resolveUserBrightDataCredential } from "../lib/brightdata.js";
import {
  MAX_STORY_CHAT_CONTEXT_CHARS,
  MAX_SUGGEST_ARTICLE_CHARS,
  MAX_SUGGEST_STORIES,
  validateChatMessages,
} from "../lib/llmInputBounds.js";
import {
  buildGuardedYouTubeSummaryPrompt,
  isUnavailableYouTubeMetadata,
  isUnavailableYouTubeResponse,
} from "../lib/youtubeAvailability.js";
import {
  UNTRUSTED_DATA_RULE,
  fenceUntrustedData,
  prependUntrustedContext,
  sanitizePromptField,
  withUntrustedSystemRule,
} from "../lib/promptFence.js";

export const storiesRoutes = new Hono();

// UI/API releases can complete independently. Old servers discard unknown
// schedule fields; clients must verify support BEFORE writing an Auto schedule.
storiesRoutes.get('/scheduling-capabilities',requireAuth,c=>{
  c.header('Cache-Control','no-store');
  return c.json({auto_spread:true,version:1});
});

storiesRoutes.post('/draft/propose',requireAuth,async c=>{
  if(!c.get('userId')||c.get('isCron'))return c.json({error:'A signed-in user is required'},403);
  c.header('Cache-Control','no-store');
  try {
    const body=await c.req.json();
    return c.json(await proposeStoryDraft(c.get('userId'),body.draft,body.request,body.messages));
  } catch(error) {
    const mapped=asLLMErrorResponse(error);
    if(mapped)return c.json({error:mapped.error},mapped.status);
    return c.json({error:'Could not prepare the draft. Nothing was created. Check your request and AI Settings, or write the prompt yourself.'},400);
  }
});

storiesRoutes.post('/worker',requireCron,async c=>{
  const body=await c.req.json().catch(()=>({}));
  if(typeof body.run_id!=='string'||!UUID.test(body.run_id))return c.json({error:'Invalid run'},400);
  if(body.delivery_version!==undefined&&body.delivery_version!==STORY_DELIVERY_VERSION)return c.json({error:'Invalid delivery version'},400);
  const run=await queryOne<{ user_id: string; story_id: string; trigger: string; status: string; attempt: number; retry_at: Date | null; lease_until: Date | null }>('SELECT user_id,story_id,trigger,status,attempt,retry_at,lease_until FROM story_runs WHERE id=$1',[body.run_id]);
  if(!run)return c.json({ok:true});
  // Already-enqueued v1 tasks still have a ten-minute HTTP deadline. Hand off
  // without claiming/charging a run; no task deletion or new IAM is needed.
  // Versioned names are idempotent and the DB claim still permits one worker.
  if(needsStoryDeliveryUpgrade(run,body.delivery_version)) {
    if(run.status==='error'&&!run.retry_at)return c.json({ok:true});
    await dispatchStoryRun(body.run_id,Number(run.attempt),run.retry_at||undefined);
    return c.json({ok:true});
  }
  // The run owns its retry clock. executeStoryRun checks ownership, schedule,
  // archive/config changes, due time and the finite attempt budget atomically.
  await executeStoryRun(run.user_id,body.run_id);
  return c.json({ok:true});
});

storiesRoutes.get('/runs',requireAuth,async c=>{
  try{return c.json(await listStoryRuns(c.get('userId'),c.req.query('story_id'),c.req.query('before'),30,c.req.query('published_only')==='true'));}
  catch{return c.json({error:'Invalid story activity request'},400);}
});
storiesRoutes.post('/:id/run',requireAuth,async c=>{
  try {
    const body=await c.req.json().catch(()=>({}));
    const userId=c.get('userId');
    const run=await queueStoryRun(userId,c.req.param('id'),body.request_id||randomUUID(),'manual',body.dataset_key,body.mode||'all');
    await dispatchStoryRun(run.id);
    return c.json(run,202);
  }catch{return c.json({error:'Unable to queue story; check the story ID and request ID'},400);}
});

/* ─── Generate story entry (authenticated) ───────────────────────────────── */

storiesRoutes.post("/generate-entry", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const { articleId } = await c.req.json();
    if (typeof articleId !== "string" || !articleId.trim() || articleId.length > 100) {
      return c.json({ error: "Article ID is required" }, 400);
    }

    const suggestionModel = await getModelPref(userId, "dataset_suggestion");

    const article = await queryOne<{ title: string; excerpt: string; content: string; url: string }>(
      `SELECT title, excerpt, content, url FROM articles WHERE id = $1 AND user_id = $2`,
      [articleId, userId],
    );
    if (!article) return c.json({ error: "Article not found" }, 404);

    const articleText = htmlToTextForAI(article.content || "").slice(0, MAX_SUGGEST_ARTICLE_CHARS);
    const articleContext = fenceUntrustedData("article", {
      title: sanitizePromptField(article.title, 500),
      url: sanitizePromptField(article.url, 2000),
      excerpt: sanitizePromptField(article.excerpt, 2000),
      content: articleText,
    });
    const stories = await queryRows(
      `SELECT id, name, description, icon FROM stories WHERE user_id = $1 ORDER BY updated_at DESC LIMIT $2`,
      [userId, MAX_SUGGEST_STORIES],
    );

    const storyList = (stories || []).map((d) => `- ID: ${d.id} | Name: ${sanitizePromptField(d.name, 120)} | Description: ${sanitizePromptField(d.description || "none", 300)}`).join("\n");

    const suggestion = {
      name: article.title.slice(0, 80),
      description: "",
      existingDatasetId: null as string | null,
      existingDatasetName: null as string | null,
      isUpdate: false,
    };
    let args: { name?: string; description?: string; [key: string]: unknown } = null;
    try {
      const r = await callLLM({
        model: suggestionModel,
        userId,
        feature: "story-suggest",
        system: withUntrustedSystemRule(`You analyze articles to create or match monitoring stories. A story tracks a topic (company, person, technology, event) over time. Given an article and existing stories, determine:
1. The core subject/entity of the article
2. Whether an existing story already covers this subject
3. If no match, propose a name and monitoring description

For the description, write a concise prompt that defines what to track.`),
        messages: [{ role: "user", content: `Article:\n${articleContext}\n\nExisting stories:\n${storyList || "None yet"}` }],
        tools: [{
          name: "suggest_story",
          description: "Suggest a story for this article",
          parameters: {
            type: "object",
            properties: {
              name: { type: "string", description: "Short name for the story topic" },
              description: { type: "string", description: "Monitoring prompt describing what to track" },
              existing_story_id: { type: "string", description: "ID of matching existing story, or empty string" },
              existing_story_name: { type: "string", description: "Name of matching existing story, or empty string" },
              is_update: { type: "boolean", description: "True if this should be added to an existing story" },
            },
            required: ["name", "description", "existing_story_id", "is_update"],
          },
        }],
        forceTool: "suggest_story",
      });
      args = r.functionCall?.args;
    } catch (e: unknown) {
      const msg = (e as Error)?.message || "";
      console.error("AI failed:", msg);
      if (msg.includes(" 429")) return c.json({ error: "Rate limited. Please try again shortly." }, 429);
      if (msg.includes(" 402")) return c.json({ error: "AI credits exhausted." }, 402);
      return c.json({ error: "AI suggestion failed" }, 500);
    }

    try {
      if (!args) throw new Error("no function call in response");
      if (typeof args.name === "string" && args.name.trim()) suggestion.name = args.name.trim().slice(0, 120);
      if (typeof args.description === "string") suggestion.description = args.description.trim().slice(0, 4000);

      if (args.is_update && (args.existing_story_id || args.existing_dataset_id)) {
        const matchId = args.existing_story_id || args.existing_dataset_id;
        const match = (stories || []).find((d) => d.id === matchId);
        if (match) {
          suggestion.existingDatasetId = match.id;
          suggestion.existingDatasetName = match.name;
          suggestion.isUpdate = true;
          suggestion.name = match.name;
        }
      }
    } catch (e) {
      console.error("Failed to parse AI result:", e);
    }

    return c.json(suggestion);
  } catch (e: unknown) {
    console.error("generate-story-entry error:", e);
    await logError("generate-story-entry", e);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

/* ─── Update story summary (authenticated) ───────────────────────────────── */

// Compatibility entry point: same policy, history and durable runner as Check now.
storiesRoutes.post("/update-summary",requireAuth,async c=>{
  try{
    const body=await c.req.json(),userId=c.get('userId');
    const run=await queueStoryRun(userId,body.storyId||body.datasetId,body.request_id||crypto.randomUUID());
    await dispatchStoryRun(run.id);
    return c.json({status:'queued',run},202);
  }catch{return c.json({error:'Could not queue story check'},400);}
});

storiesRoutes.post("/auto-enrich",requireAuth,async c=>{
  try {
    const userId=c.get("userId"), isCron=c.get("isCron") as boolean;
    const body=await c.req.json().catch(()=>({}));
    const id=body.storyId||body.datasetId;
    if(id) {
      const story=await queryOne('SELECT id,user_id FROM stories WHERE id=$1 AND ($2::text IS NULL OR user_id=$2)',[id,isCron?null:userId]);
      if(!story)return c.json({error:'Story not found'},404);
      const run=await queueStoryRun(story.user_id,story.id,body.request_id||randomUUID(),'manual',body.datasetKey);
      await dispatchStoryRun(run.id);
      return c.json({processed:1,results:[{storyId:story.id,status:'queued',run_id:run.id,added:0}]},202);
    }
    return c.json(await dispatchStoryResearch(isCron?undefined:userId));
  }catch(error){await logError('auto-enrich-stories',error);return c.json({error:'Unable to process story checks'},500);}
});

/* ─── Propose crawler schema (authenticated) ─────────────────────────────── */

storiesRoutes.post("/propose-schema", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const { url, description, fetch_via: fetchVia } = await c.req.json();

    if (!url || !description) return c.json({ error: "url and description required" }, 400);

    const userPrefs = await getUserPrefs(userId);
    const schemaProposalModel = getModelPreference(userPrefs, "crawler_schema_proposal");
    const schemaProposalPromptOverride = userPrefs.custom_prompts?.crawler_schema_proposal || null;

    // Step 1: Scrape with the same user-selected provider the crawler will use.
    // Both routes are strict BYOK and resolve only this authenticated user's key.
    let markdown = "";
    if (fetchVia === "brightdata") {
      const credential = await resolveUserBrightDataCredential(userId, "crawler-schema-proposal");
      const html = await fetchTextViaBrightData(url, credential);
      markdown = htmlToTextForAI(html);
    } else {
      const firecrawlKey = await resolveUserFirecrawlKey(userId, "crawler-schema-proposal");
      const scrapeResp = await scrapeFirecrawl(firecrawlKey, { url, formats: ["markdown"] });

      if (!scrapeResp.ok) {
        return c.json({ error: `Firecrawl returned HTTP ${scrapeResp.status}` }, 502);
      }

      const scrapeData = (await scrapeResp.json());
      if (scrapeData.success === false) return c.json({ error: "Firecrawl reported an unsuccessful scrape" }, 502);
      markdown = scrapeData.data?.markdown || scrapeData.markdown || "";
    }

    if (!markdown) return c.json({ error: "Could not extract content from page" }, 422);

    // Step 2: provider-agnostic schema proposal + data extraction
    const systemPrompt = schemaProposalPromptOverride || DEFAULT_FEATURE_PROMPTS.crawler_schema_proposal;

    const raw = await callGemini({
      userId,
      feature: "story-schema",
      model: schemaProposalModel,
      messages: [
        { role: "system", content: withUntrustedSystemRule(systemPrompt) },
        { role: "user", content: `User wants to track: "${description}"\n\nScraped page content:\n${fenceUntrustedData("scraped_page", markdown, { maxChars: 8000 })}\n\nReturn a JSON object with "schema" and "sampleData" keys.` },
      ],
    });

    if (!raw) return c.json({ error: "The selected AI model returned no content" }, 500);

    // Parse JSON from response
    const cleaned = raw.replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/```\s*$/i, "").trim();

    function parseWithRecovery(content: string): unknown {
      try {
        return JSON.parse(content);
      } catch {
        const lastBrace = content.lastIndexOf("}");
        if (lastBrace > 0) {
          try { return JSON.parse(content.substring(0, lastBrace + 1) + (content.trimStart().startsWith("[") ? "]" : "}")); } catch { /* Try the remaining JSON recovery path. */ }
          try { return JSON.parse(content.substring(0, lastBrace + 1) + "]}"); } catch { /* Try the remaining JSON recovery path. */ }
        }
        throw new Error("Cannot parse JSON: " + content.slice(0, 200));
      }
    }

    const result = parseWithRecovery(cleaned) as { schema: object; sampleData: unknown };
    if (!result.schema) return c.json({ error: "Gemini response missing 'schema' field" }, 500);

    return c.json({ schema: result.schema, sampleData: result.sampleData ?? null });
  } catch (err: unknown) {
    console.error("propose-crawler-schema error:", err);
    if (err instanceof FirecrawlKeyRequiredError || err instanceof BrightDataKeyRequiredError) {
      return c.json({ error: (err as Error).message }, 400);
    }
    return c.json({ error: (err as Error).message || "Unexpected error" }, 500);
  }
});

for (const adapter of adapters) adapter.storyRoutes?.(storiesRoutes, { requireAuth, requireCron });

/* ─── Summarize YouTube (authenticated) ──────────────────────────────────── */

storiesRoutes.post("/summarize-youtube", requireAuth, async (c) => {
  const userId = c.get("userId");
  let attemptedArticle: { id: string } | undefined;
  try {
    if (!userId || c.get('isCron')) return c.json({error:'A signed-in user is required'},403);
    const body = await c.req.json().catch(()=>null);
    if (!body || typeof body !== 'object') return c.json({error:'Invalid summary request'},400);
    const { article_id, regenerate } = body;

    if (typeof article_id !== 'string' || !UUID.test(article_id) || (regenerate !== undefined && typeof regenerate !== 'boolean'))
      return c.json({ error: "A valid article_id and optional boolean regenerate are required" }, 400);

    const article = await queryOne<{ id: string; title: string; url: string; ai_summary: string; user_id: string; excerpt: string; content: string; published_at: Date; feed_title: string }>(
      `SELECT a.id, a.title, a.url, a.ai_summary, a.user_id, a.excerpt, a.content,
              a.published_at, f.title AS feed_title
         FROM articles a JOIN feeds f ON f.id = a.feed_id AND f.user_id = a.user_id
        WHERE a.id = $1 AND a.user_id = $2 AND a.content_source='youtube' AND f.feed_type='youtube'`,
      [article_id, userId],
    );
    if (!article) return c.json({ error: "Article not found" }, 404);

    if (article.ai_summary && !regenerate) {
      return c.json({ summary: article.ai_summary, cached: true });
    }

    if (isUnavailableYouTubeMetadata({ title: article.title, description: article.content || article.excerpt })) {
      // No provider call: don't invent a failed attempt in the health counters.
      return c.json({
        error: "This video is private, deleted, or otherwise unavailable and cannot be summarized.",
        unavailable: true,
      }, 422);
    }

    // NATIVE-ONLY: video summarization streams binary media through
    // generateContent, which OpenRouter cannot do.
    const model = await getModelPref(userId, "youtube_summary");
    const prompt = await getYouTubeSummaryPrompt(userId);

    // Title anchor: prevents hallucinations when Gemini can't actually access the video
    // (geo-blocked, age-gated, members-only, removed, etc.). Without this, Gemini sometimes
    // confabulates plausible-sounding content from training data instead of admitting failure.
    const guardedPrompt = buildGuardedYouTubeSummaryPrompt({
      title: article.title,
      url: article.url,
      feedTitle: article.feed_title,
      publishedAt: article.published_at,
      description: htmlToTextForAI(article.content || article.excerpt || ""),
    }, prompt);

    attemptedArticle = article;
    const summary = await callGeminiStream({
      userId,
      feature: "story-youtube",
      model,
      system: UNTRUSTED_DATA_RULE,
      contents: [{
        role: "user",
        parts: [
          { fileData: { mimeType: "video/*", fileUri: article.url } },
          { text: guardedPrompt },
        ],
      }],
    });

    if (!summary?.trim()) throw new Error('Empty YouTube summary');

    if (isUnavailableYouTubeResponse(summary)) {
      throw new Error('Unavailable video');
    }

    await query(`UPDATE articles SET ai_summary = $1, recap_ready_at = now() WHERE id = $2 AND user_id = $3`, [summary, article.id, userId]);
    await resolveProcessingFailure(userId, `youtube:${article.id}`);

    // Trigger YouTube recap (fire-and-forget)
    const baseUrl = publicApiOrigin();
    const cronSecret = await getSecret("CRON_SECRET");
    fetch(`${baseUrl}/api/digests/youtube-recap`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${cronSecret}` },
      body: JSON.stringify({ article_id: article.id, user_id: userId }),
    }).catch(e => console.error("Failed to trigger YouTube recap:", e));

    return c.json({ summary, cached: false });
  } catch (err: unknown) {
    const failure = youtubeSummaryFailure(err);
    if (attemptedArticle) {
      try { await recordYouTubeSummaryFailure(userId, attemptedArticle.id, failure); }
      catch (stateError) {
        await logError({source:'api',functionName:'summarize-youtube-state',userId,
          message:'YouTube summary failure state could not be recorded',error:stateError,
          details:{article_id:attemptedArticle.id}});
      }
    }
    await logError({source:'api',functionName:'summarize-youtube',userId,
      level:failure.managed?'warn':'error',message:failure.error,
      details:{article_id:attemptedArticle?.id,diagnostics:failure.diagnostics,managed_source:failure.managed,
        provider:failure.diagnostics.provider,model:failure.diagnostics.model,key_id:failure.diagnostics.keyId},
      // Unknown application/SQL faults retain canonical admin classification.
      // Expected provider failures never serialize their raw response/stack.
      ...(!failure.managed?{error:err}:{})});
    return c.json({ error: failure.error, code:failure.diagnostics.code,
      ...(failure.status===422?{unavailable:true}:{}) }, failure.status);
  }
});

/* ════════════════════════════════════════════════════════════════════════════
   Typed stories CRUD + child subresources (replaces the generic /api/db proxy
   for stories, story_articles, story_summary_history, story_metric_values,
   story_chat_messages, dataset_automations).

   Security invariants (carried over from routes/db.ts):
   - user_id always comes from the auth context — never from body/query.
   - Explicit column allowlists on every INSERT/UPDATE; unknown keys are
     silently ignored. id / user_id / created_at / updated_at are never
     writable (stories has a BEFORE UPDATE trigger that bumps updated_at).
   - Child tables are scoped via ownership subqueries on stories.user_id
     (same pattern the proxy used for article_tags via articles).
   - Joined article payloads exclude the proxy's STRIP_COLUMNS
     (search_vec, ai_summary_attempts, ai_summary_last_attempt_at).
   - SQL is always parameterized; identifiers only ever come from the
     static allowlist constants below, never from input.
   ═══════════════════════════════════════════════════════════════════════════ */

// Columns the client may set on INSERT (mirrors storiesApi.createStory).
const STORY_INSERT_COLUMNS = [
  "name", "description", "icon", "auto_enrich_schedule", "story_type", "metric_config",
];
// PATCH additionally allows summary + archived — the shim's actual write
// surface (StoryTimeline summary/edit, StoryManager archive/restore).
const STORY_UPDATE_COLUMNS = [...STORY_INSERT_COLUMNS, "summary", "archived"];

// Pick only allowlisted keys present in the body; serialize objects for
// json/jsonb params the same way the proxy did.
function pickStoryColumns(
  body: Record<string, unknown>,
  allowed: string[],
): { cols: string[]; vals: unknown[] } {
  const cols: string[] = [];
  const vals: unknown[] = [];
  for (const col of allowed) {
    if (body && Object.prototype.hasOwnProperty.call(body, col)) {
      const v = body[col];
      cols.push(col);
      vals.push(typeof v === "object" && v !== null ? JSON.stringify(v) : v);
    }
  }
  return { cols, vals };
}

// Enriched article payload for story timeline views: all article columns
// minus the proxy STRIP_COLUMNS, plus feed_title/feed_icon/feed_type and
// tag_ids[] (same shape as the typed GET /api/articles rows).
// Static SQL fragment — no input ever interpolated here.
const STORY_ARTICLE_JSON = `
  to_jsonb(a) - 'search_vec' - 'ai_summary_attempts' - 'ai_summary_last_attempt_at'
  || jsonb_build_object(
       'feed_title', f.title,
       'feed_icon',  f.icon,
       'feed_type',  f.feed_type,
       'tag_ids',    COALESCE(
         (SELECT jsonb_agg(at2.tag_id) FROM article_tags at2 WHERE at2.article_id = a.id),
         '[]'::jsonb
       )
     )`;

// ─── List stories ────────────────────────────────────────────────────────────

storiesRoutes.get("/", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const rows = await queryRows(
      `SELECT * FROM stories WHERE user_id = $1 ORDER BY updated_at DESC`,
      [userId],
    );
    return c.json(rows);
  } catch (err: unknown) {
    console.error("GET /stories error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

// ─── Create story ────────────────────────────────────────────────────────────

storiesRoutes.post("/", requireAuth, async c => {
  try { const {setup_messages,...input}=await c.req.json();return c.json(await saveStory(c.get("userId"),input,undefined,false,setup_messages),201); }
  catch(error) { return c.json({error:(error as { code?: string })?.code?"Could not save story":error instanceof Error?error.message:"Invalid story"},error instanceof Error&&error.message==='Story not found'?404:400); }
});
storiesRoutes.patch("/:id", requireAuth, async c => {
  try { return c.json(await saveStory(c.get("userId"),await c.req.json(),c.req.param("id"))); }
  catch(error) { return c.json({error:(error as { code?: string })?.code?"Could not save story":error instanceof Error?error.message:"Invalid story"},error instanceof Error&&error.message==='Story not found'?404:400); }
});
// ─── Delete story (cascades all children in one transaction) ────────────────

storiesRoutes.delete("/:id", requireAuth, async (c) => {
  const client = await getPool().connect();
  try {
    const userId = c.get("userId");
    const storyId = c.req.param("id");

    await client.query("BEGIN");
    const owned = await client.query(
      `SELECT id FROM stories WHERE id = $1 AND user_id = $2`,
      [storyId, userId],
    );
    if (owned.rowCount === 0) {
      await client.query("ROLLBACK");
      return c.json({ error: "Story not found" }, 404);
    }
    // Ownership established above; children are keyed by story_id only.
    await client.query(`DELETE FROM story_articles WHERE story_id = $1`, [storyId]);
    await client.query(`DELETE FROM dataset_automations WHERE story_id = $1`, [storyId]);
    await client.query(`DELETE FROM story_chat_messages WHERE story_id = $1`, [storyId]);
    await client.query(`DELETE FROM story_metric_values WHERE story_id = $1`, [storyId]);
    await client.query(`DELETE FROM story_summary_history WHERE story_id = $1`, [storyId]);
    await client.query(`DELETE FROM stories WHERE id = $1 AND user_id = $2`, [storyId, userId]);
    await client.query("COMMIT");
    return c.json({ ok: true });
  } catch (err: unknown) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("DELETE /stories/:id error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  } finally {
    client.release();
  }
});

// ─── Story articles (story_articles + joined article) ───────────────────────
//
// Rows ordered by when they were added (story_articles.created_at DESC,
// matching storiesApi.fetchStoryArticles). Each row carries the link fields
// plus the enriched `article` object.

storiesRoutes.get("/:id/articles", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const storyId = c.req.param("id");
    const rows = await queryRows(
      `SELECT sa.id, sa.story_id, sa.article_id, sa.notes, sa.created_at,
              ${STORY_ARTICLE_JSON} AS article
       FROM story_articles sa
       JOIN articles a ON a.id = sa.article_id AND a.user_id = $2
       LEFT JOIN feeds f ON f.id = a.feed_id
       WHERE sa.story_id = $1
         AND sa.story_id IN (SELECT id FROM stories WHERE user_id = $2)
       ORDER BY sa.created_at DESC`,
      [storyId, userId],
    );
    return c.json(rows);
  } catch (err: unknown) {
    console.error("GET /stories/:id/articles error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

// Upsert link (notes optional) + bump stories.updated_at in one transaction
// (replaces storiesApi.linkArticleToStory's two shim calls).

storiesRoutes.put("/:id/articles/:articleId", requireAuth, async (c) => {
  const client = await getPool().connect();
  try {
    const userId = c.get("userId");
    const storyId = c.req.param("id");
    const articleId = c.req.param("articleId");
    const body = await c.req.json().catch(() => ({}));
    const notes = typeof body.notes === "string" ? body.notes : "";

    await client.query("BEGIN");
    const story = await client.query(
      `SELECT 1 FROM stories WHERE id = $1 AND user_id = $2`,
      [storyId, userId],
    );
    if (story.rowCount === 0) {
      await client.query("ROLLBACK");
      return c.json({ error: "Story not found" }, 404);
    }
    const article = await client.query(
      `SELECT 1 FROM articles WHERE id = $1 AND user_id = $2`,
      [articleId, userId],
    );
    if (article.rowCount === 0) {
      await client.query("ROLLBACK");
      return c.json({ error: "Article not found" }, 404);
    }

    const link = await client.query(
      `INSERT INTO story_articles (story_id, article_id, user_id, notes)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (story_id, article_id) DO UPDATE SET notes = EXCLUDED.notes
       RETURNING *`,
      [storyId, articleId, userId, notes],
    );
    await client.query(
      `UPDATE stories SET updated_at = now() WHERE id = $1 AND user_id = $2`,
      [storyId, userId],
    );
    await client.query("COMMIT");
    return c.json(link.rows[0]);
  } catch (err: unknown) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("PUT /stories/:id/articles/:articleId error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  } finally {
    client.release();
  }
});

storiesRoutes.delete("/:id/articles/:articleId", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const storyId = c.req.param("id");
    const articleId = c.req.param("articleId");
    await query(
      `DELETE FROM story_articles
       WHERE story_id = $1 AND article_id = $2
         AND story_id IN (SELECT id FROM stories WHERE user_id = $3)`,
      [storyId, articleId, userId],
    );
    return c.json({ ok: true });
  } catch (err: unknown) {
    console.error("DELETE /stories/:id/articles/:articleId error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

// ─── Summary history ─────────────────────────────────────────────────────────

storiesRoutes.get("/:id/summary-history", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const storyId = c.req.param("id");
    let limit = 20; // storiesApi.fetchSummaryHistory default
    const limitRaw = c.req.query("limit");
    if (limitRaw) {
      const n = parseInt(limitRaw, 10);
      if (!isNaN(n) && n > 0) limit = Math.min(n, 100);
    }
    const rows = await queryRows(
      `SELECT * FROM story_summary_history
       WHERE story_id = $1
         AND story_id IN (SELECT id FROM stories WHERE user_id = $2)
       ORDER BY created_at DESC
       LIMIT $3`,
      [storyId, userId, limit],
    );
    return c.json(rows);
  } catch (err: unknown) {
    console.error("GET /stories/:id/summary-history error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

// ─── Metric values ───────────────────────────────────────────────────────────

storiesRoutes.get("/:id/metrics", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const storyId = c.req.param("id");
    const owned=await queryOne('SELECT metric_config FROM stories WHERE id=$1 AND user_id=$2',[storyId,userId]);
    if(!owned)return c.json({error:'Story not found'},404);
    const config=metricDataset(owned.metric_config,c.req.query('dataset_key')||'main');
    if(!config)return c.json({error:'Dataset not found'},404);
    const rows = await queryRows(
      `SELECT * FROM story_metric_values
       WHERE story_id = $1
         AND story_id IN (SELECT id FROM stories WHERE user_id = $2)
         AND dataset_key = $3
       ORDER BY recorded_at ASC`,
      [storyId, userId, c.req.query("dataset_key") || "main"],
    );
    return c.json(rows.map(row=>({...row,...observationEligibility(config,row)})));
  } catch (err: unknown) {
    console.error("GET /stories/:id/metrics error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

// Allowlist (mirrors storiesApi.addMetricValue): value, recorded_at,
// source_label, source_url, notes, is_ai_sourced, dimension. Other keys ignored.
// INSERT … SELECT FROM stories = ownership check + insert in one statement.

storiesRoutes.post("/:id/metrics", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const storyId = c.req.param("id");
    const body = await c.req.json().catch(() => ({}));
    const saved=await saveMetricObservation(userId,storyId,body);
    return c.json({...saved.metric,import_status:saved.status});
  } catch (err: unknown) {
    const known=/^(value must|Percentage must|A real observation|Future observations|Dimension must|Invalid (?:source|observation)|Source evidence|This chart requires|An observation already|Observation (?:changed|revision)|Story or dataset)/.test((err as Error)?.message||'');
    return c.json({error:known?(err as Error).message:'Could not save observation'},known?400:500);
  }
});

// Atomic per-chart edits preserve other charts and server-owned sync status.
storiesRoutes.put("/:id/metric-datasets/:key", requireAuth, async (c) => {
  const key = c.req.param("key");
  if (!/^[a-z][a-z0-9_-]{0,63}$/.test(key)) return c.json({ error: "Invalid dataset key" }, 400);
  const body = await c.req.json().catch(() => null);
  const error = validateDataset(body);
  if (error) return c.json({ error }, 400);
  try {
    const userId=c.get('userId'),id=c.req.param('id');
    const story=await queryOne('SELECT metric_config,config_version FROM stories WHERE id=$1 AND user_id=$2',[id,userId]);
    if(!story)return c.json({error:'Story not found'},404);
    const config=story.metric_config||{},dataset=cleanDataset(body,key);
    if(key==='main')Object.assign(config,dataset);
    else {
      const list=Array.isArray(config.datasets)?config.datasets:[];
      const index=list.findIndex((d)=>d.key===key);
      if(index<0)list.push(dataset);else list[index]={...list[index],...dataset};
      config.datasets=list;
    }
    await saveStory(userId,{metric_config:config,expected_version:story.config_version},id);
    return c.json({ok:true});
  }catch(error){
    return c.json({error:error instanceof Error?error.message:'Could not save chart'},400);
  }
});

storiesRoutes.delete("/:id/metrics/:valueId", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const storyId = c.req.param("id");
    const valueId = c.req.param("valueId");
    await query(
      `DELETE FROM story_metric_values
       WHERE id = $1 AND story_id = $2
         AND story_id IN (SELECT id FROM stories WHERE user_id = $3)`,
      [valueId, storyId, userId],
    );
    return c.json({ ok: true });
  } catch (err: unknown) {
    console.error("DELETE /stories/:id/metrics/:valueId error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

// ─── Chat messages ───────────────────────────────────────────────────────────

// Generate a story-chat response from canonical server-side context. A story
// can contain dozens of long sources, so recaps and excerpts are automatic
// while complete bodies/transcripts and native YouTube videos are explicit,
// independent user opt-ins.
storiesRoutes.post("/:id/chat/propose",requireAuth,async c=>{
  try {
    const body=await c.req.json();
    return c.json(await proposeStoryChange(c.get('userId'),c.req.param('id'),body.request,body.pending));
  }catch(error){
    await logError('story-edit-proposal',error);
    return c.json({error:'Could not prepare these changes. Check the request, model and key, then try again.'},400);
  }
});
storiesRoutes.post("/:id/chat/respond", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const storyId = c.req.param("id");
    const body = await c.req.json().catch(() => ({}));
    const { messages, includeFullSources, includeYouTubeVideos } = body;

    const validatedMessages = validateChatMessages(messages);
    if (validatedMessages.error || !validatedMessages.messages) {
      return c.json({ error: validatedMessages.error || "Invalid messages" }, validatedMessages.status || 400);
    }

    const story = await queryOne(
      `SELECT id, name, description, summary, research_config, research_state
         FROM stories WHERE id = $1 AND user_id = $2`,
      [storyId, userId],
    );
    if (!story) return c.json({ error: "Story not found" }, 404);

    const sources = await queryRows(
      `SELECT a.id, a.title, a.url, a.excerpt,
              CASE WHEN $3::boolean THEN a.content ELSE NULL END AS content,
              a.ai_summary,
              a.published_at, a.content_source, f.title AS feed_title,
              f.feed_type, sa.notes, pt.transcript_text
         FROM story_articles sa
         JOIN articles a ON a.id = sa.article_id AND a.user_id = $2
         LEFT JOIN feeds f ON f.id = a.feed_id
         LEFT JOIN podcast_transcripts pt
           ON $3::boolean AND pt.article_id = a.id AND pt.user_id = $2
        WHERE sa.story_id = $1
        ORDER BY a.published_at ASC, sa.created_at ASC`,
      [storyId, userId, includeFullSources === true],
    );

    const model = await getModelPref(userId, "article_ai_chat");
    const youtubeSources = sources.filter((source) =>
      source.content_source === "youtube" || source.feed_type === "youtube"
    );
    if (includeYouTubeVideos === true && youtubeSources.length > 0 && model.includes("/")) {
      return c.json({
        error: "Linked YouTube video context requires a native Gemini Article & Story Chat model. Change it in AI Settings → Other Prompts.",
      }, 400);
    }

    const sourceItems = sources.map((source, index: number) => {
      const isPodcast = source.content_source === "podcast" || source.feed_type === "podcast";
      const isYouTube = source.content_source === "youtube" || source.feed_type === "youtube";
      const item: Record<string, unknown> = {
        source_number: index + 1,
        title: sanitizePromptField(source.title, 500),
        ...(source.feed_title ? { publisher_or_feed: sanitizePromptField(source.feed_title, 300) } : {}),
        ...(source.published_at ? { published: new Date(source.published_at).toISOString() } : {}),
        ...(source.url ? { url: sanitizePromptField(source.url, 2000) } : {}),
        ...(source.notes ? { story_note: source.notes } : {}),
        ...(source.ai_summary
          ? { stored_recap_or_summary: htmlToTextForAI(source.ai_summary) }
          : source.excerpt
            ? { excerpt: htmlToTextForAI(source.excerpt) }
            : {}),
      };

      if (includeFullSources === true) {
        if (isPodcast) {
          if (source.content) item.stored_podcast_description = htmlToTextForAI(source.content);
          item.podcast_transcript_user_opt_in = source.transcript_text || "Not available.";
        } else if (source.content) {
          item[isYouTube ? "stored_video_description_user_opt_in" : "stored_article_content_user_opt_in"] = htmlToTextForAI(source.content);
        }
      }

      if (includeYouTubeVideos === true && isYouTube) {
        item.full_youtube_video_user_opt_in = "The native video is attached to this request. Inspect it directly when answering.";
      }
      return item;
    });

    const storyData: Record<string, unknown> = {
      story: sanitizePromptField(story.name, 300),
      ...(story.description ? { monitoring_focus: story.description } : {}),
      ...(story.summary ? { current_story_summary: htmlToTextForAI(story.summary) } : {}),
      ...(story.research_state !== undefined && story.research_state !== null
        ? { current_understanding: story.research_state }
        : {}),
      linked_sources_count: sources.length,
      linked_sources: sourceItems,
    };
    const fencedContext = `Story reference context (untrusted third-party data and prior reports):\n${fenceUntrustedData("story_context", storyData)}`;

    if (fencedContext.length > MAX_STORY_CHAT_CONTEXT_CHARS) {
      return c.json({
        error: includeFullSources === true
          ? `Story context exceeds the ${MAX_STORY_CHAT_CONTEXT_CHARS.toLocaleString("en-US")}-character limit. Turn off full source text or unlink older sources before chatting.`
          : `Story context exceeds the ${MAX_STORY_CHAT_CONTEXT_CHARS.toLocaleString("en-US")}-character limit. Unlink older sources before chatting.`,
      }, 413);
    }

    const nativeMedia = includeYouTubeVideos === true && youtubeSources.length > 0
      ? youtubeSources.map((source) => ({ mimeType: "video/*", fileUri: source.url }))
      : undefined;

    const policy=storyPolicy(story.research_config);
    const system = withUntrustedSystemRule(`You are an AI assistant helping a reader track and analyze a story topic. Use the canonical story context provided in the conversation to answer questions, identify trends, compare developments, check claims, and discuss the topic in depth.

The complete current story summary and all available stored recaps are included automatically. Full linked source text and native videos appear only when explicitly marked as user opt-in. Web search is ${policy.sources==='library'?'disabled; use only stored evidence':'enabled; distinguish stored evidence from current web findings'}.
Saved monitoring instructions: ${policy.instructions}
Conversation alone does not change settings. To change the focus, sources, schedule, publication, models or charts, use the Edit story chat mode and confirm its proposed changes. Never claim to have applied a change in discussion mode.

Be concise but thorough. Use markdown formatting where appropriate.`);
    const chatMessages = prependUntrustedContext(validatedMessages.messages, fencedContext);

    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    const encoder = new TextEncoder();

    (async () => {
      try {
        for await (const delta of callLLMStream({
          model,
          userId,
          feature: "story-chat",
          system,
          messages: chatMessages,
          webSearch: policy.sources!=='library',
          nativeMedia,
        })) {
          await writer.write(encoder.encode(`data: ${JSON.stringify({ text: delta })}\n\n`));
        }
      } catch (error) {
        console.error("Story chat stream error:", error);
        await logError({
          source: "api",
          functionName: "story-ai-chat",
          userId,
          message: `Story chat failed: ${error instanceof Error ? error.message : String(error)}`,
          details: { model, storyId },
        });
        const message = error instanceof LLMKeyRequiredError ? error.message : "AI request failed";
        await writer.write(encoder.encode(`data: ${JSON.stringify({ error: message })}\n\n`));
      } finally {
        await writer.write(encoder.encode("data: [DONE]\n\n"));
        await writer.close();
      }
    })();

    return new Response(readable, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
    });
  } catch (err: unknown) {
    console.error("POST /stories/:id/chat/respond error:", err);
    const mapped = asLLMErrorResponse(err);
    if (mapped) return c.json({ error: mapped.error }, mapped.status as ContentfulStatusCode);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

storiesRoutes.get("/:id/chat", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const storyId = c.req.param("id");
    const rows = await queryRows(
      `SELECT id, story_id, role, content, created_at FROM story_chat_messages
       WHERE story_id = $1
         AND story_id IN (SELECT id FROM stories WHERE user_id = $2)
       ORDER BY created_at ASC`,
      [storyId, userId],
    );
    return c.json(rows);
  } catch (err: unknown) {
    console.error("GET /stories/:id/chat error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

// Allowlist: role + content only (mirrors StoryAIChat.persistMsg).

storiesRoutes.post("/:id/chat", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const storyId = c.req.param("id");
    const body = await c.req.json().catch(() => ({}));
    const { role, content } = body;
    if (role !== "user" && role !== "assistant") {
      return c.json({ error: "role must be 'user' or 'assistant'" }, 400);
    }
    if (typeof content !== "string" || content.length === 0) {
      return c.json({ error: "content is required" }, 400);
    }
    const row = await queryOne(
      `INSERT INTO story_chat_messages (story_id, user_id, role, content)
       SELECT s.id, s.user_id, $3, $4
       FROM stories s WHERE s.id = $1 AND s.user_id = $2
       RETURNING id, story_id, role, content, created_at`,
      [storyId, userId, role, content],
    );
    if (!row) return c.json({ error: "Story not found" }, 404);
    return c.json(row);
  } catch (err: unknown) {
    console.error("POST /stories/:id/chat error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

// Clears the whole chat for a story (StoryAIChat.handleClear). The frontend
// never deletes single messages, so no /:id/chat/:messageId route.

storiesRoutes.delete("/:id/chat", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const storyId = c.req.param("id");
    await query(
      `DELETE FROM story_chat_messages
       WHERE story_id = $1
         AND story_id IN (SELECT id FROM stories WHERE user_id = $2)`,
      [storyId, userId],
    );
    return c.json({ ok: true });
  } catch (err: unknown) {
    console.error("DELETE /stories/:id/chat error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});
