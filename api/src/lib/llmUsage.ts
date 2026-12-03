import type { QueryResultRow } from "pg";
// LLM token-usage accounting + cost caps.
//
// Every LLM response carries token counts (Gemini `usageMetadata`, OpenRouter
// `usage`) that the call layer used to discard. We record one row per call into
// `llm_usage`, and optionally CAP usage billed to the owner's GLOBAL key.
//
// Key principle (the global-vs-custom decision): `key_source='global'` usage
// is the owner's bill and capped by the owner's settings. A user on their OWN
// custom key pays their own way — capped only by their own OPTIONAL self-set
// per-provider budget (preferences.llm_caps.own_*, AI Settings → Usage).
// Caps default OFF → this module is measurement-only out of the box.

import { getPool, query, queryOne } from "./db.js";
import { OWNER_USER_ID, type CredentialKeyId, type KeySource } from "./llmCredentials.js";

export type { KeySource } from "./llmCredentials.js";

export interface NormalizedUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface LLMUsageReservation {
  id: number;
}

type QueryExecutor = {
  query: (text: string, params?: unknown[]) => Promise<{ rows: QueryResultRow[] }>;
};

async function one(executor: QueryExecutor | undefined, text: string, params?: unknown[]): Promise<QueryResultRow | null> {
  if (!executor) return queryOne(text, params);
  const result = await executor.query(text, params);
  return result.rows[0] ?? null;
}

/** Pull token counts from a Gemini (`usageMetadata`) or OpenRouter (`usage`)
 *  response object. Returns zeros when usage is absent. */
export interface UsageResponse {
  usageMetadata?: Record<string, unknown>;
  usage?: Record<string, unknown> & {
    model_invocation_token_counts?: { candidates_tokens_details?: { tokens?: number }[]; [key: string]: unknown }[];
  };
}

export function normalizeUsage(data: UsageResponse): NormalizedUsage {
  const g = data?.usageMetadata;
  if (g) {
    const promptTokens = Number(g.promptTokenCount) || 0;
    const completionTokens = Number(g.candidatesTokenCount) || 0;
    return { promptTokens, completionTokens, totalTokens: Number(g.totalTokenCount) || promptTokens + completionTokens };
  }
  const o = data?.usage;
  if (o) {
    const promptTokens = Number(o.prompt_tokens ?? o.input_tokens ?? o.total_input_tokens) || 0;
    // Interactions may report zero top-level output despite nested text output.
    // Use one invocation list only; the non_grounding list duplicates these calls.
    const nestedOutput = (Array.isArray(o.model_invocation_token_counts) ? o.model_invocation_token_counts : [])
      .flatMap((call) => call.candidates_tokens_details || [])
      .reduce((sum: number, item) => sum + (Number(item.tokens) || 0), 0);
    const completionTokens = Number(o.completion_tokens ?? o.output_tokens ?? o.total_output_tokens) || nestedOutput;
    return { promptTokens, completionTokens, totalTokens: Math.max(Number(o.total_tokens) || 0, promptTokens + completionTokens) };
  }
  return { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
}

export class LLMBudgetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LLMBudgetError";
  }
}

/** Record one call's token usage. Best-effort: never throws, never blocks the
 *  caller on a logging failure. Zero-token rows are intentional: providers
 *  such as xAI TTS expose no token count, but their paid requests still need
 *  to appear in usage and count toward request caps. */
