import { readerOrigin } from "../lib/publicOrigins.js";
import { userTimeZone } from "../lib/scheduleTimeZone.js";
import { scheduleTimeZone } from "../lib/cloudResources.js";
import type { UserPreferences, RecapSettings, RecapSourceFilters } from "../lib/userPreferences.js";
import type { RecapArticle } from "../lib/recapCandidates.js";
import { adapterRecaps, recapRules, suppliedPhotosFor } from "../adapters/registry.js";
import { Hono } from "hono";
import { parseCustomRecapOptions, customRecapTypeDefaults, recapSourceType, customRecapWindow, type CustomRecapOptions } from "../lib/customRecapOptions.js";
import { xRecapAttributionRule } from "../lib/xAttribution.js";
import { compareRecapCandidates, buildRecapPresentationPolicy } from "../lib/feedRecapPolicy.js";
import { fetchRecapCandidates } from "../lib/recapCandidates.js";
import { requireAuth } from "../middleware/auth.js";
import { query, queryOne, queryRows } from "../lib/db.js";
import { logError } from "../lib/errorLogger.js";
import { flushProcessingFailureEmails, reportProcessingFailure, resolveProcessingFailure } from "../lib/processingFailures.js";
import {processingErrorDiagnostics,type ProcessingDiagnostics} from '../lib/processingDiagnostics.js';
import { evaluateAdminAlerts } from '../lib/adminAlerts.js';
import { getModelPref, getUserPrefs } from "../lib/gemini.js";
import { getSecret } from "../lib/secrets.js";
import { DEFAULT_PROMPTS, CITATION_CONTRACT, BULLET_EMOJI_RULE, EPISODE_METADATA_RULE } from "../lib/prompts.js";
import { prepareRecapVisuals, renderRecapEmailGallery, type RecapPhoto, type RecapVisuals } from "../lib/recapImages.js";
import { DEFAULT_FEATURE_PROMPTS } from "../lib/featurePrompts.js";
import { DEFAULT_MODEL_PREFERENCES, getRecapModelPreference } from "../lib/aiModels.js";
import { htmlToRecapText, stripHtml } from "../lib/xml.js";
import { callLLM } from "../lib/llm.js";
import { appendRecapOutputLanguage, DEFAULT_RECAP_OUTPUT_LANGUAGE, publicRecapOutputLanguages, normalizeRecapOutputLanguage } from "../lib/recapLanguage.js";
import {calendarWeekday,shiftCalendarDate,scheduleWallClock,scheduleCalendarDate,scheduledInstant} from "../lib/recapCalendar.js";
import { loadRecapDeduplication } from "../lib/recapDeduplication.js";
import { callRecapModel, publishRecap, releaseRecapGeneration, RecapGenerationDeadlineError, RECAP_WORK_MS, type RecapLease } from "../lib/recapGeneration.js";
import { claimRecapRecovery, failRecapRecovery, recapFingerprint, recapStep, RECAP_MAX_ATTEMPTS } from "../lib/recapRecovery.js";
import { attachRecapLease,queueRecapLease,pruneRecapRecovery } from "../lib/recapRecovery.js";
import { dispatchRecapJob,isRecapJob } from "../lib/recapJobs.js";
import { recapModelBudget,RECAP_MODEL_MS } from "../lib/recapExecution.js";
import { createRecapInputPreparer, incompleteRecapFinish, recapSourceText, renderRecapSources, type RecapInputSource } from "../lib/recapInputBudget.js";
import { escapeHtml, safeExternalUrl } from "../lib/html.js";
import {
  fetchWeatherData, fetchStockData, weatherEmailHtml, stocksEmailHtml, stocksPlainText,
  type WeatherData, type StockData, type WeatherLocation, type WeatherMetric,
  type TickerItem, type StockTimeframe,
} from "../lib/weather-stocks.js";

export const digestsRoutes = new Hono();

/* ─── Authenticated AI Settings defaults endpoints ──────────────────────── */

digestsRoutes.get("/prompt-defaults", requireAuth, (c) => {
  return c.json({ ...DEFAULT_PROMPTS, ...DEFAULT_FEATURE_PROMPTS });
});

digestsRoutes.get("/ai-settings-defaults", requireAuth, (c) => {
  return c.json({
    prompts: { ...DEFAULT_PROMPTS, ...DEFAULT_FEATURE_PROMPTS },
    models: DEFAULT_MODEL_PREFERENCES,
    recapOutputLanguages: publicRecapOutputLanguages(),
    recapOutputLanguageDefault: DEFAULT_RECAP_OUTPUT_LANGUAGE,
  });
});

/* ─── Helpers ────────────────────────────────────────────────────────────── */

/**
 * Safety net for citation rendering. The model is instructed to cite as [[N]], but custom
 * prompts can still drift (e.g. `[346]` wrapped in backticks). This strips backticks around
 * citation tokens and upgrades bracketed numbers to separated [[N]] tokens — but ONLY when
 * every number is a real article-ref number, so years/quoted footnotes like [2023] are left
 * alone. Both the in-app view and the recap email rely on [[N]] to render linked source badges.
 */
export function normalizeCitations(text: string, validRefs: Set<number>): string {
  if (!text) return text;
  // 1. Unwrap citation tokens that the model put inside inline code spans.
  let out = text.replace(/`(\s*\[\[?[\d\s,]+\]\]?\s*)`/g, "$1");
  // 2. Normalize [N] / [[N]] / [N, M] groups into separated [[N]] tokens, gated on valid refs.
  out = out.replace(/\[\[?\s*(\d[\d\s,]*?)\s*\]\]?/g, (match, inner: string) => {
    const nums = inner.split(",").map((s) => s.trim()).filter(Boolean);
    if (!nums.length || !nums.every((n) => /^\d+$/.test(n) && validRefs.has(parseInt(n, 10)))) {
      return match;
    }
    return nums.map((n) => `[[${parseInt(n, 10)}]]`).join(" ");
  });
  return out;
}

/**
 * Cheap relevance pass for topical recaps (anything but morning/evening). Given the user's
 * focus and a candidate list (title + short excerpt), returns only the on-topic articles so we
 * feed full content of just those. Returns null on any failure/empty → caller falls back to all.
 */
async function prefilterArticles<Article extends RecapArticle>(
  articles: Article[],
  topicText: string,
  model: string,
  userId: string,
  executionMode: "interactive" | "automatic" = "interactive",
  signal?: AbortSignal,
  lease?: RecapLease | null,
): Promise<Article[] | null> {
  if (!articles.length || !topicText) return null;
  const list = articles
    .map((a, i) => `[${i + 1}] ${a.feed_title || "Unknown source"}: "${a.title}" — ${stripHtml(a.excerpt || a.content || "").slice(0, 200)}`)
    .join("\n");
  const sourceFocusBlock = buildFeedRecapFocusBlock(articles);
  const sys =
    "You filter a candidate article list down to those relevant to the user's recap focus. " +
    "Output ONLY a JSON array of the integer numbers to keep (e.g. [1,4,12]). " +
    "Be inclusive when uncertain — only drop clearly off-topic items.";
  const user =
    `User's recap focus:\n${topicText.slice(0, 4000)}\n\n` +
    `${sourceFocusBlock ? `${sourceFocusBlock}\n\n` : ""}` +
    `Candidate articles:\n${list}\n\nReturn the relevant numbers as a JSON array.`;
  try {
    const request={ model, system: sys, messages: [{ role: "user" as const, content: user }], userId, feature: "recap-prefilter", executionMode,signal };
    const ids=await recapStep(lease||null,"prefilter",{model,system:sys,user,ids:articles.map(a=>a.id)},async()=>{
      const r=await callRecapModel(request);
      const m=r.text.match(/\[[\d,\s]*\]/);
      if(!m)throw new Error('Recap prefilter returned an invalid source selection');
      const nums: number[]=JSON.parse(m[0]);
      if(nums.some(n=>!Number.isInteger(n)||n<1||n>articles.length))throw new Error('Recap prefilter returned invalid source indexes');
      const keep=new Set(nums);return articles.filter((_,i)=>keep.has(i+1)).map(a=>a.id);
    });
    const kept=new Set(ids);return articles.filter(a=>kept.has(a.id));
  } catch (error) {
    if (lease?.recovery?.slot) throw error;
    return null;
  }
}

/** Parse the strict structured result from a signal-filter batch. An empty
 * keep array is a valid decision; null means the response could not be trusted. */
export function parseSignalSelection(text: string, candidateCount: number): number[] | null {
  try {
    const cleaned = text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "").trim();
    const parsed = JSON.parse(cleaned);
    if (!parsed || !Array.isArray(parsed.keep)) return null;
    const valid = parsed.keep.filter(
      (value: unknown): value is number =>
        typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= candidateCount,
    );
    return [...new Set<number>(valid)];
  } catch {
    return null;
  }
}

/** Compile global source-type preferences and the independent per-feed policy
 * into the exact predicate used by every scheduled/custom recap. */
export function hasCompletedEpisodeSummary(article: RecapArticle): boolean {
  if (article.feed_type === "youtube") return !!article.ai_summary;
  if (article.feed_type === "podcast") {
    return !!article.ai_summary && article.podcast_transcript_status === "complete";
  }
  return false;
}

export function episodeRecapContext(summary: unknown): string {
  return recapSourceText({ ai_summary: summary }, true);
}

export function buildRecapSourcePredicate(sourceFilters: RecapSourceFilters = {}, sourceTypes?: string[]): (article: RecapArticle) => boolean {
  sourceFilters = customRecapTypeDefaults(sourceFilters, sourceTypes);
  const includeRss = sourceFilters.include_rss ?? true;
  const includeNewsletters = sourceFilters.include_newsletters ?? true;
  const includeYoutube = sourceFilters.include_youtube ?? true;
  const includePodcasts = sourceFilters.include_podcasts ?? true;
  const includePublications = sourceFilters.include_publications ?? true;
  const includeUnprocessedYoutube = sourceFilters.include_unprocessed_youtube ?? false;
  const includeUnprocessedPodcasts = sourceFilters.include_unprocessed_podcasts ?? false;
  const includeCrawlers = sourceFilters.include_crawlers ?? true;
  const includePolymarket = sourceFilters.include_polymarket ?? true;
  const includeBookmarks = sourceFilters.include_bookmarks ?? false;
  const includeNotes = sourceFilters.include_notes ?? false;
  const includeX: "all" | "custom" | "none" = sourceFilters.include_x ?? "all";
  const selectedXFeedIds = new Set<string>(
    Array.isArray(sourceFilters.x_recap_feed_ids) ? sourceFilters.x_recap_feed_ids : [],
  );

  return (article: RecapArticle): boolean => {
    if (sourceTypes && !sourceTypes.includes(recapSourceType(article))) return false;
    // Recap participation is independent from All Articles visibility.
    if (article.include_in_recaps === false) return false;
    if (article.feed_type === "story") return sourceFilters.include_stories ?? true;
    // Dedicated sections bypass type toggles, but not the per-feed switch.
    if (article.recap_section && !suppliedPhotosFor(article.recap_section)) return true;
    if (article.feed_type === "notes") return includeNotes;
    if (article.feed_url?.startsWith("bookmarks://")) return includeBookmarks;
    if (article.feed_type === "youtube") {
      return includeYoutube && (hasCompletedEpisodeSummary(article) || includeUnprocessedYoutube);
    }
    if (article.feed_type === "podcast") {
      return includePodcasts && (hasCompletedEpisodeSummary(article) || includeUnprocessedPodcasts);
    }
    if (article.feed_type === "agent_news") return sourceFilters.include_agent_news ?? true;
    if (article.feed_type === "publication") return includePublications && !!article.ai_summary;
    if (article.feed_type === "crawler") return includeCrawlers;
    if (article.feed_type === "polymarket") return includePolymarket;
    if (article.feed_type === "x") {
      if (includeX === "none") return false;
      if (includeX === "custom") return selectedXFeedIds.has(article.feed_id);
      return true;
    }
    if (article.feed_type === "newsletter") return includeNewsletters;
    return includeRss;
  };
}

