import { readerOrigin } from "../lib/publicOrigins.js";
import { noticeMissingSignupMail, signupMailKey, signupRequestMail } from "../lib/signupMail.js";
import { requiredEnv } from "../lib/deploymentEnv.js";
import { Hono } from "hono";
import crypto from "node:crypto";
import { requireAuth, requireAuthUnverified } from "../middleware/auth.js";
import { query, queryOne, queryRows } from "../lib/db.js";
import { getSecret } from "../lib/secrets.js";
import { logError } from "../lib/errorLogger.js";
import { DEFAULT_AI_MODEL } from "../lib/aiModels.js";
import { resolvePodcastSttSelection } from "../lib/podcastSttConfig.js";
import { validateTtsSettings } from "../lib/ttsConfig.js";
import type { ResolvedLLMCredential } from "../lib/llmCredentials.js";
import { normalizeRecapOutputLanguage } from "../lib/recapLanguage.js";
import { validateRecapDeduplicationSettings } from "../lib/recapDeduplication.js";
import { XKeyRequiredError, resolveUserXBearerToken } from "../lib/xCredentials.js";
import { xFetch } from "../lib/xUsage.js";
import { deleteUserAccount, deletionAuditId } from "../lib/userDeletion.js";
import { rejectSignup, APPROVAL_WINDOW_SQL } from "../lib/rejectedSignup.js";
import { getAuth } from "../lib/firebase.js";
import { escapeHtml } from "../lib/html.js";
import { storedTimeZone } from "../lib/scheduleTimeZone.js";
import { SAVED_KEY, keySettingsView, validateKeySettings, redactProfilePreferences, keySettingsMergeSql } from "../lib/keySettings.js";
import { encryptKeySettings, encryptProviderKey } from "../lib/providerKeyEncryption.js";
import { isRecentSecurityLogin } from "../lib/accountSecurity.js";
import { marketWatchlistError } from "../lib/marketSettings.js";

export const authRoutes = new Hono();

/* ─── Get newsletter address (authenticated) ─────────────────────────────── */

// PWA launch diagnostics: the SW and boot watchdog write breadcrumbs during
// (failed) launches; the app posts them here on the next SUCCESSFUL boot so we
// can see exactly which path a white screen took. Stored in error_logs
// (source='pwa', level='info').
authRoutes.post("/pwa-log", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const body = await c.req.json().catch(() => ({}));
    await logError({
      source: "pwa",
      functionName: "pwa-diagnostics",
      userId,
      level: "info",
      message: "PWA launch diagnostics",
      details: body,
    });
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false });
  }
});