export async function recordLLMUsage(row: {
  userId?: string | null;
  feature?: string;
  model: string;
  provider: string;
  keySource: KeySource;
  keyId: CredentialKeyId;
  usage: NormalizedUsage;
  /** Billable input-audio duration. Currently populated for podcast STT. */
  audioSeconds?: number | null;
  reservation?: LLMUsageReservation | null;
}): Promise<void> {
  try {
    const values = [
      row.userId || null,
      row.feature || "unknown",
      row.model,
      row.provider,
      row.keySource,
      row.keyId,
      row.usage.promptTokens,
      row.usage.completionTokens,
      row.usage.totalTokens,
      Math.max(0, Number(row.audioSeconds) || 0),
    ];
    if (row.reservation) {
      const updated = await query(
        `UPDATE llm_usage
         SET user_id=$1, feature=$2, model=$3, provider=$4, key_source=$5,
             key_id=$6, prompt_tokens=$7, completion_tokens=$8, total_tokens=$9,
             audio_seconds=$10
         WHERE id=$11 AND feature LIKE '__reservation__:%'`,
        [...values, row.reservation.id],
      );
      if (!updated.rowCount) throw new Error("usage reservation expired before settlement");
    } else {
      await query(
        `INSERT INTO llm_usage (user_id, feature, model, provider, key_source, key_id, prompt_tokens, completion_tokens, total_tokens, audio_seconds)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        values,
      );
    }
    dailyCache = null; // invalidate the cached global-day sum so caps stay tight
  } catch (e: unknown) {
    console.warn(`[llm-usage] record failed: ${(e as Error)?.message || e}`);
  }
}

/* ─── Cap enforcement (GLOBAL-key usage only) ────────────────────────────── */

// All caps are env-driven and default OFF. 0/unset/non-numeric ⇒ no cap.
const numEnv = (name: string): number => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : 0;
};
// Comma-separated user IDs that bypass the caps (e.g. the owner, if he's on the
// global key). Custom-key users are already exempt by virtue of key_source.
const exemptUsers = (): Set<string> =>
  new Set((process.env.LLM_CAP_EXEMPT_USERS || "").split(",").map((s) => s.trim()).filter(Boolean));

// 30s cache on the global-day sum so we don't SELECT on every call (invalidated
// on each insert above).
let dailyCache: { value: number; exp: number } | null = null;
async function globalTokensToday(executor?: QueryExecutor): Promise<number> {
  if (!executor && dailyCache && dailyCache.exp > Date.now()) return dailyCache.value;
  const r = executor ? await executor.query(
    `SELECT coalesce(sum(total_tokens), 0)::bigint AS t FROM llm_usage WHERE key_source = 'global' AND created_at >= now() - interval '1 day'`,
  ) : await query(
    `SELECT coalesce(sum(total_tokens), 0)::bigint AS t FROM llm_usage WHERE key_source = 'global' AND created_at >= now() - interval '1 day'`,
  );
  const value = Number(r.rows[0]?.t || 0);
  if (!executor) dailyCache = { value, exp: Date.now() + 30_000 };
  return value;
}
async function userTokensThisMonth(userId: string, executor?: QueryExecutor): Promise<number> {
  const r = executor ? await executor.query(
    `SELECT coalesce(sum(total_tokens), 0)::bigint AS t FROM llm_usage WHERE key_source = 'global' AND user_id = $1 AND created_at >= now() - interval '30 days'`,
    [userId],
  ) : await query(
    `SELECT coalesce(sum(total_tokens), 0)::bigint AS t FROM llm_usage WHERE key_source = 'global' AND user_id = $1 AND created_at >= now() - interval '30 days'`,
    [userId],
  );
  return Number(r.rows[0]?.t || 0);
}

/** Throw `LLMBudgetError` if a GLOBAL-key call would exceed the configured caps.
 *  No-op for custom-key usage, when no cap is set, or for exempt users. Call
 *  BEFORE making the request. */
// Owner-configurable daily caps (AI Settings → Usage, admin section) stored in
// the OWNER profile's preferences.llm_caps: {free_daily_tokens, free_daily_calls,
// global_daily_tokens, global_daily_calls}. 0/absent = off. Cached 60s.
const CAPS_OWNER = OWNER_USER_ID;
let capsCache: { at: number; caps: Record<string, number> } | null = null;
export async function getDynamicCaps(executor?: QueryExecutor): Promise<Record<string, number>> {
  if (capsCache && Date.now() - capsCache.at < 60_000) return capsCache.caps;
  const row = await one(executor, `SELECT preferences->'llm_caps' AS caps FROM profiles WHERE user_id = $1`, [CAPS_OWNER]);
  const caps = (row?.caps as Record<string, number>) || {};
  capsCache = { at: Date.now(), caps };
  return caps;
}

export async function poolToday(source: KeySource, executor?: QueryExecutor): Promise<{ tokens: number; calls: number }> {
  const row = await one(executor,
    `SELECT coalesce(sum(total_tokens),0)::bigint AS t, count(*)::int AS c
     FROM llm_usage WHERE key_source = $1 AND created_at >= date_trunc('day', now())`,
    [source],
  );
  return { tokens: Number(row?.t || 0), calls: Number(row?.c || 0) };
}

async function getUserCaps(userId: string, executor?: QueryExecutor): Promise<Record<string, number>> {
  const row = await one(executor, `SELECT preferences->'llm_caps' AS caps FROM profiles WHERE user_id = $1`, [userId]);
  return (row?.caps as Record<string, number>) || {};
}

/** Thrown when a request would run on the OWNER's paid key but isn't the owner. */
export class OwnerKeyLeakError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OwnerKeyLeakError";
  }
}

/**
 * TRIPWIRE — a non-owner must NEVER run on the owner's paid Gemini key.
 *
 * Credential resolution already enforces this. The independent metadata
 * assertion remains at the budget boundary so a future resolver regression
 * fails loudly instead of silently billing the owner.
 *
 * Anonymous calls are rejected by the credential boundary before they arrive here.
 */
export async function assertNotOwnerPaidKey(
  userId: string | null | undefined,
  keySource: KeySource,
): Promise<void> {
  if (!userId || userId === CAPS_OWNER || keySource !== "global") return;
  console.error(`[key-guard] BLOCKED: user ${userId} resolved to the owner's paid Gemini key`);
  // Route to error_logs so it surfaces in the admin dashboard AND trips the
  // owner_key_leak alert — a silent tripwire is only half a safety net.
  void import("./errorLogger.js")
    .then(({ logError }) => logError({
      source: "api", functionName: "key-guard", userId,
      message: `OwnerKeyLeak: user ${userId} resolved to the owner's paid API key`,
    }))
    .catch(() => { /* logging must never break the guard */ });
  throw new OwnerKeyLeakError(
    "This request resolved to the owner's paid API key, which is not allowed. Add your own key in AI Settings → API Keys.",
  );
}

export async function assertLLMBudget(opts: {
  userId?: string | null;
  keySource: KeySource;
  provider?: string;
  estimatedTokens?: number;
}, executor?: QueryExecutor): Promise<void> {
  await assertNotOwnerPaidKey(opts.userId, opts.keySource);
  const estimatedTokens = Math.max(0, Math.ceil(opts.estimatedTokens || 0));
  if (opts.keySource === "custom") {
    // Personal caps: a self-set daily budget for the user's OWN key, per
    // provider (the dedicated grounding key counts into the Gemini bucket).
    if (!opts.userId || !opts.provider) return;
    const caps = await getUserCaps(opts.userId, executor);
    const tokCap = Number(caps[`own_${opts.provider}_daily_tokens`]) || 0;
    const callCap = Number(caps[`own_${opts.provider}_daily_calls`]) || 0;
    if (!tokCap && !callCap) return;
    const row = await one(executor,
      `SELECT coalesce(sum(total_tokens),0)::bigint AS t, count(*)::int AS c
       FROM llm_usage WHERE user_id = $1 AND provider = $2 AND key_source = 'custom' AND created_at >= date_trunc('day', now())`,
      [opts.userId, opts.provider],
    );
    const label = opts.provider === "openrouter" ? "OpenRouter" : opts.provider === "xai" ? "xAI" : "Gemini";
    if (tokCap && Number(row?.t || 0) + estimatedTokens > tokCap)
      throw new LLMBudgetError(`Daily token cap for your ${label} key reached — adjust it in AI Settings → Usage`);
    if (callCap && Number(row?.c || 0) >= callCap)
      throw new LLMBudgetError(`Daily request cap for your ${label} key reached — adjust it in AI Settings → Usage`);
    return;
  }
  const caps = await getDynamicCaps(executor);

  if (opts.keySource === "free") {
    if (caps.free_daily_tokens || caps.free_daily_calls) {
      const pool = await poolToday("free", executor);
      if (caps.free_daily_tokens && pool.tokens + estimatedTokens > caps.free_daily_tokens)
        throw new LLMBudgetError("Daily token cap for the shared free key reached");
      if (caps.free_daily_calls && pool.calls >= caps.free_daily_calls)
        throw new LLMBudgetError("Daily request cap for the shared free key reached");
    }
    return;
  }

  // keySource === "global" (paid + grounding-default keys)
  if (opts.userId && exemptUsers().has(opts.userId)) return;
  if (caps.global_daily_tokens || caps.global_daily_calls) {
    const pool = await poolToday("global", executor);
    if (caps.global_daily_tokens && pool.tokens + estimatedTokens > caps.global_daily_tokens)
      throw new LLMBudgetError("Daily token cap for the shared paid key reached");
    if (caps.global_daily_calls && pool.calls >= caps.global_daily_calls)
      throw new LLMBudgetError("Daily request cap for the shared paid key reached");
  }
  const dailyCap = numEnv("LLM_DAILY_TOKEN_CAP");
  if (dailyCap && (await globalTokensToday(executor)) + estimatedTokens > dailyCap) {
    throw new LLMBudgetError("LLM daily token cap reached");
  }
  const monthlyCap = numEnv("LLM_USER_MONTHLY_TOKEN_CAP");
  if (monthlyCap && opts.userId && (await userTokensThisMonth(opts.userId, executor)) + estimatedTokens > monthlyCap) {
    throw new LLMBudgetError("LLM monthly token cap reached");
  }
}

/**
 * Atomically claim one budget slot before contacting a provider.
 *
 * A transaction-scoped advisory lock serializes the check+reservation across
 * Cloud Run instances. The provisional llm_usage row immediately contributes
 * one request and `estimatedTokens` to all existing cap queries. Successful
 * calls settle that row with provider-reported usage; failed calls release it.
 * Abandoned reservations expire after35 minutes, or85 for recaps (longer than
 * their80-minute native task deadline). Concurrent calls must not erase an
 * active60-minute generation and lose accounting or cap settlement. Podcast
 * STT retains its existing35-minute reservation/25-minute provider hierarchy.
 */
export async function reserveLLMBudget(opts: {
  userId?: string | null;
  keySource: KeySource;
  provider: string;
  model: string;
  keyId: CredentialKeyId;
  feature?: string;
  estimatedTokens?: number;
}): Promise<LLMUsageReservation> {
  const client = await getPool().connect();
  const scope = opts.keySource === "custom"
    ? `custom:${opts.userId || "anonymous"}:${opts.provider}`
    : `pool:${opts.keySource}`;
  try {
    await client.query("BEGIN");
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`llm-budget:${scope}`]);
    await client.query(
      `DELETE FROM llm_usage WHERE feature LIKE '__reservation__:%' AND created_at < now() -
        CASE WHEN feature LIKE '__reservation__:recap%' THEN interval '85 minutes' ELSE interval '35 minutes' END`,
    );
    await assertLLMBudget(opts, client);
    const inserted = await client.query(
      `INSERT INTO llm_usage
         (user_id, feature, model, provider, key_source, key_id, prompt_tokens, completion_tokens, total_tokens)
       VALUES ($1, $2, $3, $4, $5, $6, 0, 0, $7)
       RETURNING id`,
      [
        opts.userId || null,
        `__reservation__:${opts.feature || "unknown"}`,
        opts.model,
        opts.provider,
        opts.keySource,
        opts.keyId,
        Math.max(0, Math.ceil(opts.estimatedTokens || 0)),
      ],
    );
    await client.query("COMMIT");
    dailyCache = null;
    return { id: Number(inserted.rows[0].id) };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function releaseLLMBudget(reservation?: LLMUsageReservation | null): Promise<void> {
  if (!reservation) return;
  try {
    await query(`DELETE FROM llm_usage WHERE id = $1 AND feature LIKE '__reservation__:%'`, [reservation.id]);
    dailyCache = null;
  } catch (e: unknown) {
    console.warn(`[llm-usage] reservation release failed: ${(e as Error)?.message || e}`);
  }
}

/** Current cap config + consumption — for the admin endpoint. */
export async function llmCapStatus(): Promise<{
  daily_cap: number;
  user_monthly_cap: number;
  global_tokens_today: number;
}> {
  return {
    daily_cap: numEnv("LLM_DAILY_TOKEN_CAP"),
    user_monthly_cap: numEnv("LLM_USER_MONTHLY_TOKEN_CAP"),
    global_tokens_today: await globalTokensToday(),
  };
}