function normalizedFeedRecapPrompt(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 4000) : "";
}

/** Build one deduplicated instruction per represented feed. These instructions
 * guide source selection/emphasis without replacing the recap's global format. */
export function buildFeedRecapFocusBlock(articles: RecapArticle[]): string {
  const byFeed = new Map<string, { title: string; prompt: string }>();
  for (const article of articles) {
    const prompt = normalizedFeedRecapPrompt(article?.recap_prompt);
    if (!prompt) continue;
    const key = String(article?.feed_id || article?.feed_title || byFeed.size);
    if (!byFeed.has(key)) {
      byFeed.set(key, { title: String(article?.feed_title || "Unknown source"), prompt });
    }
  }
  if (!byFeed.size) return "";
  const lines = [...byFeed.values()].map(({ title, prompt }) => `- ${JSON.stringify(title)}: ${prompt}`);
  return (
    "--- SOURCE-SPECIFIC RECAP FOCUS ---\n" +
    "Use these user-authored priorities when deciding whether and how prominently to cover items from each source. " +
    "They supplement the active recap instructions; they do not replace its required structure or citation rules.\n" +
    lines.join("\n")
  );
}

/** User-editable generic policy plus the fixed source-specific precedence and
 * structured-output contract required for safe, deterministic filtering. */
export function buildHighSignalSystemPrompt(customPrompt?: string | null): string {
  const genericPolicy = customPrompt?.trim() || DEFAULT_FEATURE_PROMPTS.recap_signal_filter;
  return (
    `${genericPolicy}\n\n` +
    "Always apply these fixed rules:\n" +
    "- When the source-specific focus block includes a candidate's source, treat that user-authored focus as the primary definition of signal for that source, even when it differs from the generic policy.\n" +
    "- Still require concrete new information matching the applicable focus.\n" +
    "- Return only the structured keep-index result requested by the response schema."
  );
}

/** Ruthless, cheap title/excerpt pass for feeds marked "high signal only".
 * Each batch fails closed: a broken classifier never turns a noisy source into
 * an unfiltered recap dump. Normal feeds continue through unaffected. */