authRoutes.post("/newsletter-address", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const { slug } = await c.req.json();

    const profile = await queryOne(
      `SELECT preferences FROM profiles WHERE user_id = $1`,
      [userId],
    );

    const cfg = (profile?.preferences)?.newsletter_config;
    let domain: string;

    if (cfg?.inbound_email_domain && cfg?.resend_api_key) {
      domain = cfg.inbound_email_domain;
    } else {
      domain =
        process.env.INBOUND_EMAIL_DOMAIN ||
        process.env.DEFAULT_NEWSLETTER_DOMAIN ||
        "mail.goodbrief.co";
    }

    if (!domain) {
      return c.json(
        { error: "Newsletter email domain not configured. Set it up in AI Settings → Newsletter tab." },
        400,
      );
    }

    const address = `newsletter-${slug}@${domain}`;
    return c.json({ address, type: "resend" });
  } catch (err: unknown) {
    console.error("get-newsletter-address error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

/* ─── X OAuth (authenticated) ────────────────────────────────────────────── */

authRoutes.post("/x-oauth", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const body = await c.req.json();
    const action = body.action as string;

    const X_CLIENT_ID = await getSecret("X_CLIENT_ID");
    const X_CLIENT_SECRET = await getSecret("X_CLIENT_SECRET");

    // Restrict to authorized user (except authorize which just returns a URL).
    // Fail CLOSED: if X_OAUTH_ALLOWED_USER_ID is unset the gate is treated as deny,
    // not allow. Audit flagged the prior fail-open behavior.
    if (action !== "authorize") {
      const allowedUserId = process.env.X_OAUTH_ALLOWED_USER_ID;
      if (!allowedUserId || userId !== allowedUserId) {
        return c.json({ error: "Not authorized to use X OAuth" }, 403);
      }
    }

    // ── action=authorize: return the X OAuth URL ──
    if (action === "authorize") {
      const { redirect_uri, code_challenge, state } = body;
      if (!redirect_uri || !code_challenge || !state) {
        return c.json({ error: "Missing redirect_uri, code_challenge, or state" }, 400);
      }

      const params = new URLSearchParams({
        response_type: "code",
        client_id: X_CLIENT_ID,
        redirect_uri,
        scope: "follows.read tweet.read users.read offline.access",
        state,
        code_challenge,
        code_challenge_method: "S256",
      });

      return c.json({ url: `https://twitter.com/i/oauth2/authorize?${params}` });
    }

    // ── action=callback: exchange code → token, fetch following ──
    if (action === "callback") {
      const { code, redirect_uri, code_verifier } = body;
      if (!code || !redirect_uri || !code_verifier) {
        return c.json({ error: "Missing code, redirect_uri, or code_verifier" }, 400);
      }

      const tokenRes = await fetch("https://api.x.com/2/oauth2/token", {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Authorization: `Basic ${Buffer.from(`${X_CLIENT_ID}:${X_CLIENT_SECRET}`).toString("base64")}`,
        },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri,
          code_verifier,
        }),
      });

      if (!tokenRes.ok) {
        await tokenRes.body?.cancel().catch(() => undefined);
        console.warn("X OAuth token exchange failed", { status: tokenRes.status });
        return c.json({ error: `X OAuth token exchange failed (HTTP ${tokenRes.status}).` }, 502);
      }

      const tokenData = (await tokenRes.json());
      const accessToken: string = tokenData.access_token;

      const meRes = await xFetch("https://api.x.com/2/users/me", accessToken, { userId: c.get("userId"), operation: "user_lookup" });
      if (!meRes.ok) return c.json({ error: "Failed to fetch X user info" }, 502);
      const meData = (await meRes.json());
      const xUserId = meData?.data?.id;
      if (!xUserId) return c.json({ error: "Could not determine X user ID" }, 502);

      const following: { id: string; username: string; name: string; profile_image_url?: string }[] = [];
      let paginationToken: string | undefined;

      do {
        const params = new URLSearchParams({
          max_results: "1000",
          "user.fields": "username,name,profile_image_url",
        });
        if (paginationToken) params.set("pagination_token", paginationToken);

        const followingRes = await xFetch(
          `https://api.x.com/2/users/${xUserId}/following?${params}`,
          accessToken, { userId: c.get("userId"), operation: "following_import" },
        );

        if (!followingRes.ok) {
          await followingRes.body?.cancel().catch(() => undefined);
          console.warn("X following fetch failed", { status: followingRes.status });
          break;
        }

        const followingData = (await followingRes.json());
        if (followingData.data) following.push(...followingData.data);
        paginationToken = followingData.meta?.next_token;
      } while (paginationToken);

      return c.json({ following, total: following.length });
    }

    // ── action=import: create feeds for selected accounts ──
    if (action === "import") {
      const { accounts } = body as { accounts: { username: string; name: string }[] };
      if (!accounts?.length) return c.json({ error: "No accounts provided" }, 400);
      try {
        await resolveUserXBearerToken(userId);
      } catch (error) {
        return c.json({ error: error instanceof XKeyRequiredError ? error.message : "Your X Bearer Token is required" }, 400);
      }

      const existing = await queryRows(
        `SELECT url FROM feeds WHERE user_id = $1 AND feed_type = 'x'`,
        [userId],
      );
      const existingUrls = new Set(existing.map((f) => f.url));

      const toInsert = accounts.filter(a => !existingUrls.has(`x://@${a.username}`));

      if (toInsert.length === 0) {
        return c.json({ inserted: 0, skipped: accounts.length });
      }

      let inserted = 0;
      for (const a of toInsert) {
        await query(
          `INSERT INTO feeds (user_id, title, url, category, icon, feed_type, extraction_config)
           VALUES ($1, $2, $3, 'X', '𝕏', 'x', '{}')
           ON CONFLICT (user_id, url) DO NOTHING`,
          [userId, a.name || `@${a.username}`, `x://@${a.username}`],
        );
        inserted++;
      }

      // Fire background syncs for new feeds
      const newFeeds = await queryRows(
        `SELECT id FROM feeds WHERE user_id = $1 AND feed_type = 'x' AND url = ANY($2)`,
        [userId, toInsert.map(a => `x://@${a.username}`)],
      );

      const baseUrl = process.env.API_BASE_URL || `http://localhost:${process.env.PORT || 8080}`;
      const cronSecret = await getSecret("CRON_SECRET");
      for (const feed of newFeeds) {
        fetch(`${baseUrl}/api/feeds/x/fetch`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${cronSecret}`,
          },
          body: JSON.stringify({ feed_id: feed.id, user_id: userId }),
        }).catch(() => {});
      }

      return c.json({ inserted, skipped: accounts.length - inserted });
    }

    return c.json({ error: "Unknown action" }, 400);
  } catch {
    console.warn("X OAuth request failed");
    return c.json({ error: "Internal server error" }, 500);
  }
});

/* ─── Create profile on signup ───────────────────────────────────────────── */

/* ─── Atomic preferences merge (replaces client-side read-merge-write) ──── */

/* ─── User-facing token accounting (AI Settings → Usage tab) ────────────── */
/* ─── Key coverage test: small live calls through the representative
   model-resolution paths (morning/evening Text-AI / all grounded preferences / YouTube), so it catches what
   production would hit: free-tier keys without grounding, missing OpenRouter
   keys, BYOK accounts without any key. Button-triggered from AI Settings →
   API Keys; calls record as feature 'coverage-test' in llm_usage. ─────────── */
authRoutes.post("/key-coverage-test", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const { callLLM, resolveProvider } = await import("../lib/llm.js");
    const { callGeminiStream, getModelPref, getUserPrefs } = await import("../lib/gemini.js");
    const { LLMKeyRequiredError, resolveGeminiQuotaFallbacks, resolveLLMCredential } = await import("../lib/llmCredentials.js");
    const { getRecapModelPreference } = await import("../lib/aiModels.js");
    const [prefs, articleChatModel, articleContentModel, enrichmentModel, ytModel, podcastModel] = await Promise.all([
      getUserPrefs(userId),
      getModelPref(userId, "article_ai_chat"),
      getModelPref(userId, "article_content"),
      getModelPref(userId, "dataset_enrichment"),
      getModelPref(userId, "youtube_summary"),
      getModelPref(userId, "podcast_summary"),
    ]);
    const friendly = (e: Error & { code?: string }, slot: string): string => {
      if (e instanceof LLMKeyRequiredError) return e.message;
      const m = String(e?.message || e).slice(0, 300);
      if (slot === "search" && /429/.test(m))
        return "This Gemini key has no search grounding (needs billing) — add a grounding key or switch the search features to an OpenRouter model.";
      return m;
    };
    const COVERAGE_TIMEOUT_MS = 20_000;
    const run = async (slot: string, model: string, fn: (signal: AbortSignal) => Promise<unknown>) => {
      const t0 = Date.now();
      const controller = new AbortController();
      const timeout = setTimeout(
        () => controller.abort(new Error(`${slot} coverage check timed out after ${COVERAGE_TIMEOUT_MS / 1000} seconds`)),
        COVERAGE_TIMEOUT_MS,
      );
      try {
        await fn(controller.signal);
        return { slot, model, status: "ok" as const, ms: Date.now() - t0 };
      } catch (e) {
        const detail = friendly(e, slot);
        // Cancel any sibling requests inside this slot (for example distinct
        // morning/evening models) as soon as one has already failed.
        if (!controller.signal.aborted) controller.abort();
        return { slot, model, status: "error" as const, ms: Date.now() - t0, detail };
      } finally {
        clearTimeout(timeout);
      }
    };
    const ping = [{ role: "user" as const, content: "Reply with exactly: OK" }];
    const textModels = [...new Set(["morning", "evening"].map((kind) =>
      getRecapModelPreference(prefs, kind),
    ))];
    const groundedModels = [
      ["article chat", articleChatModel],
      ["article summary", articleContentModel],
      // Both narrative and metric story-search sites use this preference, so
      // one probe covers the two remaining grounded call sites.
      ["story enrichment", enrichmentModel],
    ] as const;
    const searchModelLabel = [...new Set(groundedModels.map(([, model]) => model))].join(", ");
    type CoverageCapability = "standard" | "user-standard" | "web-search" | "native-video" | "stt";
    const mainGeminiIsFree = prefs.api_keys?.gemini_free_tier !== false
      && prefs.api_keys?.gemini_grounding_capable !== true;
    const keyTier = (keyId: string): string => {
      if (keyId === "own-gemini") return mainGeminiIsFree ? "declared free tier" : "paid / standard quota";
      if (keyId === "own-gemini-grounding") return "paid / grounding quota";
      if (keyId === "shared-free-gemini") return "shared free tier (historical)";
      if (keyId === "shared-paid-gemini") return "shared paid quota (historical)";
      return "provider billing";
    };
    type CoverageProbe = { slot: string; model: string; status: "ok" | "error"; ms: number; detail?: string };
    type CoverageStep = {
      when: string;
      provider: ResolvedLLMCredential["provider"];
      model: string;
      key_id: ResolvedLLMCredential["keyId"];
      tier: string;
      probe?: CoverageProbe;
    };
    type CoverageRoute = { label: string; steps: CoverageStep[]; unavailable?: string };
    const routeProbeCache = new Map<string, Promise<CoverageProbe>>();
    const probeRouteStep = (
      label: string,
      capability: CoverageCapability,
      step: CoverageStep,
    ) => {
      const cacheKey = `${capability}:${step.model}:${step.key_id}`;
      const cached = routeProbeCache.get(cacheKey);
      if (cached) return cached;
      const probe = run(capability === "web-search" ? "search" : label, step.model, async (signal) => {
        if (capability === "stt") {
          const primary = await resolveLLMCredential({ provider: step.provider, userId, capability: "stt" }, prefs);
          const credential = primary.keyId === step.key_id ? primary : step.provider === 'gemini'
            ? resolveGeminiQuotaFallbacks({ preferences: prefs, currentKey: primary.key,
              currentModel: step.model, allowOpenRouter: false }).find(route => route.credential.keyId === step.key_id)?.credential
            : undefined;
          if (!credential) throw new Error(`Configured STT route ${step.key_id} is no longer available`);
          const validationUrl = step.provider === "xai"
            ? "https://api.x.ai/v1/models"
            : step.provider === "gemini"
              ? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(step.model)}`
              : "https://openrouter.ai/api/v1/auth/key";
          const validation = await fetch(validationUrl, {
            headers: step.provider === "gemini"
              ? { "x-goog-api-key": credential.key }
              : { Authorization: `Bearer ${credential.key}` },
            signal,
          });
          if (!validation.ok) throw new Error(`${step.provider === "xai" ? "xAI" : step.provider === "gemini" ? "Gemini" : "OpenRouter"} key/model validation returned ${validation.status}`);
          return;
        }
        if (capability === "native-video") {
          await callGeminiStream({
            model: step.model,
            userId,
            feature: "coverage-test",
            contents: [{ role: "user", parts: [{ text: "Reply with exactly: OK" }] }],
            signal,
            diagnosticKeyId: step.key_id,
          });
          return;
        }
        await callLLM({
          model: step.model,
          userId,
          credentialPolicy: capability === "user-standard" ? "user-only" : "default",
          messages: capability === "web-search"
            ? [{ role: "user", content: "What year is it? Answer with the number only." }]
            : ping,
          webSearch: capability === "web-search",
          maxTokens: capability === "web-search" ? 3000 : 2000,
          feature: "coverage-test",
          signal,
          maxRetries: 0,
          diagnosticKeyId: step.key_id,
        });
      });
      routeProbeCache.set(cacheKey, probe);
      return probe;
    };
    const describeRoute = async (
      label: string,
      model: string,
      capability: CoverageCapability,
      opts: { provider?: "gemini" | "openrouter" | "xai"; allowOpenRouterFallback?: boolean } = {},
    ) => {
      try {
        const provider = opts.provider || resolveProvider(model);
        const credential = await resolveLLMCredential({ provider, userId, capability }, prefs);
        const steps: CoverageStep[] = [{
          when: "Primary",
          provider: credential.provider,
          model,
          key_id: credential.keyId,
          tier: keyTier(credential.keyId),
        }];
        if (provider === "gemini") {
          const fallbacks = resolveGeminiQuotaFallbacks({
            preferences: prefs,
            currentKey: credential.key,
            currentModel: model,
            allowOpenRouter: capability !== 'stt' && opts.allowOpenRouterFallback !== false,
          });
          fallbacks.forEach((fallback, index) => steps.push({
            when: index === 0 ? "On Gemini 429 / 503" : "If still unavailable",
            provider: fallback.credential.provider,
            model: fallback.model,
            key_id: fallback.credential.keyId,
            tier: keyTier(fallback.credential.keyId),
          }));
        }
        const testedSteps = await Promise.all(steps.map(async (step) => ({
          ...step,
          probe: await probeRouteStep(label, capability, step),
        })));
        return { label, steps: testedSteps };
      } catch (error) {
        return { label, steps: [] as CoverageStep[], unavailable: friendly(error, capability === "web-search" ? "search" : label) };
      }
    };
    const { provider: sttProvider, model: sttModel } = resolvePodcastSttSelection(prefs);
    type CoverageGroup = "text" | "search" | "youtube" | "podcast";
    const routeSpecs: {
      group: CoverageGroup;
      label: string;
      model: string;
      capability: CoverageCapability;
      opts?: { provider?: "gemini" | "openrouter" | "xai"; allowOpenRouterFallback?: boolean };
    }[] = [
      ...textModels.map((model, index) => ({
        group: "text" as const,
        label: textModels.length === 1 ? "Scheduled recaps" : `${index === 0 ? "Morning" : "Evening"} recap`,
        model,
        capability: "standard" as const,
      })),
      ...groundedModels.map(([feature, model]) => ({
        group: "search" as const,
        label: `Web search · ${feature}`,
        model,
        capability: "web-search" as const,
      })),
      { group: "youtube", label: "YouTube video", model: ytModel, capability: "native-video", opts: { allowOpenRouterFallback: false } },
      { group: "podcast", label: "Podcast transcription", model: sttModel, capability: "stt", opts: { provider: sttProvider, allowOpenRouterFallback: false } },
      { group: "podcast", label: "Podcast recap", model: podcastModel, capability: "user-standard" },
    ];
    const xProbePromise = run("x", "X News + account lookup", async (signal) => {
      const bearer = await resolveUserXBearerToken(userId, prefs);
      const [news, account] = await Promise.all([
        xFetch("https://api.x.com/2/news/search?query=technology&max_results=1&news.fields=id", bearer, { userId, operation: "key_test_news" }, signal),
        xFetch("https://api.x.com/2/users/by/username/X?user.fields=name%2Cusername", bearer, { userId, operation: "user_lookup" }, signal),
      ]);
      if (!news.ok || !account.ok) {
        await Promise.all([news.text().catch(() => ""), account.text().catch(() => "")]);
        throw new Error(`Your X key returned News ${news.status} / account lookup ${account.status}. Check its project access and spend cap.`);
      }
    });
    const [resolvedRoutes, xProbe] = await Promise.all([
      Promise.all(routeSpecs.map(async (spec) => ({
        group: spec.group,
        ...await describeRoute(spec.label, spec.model, spec.capability, spec.opts),
      }))),
      xProbePromise,
    ] as const);
    const shortFailure = (detail?: string): string => {
      const value = detail || "Unknown error";
      if (/\b503\b|UNAVAILABLE|high demand/i.test(value)) return "unavailable (503 high demand)";
      if (/\b429\b|RESOURCE_EXHAUSTED|quota (?:exhausted|exceeded)|rate limit/i.test(value)) return "quota exceeded (429)";
      if (/timed out/i.test(value)) return "timed out";
      return value.length > 140 ? `${value.slice(0, 137)}…` : value;
    };
    const backupLabel = (step: CoverageStep): string => {
      if (step.key_id === "own-gemini-grounding") return "Paid Gemini backup";
      if (step.key_id === "own-openrouter") return "OpenRouter backup";
      if (step.provider === "gemini") return "Gemini backup";
      if (step.provider === "openrouter") return "OpenRouter backup";
      return "Backup";
    };
    const summarizeGroup = (group: CoverageGroup, slot: string, model: string) => {
      const groupRoutes = resolvedRoutes.filter((route) => route.group === group);
      const failures: string[] = [];
      const warnings: string[] = [];
      const healthy: string[] = [];
      let ms = 0;
      for (const route of groupRoutes) {
        const routePrefix = groupRoutes.length === 1 ? "" : `${route.label}: `;
        const primary = route.steps[0]?.probe;
        if (route.unavailable) failures.push(`${routePrefix}${route.unavailable}`);
        else if (!primary) failures.push(`${routePrefix}primary was not tested`);
        else {
          ms = Math.max(ms, primary.ms);
          const backups = route.steps.slice(1);
          const workingBackups = backups.filter((step) => step.probe?.status === "ok");
          const failedBackups = backups.filter((step) => step.probe?.status === "error");
          for (const step of workingBackups) ms = Math.max(ms, step.probe?.ms || 0);
          if (primary.status === "error") {
            const working = workingBackups[0];
            if (working) {
              warnings.push(`${routePrefix}Primary ${shortFailure(primary.detail)} · ${backupLabel(working)} OK (${((working.probe?.ms || 0) / 1000).toFixed(1)}s)`);
            } else {
              const backupDetails = failedBackups.map((step) => `${backupLabel(step)} ${shortFailure(step.probe?.detail)}`).join(" · ");
              failures.push(`${routePrefix}Primary ${shortFailure(primary.detail)}${backupDetails ? ` · ${backupDetails}` : " · no working backup"}`);
            }
          } else if (failedBackups.length) {
            warnings.push(`${routePrefix}Primary OK (${(primary.ms / 1000).toFixed(1)}s) · ${failedBackups.map((step) => `${backupLabel(step)} ${shortFailure(step.probe?.detail)}`).join(" · ")}`);
          } else if (backups.length) {
            healthy.push(`${routePrefix}Primary OK (${(primary.ms / 1000).toFixed(1)}s) · ${workingBackups.map((step) => `${backupLabel(step)} OK (${((step.probe?.ms || 0) / 1000).toFixed(1)}s)`).join(" · ")}`);
          } else {
            healthy.push(`${routePrefix}Primary OK (${(primary.ms / 1000).toFixed(1)}s)`);
          }
        }
      }
      if (failures.length) return { slot, model, status: "error" as const, ms, detail: [...failures, ...warnings].join("; ") };
      if (warnings.length) return { slot, model, status: "warning" as const, ms, detail: warnings.join("; ") };
      return { slot, model, status: "ok" as const, ms, detail: healthy.join("; ") };
    };
    const text = summarizeGroup("text", "text", textModels.join(", "));
    const search = summarizeGroup("search", "search", searchModelLabel);
    const youtube = summarizeGroup("youtube", "youtube", ytModel);
    const podcast = summarizeGroup("podcast", "podcast", `${sttProvider === "xai" ? "xAI direct STT" : sttModel} + ${podcastModel}`);
    const x = xProbe.status === "ok"
      ? { ...xProbe, detail: "Your key can access X News and account lookups" }
      : xProbe;
    const routing: CoverageRoute[] = resolvedRoutes.map(({ group: _group, ...route }) => route);
    return c.json({ text, search, youtube, podcast, x, routing });
  } catch (err: unknown) {
    console.error("key-coverage-test error:", err);
    return c.json({ error: "Coverage test failed" }, 500);
  }
});

