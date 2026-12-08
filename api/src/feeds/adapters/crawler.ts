import { userTimeZone } from "../../lib/scheduleTimeZone.js";
import { scheduleTimeZone } from "../../lib/cloudResources.js";
import { isSourceStopped } from "../following.js";
/**
 * Crawler feed sync adapter. Body moved from routes/feeds.ts POST /crawl
 * (Firecrawl scrape → optional Gemini JSON extraction → crawler_data_points
 * insert → diff detection → article emission), transformed to the SyncResult
 * contract for the Phase 2 feeds.ts monolith split. Sync-state stamping now
 * happens in recordSyncOutcome(), not here.
 */

import { query, queryOne } from "../../lib/db.js";
import { escapeHtml } from "../../lib/html.js";
import { sanitizeEmailHtml } from "../../lib/emailHtml.js";
import { htmlPreview } from "../../lib/htmlPreview.js";
import { fenceUntrustedData, withUntrustedSystemRule } from "../../lib/promptFence.js";
import { logError } from "../../lib/errorLogger.js";
import { callGemini, getUserPrefs } from "../../lib/gemini.js";
import { isRetryableLLMError } from "../../lib/llm.js";
import { LLMBudgetError } from "../../lib/llmUsage.js";
import { DEFAULT_FEATURE_PROMPTS } from "../../lib/featurePrompts.js";
import { getModelPreference } from "../../lib/aiModels.js";
import { FirecrawlKeyRequiredError, resolveUserFirecrawlKey, scrapeFirecrawl } from "../../lib/firecrawl.js";
import { crawlerFor } from "../../adapters/registry.js";
import type { FeedRow, SyncContext, SyncResult } from "../types.js";

/** Gemini's response_schema accepts only a subset of JSON Schema — stored
 *  crawler schemas may carry draft-07 metadata ("$schema" etc.) that Firecrawl
 *  tolerated but Gemini 400s on. Deep-strip the unsupported keys. */
function sanitizeJsonSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(sanitizeJsonSchema);
  if (node && typeof node === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) {
      if (["$schema", "$id", "$defs", "definitions", "additionalProperties", "default"].includes(k)) continue;
      out[k] = sanitizeJsonSchema(v);
    }
    return out;
  }
  return node;
}