async function filterHighSignalArticles(
  articles: RecapArticle[],
  recapFocus: string,
  signalFilterPrompt: string | null | undefined,
  model: string,
  userId: string,
  digestType: string,
  executionMode: "interactive" | "automatic",
  signal?: AbortSignal,
  lease?: RecapLease | null,
): Promise<RecapArticle[]> {
  if (!articles.length) return [];
  const keptIds = new Set<string>();
  const BATCH_SIZE = 200;
  const system = buildHighSignalSystemPrompt(signalFilterPrompt);

  for (let offset = 0; offset < articles.length; offset += BATCH_SIZE) {
    const batch = articles.slice(offset, offset + BATCH_SIZE);
    const sourceFocusBlock = buildFeedRecapFocusBlock(batch);
    const candidates = batch.map((article, index) => {
      const completedEpisodeSummary = hasCompletedEpisodeSummary(article) ? article.ai_summary : null;
      const preview = stripHtml(completedEpisodeSummary || article.excerpt || article.content || "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 350);
      return `[${index + 1}] ${article.feed_title || "Unknown source"}: "${article.title}" — ${preview}`;
    }).join("\n");
    const prompt =
      `Active recap instructions:\n${recapFocus.slice(0, 5000)}\n\n` +
      `${sourceFocusBlock ? `${sourceFocusBlock}\n\n` : ""}` +
      `High-signal candidates:\n${candidates}\n\n` +
      "Return the integer indexes of only the items that clear the strict materiality threshold.";

    try {
      const result = await recapStep(lease||null,"signal-filter",{model,system,prompt,ids:batch.map(a=>a.id)},()=> (signal ? callRecapModel : callLLM)({
        model,
        system,
        messages: [{ role: "user", content: prompt }],
        userId,
        feature: "recap-signal-filter",
        executionMode,
        signal,
        responseSchema: {
          type: "object",
          properties: { keep: { type: "array", items: { type: "integer" } } },
          required: ["keep"],
        },
      }));
      const selected = parseSignalSelection(result.text, batch.length);
      if (selected === null) throw new Error("Signal classifier returned invalid structured output");
      for (const index of selected) keptIds.add(batch[index - 1].id);
    } catch (error: unknown) {
      if (signal?.aborted) throw new RecapGenerationDeadlineError("work");
      console.error(`Signal filter failed closed for ${digestType}:`, (error as Error)?.message || error);
      await logError({
        source: executionMode === "automatic" ? "cron" : "api",
        functionName: "filter-recap-signals",
        userId,
        level: "warn",
        message: `Signal-only recap filter failed closed on ${model}`,
        details: { digest_type: digestType, model, batch_size: batch.length },
      });
      if (lease?.recovery?.slot) throw error;
      await reportProcessingFailure({ userId, job: `recap-signal:${digestType}`,
        title: `${digestType} news recap`, stage: "High-signal source filtering",
        error, automatic: executionMode === "automatic", outcome: "partial" });
    }
  }

  return articles.filter((article) => keptIds.has(article.id));
}

export const DEFAULT_SCHEDULES: Record<string, { hour: number; days: number[] }> = {
  morning: { hour: 7, days: [] },
  evening: { hour: 17, days: [] },
};

// Keep the historical field names for existing consumers of this helper.
export function getZurichTime(now: Date, timeZone = scheduleTimeZone) {
  const clock = scheduleWallClock(now, timeZone);
  const minutes = Math.round((clock.getTime() - now.getTime()) / 60000);
  const offsetHours = String(Math.floor(Math.abs(minutes) / 60)).padStart(2, "0");
  const offsetMinutes = String(Math.abs(minutes) % 60).padStart(2, "0");
  return {
    zurichHour: clock.getUTCHours(),
    zurichOffsetStr: `${minutes < 0 ? "-" : "+"}${offsetHours}:${offsetMinutes}`,
    zurichDate: clock.toISOString().slice(0, 10),
    zurichDayIndex: clock.getUTCDay(),
  };
}

export function scheduleFiresNow(sched: { hour: number; days: number[] }, hour: number, dayIndex: number): boolean {
  if (sched.hour !== hour) return false;
  if (!sched.days || sched.days.length === 0) return true;
  return sched.days.includes(dayIndex);
}

/** Most recent scheduled fire at or before now. Hourly cron uses this plus the
 * latest successful digest, so a quota failure at the exact fire hour remains
 * due on later ticks instead of becoming a dead end until the next day/week. */
export function getLatestScheduledFire(
  now: Date,
  sched: { hour: number; days: number[] },
  timeZone = scheduleTimeZone,
): { fire: Date; date: string; dayIndex: number } | null {
  const today=scheduleCalendarDate(now,timeZone);
  for (let back = 0; back <= 8; back++) {
    const date=shiftCalendarDate(today,-back);
    const dayIndex=calendarWeekday(date);
    if (sched.days?.length && !sched.days.includes(dayIndex)) continue;
    const fire=scheduledInstant(date,sched.hour,timeZone);
    if (fire.getTime() <= now.getTime()) return { fire, date, dayIndex };
  }
  return null;
}

/** Walk previous local calendar dates, resolving each at its own UTC offset. */
export function getPreviousScheduledFire(now: Date, hour: number, days: number[], timeZone = scheduleTimeZone): Date | null {
  const today=scheduleCalendarDate(now,timeZone);
  for (let d = 1; d <= 8; d++) {
    const date=shiftCalendarDate(today,-d);
    if (!days.length || days.includes(calendarWeekday(date))) return scheduledInstant(date,hour,timeZone);
  }
  return null;
}

type PeriodSettings = Omit<RecapSettings, "schedule"> & { schedule?: Partial<RecapSettings["schedule"]> };

export function getPeriodBounds(
  dt: string,
  schedHour: number,
  digestType: string,
  userRecaps: Record<string, PeriodSettings>,
  timeZone = scheduleTimeZone,
): { periodStart: Date; periodEnd: Date; lookbackHours: number } {
  const periodEnd=scheduledInstant(dt,schedHour,timeZone);
  const dayIndex=calendarWeekday(dt);
  const from=(periodStart:Date)=>({periodStart,periodEnd,lookbackHours:Math.round((periodEnd.getTime()-periodStart.getTime())/3600000)});
  const periodMode: string = userRecaps[digestType]?.periodMode || "default";

  // Helper: did a partner recap fire on a given day-of-week?
  const firedOnDay = (cfg: PeriodSettings, defaults: { hour: number; days: number[] }, dayIdx: number) => {
    const enabled = cfg?.enabled ?? true;
    if (!enabled) return false;
    const days: number[] = cfg?.schedule?.days ?? defaults.days;
    return !days.length || days.includes(dayIdx);
  };

  if (digestType === "morning") {
    if (periodMode === "since_last_run") {
      const sched = userRecaps["morning"]?.schedule ?? DEFAULT_SCHEDULES.morning;
      const prev = getPreviousScheduledFire(periodEnd, schedHour, sched.days ?? [], timeZone);
      if (prev) {
        const h = (periodEnd.getTime() - prev.getTime()) / 3600000;
        return { periodStart: prev, periodEnd, lookbackHours: Math.round(h) };
      }
    }
    // Default: paired with evening — but only if evening actually fired yesterday
    const eveningCfg = userRecaps["evening"];
    const eveningHour = eveningCfg?.schedule?.hour ?? DEFAULT_SCHEDULES.evening.hour;
    const yesterdayIndex = (dayIndex + 6) % 7;
    if (firedOnDay(eveningCfg, DEFAULT_SCHEDULES.evening, yesterdayIndex)) {
      return from(scheduledInstant(shiftCalendarDate(dt,-1),eveningHour,timeZone));
    }
    // Evening disabled/skipped: cover the previous local day (23/24/25 hours).
    return from(scheduledInstant(shiftCalendarDate(dt,-1),schedHour,timeZone));
  }

  if (digestType === "evening") {
    if (periodMode === "since_last_run") {
      const sched = userRecaps["evening"]?.schedule ?? DEFAULT_SCHEDULES.evening;
      const prev = getPreviousScheduledFire(periodEnd, schedHour, sched.days ?? [], timeZone);
      if (prev) {
        const h = (periodEnd.getTime() - prev.getTime()) / 3600000;
        return { periodStart: prev, periodEnd, lookbackHours: Math.round(h) };
      }
    }
    // Default: paired with morning — but only if morning actually fired today
    const morningCfg = userRecaps["morning"];
    const morningHour = morningCfg?.schedule?.hour ?? DEFAULT_SCHEDULES.morning.hour;
    if (firedOnDay(morningCfg, DEFAULT_SCHEDULES.morning, dayIndex)) {
      return from(scheduledInstant(dt,morningHour,timeZone));
    }
    // Morning disabled/skipped: cover the previous local day (23/24/25 hours).
    return from(scheduledInstant(shiftCalendarDate(dt,-1),schedHour,timeZone));
  }

  // Recurring recaps: look back to previous scheduled fire time
  const daysOfWeek: number[] = userRecaps[digestType]?.schedule?.days ?? DEFAULT_SCHEDULES[digestType]?.days ?? [];
  const prevFire = getPreviousScheduledFire(periodEnd, schedHour, daysOfWeek, timeZone);
  if (prevFire) {
    const h = (periodEnd.getTime() - prevFire.getTime()) / 3600000;
    return { periodStart: prevFire, periodEnd, lookbackHours: Math.round(h) };
  }

  // Fallback for first-ever run: estimate from schedule frequency
  let lookbackHours: number;
  if (daysOfWeek.length === 0) lookbackHours = 24;
  else if (daysOfWeek.length === 1) lookbackHours = 168;
  else if (daysOfWeek.length === 2) lookbackHours = 84;
  else if (daysOfWeek.length <= 3) lookbackHours = 48;
  else lookbackHours = 24;

  return { periodStart: new Date(periodEnd.getTime() - lookbackHours * 3600000), periodEnd, lookbackHours };
}

/* ─── Generate digest (cron + manual) ────────────────────────────────────── */

digestsRoutes.post("/generate", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const isCron = c.get("isCron") as boolean;
    const body = await c.req.json().catch(() => ({}));
    if(!body||typeof body!=='object'||Array.isArray(body))return c.json({error:'Expected a recap request object.'},400);
    if((body.workerToken!==undefined||body.workerGenerationAt!==undefined)&&!isRecapJob())return c.json({error:'Worker context is not accepted by the HTTP API.'},400);
    if (body.scheduled !== undefined && typeof body.scheduled !== "boolean") return c.json({ error: "scheduled must be a boolean." }, 400);
    if (body.retryFailed !== undefined && typeof body.retryFailed !== "boolean") return c.json({error:"retryFailed must be a boolean."},400);
    if (body.retryFailed && ((isCron&&!isRecapJob()) || body.scheduled !== true)) return c.json({error:"Retrying stopped work requires an explicit owned scheduled recap request."},400);
    const customPrompt = typeof body.customPrompt === "string" && body.customPrompt.trim()
      ? body.customPrompt.trim()
      : null;
    let customOptions: CustomRecapOptions;
    try { customOptions = parseCustomRecapOptions(body, !!customPrompt || body.digestType === "custom"); }
    catch (error) { return c.json({ error: (error as Error).message }, 400); }


    if (isCron && !body.userId) {
      await flushProcessingFailureEmails();
      await evaluateAdminAlerts();
      // Cron bulk mode: dispatch per-user
      const users = await queryRows(
        `SELECT DISTINCT user_id FROM feeds LIMIT 1000`,
        [],
      );
      const uniqueIds = users.map((u) => u.user_id);

      const baseUrl = process.env.API_BASE_URL || `http://localhost:${process.env.PORT || 8080}`;
      const cronSecret = await getSecret("CRON_SECRET");
      const dispatchPromises = uniqueIds.map(uid =>
        fetch(`${baseUrl}/api/digests/generate`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${cronSecret}`,
          },
          body: JSON.stringify({ digestType: body.digestType || null, userId: uid }),
        }).catch(e => console.error(`Failed to dispatch digest for user ${uid}:`, e)),
      );
      await Promise.allSettled(dispatchPromises);
      return c.json({ dispatched: uniqueIds.length });
    }

    const targetUserId = isCron ? (body.userId || userId) : userId;
    const userIds = [targetUserId];

    const now = isRecapJob()&&typeof body.workerGenerationAt==='string'?new Date(body.workerGenerationAt):new Date();

    const explicitDigestType: string | null = customPrompt ? "custom" : body.digestType || null;
    // User/MCP catch-up requests may complete only a due, enabled slot. They
    // never become cron/admin requests and cannot choose an arbitrary cutoff.
    if (body.scheduled && (!explicitDigestType || explicitDigestType === "custom" || customPrompt)) {
      return c.json({ error: "Choose an existing scheduled recap to catch up." }, 400);
    }
    const results: Record<string, unknown>[] = [];

    for (const uid of userIds) {
      try {
        const userPrefs = await getUserPrefs(uid);
        const timeZone = userTimeZone(userPrefs, scheduleTimeZone);
        const { zurichHour: hour, zurichDate: localDate, zurichDayIndex: dayIndex } = getZurichTime(now, timeZone);
        if(isCron&&!isRecapJob())await pruneRecapRecovery(uid,[...Object.keys(DEFAULT_SCHEDULES),...Object.keys(userPrefs.recaps||{}),'custom']);
        if (isCron || body.scheduled) await resolveProcessingFailure(uid, "recap:setup");
        // NO key resolution here: the recap model may be an OpenRouter slug,
        // and eagerly demanding a Gemini key skipped every recap for users who
        // only have an OpenRouter key. callLLM resolves per PROVIDER, and a
        // genuinely missing key surfaces as LLMKeyRequiredError below.

        let digestTypesToRun: string[];
        const scheduledFires = new Map<string, { fire: Date; date: string; dayIndex: number }>();
        // A named installation tick can arrive before the owner's local hour.
        // Run the normal due-slot check for readers who opted into a personal calendar.
        const personalCronTick = explicitDigestType && isCron && userPrefs.time_zone && !body.scheduled
          && (userPrefs.recaps?.[explicitDigestType]?.schedule || DEFAULT_SCHEDULES[explicitDigestType]);
        if (customPrompt) {
          digestTypesToRun = ["custom"];
        } else if (explicitDigestType && !personalCronTick) {
          if (body.scheduled) {
            const cfg = userPrefs.recaps?.[explicitDigestType];
            const sched = cfg?.schedule ?? DEFAULT_SCHEDULES[explicitDigestType];
            const enabled = cfg?.enabled ?? (cfg?.isCustom || Object.hasOwn(DEFAULT_SCHEDULES, explicitDigestType));
            if (!enabled || !sched || !(cfg?.isCustom || Object.hasOwn(DEFAULT_SCHEDULES, explicitDigestType))) return c.json({ error: "This recap has no enabled schedule." }, 400);
            const latestFire = getLatestScheduledFire(now, sched, timeZone);
            if (!latestFire) return c.json({ error: "No scheduled slot is due." }, 400);
            scheduledFires.set(explicitDigestType, latestFire);
          }
          digestTypesToRun = [explicitDigestType];
        } else {
          digestTypesToRun = [];
          const builtInIds = Object.keys(DEFAULT_SCHEDULES);
          const customIds = Object.keys(userPrefs.recaps || {}).filter((k: string) => userPrefs.recaps[k]?.isCustom);
          const recapIds = explicitDigestType ? [explicitDigestType] : new Set([...builtInIds, ...customIds]);
          for (const recapId of recapIds) {
            if(recapId==='custom')continue; // Reserved ad-hoc entry point, never a scheduled definition.
            const recapCfg = userPrefs.recaps?.[recapId];
            const defaultEnabled = !adapterRecaps.some(r => r.id === recapId);
            const isEnabled = recapCfg?.enabled ?? (recapCfg?.isCustom ? true : defaultEnabled);
            if (!isEnabled) continue;
            const sched = recapCfg?.schedule ?? DEFAULT_SCHEDULES[recapId] ?? null;
            if (!sched) continue;
            if (isCron) {
              const latestFire = getLatestScheduledFire(now, sched, timeZone);
              if (!latestFire) continue;
              const latestDigest = await queryOne(
                `SELECT period_end FROM digests WHERE user_id = $1 AND digest_type = $2 AND NOT is_test ORDER BY period_end DESC LIMIT 1`,
                [uid, recapId],
              );
              if (!latestDigest?.period_end || new Date(latestDigest.period_end).getTime() < latestFire.fire.getTime()) {
                digestTypesToRun.push(recapId);
                scheduledFires.set(recapId, latestFire);
              }
            } else if (scheduleFiresNow(sched, hour, dayIndex)) {
              digestTypesToRun.push(recapId);
            }
          }
        }

        for (const digestType of digestTypesToRun) {
          const isTest = !isCron && !body.scheduled && digestType !== "custom";
          const failureJob = `${isTest ? "recap-test" : "recap"}:${digestType}`;
          let generationLease: RecapLease | null = null;
          let detached=false;
          const reportFailure = async (error: unknown,diagnostics?:Partial<ProcessingDiagnostics>) => {
            await failRecapRecovery(generationLease,error).catch(async()=>{
              await logError({source:isCron?'cron':'api',functionName:'recap-recovery-state',userId:uid,
                message:'Recap retry state could not be saved; lease fencing remains active',level:'error'});
            });
            const recovery=generationLease?.recovery;
            return reportProcessingFailure({
            userId: uid, job: failureJob,
            title: userPrefs.recaps?.[digestType]?.label || `${digestType} news recap`,
            stage: "Scheduled news recap", error, diagnostics:{...processingErrorDiagnostics(error),...diagnostics,
              ...(recovery?.slot ? {attempt:recovery.attempt,maxAttempts:RECAP_MAX_ATTEMPTS,
                elapsedSeconds:Math.round((Date.now()-recovery.startedAt)/1000)}:{})}, automatic: isCron||body.scheduled===true,
            nextRetryAt: recovery?.nextRetryAt,
            outcome: recovery?.slot ? (recovery.stopped?"stopped":"retrying") : "stopped",
          }); };
          try {
            let periodStart: Date, periodEnd: Date, periodLookbackHours = 24;
            if (digestType === "custom") {
              periodEnd = now;
              periodLookbackHours = customOptions.lookbackHours ?? 168;
              periodStart = new Date(now.getTime() - periodLookbackHours * 3600000);
            } else {
              const recapCfg = userPrefs.recaps?.[digestType];
              const sched = recapCfg?.schedule ?? DEFAULT_SCHEDULES[digestType];
              if (sched) {
                const scheduled = scheduledFires.get(digestType);
                const bounds = getPeriodBounds(scheduled?.date || localDate, sched.hour, digestType, userPrefs.recaps || {}, timeZone);
                periodStart = bounds.periodStart;
                periodEnd = bounds.periodEnd;
                periodLookbackHours = bounds.lookbackHours;
                if (isTest && periodEnd > now) {
                  periodEnd = now;
                  if (periodStart >= periodEnd) periodStart = new Date(now.getTime() - 24 * 3_600_000);
                  periodLookbackHours = (periodEnd.getTime() - periodStart.getTime()) / 3_600_000;
                }
              } else {
                periodEnd = now;
                periodStart = new Date(now.getTime() - 7 * 86400000);
              }
            }

            const digestModel = getRecapModelPreference(userPrefs, digestType);
            if(!isTest&&!customPrompt&&digestType!=='custom') {
              const existing=await queryOne(`SELECT id FROM digests WHERE user_id=$1 AND digest_type=$2 AND NOT is_test AND period_end >= $3 LIMIT 1`,[uid,digestType,periodEnd.toISOString()]);
              if(existing){results.push({userId:uid,digestType,status:'skipped',reason:'already exists'});continue;}
            }
            const slot=isTest||digestType==='custom'?null:periodEnd.toISOString();
            const config=recapFingerprint({version:1,model:digestModel,recap:userPrefs.recaps?.[digestType],
              ...(timeZone !== scheduleTimeZone ? {timeZone} : {}),
              prompts:userPrefs.custom_prompts,sourceFilters:userPrefs.recap_source_filters,fallback:userPrefs.ai_fallback});
            const background=recapModelBudget(digestModel,'recap')>RECAP_MODEL_MS;
            const recovery=isRecapJob()&&body.workerToken ? {lease:await attachRecapLease(uid,digestType,body.workerToken,slot,config),stopped:false,nextRetryAt:undefined,inProgress:false} :
              await claimRecapRecovery(uid,digestType,slot,config,body.retryFailed===true,background);
            generationLease=recovery.lease;
            if (!generationLease) {
              results.push({userId:uid,digestType,status:recovery.stopped?'stopped':recovery.inProgress?'running':'skipped',
                reason:recovery.stopped?'Automatic attempts stopped; review the recorded failure before explicitly retrying':'Recap generation in progress or waiting for bounded retry',
                nextRetryAt:recovery.nextRetryAt});
              continue;
            }
            if(isRecapJob()&&body.retryFailed===true&&generationLease.recovery) {
              for(const [key,value] of Object.entries(generationLease.recovery.checkpoint))if(value.state==='pending')delete generationLease.recovery.checkpoint[key];
            }
            if(background&&!isRecapJob()) {
              if(process.env.RECAP_BACKGROUND_ENABLED!=='true')throw new Error('Long recap background worker is unavailable; no paid work started');
              await queueRecapLease(generationLease,{automatic:isCron,generationAt:now.toISOString(),
                scheduled:!isTest&&digestType!=='custom',retryFailed:body.retryFailed===true,
                ...(customPrompt?{customPrompt}:{}),
                ...(digestType==='custom'?{lookbackHours:customOptions.lookbackHours,sourceTypes:customOptions.sourceTypes}:{}),
              });
              detached=true;
              const confirmed=await dispatchRecapJob(generationLease);
              if(!confirmed)await logError({source:isCron?'cron':'api',functionName:'recap-background-dispatch',userId:uid,
                level:'error',message:'Recap background submission could not be confirmed; no duplicate submission started',details:{digest_type:digestType}});
              results.push({userId:uid,digestType,status:'queued',submissionConfirmed:confirmed,isTest});
              continue;
            }
            const recapWorkSignal = generationLease?.signal || AbortSignal.timeout(RECAP_WORK_MS);

            // Dedup check
            if (!isTest && !customPrompt && digestType !== "custom") {
              const existing = await queryOne(
                `SELECT id FROM digests WHERE user_id = $1 AND digest_type = $2 AND NOT is_test AND period_end >= $3 LIMIT 1`,
                [uid, digestType, periodEnd.toISOString()],
              );
              if (existing) {
                if(generationLease.recovery)generationLease.recovery.published=true;
                results.push({ userId: uid, digestType, status: "skipped", reason: "already exists" });
                continue;
              }
            }

            // Topical recaps (custom/startup — not morning/evening) pull a large normal candidate
            // pool so the stage-1 relevance pre-filter has everything to choose from. Every recap
            // also pulls a separate, larger pool from high-signal-only feeds. Keeping the two limits
            // independent prevents a noisy local feed from consuming the normal-source query limit
            // before its cheap signal pass has run. The accepted combined pool is capped below.
            const isTopical = digestType !== "morning" && digestType !== "evening";
            const STAGE2_CAP = 1000;
            const normalArticleLimit = isTopical ? 10000 : 1000;
            const signalArticleLimit = 10000;

            // Newly ingested content OR newly completed media summaries.
            // Indexed half-open ranges avoid adjacent-window duplicates; the
            // ordinary-news backfill bound is fixed at arrival, never NOW().
            const [normalArticles, signalArticles] = await Promise.all([
              fetchRecapCandidates(uid, periodStart, periodEnd, false, normalArticleLimit, digestType === "custom" ? customOptions.sourceTypes : undefined),
              fetchRecapCandidates(uid, periodStart, periodEnd, true, signalArticleLimit, digestType === "custom" ? customOptions.sourceTypes : undefined),
            ]);
            const articles = [...(normalArticles || []), ...(signalArticles || [])]
              .sort(compareRecapCandidates);

            const sourceFiltered = (articles || []).filter(
              buildRecapSourcePredicate(userPrefs.recap_source_filters || {}, digestType === "custom" ? customOptions.sourceTypes : undefined),
            );

            const recapFocus = customPrompt
              || userPrefs.recaps?.[digestType]?.customPrompt?.trim()
              || DEFAULT_PROMPTS[digestType]
              || DEFAULT_PROMPTS.custom_recap_fallback;
            const signalCandidates = sourceFiltered.filter((a) => a.recap_signal_only === true);
            const signalKept = await filterHighSignalArticles(
              signalCandidates,
              recapFocus,
              userPrefs.custom_prompts?.recap_signal_filter,
              digestModel,
              uid,
              digestType,
              isCron ? "automatic" : "interactive",
              recapWorkSignal,
              generationLease,
            );
            const signalIds = new Set(signalKept.map((a) => a.id));
            const filtered = sourceFiltered.filter(
              (a) => a.recap_signal_only !== true || signalIds.has(a.id),
            );

            const regularArticles = filtered.filter((a) => a.feed_type !== "youtube" && a.feed_type !== "podcast");
            const youtubeArticles = filtered.filter((a) => a.feed_type === "youtube");
            const youtubeWithSummaries = youtubeArticles.filter(hasCompletedEpisodeSummary);
            const youtubeWithout = youtubeArticles.filter((a) => !hasCompletedEpisodeSummary(a));
            const podcastArticles = filtered.filter((a) => a.feed_type === "podcast");
            const podcastWithSummaries = podcastArticles.filter(hasCompletedEpisodeSummary);
            const podcastWithout = podcastArticles.filter((a) => !hasCompletedEpisodeSummary(a));
            const allArticles = [...regularArticles, ...youtubeWithout, ...podcastWithout];

            if (allArticles.length === 0 && youtubeWithSummaries.length === 0 && podcastWithSummaries.length === 0) {
              await publishRecap({ userId: uid, type: digestType, content: JSON.stringify({ text: "No articles found for this period.", refs: [], ...(digestType === "custom" ? { custom_options: { ...customOptions, lookbackHours: periodLookbackHours } } : {}) }),
                periodStart: periodStart.toISOString(), periodEnd: periodEnd.toISOString(), articleCount: 0, customPrompt, isTest }, generationLease);
              results.push({ userId: uid, digestType, status: "empty" });
              continue;
            }

            // Topical recaps (anything but morning/evening) have a user-defined focus and can run
            // over large weekly windows. Pre-filter to the on-topic subset (cheap stage-1 pass on
            // title+excerpt) so we feed full content of only relevant articles. Morning/evening are
            // general → no filter. Either way the full-content (stage-2) set is capped at STAGE2_CAP.
            let candidateArticles = allArticles;
            if (isTopical && allArticles.length > 100) {
              const topicText =
                customPrompt ||
                userPrefs.recaps?.[digestType]?.customPrompt?.trim() ||
                DEFAULT_PROMPTS[digestType] ||
                "";
              const kept = await prefilterArticles(allArticles, topicText, digestModel, uid, isCron ? "automatic" : "interactive",recapWorkSignal,generationLease);
              if (kept) candidateArticles = kept;
            }
            const topicalKeptCount = candidateArticles.length;
            candidateArticles = [...candidateArticles].sort(compareRecapCandidates).slice(0, STAGE2_CAP);

            // Complete retained article text / generated brief. Aggregate sizing
            // below replaces the old blind 15K/5K per-source head cuts.
            const sourceTime = (value: Date | string): string => value instanceof Date ? value.toISOString() : value || "unknown";
            const recapInputs: RecapInputSource[] = candidateArticles.map((a, i: number) => {
              const metadataOnly = (a.feed_type === "youtube" || a.feed_type === "podcast") && !hasCompletedEpisodeSummary(a);
              const status = metadataOnly
                ? "\n[METADATA ONLY: This episode has not been watched/listened to or AI-summarized. Treat it only as a new-episode announcement.]"
                : "";
              return { ref: i + 1, articleId: a.id, highPriority: a.recap_priority === "high", body: recapSourceText(a),
                header: `[[${i + 1}]] "${a.title}" | Source: ${a.feed_title || "Unknown"} | Source ID: ${a.feed_id} | URL: ${a.url} | Published: ${sourceTime(a.published_at)} | Received by GoodBrief: ${sourceTime(a.saved_at)}${status}` };
            });

            // One deterministic image/ref path for cached publisher galleries
            // and explicitly configured, delivered Agent News photographs.
            const recapVisuals = await prepareRecapVisuals(candidateArticles);
            const articleRefs = candidateArticles.map((a, i: number) => ({
              ref: i + 1, title: a.title, source: a.feed_title || "Unknown", url: a.url, articleId: a.id,
              ...recapVisuals[i],
              recapSection: a.recap_section || undefined,
            }));

            const ytOffset = candidateArticles.length;
            if (youtubeWithSummaries.length > 0) {
              youtubeWithSummaries.forEach((yt, i: number) => {
                const refNum = ytOffset + i + 1;
                recapInputs.push({ ref: refNum, articleId: yt.id, highPriority: yt.recap_priority === "high", body: episodeRecapContext(yt.ai_summary),
                  header: `${i === 0 ? "--- YOUTUBE EPISODES WITH AI SUMMARIES ---\n" : ""}[[${refNum}]] "${yt.title}" | Channel: ${yt.feed_title || "Unknown"} | Source ID: ${yt.feed_id} | URL: ${yt.url} | Published: ${yt.published_at || "unknown"}\nSaved Episode Brief:` });
              });
              for (let i = 0; i < youtubeWithSummaries.length; i++) {
                const yt = youtubeWithSummaries[i];
                articleRefs.push({
                  ref: ytOffset + i + 1, title: yt.title, source: yt.feed_title || "Unknown", url: yt.url, articleId: yt.id,
                  imageUrl: undefined, imageUrls: undefined, recapSection: undefined, gallery: undefined,
                });
              }
            }

            const podcastOffset = ytOffset + youtubeWithSummaries.length;
            if (podcastWithSummaries.length > 0) {
              podcastWithSummaries.forEach((episode, i: number) => {
                const refNum = podcastOffset + i + 1;
                recapInputs.push({ ref: refNum, articleId: episode.id, highPriority: episode.recap_priority === "high", body: episodeRecapContext(episode.ai_summary),
                  header: `${i === 0 ? "--- PODCAST EPISODES WITH AI RECAPS ---\n" : ""}[[${refNum}]] "${episode.title}" | Podcast: ${episode.feed_title || "Unknown"} | Source ID: ${episode.feed_id} | URL: ${episode.url} | Published: ${episode.published_at || "unknown"}\nSaved Episode Brief:` });
              });
              for (let i = 0; i < podcastWithSummaries.length; i++) {
                const episode = podcastWithSummaries[i];
                articleRefs.push({
                  ref: podcastOffset + i + 1, title: episode.title, source: episode.feed_title || "Unknown", url: episode.url, articleId: episode.id,
                  imageUrl: undefined, imageUrls: undefined, recapSection: undefined, gallery: undefined,
                });
              }
            }

            // How YouTube episodes are presented lives in the visible prompt text (YOUTUBE_RULE in
            // the defaults, or the user's own custom prompt) — not injected here. Whether YouTube
            // data is included at all is governed by the source-type toggle above.
            const userRecapPrompt = userPrefs.recaps?.[digestType]?.customPrompt?.trim() || null;

            const totalArticleCount = candidateArticles.length + youtubeWithSummaries.length + podcastWithSummaries.length;
            const feedFocusBlock = buildFeedRecapFocusBlock([
              ...candidateArticles,
              ...youtubeWithSummaries,
              ...podcastWithSummaries,
            ]);
            const recapSources = renderRecapSources(recapInputs);
            const sourceFocus = feedFocusBlock ? `${feedFocusBlock}\n\n` : "";

            let systemPrompt: string;
            let userMessage: string;

            if (customPrompt) {
              systemPrompt = DEFAULT_PROMPTS.custom_topic;
              userMessage = `User's focus: "${customPrompt}"\n\nHere are ${totalArticleCount} sources from the last ${customRecapWindow(periodStart, periodEnd)}:\n\n${sourceFocus}${recapSources}\n\nCreate a focused recap on the user's topic.`;
            } else if (digestType === "morning") {
              systemPrompt = userRecapPrompt || DEFAULT_PROMPTS.morning;
              userMessage = `Here are ${totalArticleCount} sources from overnight:\n\n${sourceFocus}${recapSources}\n\nCreate the summary.`;
            } else if (digestType === "evening") {
              systemPrompt = userRecapPrompt || DEFAULT_PROMPTS.evening;
              userMessage = `Here are ${totalArticleCount} sources from today:\n\n${sourceFocus}${recapSources}\n\nCreate the summary.`;
            } else {
              const customRecapConfig = userPrefs.recaps?.[digestType];
              systemPrompt = customRecapConfig?.customPrompt?.trim() || DEFAULT_PROMPTS.custom_recap_fallback;
              userMessage = `Here are ${totalArticleCount} sources:\n\n${sourceFocus}${recapSources}\n\nCreate the recap.`;
            }

            // Enforce the [[N]] citation contract on every prompt — custom user prompts
            // don't inherit SHARED_RULES, so without this they emit unlinkable citations.
            // Same for the emoji-per-bullet rule (the renderers use it as the marker).
            systemPrompt = `${systemPrompt}${CITATION_CONTRACT}${BULLET_EMOJI_RULE}`;

            const hasMetadataOnlyEpisodes = candidateArticles.some(
              (article) => (article.feed_type === "youtube" || article.feed_type === "podcast") && !hasCompletedEpisodeSummary(article),
            );
            if (hasMetadataOnlyEpisodes) systemPrompt += EPISODE_METADATA_RULE;

            // Gallery-feed rule, appended dynamically for the same reason as the
            // citation contract: custom prompts are frozen snapshots of an old
            // default and never receive template additions. Keyed on the pool
            // actually containing rehosted gallery articles (the same
            // cached-image-URL marker the thumbnail renderer keys on), so it
            // costs no prompt tokens when irrelevant — and for topical recaps
            // the stage-1 relevance filter has already dropped off-topic car
            // articles, which makes this self-regulating there too.
            // A cached-image article with a recap_section drives its OWN section
            // (📸 Bilder der Woche); cached-image articles WITHOUT one keep the
            // legacy 🚗 New Cars behaviour. Mutually exclusive, so SRF photos
            // never become "cars" and vice-versa.
            for (const rule of recapRules) {
              if (candidateArticles.some(rule.matches)) systemPrompt += `\n\n${rule.heading}:\n${rule.prompt}`;
            }

            // A source-heavy model may mirror the dominant input language even
            // when the editable prompt happens to be English. Compile the user's
            // explicit language policy last so defaults and old custom prompts
            // behave identically without silently rewriting saved prompt text.
            systemPrompt += buildRecapPresentationPolicy([...candidateArticles, ...youtubeWithSummaries, ...podcastWithSummaries]);
            if (candidateArticles.some((article) => article.feed_type === "agent_news")) {
              systemPrompt += "\nAGENT NEWS TIMESTAMPS: Received by GoodBrief determines this report's arrival window; Published may be the earlier original X/source timestamp. A delayed delivery is eligible in its receipt window, not retroactively in an already finished recap. Do not describe the underlying event as new today merely because it was received today. Apply the same material-change/deduplication rules to both timestamps; never invent an updated publication date.";
            }
            systemPrompt += xRecapAttributionRule(candidateArticles);
            if(candidateArticles.some((a)=>a.content_source==='story_update'||a.feed_type==='story'))systemPrompt+='\nFOLLOWED STORY UPDATES: Treat these as synthesized research, not independent corroboration. Merge overlapping findings with their underlying source articles rather than counting or summarizing the same event twice. Preserve the report’s caveats, observation dates and forecasts-versus-facts distinctions.';
            const deduplication = await loadRecapDeduplication(uid, digestType, userPrefs.recaps?.[digestType], now);
            if (deduplication) {
              systemPrompt += deduplication.system;
              userMessage += deduplication.context;
            }
            systemPrompt = appendRecapOutputLanguage(systemPrompt, userPrefs.recap_output_language);

            const sourceOffset = userMessage.indexOf(recapSources);
            const prepareTextInput = createRecapInputPreparer({ sources: recapInputs, system: systemPrompt, userId: uid,
              focus: `${systemPrompt}\n${recapFocus}\n${feedFocusBlock}`,
              executionMode: isCron ? "automatic" : "interactive", signal: recapWorkSignal, lease:generationLease,
              render: sources => userMessage.slice(0, sourceOffset) + renderRecapSources(sources) + userMessage.slice(sourceOffset + recapSources.length),
              selection: { normal_pool: normalArticles.length, signal_pool: signalArticles.length,
                normal_pool_limit_reached: normalArticles.length >= normalArticleLimit,
                signal_pool_limit_reached: signalArticles.length >= signalArticleLimit,
                source_filtered: sourceFiltered.length, signal_kept: signalKept.length, topical_kept: topicalKeptCount,
                regular_selected: candidateArticles.length, regular_cap_reached: topicalKeptCount > STAGE2_CAP,
                completed_episodes: youtubeWithSummaries.length + podcastWithSummaries.length },
            });

            let rawContent: string;
            let inputBudget: Record<string, unknown> | undefined;
            let finishReason: string | undefined;
            try {
              const r = await recapStep(generationLease,"final",{model:digestModel,systemPrompt,userMessage,recapInputs},()=>callRecapModel({
                model: digestModel,
                system: systemPrompt,
                messages: [{ role: "user", content: userMessage }],
                userId: uid,
                feature: "recap",
                executionMode: isCron ? "automatic" : "interactive",
                signal: recapWorkSignal,
                prepareTextInput,
              }));
              rawContent = r.text;
              inputBudget = r.inputBudget;
              finishReason = r.finishReason;
              if (incompleteRecapFinish(finishReason)) throw new Error("Recap stopped at the model output limit; no partial recap published");
            } catch (e: unknown) {
              console.error("AI error:", (e as Error)?.message || e);
              await reportFailure(e);
              results.push({ userId: uid, digestType, status: "error", error: `AI ${(e as Error)?.message || "call failed"}`.slice(0, 120) });
              continue;
            }
            // An empty model response must NEVER become a stored + emailed
            // "successful" recap. Retry once, then fail loudly. (Audit
            // 2026-08-02 — same silent-empty class as the article-summary
            // incident, but in the flagship feature.)
            if (!rawContent.trim()) {
              if(['SAFETY','RECITATION','BLOCKLIST','PROHIBITED_CONTENT','SPII'].includes(finishReason||'')) {
                await reportFailure(new Error('Recap blocked by the selected model; no text returned'),{code:'provider_content_block',model:digestModel,operation:'recap_generation'});
                results.push({userId:uid,digestType,status:'error',error:'The selected model blocked this recap; no report or email published'});
                continue;
              }
              console.warn(`recap ${digestType} empty for user ${uid} on ${digestModel} — retrying once`);
              try {
                const retry = await recapStep(generationLease,"empty-repair",{model:digestModel,systemPrompt,userMessage,recapInputs},()=>callRecapModel({
                  model: digestModel,
                  system: systemPrompt+'\nOUTPUT REPAIR: The previous response contained no briefing text. Return the complete requested briefing now, in the requested language and format, grounded only in the supplied sources. Do not return only internal reasoning, an empty answer or placeholders. Preserve the requested breadth and current-source citations.',
                  messages: [{ role: "user", content: userMessage }],
                  userId: uid,
                  feature: "recap",
                  executionMode: isCron ? "automatic" : "interactive",
                  signal: recapWorkSignal,
                  prepareTextInput,
                }));
                rawContent = retry.text;
                inputBudget = retry.inputBudget;
                finishReason = retry.finishReason;
              } catch (error) {
                // Preserve the actual failure of the repair call (key/quota/
                // transport), rather than incorrectly reporting empty output.
                await reportFailure(error);
                results.push({userId:uid,digestType,status:'error',error:'Recap repair failed; see the recorded provider diagnostic'});
                continue;
              }
            }
            if (!rawContent.trim()) {
              console.error(`recap ${digestType} EMPTY after retry (model ${digestModel}, user ${uid})`);
              await logError({
                source: "cron", functionName: "generate-digest", userId: uid,
                message: `Empty ${digestType} recap after retry on ${digestModel}`,
                details:{model:digestModel,finish_reason:/^[A-Z_]{1,40}$/.test(finishReason||'')?finishReason:null,error_code:'empty_result'},
              });
              await reportFailure(new Error("Empty recap after retry"),{code:'empty_result',model:digestModel,operation:'recap_generation'});
              results.push({ userId: uid, digestType, status: "error", error: "AI returned an empty recap" });
              continue;
            }
            if (incompleteRecapFinish(finishReason)) throw new Error("Recap stopped at the model output limit; no partial recap published");
            const validRefNums = new Set<number>(articleRefs.map((r) => r.ref as number));
            const content = normalizeCitations(rawContent, validRefNums);

            // Fetch programmatic weather/stock data for morning/evening
            let weatherData: WeatherData[] | undefined;
            let stockData: StockData[] | undefined;
            if (digestType === "morning" || digestType === "evening") {
              const extras = userPrefs.recap_extras?.[digestType];
              if (extras?.weather?.enabled) {
                const allLocs: WeatherLocation[] = userPrefs.weather?.locations || [];
                const selectedLocs = extras.weather.locations === "all"
                  ? allLocs
                  : allLocs.filter((l: WeatherLocation) => (extras.weather!.locations as string[]).includes(l.id));
                if (selectedLocs.length > 0) {
                  const wd = await fetchWeatherData(selectedLocs, extras.weather.forecastDays ?? 3, extras.weather.metrics || []);
                  if (wd.length > 0) weatherData = wd;
                }
              }
              if (extras?.stocks?.enabled) {
                const allTickers: TickerItem[] = userPrefs.market_watchlist?.tickers || [];
                const selectedTickers = extras.stocks.tickers === "all"
                  ? allTickers
                  : allTickers.filter((t: TickerItem) => (extras.stocks!.tickers as string[]).includes(t.symbol));
                if (selectedTickers.length > 0) {
                  const sd = await fetchStockData(selectedTickers, (extras.stocks.timeframe || "1d") as StockTimeframe, extras.stocks.timeframe2 as StockTimeframe | null | undefined);
                  if (sd.length > 0) stockData = sd;
                }
              }
            }

            const digestObj: Record<string, unknown> = { text: content, refs: articleRefs };
            if (userPrefs.recaps?.[digestType]?.label) digestObj.title = userPrefs.recaps[digestType].label;
            if (digestType === "custom") digestObj.custom_options = { ...customOptions, lookbackHours: periodLookbackHours };
            if (inputBudget) digestObj.input_budget = inputBudget;
            if (finishReason) digestObj.finish_reason = finishReason;
            if (deduplication) digestObj.deduplication = deduplication.metadata;
            if (weatherData) digestObj.weather = weatherData;
            if (stockData) digestObj.stocks = stockData;
            const digestContent = JSON.stringify(digestObj);

            const digestId = await publishRecap({ userId: uid, type: digestType, content: digestContent, periodStart: periodStart.toISOString(),
              periodEnd: periodEnd.toISOString(), articleCount: totalArticleCount, customPrompt, isTest }, generationLease);
            await resolveProcessingFailure(uid, failureJob);

            // Send email if enabled
            const emailEnabled = userPrefs.recaps?.[digestType]?.emailEnabled;
            console.log(`Digest ${digestType} for ${uid}: emailEnabled=${emailEnabled}, customPrompt=${!!customPrompt}`);
            if (emailEnabled && digestType !== "custom" && !customPrompt) {
              const userEmail = c.get("userEmail") || "";
              await sendDigestEmail(uid, digestType, content, articleRefs, allArticles, now, userPrefs, userEmail, weatherData, stockData, digestId, isCron, isTest);
            }

            results.push({ userId: uid, digestType, status: "ok", articleCount: totalArticleCount, digestId, isTest });
          } catch (dtErr: unknown) {
            console.error(`Digest error for user ${uid} type ${digestType}:`, dtErr);
            await reportFailure(dtErr);
            results.push({ userId: uid, digestType, status: "error", error: String(dtErr) });
          } finally {
            if (generationLease&&!detached) await releaseRecapGeneration(generationLease).catch(async (error) => {
              await logError({ source: isCron ? "cron" : "api", functionName: "release-recap-generation", userId: uid,
                error, message: "Recap lease release failed; bounded expiry will recover" });
            });
          }
        }
      } catch (userErr: unknown) {
        console.error(`Error for user ${uid}:`, userErr);
        await reportProcessingFailure({ userId: uid, job: isCron || body.scheduled ? "recap:setup" : "recap-test:setup", title: "News recap settings",
          stage: "Loading recap settings", error: userErr, automatic: isCron, outcome: "retrying" });
        results.push({ userId: uid, status: "error", error: String(userErr) });
      }
    }

    return c.json({ results });
  } catch (e: unknown) {
    console.error("generate-digest error:", e);
    await logError("generate-digest", e);
    return c.json({ error: (e as Error).message || "Unknown error" }, 500);
  }
});

export async function sendDigestEmail(
  userId: string,
  digestType: string,
  content: string,
  articleRefs: (RecapVisuals & { ref: number; title: string; source: string; url: string; articleId: string; recapSection?: string })[],
  allArticles: RecapArticle[],
  now: Date,
  userPrefs: UserPreferences,
  callerEmail?: string,
  weatherData?: WeatherData[],
  stockData?: StockData[],
  digestId?: string,
  automatic = false,
  isTest = false,
) {
  try {
    console.log(`sendDigestEmail: starting for user ${userId}, type ${digestType}, callerEmail=${callerEmail}`);
    // Use caller email from JWT if available, otherwise look up via Firebase Admin (cron path)
    let recapEmailAddr = callerEmail || null;
    if (!recapEmailAddr) {
      const { getAuth } = await import("../lib/firebase.js");
      const fbUser = await getAuth().getUser(userId).catch((e) => { console.error("Firebase getUser fallback error:", e.message); return null; });
      recapEmailAddr = fbUser?.email || null;
    }
    const resendKey = await getSecret("RESEND_API_KEY");

    if (!recapEmailAddr || !resendKey) throw new Error("Recap email delivery failed: email service or recipient unavailable");

    const reader = readerOrigin();
    const RECAP_LABELS: Record<string, string> = {
      morning: "☀️ Morning Briefing",
      evening: "🌙 Evening Recap",
      ...Object.fromEntries(adapterRecaps.map(r => [r.id, `${r.emoji} ${r.title}`])),
    };
    const recapLabel = `${isTest ? "[Test] " : ""}${RECAP_LABELS[digestType] || userPrefs.recaps?.[digestType]?.label || digestType}`;

    const refMap = new Map<number, { url: string; title: string; isNewsletter: boolean }>();
    // Thumbnails get auto-attached when a bullet cites an article whose image_url
    // is one of our rehosted gallery images (cached-image route). Generic — works
    // for any feed with fetch_via=brightdata + fetch_article_images=true.
    // NETCARSHOW_RULE in prompts.ts tells the model to write a 🚗 New Cars
    // section; this code makes that section actually show photos.
    const thumbMap = new Map<number, string[]>();
    // Full caption+orientation photo gallery for recap_section refs (SRF "Bilder
    // der Woche"): rendered full-width (portraits 2-up) with captions, separate
    // from the 3-up thumbnail strip other gallery feeds use.
    const galleryMap = new Map<number, RecapPhoto[]>();
    for (const r of articleRefs) {
      const art = allArticles.find((a) => a.id === r.articleId);
      const isNewsletter = art?.feed_type === "newsletter";
      const linkUrl = r.articleId ? `${reader}/?article=${r.articleId}` : r.url;
      refMap.set(r.ref, { url: linkUrl, title: r.title, isNewsletter });
      if (Array.isArray((r).gallery) && (r).gallery.length) {
        galleryMap.set(r.ref, (r).gallery);
      }
      // Prefer the ref's imageUrls array (up to 3 gallery images, populated at
      // generation time); fall back to the single image_url for digests
      // generated before imageUrls existed.
      const refImgs: string[] = Array.isArray((r).imageUrls)
        ? (r).imageUrls.filter(
            (u) => typeof u === "string" && u.includes("/api/storage/cached-image/"),
          )
        : [];
      if (refImgs.length === 0 && typeof art?.image_url === "string" && art.image_url.includes("/api/storage/cached-image/")) {
        refImgs.push(art.image_url);
      }
      if (refImgs.length) thumbMap.set(r.ref, refImgs.slice(0, 3));
    }

    // Render line-by-line so we can attach a thumbnail to bullets that cite a
    // gallery article. Inline replacements (bold/italic/[[N]]) happen per-line
    // so the per-bullet citation list is still introspectable as raw [[N]] tokens.
    const renderCitation = (n: string): string => {
      const ref = refMap.get(parseInt(n));
      if (!ref) return `<sup style="font-size:10px;color:#888">[${n}]</sup>`;
      const color = ref.isNewsletter ? "#0a7c5c" : "#0066cc";
      // Validate href before interpolation (NL-03): linkUrl is either a
      // reader article link or a raw article.url from an external feed.
      const hrefSafe = safeExternalUrl(ref.url) || "#";
      return `<a href="${escapeHtml(hrefSafe)}" target="_blank" rel="noopener noreferrer" style="display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;border-radius:50%;background:${color}22;color:${color};font-size:9px;font-weight:700;text-decoration:none;vertical-align:super;line-height:1;margin:0 1px">${n}</a>`;
    };

    // Full-width photo gallery for the 📸 Bilder der Woche section: each photo
    // full-width, portrait photos paired 2-up, caption under each. Email-safe
    // (tables + width:100% imgs, no flex/object-fit).
    const renderEmailGallery = renderRecapEmailGallery;

    const rawText = content
      .split("\n")
      .map((line: string) => {
        const trimmed = line.trim();
        if (!trimmed) return "";

        // Pull cited refs BEFORE we mangle the text into HTML — used to pick
        // the bullet's lead thumbnail.
        const citedRefs: number[] = [];
        for (const m of trimmed.matchAll(/\[\[(\d+)\]\]/g)) citedRefs.push(parseInt(m[1]));
        // Prefer the full photo gallery (📸 section) when a cited ref has one;
        // otherwise the standard up-to-3 thumbnail strip.
        const galleryRef = citedRefs.find((n) => galleryMap.has(n));
        const galleryItems = galleryRef ? galleryMap.get(galleryRef)! : null;
        const thumbRef = citedRefs.find((n) => thumbMap.has(n));
        const thumbUrls = thumbRef && !galleryItems ? thumbMap.get(thumbRef)! : null;
        // Up to 3 images as a gallery strip that FILLS the row. A fixed-layout
        // table is the only email-safe primitive that reliably gives equal,
        // full-width columns across clients (Proton/Apple/Gmail/Outlook). Earlier
        // attempts with inline-block percentage widths rendered inconsistently —
        // some clients collapsed them back to tiny thumbnails with big gaps.
        // table-layout:fixed + width:100% on the table + width:100% on each img
        // makes every column an equal share of the body regardless of how the
        // client sizes things. Single image is px-capped so it isn't full-bleed.
        let thumbHtml = "";
        if (galleryItems && galleryItems.length) {
          thumbHtml = renderEmailGallery(galleryItems);
        } else if (thumbUrls && thumbUrls.length === 1) {
          thumbHtml = `<br><img src="${escapeHtml(thumbUrls[0])}" alt="" width="260" style="width:260px;max-width:96%;height:auto;border-radius:6px;margin-top:8px;display:inline-block">`;
        } else if (thumbUrls && thumbUrls.length > 1) {
          const pct = Math.floor(100 / thumbUrls.length);
          const cells = thumbUrls
            .map((u, i) => {
              const pad = i < thumbUrls.length - 1 ? "padding-right:6px;" : "";
              return `<td width="${pct}%" style="${pad}vertical-align:top"><img src="${escapeHtml(u)}" alt="" style="width:100%;height:auto;border-radius:6px;display:block"></td>`;
            })
            .join("");
          thumbHtml = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin-top:8px;table-layout:fixed;border-collapse:collapse"><tr>${cells}</tr></table>`;
        }

        const withInline = trimmed
          .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
          .replace(/\*(.+?)\*/g, "<em>$1</em>")
          .replace(/\[\[(\d+)\]\]/g, (_match: string, n: string) => renderCitation(n));

        const mdHeader = withInline.match(/^#{2,4}\s+(.+)$/);
        if (mdHeader) return `<h3 style="font-size:14px;font-weight:700;margin:16px 0 6px">${mdHeader[1]}</h3>`;
        // Whole-line-bold theme header (**🚗 New Cars** / **📸 Bilder der Woche**):
        // extra top margin so sections breathe, esp. after a photo gallery.
        if (/^\*\*.+\*\*$/.test(trimmed)) return `<h3 style="font-size:15px;font-weight:700;margin:20px 0 4px">${withInline}</h3>`;
        const bulletMatch = withInline.match(/^(?:[-*]\s+|[•●▪‣◦·]\s*)(\S.*)$/);
        // Every bullet leads with an emoji (recap prompt) — it IS the list
        // marker, so render a hanging-indent block instead of a disc-bulleted
        // <li> (the disc + emoji read as a doubled marker). Hanging indent:
        // first line starts at the emoji, wrapped lines align under the text.
        // The thumbnail strip is a full-width sibling (outside the indent).
        if (bulletMatch) return `<div style="margin:0 0 6px;padding-left:1.5em;text-indent:-1.5em">${bulletMatch[1]}</div>${thumbHtml}`;
        return `<p style="margin:0 0 8px">${withInline}${thumbHtml}</p>`;
      })
      .join("\n");

    // List exactly the sources cited in the recap (parse [[N]] tokens) — recaps can now cite well
    // beyond the first 20 articles, so a fixed slice dropped most of the real sources.
    const citedRefNums = new Set<number>();
    for (const m of content.matchAll(/\[\[(\d+)\]\]/g)) citedRefNums.add(parseInt(m[1], 10));
    const citedRefs = articleRefs.filter((r) => citedRefNums.has(r.ref));
    const refsHtml = citedRefs.map((r) => {
      const art = allArticles.find((a) => a.id === r.articleId);
      const isNewsletter = art?.feed_type === "newsletter";
      // Escape all caller-controlled fields before embedding in the sources list
      // (NL-03). r.title and r.source come from inbound feed / email Subject —
      // attacker-controlled. linkUrl is internal-app or external article URL.
      const linkUrl = r.articleId
        ? `${reader}/?article=${encodeURIComponent(r.articleId)}`
        : (safeExternalUrl(r.url) || "#");
      const badge = isNewsletter ? `<span style="font-size:9px;background:#0a7c5c22;color:#0a7c5c;padding:1px 4px;border-radius:3px;margin-left:4px">newsletter</span>` : "";
      return `<li style="margin-bottom:4px;font-size:11px;color:#666"><strong>[${r.ref}]</strong> <a href="${escapeHtml(linkUrl)}" target="_blank" rel="noopener noreferrer" style="color:#0066cc;text-decoration:none">${escapeHtml(r.title)}</a>${badge} <span style="color:#999">— ${escapeHtml(r.source)}</span></li>`;
    }).join("\n");

    const timeZone = userTimeZone(userPrefs, scheduleTimeZone);
    const formattedDate = new Intl.DateTimeFormat("en-GB", { dateStyle: "full", timeZone }).format(now);
    const emailLanguage = normalizeRecapOutputLanguage(userPrefs.recap_output_language);
    const podcastChip = digestId
      ? `<a href="${reader}/?digest=${digestId}&action=generate-podcast" style="display:inline-flex;align-items:center;gap:4px;font-size:11px;color:#666;text-decoration:none;background:#f4f4f1;border:1px solid #e4e4dd;padding:3px 9px;border-radius:999px;vertical-align:middle">🎧&nbsp;Listen</a>`
      : "";
    const htmlBody = `<!DOCTYPE html>
<html lang="${emailLanguage}" dir="ltr"><head><title>${escapeHtml(recapLabel)}</title><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="font-family:system-ui,-apple-system,sans-serif;max-width:640px;margin:0 auto;padding:24px 16px;color:#111;background:#fff">
  <div lang="${emailLanguage}" dir="ltr">
  <div style="display:flex;align-items:center;gap:10px;margin:0 0 4px;flex-wrap:wrap">
    <h1 style="font-size:20px;font-weight:700;margin:0">${recapLabel}</h1>
    ${podcastChip}
  </div>
  <p style="font-size:12px;color:#888;margin:0 0 20px">${formattedDate}</p>
  <div style="line-height:1.6;font-size:14px">${rawText}</div>
  ${weatherData ? weatherEmailHtml(weatherData) : ""}
  ${stockData ? stocksEmailHtml(stockData) : ""}
  ${refsHtml ? `<hr style="border:none;border-top:1px solid #eee;margin:24px 0"><h3 style="font-size:12px;color:#666;margin:0 0 8px;text-transform:uppercase;letter-spacing:.05em">Sources</h3><ul style="list-style:none;padding:0;margin:0">${refsHtml}</ul>` : ""}
  <p style="font-size:11px;color:#bbb;margin-top:32px">from GoodBrief · <a href="${reader}" style="color:#bbb">${new URL(reader).host}</a></p>
  </div>
</body></html>`;

    const emailResp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json",
        ...(digestId ? { "Idempotency-Key": `goodbrief-recap:${digestId}` } : {}),
      },
      body: JSON.stringify({
        from: "digests@example.com",
        to: [recapEmailAddr],
        subject: `${recapLabel} — ${new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone }).format(now)}`,
        html: htmlBody,
        text: [recapLabel, formattedDate, content,
          weatherData?.map(w => `${w.city}: ${w.days.map(d => `${d.label} ${d.min}–${d.max}°`).join("; ")}`).join("\n"),
          stockData ? stocksPlainText(stockData) : "",
          citedRefs.map(r => `[${r.ref}] ${r.title}: ${r.articleId ? `${reader}/?article=${encodeURIComponent(r.articleId)}` : (safeExternalUrl(r.url) || "")}`).join("\n")].filter(Boolean).join("\n\n"),
      }),
    });
    if (!emailResp.ok) {
      throw new Error(`Recap email delivery failed (${emailResp.status})`);
    } else {
      console.log(`Recap email sent for ${digestType} to ${recapEmailAddr}`);
    }
  } catch (emailErr) {
    console.error("Email send error:", emailErr);
    await reportProcessingFailure({ userId, job: `recap-email:${digestId || digestType}`,
      title: `${digestType} news recap`, stage: "Recap email delivery", automatic,
      outcome: "stopped", error: new Error("Recap email delivery failed") });
  }
}