authRoutes.get("/llm-usage", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const { queryRows, queryOne } = await import("../lib/db.js");
    const mineToday = await queryOne(
      `SELECT coalesce(sum(total_tokens),0)::bigint AS t, count(*)::int AS c,
              coalesce(sum(audio_seconds),0)::double precision AS audio_seconds FROM llm_usage
       WHERE user_id = $1 AND created_at >= date_trunc('day', now())`, [userId]);
    const mine30 = await queryOne(
      `SELECT coalesce(sum(total_tokens),0)::bigint AS t, count(*)::int AS c,
              coalesce(sum(audio_seconds),0)::double precision AS audio_seconds FROM llm_usage
       WHERE user_id = $1 AND created_at >= now() - interval '30 days'`, [userId]);
    const byFeature = await queryRows(
      `SELECT feature, sum(total_tokens)::bigint AS tokens, count(*)::int AS calls,
              coalesce(sum(audio_seconds),0)::double precision AS audio_seconds FROM llm_usage
       WHERE user_id = $1 AND created_at >= now() - interval '30 days'
       GROUP BY feature ORDER BY 2 DESC LIMIT 8`, [userId]);
    const byKey = await queryRows(
      `SELECT key_id, provider, key_source, sum(total_tokens)::bigint AS tokens,
              count(*)::int AS calls, coalesce(sum(audio_seconds),0)::double precision AS audio_seconds
       FROM llm_usage WHERE user_id = $1 AND created_at >= now() - interval '30 days'
       GROUP BY key_id, provider, key_source
       ORDER BY sum(total_tokens) DESC, sum(audio_seconds) DESC, count(*) DESC`, [userId]);
    // Own usage ONLY — no cross-user pool aggregates (removed 2026-07-22).
    return c.json({
      today: { tokens: Number(mineToday?.t || 0), calls: Number(mineToday?.c || 0), audio_seconds: Number(mineToday?.audio_seconds || 0) },
      month: { tokens: Number(mine30?.t || 0), calls: Number(mine30?.c || 0), audio_seconds: Number(mine30?.audio_seconds || 0) },
      by_feature: byFeature,
      by_key: byKey,
    });
  } catch (err: unknown) {
    console.error("llm-usage error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

authRoutes.patch("/preferences", requireAuth, async (c) => {
  const userId = c.get("userId");
  const partial = await c.req.json();
  if (!partial || typeof partial !== "object" || Array.isArray(partial)) return c.json({ error: "Invalid preferences" }, 400);
  if (Object.hasOwn(partial, "time_zone")) {
    try { partial.time_zone = storedTimeZone(partial.time_zone); }
    catch (error) { return c.json({ error: (error as Error).message }, 400); }
  }
  if (Object.hasOwn(partial, "market_watchlist")) {
    const error = marketWatchlistError(partial.market_watchlist);
    if (error) return c.json({ error }, 400);
  }
  const recapSettingsError = validateRecapDeduplicationSettings(partial.recaps);
  if (recapSettingsError) return c.json({ error: recapSettingsError }, 400);
  if (Object.hasOwn(partial, "api_keys")) {
    try { validateKeySettings(partial.api_keys); }
    catch (error) { return c.json({ error: (error as Error).message }, 400); }
  }

  if (Object.prototype.hasOwnProperty.call(partial || {}, "tts")) {
    try { validateTtsSettings(partial.tts); }
    catch (error) { return c.json({ error: (error as Error).message }, 400); }
  }

  if (Object.prototype.hasOwnProperty.call(partial || {}, "recap_output_language")) {
    partial.recap_output_language = normalizeRecapOutputLanguage(partial.recap_output_language);
  }

  // youtube_summary must stay on the native Gemini API (video fileData does
  // not exist on OpenRouter) — reject vendor/ slugs explicitly rather than
  // silently falling back at runtime.
  // YouTube summaries are the ONLY native-only feature: video streams binary
  // media through generateContent, which OpenRouter cannot do. PDF import
  // moved to the provider-agnostic file path on 2026-08-02.
  for (const nativeFeature of ["youtube_summary"]) {
    const m = partial?.model_preferences?.[nativeFeature];
    if (typeof m === "string" && m.includes("/")) {
      return c.json({ error: "YouTube summaries require the native Gemini API — OpenRouter models can't be used for that feature." }, 400);
    }
  }
  const backupModel = partial?.ai_fallback?.openrouter_model;
  if (typeof backupModel === "string" && backupModel.trim() && !backupModel.includes("/")) {
    return c.json({ error: "The quota backup must be an OpenRouter model slug in vendor/model format." }, 400);
  }
  if (partial?.ai_fallback?.openrouter_on_429 === true && (!backupModel || !String(backupModel).trim())) {
    return c.json({ error: "Choose an OpenRouter backup model before enabling OpenRouter quota/high-demand fallback." }, 400);
  }

  // Use PostgreSQL || operator for atomic shallow merge.
  // For deep-merge keys (e.g. dismissed_digests), merge one level deeper.
  const deepMergeKeys = ["dismissed_digests", "llm_caps", "model_preferences", "custom_prompts"]; // Atomic per-feature patches preserve other feature settings in UI and MCP.
  const deepParts: string[] = [];
  const deepValues: unknown[] = [];
  let paramIdx = 2; // $1 is already the main partial

  if (Object.hasOwn(partial, "api_keys")) {
    if (Object.keys(partial.api_keys).length) {
      deepParts.push(`'api_keys', ${keySettingsMergeSql(paramIdx)}`);
      deepValues.push(JSON.stringify(await encryptKeySettings(userId, partial.api_keys)));
      paramIdx++;
    }
    delete partial.api_keys;
  }
  // The legacy newsletter editor also receives no stored secret. Merge its
  // non-secret fields rather than deleting a saved key on unrelated edits.
  if (partial.newsletter_config && typeof partial.newsletter_config === "object") {
    if (partial.newsletter_config.resend_api_key === SAVED_KEY) delete partial.newsletter_config.resend_api_key;
    const replacement = partial.newsletter_config.resend_api_key;
    const clear = replacement === null || replacement === "";
    if (replacement != null && (typeof replacement !== "string" || replacement.length > 16000 || replacement.startsWith("gbkey:")))
      return c.json({ error: "Invalid newsletter API key" }, 400);
    if (replacement) partial.newsletter_config.resend_api_key = await encryptProviderKey(userId, "newsletter_config.resend_api_key", replacement);
    const merged = `COALESCE(preferences->'newsletter_config','{}'::jsonb) || $${paramIdx}::jsonb`;
    deepParts.push(`'newsletter_config', (${merged})${clear ? " - 'resend_api_key'" : ""}`);
    deepValues.push(JSON.stringify(partial.newsletter_config)); paramIdx++; delete partial.newsletter_config;
  }

  for (const key of deepMergeKeys) {
    if (partial[key] && typeof partial[key] === "object") {
      deepParts.push(
        `'${key}', COALESCE(preferences->'${key}', '{}'::jsonb) || $${paramIdx}::jsonb`
      );
      deepValues.push(JSON.stringify(partial[key]));
      paramIdx++;
      delete partial[key]; // handled separately
    }
  }

  let sql: string;
  const values: unknown[] = [JSON.stringify(partial), userId];

  if (deepParts.length > 0) {
    values.splice(1, 0, ...deepValues); // insert deep values before userId
    sql = `UPDATE profiles
           SET preferences = preferences || $1::jsonb || jsonb_build_object(${deepParts.join(", ")})
           WHERE user_id = $${paramIdx}`;
  } else {
    sql = `UPDATE profiles SET preferences = preferences || $1::jsonb WHERE user_id = $2`;
  }

  const { rowCount } = await query(sql, values);
  if (!rowCount) return c.json({ error: "Profile not found" }, 404);
  return c.json({ success: true });
});

// SC-03: dedicated endpoint for the authed user's per-provider API keys (Gemini,
// OpenRouter, etc.). The generic /api/db?table=profiles GET now redacts
// preferences.api_keys; only the dedicated AI Settings key editor fetches them here.
// Chat panels never receive raw keys. Only ever returns the caller's own keys.
authRoutes.get("/api-keys", requireAuth, async (c) => {
  c.header("Cache-Control", "private, no-store");
  const userId = c.get("userId");
  const row = await queryOne(
    `SELECT preferences->'api_keys' AS api_keys FROM profiles WHERE user_id = $1`,
    [userId],
  );
  return c.json({ api_keys: keySettingsView(row?.api_keys) });
});

authRoutes.post("/profile", requireAuthUnverified, async (c) => {
  const userId = c.get("userId");
  const userEmail = c.get("userEmail");
  const { display_name } = await c.req.json();

  // Only create if it doesn't exist yet
  const existing = await queryOne(
    `SELECT id FROM profiles WHERE user_id = $1`,
    [userId],
  );

  if (!existing) {
    const approvalToken = crypto.randomUUID();
    const signupAt=new Date((await getAuth().getUser(userId)).metadata.creationTime).toISOString();
    console.log(`profile-create: userId=${userId} email=${userEmail}`);
    await query(
      `INSERT INTO profiles (user_id, display_name, approved, approval_token, created_at) VALUES ($1, $2, $3, $4, $5::timestamptz)`,
      [userId, display_name || "User", false, approvalToken, signupAt],
    );

    // Admin approval email is sent later, after the user verifies their email
    // (see approval-status endpoint)
  }

  return c.json({ success: true });
});

/* ─── Approval status check (authenticated) ──────────────────────────────── */

authRoutes.get("/approval-status", requireAuthUnverified, async (c) => {
  const userId = c.get("userId");
  const userEmail = c.get("userEmail");
  let profile = await queryOne(
    `SELECT approved, approval_token, approval_email_sent, display_name, created_at,
            NULLIF(preferences->'api_keys'->>'gemini', '') IS NOT NULL AS has_gemini_key,
            (NULLIF(preferences->'api_keys'->>'gemini', '') IS NOT NULL OR
             NULLIF(preferences->'api_keys'->>'openrouter', '') IS NOT NULL) AS has_ai_key
     FROM profiles WHERE user_id = $1`,
    [userId],
  );

  // Lazy profile creation: if the signup-time POST /profile failed (e.g. it
  // raced email verification), create the row here so the approval gate + the
  // admin email still fires.
  if (!profile) {
    const signupAt=new Date((await getAuth().getUser(userId)).metadata.creationTime).toISOString();
    await query(
      `INSERT INTO profiles (user_id, display_name, approved, approval_token, created_at) VALUES ($1, $2, $3, $4, $5::timestamptz)
       ON CONFLICT (user_id) DO NOTHING`,
      [userId, (userEmail ? userEmail.split("@")[0] : "User"), false, crypto.randomUUID(), signupAt],
    );
    profile = await queryOne(
      `SELECT approved, approval_token, approval_email_sent, display_name, created_at,
              NULLIF(preferences->'api_keys'->>'gemini', '') IS NOT NULL AS has_gemini_key,
              (NULLIF(preferences->'api_keys'->>'gemini', '') IS NOT NULL OR
               NULLIF(preferences->'api_keys'->>'openrouter', '') IS NOT NULL) AS has_ai_key
         FROM profiles WHERE user_id = $1`,
      [userId],
    );
    if (!profile) return c.json({ approved: false, byok: true, has_ai_key: false, has_gemini_key: false });
  }

  // If already approved, return immediately (with BYOK onboarding info)
  if (profile.approved) return c.json({
    approved: true,
    byok: true,
    has_ai_key: !!(profile)?.has_ai_key,
    has_gemini_key: !!(profile)?.has_gemini_key,
  });

  if (new Date(profile.created_at).getTime()+24*60*60*1000<=Date.now()) {
    return c.json({approved:false,expired:true});
  }

  // Check if user's email is verified via Firebase
  let emailVerified = false;
  try {
    const { getAuth: fbAuth } = await import("../lib/firebase.js");
    const fbUser = await fbAuth().getUser(userId);
    emailVerified = fbUser.emailVerified;
  } catch {
    // If we can't check, don't send the email yet
  }

  // If email not verified yet, don't send approval email and don't approve
  if (!emailVerified) return c.json({ approved: false });

  // Email is verified but not approved — send admin approval email (once)
  if (!profile.approval_email_sent && profile.approval_token) {
    try {
      const mail = await signupRequestMail();
      if (!mail) {
        noticeMissingSignupMail();
        return c.json({ approved: false, approval_mail_disabled: true });
      }
      const resendKey = mail.key;
      const baseUrl = requiredEnv("API_BASE_URL");
      const approveUrl = `${baseUrl}/api/auth/approve/${profile.approval_token}`;
      const denyUrl = `${baseUrl}/api/auth/deny/${profile.approval_token}`;
      const safeDisplayName = escapeHtml(profile.display_name || "User");
      const safeUserEmail = escapeHtml(userEmail || "no email");
      await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: "GoodBrief <accounts@example.com>",
          to: [mail.recipient],
          subject: `New signup needs approval: ${userEmail || profile.display_name}`,
          html: `<p><strong>${safeDisplayName}</strong> (${safeUserEmail}) signed up for GoodBrief and verified their email.</p>
<p>Approval expires 24 hours after signup, at ${escapeHtml(new Date(new Date(profile.created_at).getTime()+24*60*60*1000).toISOString())}. Unapproved requests are automatically rejected and deleted during daily cleanup.</p>
<p><a href="${approveUrl}" style="display:inline-block;padding:12px 24px;background:#111;color:#fff;border-radius:8px;text-decoration:none;font-weight:600">Approve Account</a></p>
<p><a href="${denyUrl}" style="display:inline-block;padding:10px 20px;background:#fff;color:#b91c1c;border:1px solid #b91c1c;border-radius:8px;text-decoration:none;font-weight:600">Deny &amp; Send Rejection</a></p>
<p style="color:#888;font-size:12px;margin-top:16px">Approve: ${approveUrl}<br>Deny: ${denyUrl}</p>`,
        }),
      });
      await query(`UPDATE profiles SET approval_email_sent = true WHERE user_id = $1`, [userId]);
    } catch (emailErr) {
      console.error("Failed to send approval email:", emailErr);
    }
  }

  return c.json({ approved: false });
});