export async function syncCrawler(feed: FeedRow, ctx: SyncContext): Promise<SyncResult> {
  if (ctx.isCron && isSourceStopped(feed)) return { status: "skipped", reason: "Source stopped; history retained" };
  try {
    if (feed.feed_type !== "crawler")
      return { status: "error", message: "Not a crawler feed", httpStatus: 400 };

    const { routeCrawl } = await import("../../adapterEngine/worker.js");
    try {
      const result = await routeCrawl(feed.user_id, feed.id, feed.url);
      if (result) return result;
    } catch {
      return { status: "error", message: "Adapter crawler ingestion failed", httpStatus: 502 };
    }

    // `force` is sent by the manual POST /crawl route (never by cron) and
    // passed through SyncContext by the route wrapper.
    const force = ctx.force;

    const feed_id = feed.id;

    // No key resolution here — callLLM resolves per provider from feed.user_id.
    // (Audit IDOR-01 still holds: every call below passes feed.user_id, never a
    // client-supplied id, so Alice can't bill Bob.)
    const userPrefs = await getUserPrefs(feed.user_id);
    const timeZone = userTimeZone(userPrefs, scheduleTimeZone);
    const crawlerModel = getModelPreference(userPrefs, "crawler_diff");
    const crawlerPrompt = userPrefs.custom_prompts?.crawler_diff?.trim() || DEFAULT_FEATURE_PROMPTS.crawler_diff;

    const cfg = (feed.extraction_config) || {};
    const targetUrl: string = feed.url;
    const extractionPrompt: string = cfg.extraction_prompt || "";
    const handler = crawlerFor(targetUrl);
    const jsonSchema: object | null = handler ? handler.schema : cfg.json_schema || null;

    // Fetch last data point
    const lastDataPoint = await queryOne(
      `SELECT data FROM crawler_data_points WHERE feed_id = $1 AND user_id = $2 ORDER BY extracted_at DESC LIMIT 1`,
      [feed_id, feed.user_id],
    );
    const lastDataPointJson = lastDataPoint?.data ?? null;

    const lastArticle = await queryOne(
      `SELECT content, published_at FROM articles WHERE feed_id = $1 AND user_id = $2 ORDER BY published_at DESC LIMIT 1`,
      [feed_id, feed.user_id],
    );

    const hasNoHistory = !lastDataPointJson && !lastArticle;

    // ─── Fetch stage: Firecrawl (default) or Bright Data Web Unlocker ──────
    // fetch_via:"brightdata" routes the page through BD's residential pool for
    // hosts whose bot-walls defeat Firecrawl (ImmoScout: weekly 401s + pages
    // whose numbers extract as zeros). BD returns raw HTML, so JSON crawlers
    // run their own schema extraction via callLLM — everything downstream
    // (snapshot, diff, data points) is fetch-agnostic.
    let currentMarkdown = "";
    let currentJson: object = null;

    let renderChange: (() => string) | undefined;
    if (handler) {
      const snapshot = await handler.read(targetUrl, lastDataPointJson);
      currentJson = snapshot.data;
      renderChange = snapshot.changeHtml;
    } else if (cfg.fetch_via === "brightdata") {
      try {
        const { fetchTextViaBrightData, resolveUserBrightDataCredential } = await import("../../lib/brightdata.js");
        const { htmlToText } = await import("../../lib/articleExtract.js");
        const credential = await resolveUserBrightDataCredential(feed.user_id);
        const html = await fetchTextViaBrightData(targetUrl, credential, {
          country: typeof cfg.brightdata_country === "string" ? cfg.brightdata_country : undefined,
        });
        const text = htmlToText(html).replace(/\s+/g, " ").trim().slice(0, 50_000);
        if (text.length < 200) throw new Error(`page text too short (${text.length} chars)`);
        currentMarkdown = text;
        if (jsonSchema) {
          const { callLLM } = await import("../../lib/llm.js");
          const res = await callLLM({
            model: crawlerModel,
            userId: feed.user_id,
            feature: "crawler-extract",
            executionMode: ctx.isCron ? "automatic" : "interactive",
            maxTokens: 4096,
            system: withUntrustedSystemRule(
              "Extract the requested data from this web page's visible text. " +
              (extractionPrompt ? `Instructions: ${extractionPrompt}` : ""),
            ),
            messages: [{ role: "user", content: fenceUntrustedData("scraped_page", text) }],
            responseSchema: sanitizeJsonSchema(jsonSchema) as Record<string, unknown>,
          });
          currentJson = JSON.parse(res.text.replace(/^```json\s*|```\s*$/g, ""));
        }
      } catch (err: unknown) {
        const errMsg = `Bright Data crawl failed: ${((err as Error)?.message || String(err)).slice(0, 200)}`;
        if (!hasNoHistory) {
          const now = new Date();
          const dateStr = now.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone });
          await query(
            `INSERT INTO articles (user_id, feed_id, title, url, excerpt, content, published_at, content_source)
             VALUES ($1, $2, $3, $4, $5, $6, $7, 'crawler')`,
            [feed.user_id, feed_id, `⚠️ ${feed.title} — Crawl Error ${dateStr}`, `${targetUrl}#error-${now.getTime()}`, errMsg, `<p>⚠️ <strong>Crawl failed on ${escapeHtml(dateStr)}</strong></p><p>${escapeHtml(errMsg)}</p>`, now.toISOString()],
          );
          return { status: "error", message: errMsg, httpStatus: 502 };
        }
        throw err;
      }
    } else {
    // Scrape with Firecrawl
    const firecrawlKey = await resolveUserFirecrawlKey(feed.user_id, "crawler-fetch");

    const scrapeResp = await scrapeFirecrawl(firecrawlKey, {
      url: targetUrl, formats: ["markdown"], jsonSchema, extractionPrompt,
    });

    if (!scrapeResp.ok) {
      if (!hasNoHistory) {
        const now = new Date();
        const dateStr = now.toLocaleDateString("en-GB", {
          day: "numeric",
          month: "short",
          year: "numeric",
          timeZone,
        });
        const errMsg = `Firecrawl returned HTTP ${scrapeResp.status}`;
        await query(
          `INSERT INTO articles (user_id, feed_id, title, url, excerpt, content, published_at, content_source)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'crawler')`,
          [
            feed.user_id,
            feed_id,
            `⚠️ ${feed.title} — Crawl Error ${dateStr}`,
            `${targetUrl}#error-${now.getTime()}`,
            errMsg,
            `<p>⚠️ <strong>Crawl failed on ${escapeHtml(dateStr)}</strong></p><p>${escapeHtml(errMsg)}</p>`,
            now.toISOString(),
          ],
        );
        // 502 so the /sync-all dispatcher correctly marks failure (resp.ok==false)
        // rather than overwriting our failure mark with success.
        return { status: "error", message: errMsg, httpStatus: 502 };
      }
      throw new Error(`Firecrawl returned HTTP ${scrapeResp.status}`);
    }

    const scrapeData = (await scrapeResp.json());
    if (scrapeData.success === false) throw new Error("Firecrawl reported an unsuccessful scrape");
    currentMarkdown = scrapeData.data?.markdown || scrapeData.markdown || "";
    currentJson = scrapeData.data?.json || scrapeData.json || null;
    } // end fetch-stage branch

    if (!currentMarkdown && !currentJson) {
      if (!hasNoHistory) {
        const now = new Date();
        const dateStr = now.toLocaleDateString("en-GB", {
          day: "numeric",
          month: "short",
          year: "numeric",
          timeZone,
        });
        await query(
          `INSERT INTO articles (user_id, feed_id, title, url, excerpt, content, published_at, content_source)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'crawler')`,
          [
            feed.user_id,
            feed_id,
            `⚠️ ${feed.title} — Empty Response ${dateStr}`,
            `${targetUrl}#empty-${now.getTime()}`,
            "Firecrawl returned no extractable content.",
            `<p>⚠️ <strong>Empty response on ${escapeHtml(dateStr)}</strong></p>`,
            now.toISOString(),
          ],
        );
        return { status: "error", message: "Empty Firecrawl response", httpStatus: 502 };
      }
      return {
        status: "success",
        fetched: 0,
        inserted: 0,
        extra: { status: "empty", reason: "No content extracted" },
      };
    }

    const currentSnapshot = currentJson
      ? JSON.stringify(currentJson, null, 2)
      : currentMarkdown;
    const isJsonCrawler = !!currentJson;

    // Compare stable JSON
    function stableJson(obj: unknown): string {
      if (obj === null || obj === undefined) return "null";
      if (typeof obj !== "object") return JSON.stringify(obj);
      if (Array.isArray(obj))
        return "[" + (obj as unknown[]).map(stableJson).join(",") + "]";
      const sorted = Object.keys(obj as object)
        .sort()
        .reduce(
          (acc: Record<string, unknown>, k) => {
            acc[k] = (obj as Record<string, unknown>)[k];
            return acc;
          },
          {} as Record<string, unknown>,
        );
      return (
        "{" +
        Object.entries(sorted)
          .map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`)
          .join(",") +
        "}"
      );
    }

    // Initial snapshot
    if (hasNoHistory) {
      const initNow = new Date();
      await query(
        `INSERT INTO articles (user_id, feed_id, title, url, excerpt, content, published_at, is_read, content_source)
         VALUES ($1, $2, $3, $4, $5, $6, $7, true, 'crawler')`,
        [
          feed.user_id,
          feed_id,
          `[Initial snapshot] ${feed.title}`,
          targetUrl,
          "Initial crawl — no changes detected yet.",
          currentSnapshot,
          initNow.toISOString(),
        ],
      );
      if (currentJson) {
        await query(
          `INSERT INTO crawler_data_points (feed_id, user_id, extracted_at, data, schema_snapshot)
           VALUES ($1, $2, $3, $4, $5)`,
          [
            feed_id,
            feed.user_id,
            initNow.toISOString(),
            JSON.stringify(currentJson),
            jsonSchema ? JSON.stringify(jsonSchema) : null,
          ],
        );
      }
      return {
        status: "success",
        fetched: 1,
        inserted: 1,
        extra: { status: "initial_snapshot" },
      };
    }

    // Change detection
    const previousSnapshot = isJsonCrawler
      ? lastDataPointJson
        ? JSON.stringify(lastDataPointJson, null, 2)
        : null
      : lastArticle?.content || null;

    const jsonChanged = isJsonCrawler
      ? stableJson(currentJson) !== stableJson(lastDataPointJson)
      : false;
    const markdownChanged = !isJsonCrawler
      ? currentSnapshot !== previousSnapshot
      : false;
    const nothingChanged = isJsonCrawler ? !jsonChanged : !markdownChanged;

    // A forced structured crawler refresh rechecks the source, never asks AI to re-report the
    // exact same numeric table or creates another observation for it.
    if (nothingChanged && (!force || handler)) {
      return {
        status: "success",
        fetched: 1,
        inserted: 0,
        extra: { status: "unchanged" },
      };
    }

    const now = new Date();
    const dateStr = now.toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone,
    });

    if (isJsonCrawler && jsonChanged) {
      await query(
        `INSERT INTO crawler_data_points (feed_id, user_id, extracted_at, data, schema_snapshot)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          feed_id,
          feed.user_id,
          now.toISOString(),
          JSON.stringify(currentJson),
          jsonSchema ? JSON.stringify(jsonSchema) : null,
        ],
      );

      let changeHtml = "";
      try {
        const rawChangeHtml = renderChange
          ? renderChange()
          : await callGemini({
              userId: feed.user_id,
              feature: "crawler-diff",
              executionMode: ctx.isCron ? "automatic" : "interactive",
              model: crawlerModel,
              messages: [
                {
                  role: "system",
                  content: withUntrustedSystemRule(
                    `${crawlerPrompt}\n\nThe structured data has definitely changed. Produce the requested HTML change report; do not answer NO_CHANGE.`,
                  ),
                },
                {
                  role: "user",
                  content: `URL: ${targetUrl}\nInterest: ${extractionPrompt || "Any notable change"}\n\n${fenceUntrustedData("previous_snapshot", (previousSnapshot || "").slice(0, 6000))}\n\n${fenceUntrustedData("current_snapshot", currentSnapshot.slice(0, 6000))}\n\nSummarise changes.`,
                },
              ],
            });
        changeHtml = await sanitizeEmailHtml(rawChangeHtml, { strict: true });
      } catch (e: unknown) {
        if (isRetryableLLMError(e) || e instanceof LLMBudgetError) {
          // Roll back the snapshot marker: otherwise the next automatic retry
          // sees "unchanged" and can never regenerate the missed report.
          await query(`DELETE FROM crawler_data_points WHERE feed_id = $1 AND extracted_at = $2`, [feed_id, now.toISOString()]);
          throw e;
        }
        // NEVER fabricate a successful-looking "Data updated" card: this catch
        // also swallows invalid-key, budget and owner-key-tripwire errors, and
        // the card is indistinguishable from a real result. Label it as a
        // failure and log it. (Audit 2026-08-02.)
        console.error(`crawler-diff LLM failed for feed ${feed.id}:`, (e as Error)?.message || e);
        await logError({
          source: "api", functionName: "crawler-diff", userId: feed.user_id,
          message: `Crawler change-summary failed: ${(e as Error)?.message || e}`,
        });
        changeHtml = `<p>⚠️ Data changed on ${escapeHtml(dateStr)}, but the AI change summary failed (${escapeHtml(String((e as Error)?.message || e).slice(0, 140))}).</p>`;
      }

      const excerpt = htmlPreview(changeHtml);

      await query(
        `INSERT INTO articles (user_id, feed_id, title, url, excerpt, content, published_at, content_source)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'crawler')`,
        [
          feed.user_id,
          feed_id,
          `${feed.title} — Update ${dateStr}`,
          `${targetUrl}#update-${now.getTime()}`,
          excerpt,
          changeHtml,
          now.toISOString(),
        ],
      );

      return {
        status: "success",
        fetched: 1,
        inserted: 1,
        extra: { status: "changed", excerpt },
      };
    }

    // Markdown crawler — Gemini diff
    const rawAnalysis = await callGemini({
      userId: feed.user_id,
      feature: "crawler-diff",
      executionMode: ctx.isCron ? "automatic" : "interactive",
      model: crawlerModel,
      messages: [
        {
          role: "system",
          content: withUntrustedSystemRule(crawlerPrompt),
        },
        {
          role: "user",
          content: `URL: ${targetUrl}\nInterest: ${extractionPrompt || "Any notable change"}\n\n${fenceUntrustedData("previous_snapshot", (previousSnapshot || "").slice(0, 8000))}\n\n${fenceUntrustedData("current_snapshot", currentSnapshot.slice(0, 8000))}\n\nReport or NO_CHANGE.`,
        },
      ],
    });

    if (rawAnalysis === "NO_CHANGE") {
      return {
        status: "success",
        fetched: 1,
        inserted: 0,
        extra: { status: "no_relevant_change" },
      };
    }

    const analysis = await sanitizeEmailHtml(rawAnalysis, { strict: true });
    const excerpt = htmlPreview(analysis);

    await query(
      `INSERT INTO articles (user_id, feed_id, title, url, excerpt, content, published_at, content_source)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'crawler')`,
      [
        feed.user_id,
        feed_id,
        `${feed.title} — Update ${dateStr}`,
        `${targetUrl}#update-${now.getTime()}`,
        excerpt,
        analysis,
        now.toISOString(),
      ],
    );

    return {
      status: "success",
      fetched: 1,
      inserted: 1,
      extra: { status: "changed", excerpt },
    };
  } catch (err: unknown) {
    console.error("crawl-feed error:", err);
    if (err instanceof FirecrawlKeyRequiredError) {
      return { status: "error", message: (err as Error).message, credentialError: err, httpStatus: 400 };
    }
    await logError({
      source: ctx.isCron ? "cron" : "api",
      functionName: "crawl-feed",
      userId: feed.user_id,
      message: (err as Error)?.message || String(err),
      details: { stack: (err as Error)?.stack || null },
      error: err,
    });
    return { status: "error", message: (err as Error)?.message || String(err), httpStatus: 500 };
  }
}