/* ─── Generate YouTube recap ─────────────────────────────────────────────── */

digestsRoutes.post("/youtube-recap", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const isCron = c.get("isCron") as boolean;
    const body = await c.req.json();
    const { article_id } = body;

    if (!article_id) return c.json({ error: "article_id required" }, 400);

    const targetUserId = isCron ? (body.user_id || userId) : userId;

    const article = await queryOne(
      `SELECT a.id, a.title, a.url, a.ai_summary, a.user_id, a.feed_id, f.title AS feed_title
       FROM articles a LEFT JOIN feeds f ON f.id = a.feed_id
       WHERE a.id = $1 AND a.user_id = $2`,
      [article_id, targetUserId],
    );

    if (!article || !article.ai_summary) {
      return c.json({ error: "Article not found or no AI summary available" }, 404);
    }

    // Skip if recap already exists
    const existing = await queryOne(
      `SELECT id FROM digests WHERE user_id = $1 AND digest_type = 'youtube_episode' AND custom_prompt = $2 LIMIT 1`,
      [targetUserId, article_id],
    );
    if (existing) {
      return c.json({ status: "skipped", reason: "recap already exists" });
    }

    const userPrefs = await getUserPrefs(targetUserId);
    const ytRecapConfig = userPrefs.youtube_episode_recap || {};
    if (ytRecapConfig.enabled === false) {
      return c.json({ status: "skipped", reason: "youtube_episode_recap disabled by user" });
    }

    const channelName = article.feed_title || "Unknown Channel";
    const digestContent = JSON.stringify({
      text: article.ai_summary,
      refs: [{ ref: 1, title: article.title, source: channelName, url: article.url }],
    });

    const insertResult = await queryOne(
      `INSERT INTO digests (user_id, digest_type, content, period_start, period_end, article_count, custom_prompt)
       VALUES ($1, 'youtube_episode', $2, $3, $3, 1, $4) RETURNING id`,
      [targetUserId, digestContent, new Date().toISOString(), article_id],
    );
    const ytDigestId = insertResult?.id;

    // Send email if enabled
    if (ytRecapConfig.emailEnabled) {
      try {
        const resendKey = await getSecret("RESEND_API_KEY");
        let recapEmailAddr = c.get("userEmail") || null;
        if (!recapEmailAddr) {
          const { getAuth } = await import("../lib/firebase.js");
          const fbUser = await getAuth().getUser(targetUserId).catch(() => null);
          recapEmailAddr = fbUser?.email || null;
        }

        if (!recapEmailAddr || !resendKey) throw new Error("Recap email delivery failed: email service or recipient unavailable");
        if (recapEmailAddr && resendKey) {
          const now = new Date();
          const summaryHtml = article.ai_summary
            .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
            .replace(/\*(.+?)\*/g, "<em>$1</em>")
            .split("\n")
            .map((line: string) => {
              const t = line.trim();
              if (!t) return "";
              if (t.startsWith("- ") || t.startsWith("• ")) return `<div style="margin:0 0 6px;padding-left:1.5em;text-indent:-1.5em">${t.slice(2)}</div>`;
              if (t.startsWith("# ")) return `<h2 style="font-size:16px;font-weight:700;margin:16px 0 6px">${t.slice(2)}</h2>`;
              return `<p style="margin:0 0 8px">${t}</p>`;
            })
            .join("\n");

          const formattedDate = new Intl.DateTimeFormat("en-GB", { dateStyle: "full", timeZone: userTimeZone(userPrefs, scheduleTimeZone) }).format(now);
          const reader = readerOrigin();
          const ytPodcastChip = ytDigestId
            ? `<a href="${reader}/?digest=${ytDigestId}&action=generate-podcast" style="display:inline-flex;align-items:center;gap:4px;font-size:11px;color:#666;text-decoration:none;background:#f4f4f1;border:1px solid #e4e4dd;padding:3px 9px;border-radius:999px;vertical-align:middle">🎧&nbsp;Listen</a>`
            : "";
          const htmlBody = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="font-family:system-ui,-apple-system,sans-serif;max-width:640px;margin:0 auto;padding:24px 16px;color:#111;background:#fff">
  <div style="display:flex;align-items:center;gap:10px;margin:0 0 4px;flex-wrap:wrap">
    <h1 style="font-size:20px;font-weight:700;margin:0">🎙️ Episode Brief</h1>
    ${ytPodcastChip}
  </div>
  <p style="font-size:12px;color:#888;margin:0 0 20px">${formattedDate}</p>
  <div style="line-height:1.6;font-size:14px">${summaryHtml}</div>
  <hr style="border:none;border-top:1px solid #eee;margin:24px 0">
  <p style="font-size:12px;color:#888;margin:0"><a href="${escapeHtml(safeExternalUrl(article.url) || "#")}" target="_blank" rel="noopener noreferrer" style="color:#0066cc">Watch on YouTube</a></p>
  <p style="font-size:11px;color:#bbb;margin-top:32px">from GoodBrief · <a href="${reader}" style="color:#bbb">${new URL(reader).host}</a></p>
</body></html>`;

          const emailResponse = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
            body: JSON.stringify({
              from: "digests@example.com",
              to: [recapEmailAddr],
              subject: `🎙️ ${channelName} — ${article.title}`,
              html: htmlBody,
            }),
          });
          if (!emailResponse.ok) throw new Error(`Recap email delivery failed (${emailResponse.status})`);
          console.log(`Episode brief email sent to ${recapEmailAddr}`);
        }
      } catch (emailErr) {
        console.error("Episode brief email error:", emailErr);
        await reportProcessingFailure({ userId: targetUserId, job: `youtube-email:${article.id}`,
          title: article.title, articleId: article.id, stage: "Episode recap email delivery",
          automatic: isCron, outcome: "stopped", error: new Error("Recap email delivery failed") });
      }
    }

    return c.json({ status: "ok" });
  } catch (e: unknown) {
    console.error("generate-youtube-recap error:", e);
    await logError("generate-youtube-recap", e);
    return c.json({ error: (e as Error).message || "Unknown error" }, 500);
  }
});

/* ─── On-demand podcast audio generation ─────────────────────────────────── */

// Longer than Cloud Run's 30-minute request window; never steal a live TTS job.
const AUDIO_LEASE_SECONDS = 31 * 60;

digestsRoutes.post("/:id/generate-audio", requireAuth, async (c) => {
  const userId = c.get("userId");
  const digestId = c.req.param("id");
  let lease: string | null = null;
  c.header("Cache-Control", "private, no-store");

  try {
    const digest = await queryOne(
      `SELECT id, user_id, digest_type, content, audio_url, audio_duration_seconds, audio_file_size, audio_generation_started_at, created_at
       FROM digests WHERE id = $1 AND user_id = $2`,
      [digestId, userId],
    );
    if (!digest) return c.json({ error: "Digest not found" }, 404);

    // Idempotent — return existing audio if already generated
    if (digest.audio_url) {
      return c.json({
        audio_url: digest.audio_url,
        duration_seconds: digest.audio_duration_seconds,
        file_size: digest.audio_file_size,
        already_existed: true,
      });
    }

    // Atomic lock claim: only one concurrent generation per digest.
    // Keep the exact PostgreSQL timestamp as the fencing token (JS Date loses precision).
    const lockResult = await queryOne(
      `UPDATE digests
         SET audio_generation_started_at = NOW()
       WHERE id = $1 AND user_id = $2
         AND audio_url IS NULL
         AND (audio_generation_started_at IS NULL OR audio_generation_started_at < NOW() - INTERVAL '${AUDIO_LEASE_SECONDS} seconds')
       RETURNING audio_generation_started_at::text AS lease`,
      [digestId, userId],
    );
    if (!lockResult) {
      // Another request is generating right now.
      return c.json({
        error: "Episode is already being generated. Long recaps can take several minutes.",
        in_progress: true,
      }, 409);
    }
    lease = lockResult.lease;

    // Ensure user has a podcast feed token (so the new episode is actually reachable)
    await query(
      `UPDATE profiles SET podcast_feed_token = COALESCE(podcast_feed_token, gen_random_uuid()::text)
       WHERE user_id = $1`,
      [userId],
    );

    // Extract the text content from the JSON payload
    let contentText: string;
    try {
      const parsed = typeof digest.content === "string" ? JSON.parse(digest.content) : digest.content;
      contentText = parsed?.text || (typeof digest.content === "string" ? digest.content : "");
    } catch {
      contentText = typeof digest.content === "string" ? digest.content : "";
    }
    if (!contentText.trim()) return c.json({ error: "Digest has no content" }, 400);

    const { generateDigestAudio } = await import("../lib/tts.js");
    const audio = await generateDigestAudio(
      digestId, userId, digest.digest_type, contentText, new Date(digest.created_at),
    );
    const saved = await queryOne(
      `UPDATE digests SET audio_url = $1, audio_duration_seconds = $2, audio_file_size = $3, audio_generation_started_at = NULL
       WHERE id = $4 AND user_id = $5 AND audio_generation_started_at = $6::timestamptz
       RETURNING id`,
      [audio.audioUrl, audio.durationSeconds, audio.fileSize, digestId, userId, lease],
    );
    if (!saved) return c.json({ error: "Audio status changed; refresh to check the saved episode.", in_progress: true }, 409);
    return c.json({
      audio_url: audio.audioUrl,
      duration_seconds: audio.durationSeconds,
      file_size: audio.fileSize,
      already_existed: false,
    });
  } catch (e: unknown) {
    console.error("generate-audio error:", e);
    await logError("generate-audio", e);
    return c.json({ error: (e as Error).message || "Failed to generate podcast episode", generation_failed: true }, 500);
  } finally {
    // Includes empty content and failures. A late request cannot release a newer lease.
    if (lease) await query(
      `UPDATE digests SET audio_generation_started_at = NULL
       WHERE id = $1 AND user_id = $2 AND audio_generation_started_at = $3::timestamptz`,
      [digestId, userId, lease],
    ).catch(() => {});
  }
});

/* ─── Typed list/read endpoints (replace the /api/db proxy reads) ────────── */

// Exactly the columns the frontend consumes (WhatsNew mapRow + ArticleList
// banner check + audio status). Expose a derived boolean, never the internal lease.
const DIGEST_COLUMNS =
  `id, digest_type, content, period_start, period_end, article_count, custom_prompt, audio_url, created_at, read_at, is_test,
   (audio_url IS NULL AND audio_generation_started_at IS NOT NULL
     AND audio_generation_started_at >= NOW() - INTERVAL '${AUDIO_LEASE_SECONDS} seconds') AS audio_generation_in_progress`;

// Explicit read state is independent from visiting the feed or dismissing its banner.
digestsRoutes.patch("/:id/read", requireAuth, async (c) => {
  const id = c.req.param("id");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return c.json({ error: "Invalid recap ID" }, 400);
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.is_read !== "boolean" || Object.keys(body).some(k => k !== "is_read")) return c.json({ error: "Supply only is_read as a boolean." }, 400);
  try {
    const row = await queryOne(`UPDATE digests SET read_at = CASE WHEN $3::boolean THEN COALESCE(read_at, NOW()) ELSE NULL END WHERE id=$1 AND user_id=$2 RETURNING id,read_at`, [id, c.get("userId"), body.is_read]);
    return row ? c.json(row) : c.json({ error: "Recap not found" }, 404);
  } catch (error) {
    console.error("PATCH recap read state failed", error);
    return c.json({ error: "Could not save recap read state." }, 500);
  }
});

// List the authenticated user's digests, newest first.
// Query params:
//   limit  — page size (default 20, cap 100)
//   before — created_at < $  (WhatsNew infinite-scroll pagination)
//   since  — created_at >= $ (ArticleList recent-briefing banner)
digestsRoutes.get("/", requireAuth, async (c) => {
  c.header("Cache-Control", "private, no-store");
  try {
    const userId = c.get("userId");
    const before = c.req.query("before");
    const since = c.req.query("since");

    let limit = parseInt(c.req.query("limit") || "20", 10);
    if (!Number.isFinite(limit) || limit < 1) limit = 20;
    if (limit > 100) limit = 100;

    const conds: string[] = ["user_id = $1"];
    const params: unknown[] = [userId];
    const kind = c.req.query("kind") || "all";
    if (!["all", "briefings", "episodes"].includes(kind)) return c.json({ error: "Choose all, briefings or episodes." }, 400);
    if (kind !== "all") {
      params.push(["youtube_episode", "podcast_episode"]);
      conds.push(`${kind === "episodes" ? "" : "NOT "}(digest_type=ANY($${params.length}::text[]))`);
    }
    if (before) {
      params.push(before);
      conds.push(`created_at < $${params.length}`);
    }
    if (since) {
      params.push(since);
      conds.push(`created_at >= $${params.length}`);
    }
    params.push(limit);

    const rows = await queryRows(
      `SELECT ${DIGEST_COLUMNS}
       FROM digests
       WHERE ${conds.join(" AND ")}
       ORDER BY created_at DESC
       LIMIT $${params.length}`,
      params,
    );
    return c.json(rows);
  } catch (err: unknown) {
    console.error("GET /digests error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

// Single digest (WhatsNew polls this for audio_url after a 409 on
// generate-audio). MUST be registered after every named GET route above
// (/prompt-defaults, /ai-settings-defaults) so it doesn't shadow them.
digestsRoutes.get("/:id", requireAuth, async (c) => {
  c.header("Cache-Control", "private, no-store");
  try {
    const userId = c.get("userId");
    const digestId = c.req.param("id");
    const row = await queryOne(
      `SELECT ${DIGEST_COLUMNS} FROM digests WHERE id = $1 AND user_id = $2`,
      [digestId, userId],
    );
    if (!row) return c.json({ error: "Digest not found" }, 404);
    return c.json(row);
  } catch (err: unknown) {
    console.error("GET /digests/:id error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});