/* ─── Approve user (unauthenticated, token-based) ────────────────────────── */

// GET is read-only so email-security scanners cannot approve a signup by
// prefetching its link. A human must submit the confirmation form below.
authRoutes.get("/approve/:token", async (c) => {
  const token = c.req.param("token");
  const pending = await queryOne(
    `SELECT display_name FROM profiles WHERE approval_token = $1 AND approved = false AND ${APPROVAL_WINDOW_SQL}`,
    [token],
  );

  if (!pending) {
    return c.html(`<html><body style="font-family:system-ui;max-width:480px;margin:80px auto;text-align:center">
      <h2>Already handled or invalid link</h2>
      <p>This signup is no longer awaiting a decision.</p>
    </body></html>`);
  }

  return c.html(`<html><body style="font-family:system-ui;max-width:480px;margin:80px auto;text-align:center">
    <h2>Approve this signup?</h2>
    <p><strong>${escapeHtml(pending.display_name || "This user")}</strong> will receive access to GoodBrief.</p>
    <form method="post" action="/api/auth/approve/${encodeURIComponent(token)}">
      <button type="submit" style="padding:12px 24px;background:#111;color:#fff;border:0;border-radius:8px;font-weight:600;cursor:pointer">Approve Account</button>
    </form>
  </body></html>`);
});

authRoutes.post("/approve/:token", async (c) => {
  const token = c.req.param("token");

  // Look up the profile first (don't approve yet)
  const pending = await queryOne(
    `SELECT user_id, display_name FROM profiles WHERE approval_token = $1 AND approved = false AND ${APPROVAL_WINDOW_SQL}`,
    [token],
  );

  if (!pending) {
    return c.html(`<html><body style="font-family:system-ui;max-width:480px;margin:80px auto;text-align:center">
      <h2>Already approved or invalid link</h2>
      <p>This account was already approved or the link is no longer valid.</p>
    </body></html>`);
  }

  // Verify the user's email is confirmed before approving
  try {
    const fbUser = await getAuth().getUser(pending.user_id);
    if (!fbUser.emailVerified) {
      return c.html(`<html><body style="font-family:system-ui;max-width:480px;margin:80px auto;text-align:center">
        <h2>Email not verified</h2>
        <p>This user hasn't verified their email yet. They need to verify before approval.</p>
      </body></html>`);
    }
    if (fbUser.disabled) {
      return c.html(`<html><body style="font-family:system-ui;max-width:480px;margin:80px auto;text-align:center">
        <h2>Account disabled</h2>
        <p>This signup was denied and cannot be approved.</p>
      </body></html>`);
    }
  } catch {
    // Fail closed: a deleted, disabled, or temporarily unverifiable Firebase
    // identity must never be approved from a stale email link.
    return c.html(`<html><body style="font-family:system-ui;max-width:480px;margin:80px auto;text-align:center">
      <h2>Account unavailable</h2>
      <p>The Firebase account could not be verified, so no approval was granted.</p>
    </body></html>`, 409);
  }

  // Now approve
  const profile = await queryOne(
    `UPDATE profiles SET approved = true, approval_token = NULL
     WHERE approval_token = $1 AND approved = false AND ${APPROVAL_WINDOW_SQL}
     RETURNING user_id, display_name`,
    [token],
  );

  if (!profile) {
    return c.html(`<html><body style="font-family:system-ui;max-width:480px;margin:80px auto;text-align:center">
      <h2>Already approved or invalid link</h2>
      <p>This account was already approved or the link is no longer valid.</p>
    </body></html>`);
  }

  await sendApprovalConfirmation(profile.user_id, profile.display_name);

  return c.html(`<html><body style="font-family:system-ui;max-width:480px;margin:80px auto;text-align:center">
    <h2 style="color:#22c55e">✓ Account Approved</h2>
    <p><strong>${escapeHtml(profile.display_name || "User")}</strong> can now use GoodBrief.</p>
  </body></html>`);
});

export async function sendApprovalConfirmation(userId: string, displayName: string | null) {
  try {
    const fbUser = await getAuth().getUser(userId).catch(() => null);
    const userEmail = fbUser?.email;

    if (userEmail) {
      const resendKey = await signupMailKey();
      if (!resendKey) {
        noticeMissingSignupMail();
        return;
      }
      await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: "GoodBrief <accounts@example.com>",
          to: [userEmail],
          subject: "Your GoodBrief account is approved!",
          html: `<p>Hi ${escapeHtml(displayName || "there")},</p>
<p>Your GoodBrief account has been approved. You can now sign in and start using the app.</p>
<p><a href="${readerOrigin()}" style="display:inline-block;padding:12px 24px;background:#111;color:#fff;border-radius:8px;text-decoration:none;font-weight:600">Open GoodBrief</a></p>
<p style="color:#888;font-size:12px;margin-top:16px">— GoodBrief</p>`,
        }),
      });
    }
  } catch (emailErr) {
    console.error("Failed to send approval confirmation:", emailErr);
  }
}

/* ─── Deny user (unauthenticated, token-based) ──────────────────────────── */

// GET is deliberately read-only so mail-security link scanners cannot deny a
// signup merely by prefetching the button URL. The operator must submit POST.
authRoutes.get("/deny/:token", async (c) => {
  const token = c.req.param("token");
  const pending = await queryOne(
    `SELECT display_name FROM profiles WHERE approval_token = $1 AND approved = false`,
    [token],
  );

  if (!pending) {
    return c.html(`<html><body style="font-family:system-ui;max-width:480px;margin:80px auto;text-align:center">
      <h2>Already handled or invalid link</h2>
      <p>This signup is no longer awaiting a decision.</p>
    </body></html>`);
  }

  return c.html(`<html><body style="font-family:system-ui;max-width:480px;margin:80px auto;text-align:center">
    <h2>Deny this signup?</h2>
    <p><strong>${escapeHtml(pending.display_name || "This user")}</strong> will receive a short rejection email. Their signup, login and associated data will then be permanently deleted.</p>
    <form method="post" action="/api/auth/deny/${encodeURIComponent(token)}">
      <button type="submit" style="padding:12px 24px;background:#b91c1c;color:#fff;border:0;border-radius:8px;font-weight:600;cursor:pointer">Deny &amp; Send Rejection</button>
    </form>
  </body></html>`);
});

authRoutes.post("/deny/:token", async (c) => {
  const token = c.req.param("token");

  const profile = await queryOne(
    `SELECT user_id,display_name FROM profiles WHERE approval_token=$1 AND approved=false`,
    [token],
  );

  if (!profile) {
    return c.html(`<html><body style="font-family:system-ui;max-width:480px;margin:80px auto;text-align:center">
      <h2>Already handled or invalid link</h2>
      <p>This signup is no longer awaiting a decision.</p>
    </body></html>`);
  }

  try {
    const result=await rejectSignup(profile.user_id,token);
    return c.html(`<html><body style="font-family:system-ui;max-width:480px;margin:80px auto;text-align:center">
      <h2>${result ? "Account Denied" : "Already handled or in progress"}</h2>
      ${result ? `<p>The signup, login and associated data have been deleted.</p><p>${result.emailSent ? "A rejection email was sent." : result.mailUnavailable ? "Signup mail is not configured." : "No email was sent to an unverified or unavailable address."}</p>` : "<p>No additional action was taken.</p>"}
    </body></html>`);
  } catch {
    return c.html(`<html><body style="font-family:system-ui;max-width:480px;margin:80px auto;text-align:center">
      <h2>Rejection needs retry</h2><p>No access has been granted. Daily cleanup will retry any claimed rejection that did not finish.</p>
    </body></html>`,503);
  }
});

/* ─── Typed identity/profile endpoints (Phase 3a — replace /api/db reads) ── */

// GET /api/auth/me — identity + admin flag (replaces the frontend's user_roles
// read via the DB proxy, e.g. FeedSidebar's fallback check). is_admin prefers
// the Firebase `admin:true` custom claim (set on the context by requireAuth);
// falls back to the user_roles row during the claim-migration window — the
// same dual check as requireAdmin in middleware/auth.ts.
authRoutes.get("/me", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const email = c.get("userEmail") || null;

    let isAdmin = c.get("isAdmin") === true;
    if (!isAdmin && userId) {
      const row = await queryOne(
        `SELECT 1 FROM user_roles WHERE user_id = $1 AND role = 'admin'`,
        [userId],
      );
      isAdmin = !!row;
    }

    return c.json({ user_id: userId, email, is_admin: isAdmin });
  } catch (err: unknown) {
    console.error("GET /auth/me error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

// GET /api/auth/profile — the caller's own profile (replaces the
// /api/db?table=profiles read in ProfileSettings + preferencesApi). Selects
// only display_name + preferences, so the proxy's profiles STRIP_COLUMNS
// (approval_token, podcast_feed_token, approval_email_sent) can never appear.
// preferences.api_keys is redacted — same nested-redaction rule as db.ts
// stripInternal; the AI Settings key editor uses the dedicated endpoint.
authRoutes.get("/profile", requireAuth, async (c) => {
  c.header("Cache-Control", "private, no-store");
  try {
    const userId = c.get("userId");
    const row = await queryOne(
      `SELECT display_name, preferences FROM profiles WHERE user_id = $1`,
      [userId],
    );
    if (!row) return c.json({ error: "Profile not found" }, 404);

    const preferences = redactProfilePreferences(row.preferences);

    return c.json({
      display_name: row.display_name ?? null,
      preferences: preferences ?? {},
    });
  } catch (err: unknown) {
    console.error("GET /auth/profile error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

// PATCH /api/auth/profile — write allowlist: display_name ONLY. All other body
// keys are silently ignored (user_id/id/created_at can never be written;
// user_id always comes from the auth context). Preference changes go through
// PATCH /api/auth/preferences (atomic JSONB merge above); api_keys and the
// approval/podcast trust columns stay server-managed (PROXY_DENY_WRITE_COLUMNS
// equivalent — they simply aren't on the allowlist).
authRoutes.patch("/profile", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const body = await c.req.json();

    // Explicit column allowlist — everything else in the body is ignored.
    if (typeof body?.display_name !== "string") {
      return c.json({ error: "Nothing to update" }, 400);
    }

    const { rowCount } = await query(
      `UPDATE profiles SET display_name = $1 WHERE user_id = $2`,
      [body.display_name, userId],
    );
    if (!rowCount) return c.json({ error: "Profile not found" }, 404);
    return c.json({ success: true });
  } catch (err: unknown) {
    console.error("PATCH /auth/profile error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

/* ─── Self-service account erasure ─────────────────────────────────────── */

authRoutes.post("/delete-account", requireAuth, async (c) => {
  const userId = c.get("userId");
  const userEmail = c.get("userEmail");
  if (!userId || c.get("isCron")) return c.json({ error: "User authentication required" }, 403);

  const body = await c.req.json().catch(() => ({}));
  if (body?.confirmation !== "DELETE MY ACCOUNT") {
    return c.json({ error: "Account deletion was not fully confirmed" }, 400);
  }
  if (!userEmail || typeof body?.email !== "string" || body.email.trim().toLowerCase() !== userEmail.toLowerCase()) {
    return c.json({ error: "The confirmation email does not match this account" }, 400);
  }

  // Bypass the normal token cache for this destructive operation and require
  // a fresh provider login. The UI re-authenticates immediately beforehand.
  const authHeader = c.req.header("Authorization") || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  try {
    const decoded = await getAuth().verifyIdToken(token, true);
    const authAgeSeconds = Math.floor(Date.now() / 1000) - Number(decoded.auth_time || 0);
    if (decoded.uid !== userId || authAgeSeconds < 0 || authAgeSeconds > 10 * 60 || !isRecentSecurityLogin(decoded)) {
      return c.json({ error: "Please sign in again before deleting your account" }, 401);
    }
  } catch {
    return c.json({ error: "Please sign in again before deleting your account" }, 401);
  }

  const auditId = deletionAuditId(userId);
  console.log("AUDIT self-delete start", JSON.stringify({ audit_id: auditId }));
  try {
    const results = await deleteUserAccount(userId);
    console.log("AUDIT self-delete complete", JSON.stringify({ audit_id: auditId, results }));
    await logError({
      source: "api",
      functionName: "audit-self-delete-complete",
      level: "warn",
      message: `self-delete completed (${auditId})`,
      details: { audit_id: auditId, results },
    });
    return c.json({ deleted: true });
  } catch (error: unknown) {
    console.error("AUDIT self-delete failed", JSON.stringify({ audit_id: auditId, error: (error as Error)?.message }));
    await logError({
      source: "api",
      functionName: "audit-self-delete-failed",
      level: "error",
      message: `self-delete failed (${auditId})`,
      details: { audit_id: auditId, error: (error as Error)?.message || "Unknown error" },
    });
    return c.json({ error: "Account deletion failed before completion" }, 500);
  }
});
