/**
 * Provider-agnostic LLM calling layer.
 *
 * Two providers, chosen automatically by model name:
 *   - "gemini*"            → Gemini native generateContent (this project's default)
 *   - "<vendor>/<model>"   → OpenRouter (OpenAI-compatible), e.g. "openai/gpt-5",
 *                            "anthropic/claude-...", "x-ai/grok-...", "google/gemini-..."
 *
 * Callers use callLLM / callLLMStream with a single provider-agnostic request shape;
 * each provider adapter translates to/from its wire format. Adding another provider =
 * one adapter + a branch in resolveProvider. Native YouTube video analysis stays
 * Gemini-only; PDF and image attachments are translated for either provider.
 */
import { readerOrigin } from "./publicOrigins.js";
import {
  getUserAIPreferences,
  LLMKeyRequiredError,
  resolveGeminiQuotaFallbacks,
  resolveLLMCredential,
  type LLMProviderName,
  type ResolvedLLMCredential,
} from "./llmCredentials.js";
import { LLMBudgetError, reserveLLMBudget, releaseLLMBudget, recordLLMUsage, normalizeUsage } from "./llmUsage.js";
import { logError } from "./errorLogger.js";
import { fetchStoryLLM, fetchRecapLLM } from './storyLLMTransport.js';
import { textInputTools, type TextInput, type TextInputTools } from "./llmInput.js";

export type { LLMProviderName } from "./llmCredentials.js";

function modelTransport(req: LLMRequest) {
  if (req.longRunning && req.feature?.startsWith("recap")) return fetchRecapLLM;
  return req.credentialPolicy === "paid-research" || req.longRunning ? fetchStoryLLM : fetch;
}

export interface LLMMessage {
  role: "user" | "assistant";
  content: string;
}

export interface LLMTool {
  name: string;
  description?: string;
  parameters: Record<string, unknown>; // JSON schema (object). additionalProperties is stripped for Gemini.
}

/** Binary attachment (PDF, image). Provider-agnostic: Gemini gets an
 *  inlineData part, OpenRouter a `file` content part. */
export interface LLMFile {
  filename: string;
  mimeType: string;
  dataBase64: string;
}

/** Provider-native remote media reference. Currently used for opt-in YouTube
 *  context in article chat and therefore supported only by native Gemini. */
export interface LLMNativeMedia {
  mimeType: string;
  fileUri: string;
}

export interface LLMRequest {
  model: string;
  files?: LLMFile[]; // attached to the LAST user message
  nativeMedia?: LLMNativeMedia[]; // Gemini fileData; never silently dropped on OpenRouter
  system?: string;
  messages: LLMMessage[];
  tools?: LLMTool[];
  forceTool?: string; // force the model to call this function (single-turn structured extraction)
  webSearch?: boolean; // enable provider web-search grounding
  /** Force the selected provider to use this user's own key. Podcast transcript
   *  processing uses this so it can never fall back to a shared/free key. */
  credentialPolicy?: "default" | "user-only" | "paid-research";
  responseSchema?: JsonSchema; // structured JSON output (object schema)
  maxTokens?: number;
  /** Include provider-reported total tokens for a caller with a separate hard budget. */
  reportTokenCost?: boolean;
  /** Omit our output cap; reserve against the actual route's model ceiling. */
  useProviderOutputLimit?: boolean;
  feature?: string; // usage-tracking label (e.g. 'recap','article-chat'); see llmUsage.ts
  /** Interactive calls fail promptly after configured fallbacks. Automatic
   *  work waits/retries transient provider failures and is also expected to
   *  have a durable job-level retry. Defaults to interactive. */
  executionMode?: "interactive" | "automatic";
  /** Diagnostics can disable 429/503 failover so they test the selected credential
   * rather than reporting a backup's success as primary-key coverage. */
  allowQuotaFallback?: boolean;
  /** Visual extraction may keep paid-Gemini failover but must not route images
   * to an arbitrary text-only OpenRouter backup model. */
  allowOpenRouterFallback?: boolean;
  /** Coverage diagnostics may select one already-resolved route by its
   * non-secret purpose label. The key still resolves centrally and normal
   * budget reservation/usage accounting remains in force. */
  diagnosticKeyId?: ResolvedLLMCredential["keyId"];
  /** Optional caller deadline. Diagnostics use this to remain bounded even
   *  when an upstream provider stops responding. */
  signal?: AbortSignal;
  /** Opt into the existing scoped eight-minute HTTP transport WITHOUT changing
   * credential policy or enabling web search. A caller deadline is mandatory. */
  longRunning?: boolean;
  /** Override transient retries. Interactive diagnostics use 0 so a provider
   *  failure is reported promptly; normal product calls retain three retries. */
  maxRetries?: number;
  /** Text-only, opt-in preparation on EACH actual credential/model route,
   * before reservation/generation. Never forwarded to the provider. */
  prepareTextInput?: (tools: TextInputTools) => Promise<TextInput & { metadata: Record<string, unknown>; inputTokens: number }>;
  /** Internal non-streaming generation budget, starts AFTER input preparation. */
  generationTimeoutMs?: number;
}

interface JsonSchema {
  type?: string | readonly string[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  additionalProperties?: boolean | JsonSchema;
  [key: string]: unknown;
}
export interface GeminiPart {
  text?: string;
  thought?: boolean;
  fileData?: { mimeType: string; fileUri: string };
  inlineData?: { mimeType: string; data: string };
  functionCall?: { name: string; args: Record<string, unknown> };
}
export interface GeminiCandidate {
  finishReason?: string;
  content?: { parts?: GeminiPart[] };
  groundingMetadata?: {
    groundingChunks?: { web?: { uri?: string; title?: string } }[];
    groundingSupports?: { groundingChunkIndices?: unknown; segment?: { text?: string } }[];
  };
}

export interface LLMUsageCounts {
  promptTokens?: number;
  visibleTokens?: number;
  thinkingTokens?: number;
  totalTokens?: number;
}

export interface LLMResult {
  tokenCost?: number | null;
  text: string;
  inputBudget?: Record<string, unknown>;
  finishReason?: string;
  usage?: LLMUsageCounts;
  functionCall?: { name: string; args: Record<string, unknown> } | null;
  /** Grounding citations, normalized across providers: Gemini's
   *  groundingMetadata.groundingChunks[].web and OpenRouter's
   *  message.annotations[].url_citation. Only set when webSearch was used. */
  sources?: { url: string; title?: string; supportText?: string }[];
}

function extractUsageCounts(data: {
  usageMetadata?: Record<string, unknown>;
  usage?: Record<string, unknown> & { completion_tokens_details?: Record<string, unknown> };
}): LLMUsageCounts | undefined {
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);
  const g = data?.usageMetadata;
  if (g) {
    const counts: LLMUsageCounts = {};
    const prompt = num(g.promptTokenCount);
    const visible = num(g.candidatesTokenCount);
    const thinking = num(g.thoughtsTokenCount);
    const total = num(g.totalTokenCount);
    if (prompt !== undefined) counts.promptTokens = prompt;
    if (visible !== undefined) counts.visibleTokens = visible;
    if (thinking !== undefined) counts.thinkingTokens = thinking;
    if (total !== undefined) counts.totalTokens = total;
    return Object.keys(counts).length ? counts : undefined;
  }
  const o = data?.usage;
  if (o) {
    const counts: LLMUsageCounts = {};
    const prompt = num(o.prompt_tokens ?? o.input_tokens);
    const completion = num(o.completion_tokens ?? o.output_tokens);
    const thinking = num(o.completion_tokens_details?.reasoning_tokens);
    const total = num(o.total_tokens);
    if (prompt !== undefined) counts.promptTokens = prompt;
    if (thinking !== undefined) counts.thinkingTokens = thinking;
    if (completion !== undefined) {
      counts.visibleTokens = thinking !== undefined && completion >= thinking ? completion - thinking : completion;
    }
    if (total !== undefined) counts.totalTokens = total;
    return Object.keys(counts).length ? counts : undefined;
  }
  return undefined;
}

/** Preserve Google's claim-to-source attribution. A chunk is a retrieved URL,
 * not proof that the whole generated answer came from that URL. */
export function geminiGroundedSources(candidate:GeminiCandidate):NonNullable<LLMResult['sources']> {
  const metadata=candidate?.groundingMetadata||{};
  const supports=Array.isArray(metadata.groundingSupports)?metadata.groundingSupports.slice(0,200):null;
  return (metadata.groundingChunks||[]).slice(0,40).flatMap((chunk,index:number)=>{
    if(typeof chunk?.web?.uri!=='string')return [];
    const text=supports?.filter((s)=>Array.isArray(s?.groundingChunkIndices)&&s.groundingChunkIndices.includes(index))
      .map((s)=>typeof s?.segment?.text==='string'?s.segment.text:'').filter(Boolean);
    return [{url:chunk.web.uri,title:chunk.web.title,...(text?{supportText:[...new Set(text)].join('\n').slice(0,16000)}:{})}];
  });
}

/** Typed so background workers can keep quota and transient failures pending
 * without also retrying permanent 400/401/provider errors forever. */
export interface LLMCredentialErrorContext {
  userId?: string;
  keySource: ResolvedLLMCredential["keySource"];
  keyId: ResolvedLLMCredential["keyId"];
  model: string;
  feature?: string;
}

export class LLMRateLimitError extends Error {
  status = 429 as const;
  constructor(
    public provider: LLMProviderName,
    detail: string,
    public credentialContext?: LLMCredentialErrorContext,
  ) {
    super(`${provider === "gemini" ? "Gemini" : "OpenRouter"} error 429: ${detail}`);
    this.name = "LLMRateLimitError";
  }
}

/** Typed 503/high-demand failure. Gemini fallbacks should advance immediately
 * on this just as they do on quota exhaustion; only the final compatible route
 * receives transport-level exponential backoff for automatic work. */
export class LLMTransientError extends Error {
  status = 503 as const;
  constructor(
    public provider: LLMProviderName,
    detail: string,
    public credentialContext?: LLMCredentialErrorContext,
  ) {
    super(`${provider === "gemini" ? "Gemini" : "OpenRouter"} error 503: ${detail}`);
    this.name = "LLMTransientError";
  }
}

export function isRetryableLLMError(error: unknown): error is LLMRateLimitError | LLMTransientError {
  return error instanceof LLMRateLimitError || error instanceof LLMTransientError;
}

/** Non-quota upstream failures carry the same non-secret routing context so an
 * invalid user-owned key can be reported to its owner instead of the operator. */
export class LLMProviderError extends Error {
  constructor(
    public provider: LLMProviderName,
    public status: number,
    detail: string,
    public credentialContext?: LLMCredentialErrorContext,
    operation = "",
  ) {
    super(`${provider === "gemini" ? "Gemini" : "OpenRouter"}${operation ? ` ${operation}` : ""} error ${status}: ${detail}`);
    this.name = "LLMProviderError";
  }
}

function credentialErrorContext(
  req: LLMRequest & { userId: string },
  attempt: LLMAttempt,
): LLMCredentialErrorContext {
  return {
    userId: req.userId,
    keySource: attempt.credential.keySource,
    keyId: attempt.credential.keyId,
    model: attempt.model,
    feature: req.feature,
  };
}

function rateLimitError(
  provider: LLMProviderName,
  detail: string,
  req: LLMRequest & { userId: string },
  attempt: LLMAttempt,
): LLMRateLimitError {
  return new LLMRateLimitError(provider, detail, credentialErrorContext(req, attempt));
}

function transientError(
  provider: LLMProviderName,
  detail: string,
  req: LLMRequest & { userId: string },
  attempt: LLMAttempt,
): LLMTransientError {
  return new LLMTransientError(provider, detail, credentialErrorContext(req, attempt));
}

interface LLMAttempt {
  model: string;
  provider: LLMProviderName;
  credential: ResolvedLLMCredential;
  fallbackKind?: "gemini-paid" | "openrouter";
}

async function resolveAttempts(req: LLMRequest & { userId: string }): Promise<LLMAttempt[]> {
  if (req.longRunning && !req.signal) throw new Error("Long-running model calls require a caller deadline");
  const provider = resolveProvider(req.model);
  const preferences = await getUserAIPreferences(req.userId);
  let credential: ResolvedLLMCredential;
  try {
    credential = await resolveLLMCredential({
      provider,
      userId: req.userId,
      capability: req.credentialPolicy === "paid-research" ? "paid-research" : req.webSearch ? "web-search" : req.credentialPolicy === "user-only" ? "user-standard" : "standard",
      model: req.model,
      feature: req.feature,
    }, preferences);
  } catch (error) {
    // Manual calls already surface this message in the UI. Automatic work has
    // no user present, so notify the affected credential owner exactly once
    // through the shared throttled alert path.
    if (req.executionMode === "automatic" && error instanceof LLMKeyRequiredError) {
      await logError({
        source: "cron",
        functionName: req.feature || "automatic-ai",
        userId: req.userId,
        message: error.message,
        error,
      });
    }
    throw error;
  }
  const attempts: LLMAttempt[] = [{ model: req.model, provider, credential }];
  if (provider === "gemini" && req.allowQuotaFallback !== false) {
    for (const fallback of resolveGeminiQuotaFallbacks({
      preferences,
      currentKey: credential.key,
      currentModel: req.model,
      allowOpenRouter: !req.nativeMedia?.length && req.allowOpenRouterFallback !== false,
    })) {
      attempts.push({
        model: fallback.model,
        provider: fallback.credential.provider as LLMProviderName,
        credential: fallback.credential,
        fallbackKind: fallback.kind,
      });
    }
  }
  if (!req.diagnosticKeyId) return attempts;
  const selected = attempts.filter((attempt) => attempt.credential.keyId === req.diagnosticKeyId);
  if (!selected.length) throw new Error(`Coverage route ${req.diagnosticKeyId} is not available for ${req.model}`);
  return selected;
}

function retriesFor(req: LLMRequest, attemptIndex: number, attemptCount: number): number {
  const configured = req.maxRetries ?? (req.executionMode === "automatic" ? 3 : 0);
  // When another key/provider is ready, fail over immediately instead of
  // making an unattended job sit through the free tier's minute window.
  return attemptIndex < attemptCount - 1 ? 0 : configured;
}

async function outputAllowance(req:LLMRequest & {userId:string},attempt:LLMAttempt,index:number,count:number):Promise<number> {
  if(!req.useProviderOutputLimit)return req.maxTokens||8192;
  if(req.maxTokens!==undefined)throw new Error('Provider output defaults cannot be combined with an explicit token cap');
  const {key,keyId}=attempt.credential;
  try {
    const tools=await textInputTools({model:attempt.model,provider:attempt.provider,key,keyId,signal:req.signal,nativeBody:geminiBody,
      transport:(url,init)=>callLLMWithRetry(url,init,retriesFor(req,index,count),5000,req.credentialPolicy==='paid-research'?fetchStoryLLM:fetch)});
    const maximum=tools.providerOutputLimit||tools.outputLimit;
    if(!Number.isSafeInteger(maximum)||maximum<=0)throw new Error('Missing model ceiling');
    return maximum;
  }catch(error){
    throw Object.assign(new Error('Model output metadata unavailable; no generation was started'),{
      cause:error,status:(error as { status?: number })?.status,provider:attempt.provider,credentialContext:credentialErrorContext(req,attempt)});
  }
}

/** Conservative preflight token estimate used for atomic cap reservations.
 * Provider usage settles the reservation to the exact value after the call. */
function estimateRequestTokens(req: LLMRequest): number {
  const textChars = (req.system || "").length
    + req.messages.reduce((n, m) => n + m.content.length, 0)
    + JSON.stringify(req.tools || []).length
    + JSON.stringify(req.responseSchema || {}).length;
  const fileBytes = (req.files || []).reduce((n, f) => n + Math.ceil(f.dataBase64.length * 0.75), 0);
  const inputEstimate = Math.ceil(textChars / 4) + Math.ceil(fileBytes / 4);
  return inputEstimate + (req.maxTokens || 8192);
}

export function resolveProvider(model: string): LLMProviderName {
  if (model.includes("/")) return "openrouter"; // namespaced vendor/model
  return "gemini";
}

export function geminiNativeUrl(model: string, stream = false): string {
  const method = stream ? "streamGenerateContent?alt=sse" : "generateContent";
  return `https://generativelanguage.googleapis.com/v1beta/models/${model}:${method}`;
}

const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";

/** Fetch with backoff retry on 429/503 (transient). Endpoint-agnostic. */
/** Server-suggested retry delay from a 429: Retry-After header, or Gemini's
 *  RetryInfo detail ("retryDelay":"7s") in the error body. Consumes the body —
 *  call only when the response will be discarded (i.e. we are retrying). */
async function suggestedRetryMs(response: Response): Promise<number | null> {
  const ra = Number(response.headers.get("retry-after"));
  if (Number.isFinite(ra) && ra > 0) return Math.ceil(ra * 1000);
  try {
    const m = /"retryDelay"\s*:\s*"([\d.]+)s"/.exec(await response.text());
    if (m) return Math.ceil(parseFloat(m[1]) * 1000) + 1000;
  } catch { /* No readable retry hint. */ }
  return null;
}

async function waitForLLMRetry(ms: number, signal?: AbortSignal | null): Promise<void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); };
    const abort = () => { cleanup(); reject(signal?.reason || new Error('LLM call aborted')); };
    const timer = setTimeout(() => { cleanup(); resolve(); }, ms);
    signal?.addEventListener('abort', abort, {once:true});
  });
}

export async function callLLMWithRetry(
  url: string,
  options: RequestInit,
  maxRetries = 3,
  retryDelayMs = 5000,
  transport: (url: string, options: RequestInit) => Promise<Response> = fetch,
): Promise<Response> {
  let lastError: Error | null = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (options.signal?.aborted) throw options.signal.reason || new Error("LLM call aborted");
    try {
      const response = await transport(url, options);
      if ((response.status === 429 || response.status === 503) && attempt < maxRetries) {
        // 429s on the free tier are usually TPM (per-minute token) exhaustion:
        // honor the server-suggested delay when present, and make the FINAL
        // 429 retry wait out the 60s window — 5/10/20s backoff alone can land
        // every attempt inside the same saturated minute.
        let waitMs = retryDelayMs * Math.pow(2, attempt);
        if (response.status === 429 && attempt === maxRetries - 1) waitMs = Math.max(waitMs, 60_000);
        const suggested = await suggestedRetryMs(response);
        if (suggested) waitMs = suggested;
        console.warn(`LLM ${response.status} on attempt ${attempt + 1}/${maxRetries + 1} — retrying in ${waitMs}ms`);
        await waitForLLMRetry(waitMs, options.signal);
        continue;
      }
      return response;
    } catch (err) {
      if (options.signal?.aborted) throw options.signal.reason || err;
      lastError = err as Error;
      if (attempt < maxRetries) {
        const waitMs = retryDelayMs * Math.pow(2, attempt);
        console.warn(`LLM fetch error attempt ${attempt + 1} — retrying in ${waitMs}ms`);
        await waitForLLMRetry(waitMs, options.signal);
      }
    }
  }
  throw lastError || new Error("LLM call failed after retries");
}

/* ─── Gemini native parsing ──────────────────────────────────────────────── */

/** Answer text from a native generateContent response (skips thought parts). */
export function nativeText(data: { candidates?: GeminiCandidate[] }): string {
  const parts = data?.candidates?.[0]?.content?.parts || [];
  return parts.filter((p) => p?.text && !p.thought).map((p) => p.text).join("").trim() || "";
}

/** The args object of the first functionCall in a native generateContent response, or null. */
export function nativeFunctionArgs(data: { candidates?: GeminiCandidate[] }): Record<string, unknown> | null {
  const parts = data?.candidates?.[0]?.content?.parts || [];
  return parts.find((p) => p?.functionCall)?.functionCall?.args ?? null;
}

function parseSSEDataLine(rawLine: string): Record<string, unknown> | null {
  const line = rawLine.trim();
  if (!line.startsWith("data:")) return null;
  const jsonStr = line.slice(5).trim();
  if (!jsonStr || jsonStr === "[DONE]") return null;
  try {
    const parsed = JSON.parse(jsonStr);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function* readSSEPayloads(
  body: ReadableStream<Uint8Array> | null,
  provider: LLMProviderName,
): AsyncGenerator<Record<string, unknown>> {
  if (!body) throw new Error(`${provider} returned an empty stream`);
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let completed = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) !== -1) {
        const parsed = parseSSEDataLine(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
        if (parsed) yield parsed;
      }
    }
    buffer += decoder.decode();
    for (const tailLine of buffer.split("\n")) {
      const parsed = parseSSEDataLine(tailLine);
      if (parsed) yield parsed;
    }
    completed = true;
  } finally {
    if (!completed) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function geminiStreamError(
  errorPayload: unknown,
  req: LLMRequest & { userId: string },
  attempt: LLMAttempt,
): LLMProviderError {
  const errObj = errorPayload && typeof errorPayload === "object"
    ? (errorPayload as { code?: unknown; status?: unknown; message?: unknown })
    : null;
  const numericCode = typeof errObj?.code === "number" ? errObj.code : Number(errObj?.code);
  const status = Number.isInteger(numericCode) && numericCode >= 400 && numericCode <= 599 ? numericCode : 500;
  const detail = (errObj
    ? String(errObj.message || errObj.status || JSON.stringify(errObj))
    : String(errorPayload)
  ).slice(0, 500);
  if (status === 429) return rateLimitError("gemini", detail, req, attempt);
  if (status === 503) return transientError("gemini", detail, req, attempt);
  return new LLMProviderError("gemini", status, detail, credentialErrorContext(req, attempt));
}

async function readGeminiSSEStream(
  res: Response,
  req: LLMRequest & { userId: string },
  attempt: LLMAttempt,
) {
  let chunkCount = 0;
  const textParts: string[] = [];
  let functionCall: LLMResult["functionCall"] = null;
  let finishReason: string | undefined;
  let lastUsage: { usageMetadata?: Record<string, unknown> } | null = null;
  const sourcesByUrl = new Map<string, { url: string; title?: string; supportText?: string }>();

  for await (const parsed of readSSEPayloads(res.body, "gemini")) {
    if (parsed.error) throw geminiStreamError(parsed.error, req, attempt);
    chunkCount++;
    if (parsed.usageMetadata && typeof parsed.usageMetadata === "object") {
      lastUsage = parsed as { usageMetadata?: Record<string, unknown> };
    }
    const candidate = (parsed.candidates as GeminiCandidate[] | undefined)?.[0];
    if (!candidate) continue;
    if (typeof candidate.finishReason === "string" && candidate.finishReason) {
      finishReason = candidate.finishReason;
    }
    for (const part of candidate.content?.parts || []) {
      if (part?.text && !part.thought) textParts.push(part.text);
      if (!functionCall && part?.functionCall) {
        functionCall = { name: part.functionCall.name, args: part.functionCall.args };
      }
    }
    for (const src of geminiGroundedSources(candidate)) {
      const existing = sourcesByUrl.get(src.url);
      if (!existing) {
        if (sourcesByUrl.size < 40) sourcesByUrl.set(src.url, { ...src });
      } else {
        if (!existing.title && src.title) existing.title = src.title;
        if (src.supportText !== undefined) {
          if (existing.supportText === undefined) {
            existing.supportText = src.supportText;
          } else if (src.supportText) {
            const merged = [
              ...existing.supportText.split("\n"),
              ...src.supportText.split("\n"),
            ].filter(Boolean);
            existing.supportText = [...new Set(merged)].join("\n").slice(0, 16000);
          }
        }
      }
    }
  }

  const text = textParts.join("").trim();
  if (chunkCount === 0 || (!text && !functionCall && !finishReason)) {
    throw new Error("gemini returned an empty stream");
  }
  return {
    text,
    functionCall,
    finishReason,
    lastUsage,
    sources: [...sourcesByUrl.values()],
  };
}

/* ─── Request builders ───────────────────────────────────────────────────── */

export function geminiBody(req: LLMRequest) {
  const contents = req.messages.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }] as GeminiPart[],
  }));
  if (req.files?.length || req.nativeMedia?.length) {
    // Attach to the last user turn, before its text (Gemini reads media first).
    const target = [...contents].reverse().find((c) => c.role === "user") || contents[contents.length - 1];
    if (target) {
      target.parts = [
        ...(req.nativeMedia || []).map((media) => ({ fileData: { mimeType: media.mimeType, fileUri: media.fileUri } })),
        ...(req.files || []).map((f) => ({ inlineData: { mimeType: f.mimeType, data: f.dataBase64 } })),
        ...target.parts,
      ];
    }
  }
  const body: { contents: typeof contents; generationConfig?: Record<string, unknown>; [key: string]: unknown } = { contents };
  if (req.system) body.system_instruction = { parts: [{ text: req.system }] };
  const tools: Record<string, unknown>[] = [];
  if (req.tools?.length) {
    tools.push({
      functionDeclarations: req.tools.map((t) => ({
        name: t.name,
        description: t.description,
        parameters: stripAdditionalProps(t.parameters),
      })),
    });
    if (req.forceTool) {
      body.toolConfig = { functionCallingConfig: { mode: "ANY", allowedFunctionNames: [req.forceTool] } };
    }
  }
  if (req.webSearch) tools.push({ google_search: {} });
  if (tools.length) body.tools = tools;
  const gc: Record<string, unknown> = {};
  if (req.responseSchema) {
    gc.responseMimeType = "application/json";
    gc.responseSchema = stripAdditionalProps(req.responseSchema);
  }
  if (req.maxTokens) gc.maxOutputTokens = req.maxTokens;
  if (Object.keys(gc).length) body.generationConfig = gc;
  return body;
}

export function openRouterBody(req: LLMRequest, stream = false) {
  const messages: { role: string; content: string | Record<string, unknown>[] }[] = [];
  if (req.system) messages.push({ role: "system", content: req.system });
  for (const m of req.messages) messages.push({ role: m.role, content: m.content });
  if (req.files?.length) {
    // OpenRouter takes files as content parts; models without native document
    // support are handled by its file-parser plugin (verified 2026-08-02 on a
    // text-only model, which read the PDF correctly).
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role !== "user") continue;
      messages[i].content = [
        ...req.files.map((f) => f.mimeType.startsWith("image/") ? {
          type: "image_url", image_url: { url: `data:${f.mimeType};base64,${f.dataBase64}` },
        } : ({
          type: "file",
          file: { filename: f.filename, file_data: `data:${f.mimeType};base64,${f.dataBase64}` },
        })),
        { type: "text", text: String(messages[i].content ?? "") },
      ];
      break;
    }
  }
  const body: { model: string; messages: typeof messages; response_format?: { type: string; json_schema: { name: string; schema: unknown } }; [key: string]: unknown } = { model: req.model, messages };
  if (req.tools?.length) {
    body.tools = req.tools.map((t) => ({
      type: "function",
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
    if (req.forceTool) body.tool_choice = { type: "function", function: { name: req.forceTool } };
  }
  if (req.responseSchema) {
    // OpenRouter may route the same model to providers with different schema
    // validators. Azure/OpenAI rejects structured-output object schemas unless
    // every object node explicitly closes over unknown properties. Normalize
    // centrally so nested arrays/objects remain portable across route changes.
    body.response_format = {
      type: "json_schema",
      json_schema: { name: "result", schema: closeObjectSchemas(req.responseSchema) },
    };
  }
  if (req.webSearch) {
    // OpenRouter web plugin (~$0.001/query via Parallel engine, billed to the
    // user's OR key) — the OR twin of Gemini's google_search grounding.
    body.plugins = [{ id: "web" }];
  }
  if (req.maxTokens) body.max_tokens = req.maxTokens;
  if (stream) {
    body.stream = true;
    body.stream_options = { include_usage: true }; // emit a final usage chunk for token tracking
  }
  return body;
}

/** OpenAI/Azure structured outputs require `additionalProperties: false` on
 * every object node, including objects nested below array `items`. Preserve an
 * explicit caller value; the normalizer only supplies the provider-required
 * default when the keyword is absent. */
export function closeObjectSchemas(schema: JsonSchema): JsonSchema;
export function closeObjectSchemas(schema: unknown): unknown;
export function closeObjectSchemas(schema: unknown): unknown {
  if (!schema || typeof schema !== "object") return schema;
  if (Array.isArray(schema)) return schema.map(closeObjectSchemas);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    out[key] = closeObjectSchemas(value);
  }
  if (String((schema as JsonSchema).type || "").toLowerCase() === "object" && (schema as JsonSchema).additionalProperties === undefined) {
    out.additionalProperties = false;
  }
  return out;
}

/** Gemini function-declaration schemas reject additionalProperties — strip it recursively. */
function stripAdditionalProps(schema: unknown): unknown {
  if (!schema || typeof schema !== "object") return schema;
  if (Array.isArray(schema)) return schema.map(stripAdditionalProps);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === "additionalProperties") continue;
    out[k] = stripAdditionalProps(v);
  }
  return out;
}

/* ─── Public API ─────────────────────────────────────────────────────────── */

/** Single-shot LLM call (text, function-calling, web search, or structured JSON). */
export async function callLLM(req: LLMRequest & { userId: string }): Promise<LLMResult> {
  if(req.useProviderOutputLimit&&req.maxTokens!==undefined)throw new Error('Provider output defaults cannot be combined with an explicit token cap');
  const provider = resolveProvider(req.model);
  if (provider === "openrouter" && req.nativeMedia?.length) {
    throw new Error("Native video context requires a direct Gemini model; OpenRouter models cannot receive YouTube fileData.");
  }
  const attempts = await resolveAttempts(req);
  let lastError: unknown = null;

  for (let index = 0; index < attempts.length; index++) {
    const attempt = attempts[index];
    const { key, keySource, keyId } = attempt.credential;
    if (req.prepareTextInput && (req.files?.length || req.nativeMedia?.length || req.tools?.length || req.webSearch || req.responseSchema)) {
      throw new Error("Recap input preparation supports text-only requests");
    }
    let prepared: Awaited<ReturnType<NonNullable<LLMRequest["prepareTextInput"]>>> | undefined;
    let outputTokens=req.maxTokens||8192;
    try {
      outputTokens=await outputAllowance(req,attempt,index,attempts.length);
      if (req.prepareTextInput) prepared = await req.prepareTextInput(await textInputTools({
        model: attempt.model, provider: attempt.provider, key, keyId, signal: req.signal,
        nativeBody: geminiBody,
        transport: (url, init) => callLLMWithRetry(url, init, retriesFor(req, index, attempts.length)),
      }));
    } catch (error) {
      // Count/metadata 429/503 may use the SAME explicitly configured failover
      // chain, but no generation quota is reserved for an unprepared request.
      if ([429, 503].includes((error as { status?: number })?.status) && index < attempts.length - 1) { lastError = error; continue; }
      if (error instanceof Error && !("credentialContext" in error)) Object.assign(error, {
        provider: attempt.provider, credentialContext: credentialErrorContext(req, attempt),
      });
      throw error;
    }
    const modelDeadline = req.generationTimeoutMs ? AbortSignal.timeout(req.generationTimeoutMs) : undefined;
    const activeReq = { ...req, model: attempt.model, ...(prepared ? { system: prepared.system, messages: prepared.messages } : {}),
      signal: modelDeadline ? (req.signal ? AbortSignal.any([modelDeadline, req.signal]) : modelDeadline) : req.signal };
    let reservation: Awaited<ReturnType<typeof reserveLLMBudget>>;
    try {
      reservation = await reserveLLMBudget({
        userId: req.userId, keySource, provider: attempt.provider,
        keyId, model: attempt.model, feature: req.feature,
        estimatedTokens: prepared ? prepared.inputTokens + outputTokens : estimateRequestTokens({...activeReq,maxTokens:outputTokens}),
      });
    } catch (err) {
      // A shared-free preflight cap is another form of exhausted free quota.
      // A user's self-imposed paid/custom cap remains authoritative.
      if (err instanceof LLMBudgetError && keySource === "free" && index < attempts.length - 1) {
        lastError = err;
        continue;
      }
      throw err;
    }

    let usageSettled=false;
    try {
      if (attempt.fallbackKind) {
        console.warn(`[llm-fallback] ${req.feature || "unknown"}: retrying ${req.model} via ${attempt.fallbackKind}${attempt.model !== req.model ? ` (${attempt.model})` : ""}`);
      }
      if (attempt.provider === "gemini") {
        const useStream = Boolean(req.longRunning);
        const res = await callLLMWithRetry(geminiNativeUrl(attempt.model, useStream), {
          method: "POST",
          headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
          body: JSON.stringify(geminiBody(activeReq)),
          signal: activeReq.signal,
        }, retriesFor(req, index, attempts.length), 5000, modelTransport(req));
        if (!res.ok) {
          const detail = (await res.text()).slice(0, 500);
          if (res.status === 429) throw rateLimitError("gemini", detail, req, attempt);
          if (res.status === 503) throw transientError("gemini", detail, req, attempt);
          throw new LLMProviderError("gemini", res.status, detail, credentialErrorContext(req, attempt));
        }
        if (useStream) {
          const streamed = await readGeminiSSEStream(res, req, attempt);
          const usageSource = streamed.lastUsage || {};
          await recordLLMUsage({ userId: req.userId, feature: req.feature, model: attempt.model, provider: attempt.provider, keySource, keyId, usage: normalizeUsage(usageSource), reservation });
          usageSettled = true;
          const usage = extractUsageCounts(usageSource);
          return {
            text: streamed.text,
            ...(req.reportTokenCost ? { tokenCost: (streamed.lastUsage?.usageMetadata?.totalTokenCount as number | undefined) ?? null } : {}),
            ...(prepared ? { inputBudget: prepared.metadata } : {}),
            ...(streamed.finishReason ? { finishReason: streamed.finishReason } : {}),
            ...(usage ? { usage } : {}),
            functionCall: streamed.functionCall,
            ...(streamed.sources.length ? { sources: streamed.sources } : {}),
          };
        }
        const data = await res.json();
        await recordLLMUsage({ userId: req.userId, feature: req.feature, model: attempt.model, provider: attempt.provider, keySource, keyId, usage: normalizeUsage(data), reservation });
        usageSettled=true;
        const fc = (data?.candidates?.[0]?.content?.parts || []).find((p) => p?.functionCall)?.functionCall;
        const sources = geminiGroundedSources(data?.candidates?.[0]);
        const usage = extractUsageCounts(data);
        return {
          text: nativeText(data),
          ...(req.reportTokenCost ? { tokenCost: data?.usageMetadata?.totalTokenCount ?? null } : {}),
          ...(prepared ? { inputBudget: prepared.metadata } : {}),
          ...(data?.candidates?.[0]?.finishReason ? { finishReason: data.candidates[0].finishReason } : {}),
          ...(usage ? { usage } : {}),
          functionCall: fc ? { name: fc.name, args: fc.args } : null,
          ...(sources.length ? { sources } : {}),
        };
      }

      const res = await callLLMWithRetry(OPENROUTER_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
          "HTTP-Referer": readerOrigin(),
          "X-Title": "GoodBrief",
          "X-OpenRouter-Title": "GoodBrief",
        },
        body: JSON.stringify(openRouterBody(activeReq)),
        signal: activeReq.signal,
      }, retriesFor(req, index, attempts.length), 5000, modelTransport(req));
      if (!res.ok) {
        const detail = (await res.text()).slice(0, 500);
        if (res.status === 429) throw rateLimitError("openrouter", detail, req, attempt);
        if (res.status === 503) throw transientError("openrouter", detail, req, attempt);
        throw new LLMProviderError("openrouter", res.status, detail, credentialErrorContext(req, attempt));
      }
      const data = await res.json();
      await recordLLMUsage({ userId: req.userId, feature: req.feature, model: attempt.model, provider: attempt.provider, keySource, keyId, usage: normalizeUsage(data), reservation });
      usageSettled=true;
      const msg = data?.choices?.[0]?.message || {};
      const tc = msg.tool_calls?.[0]?.function;
      let call: LLMResult["functionCall"] = null;
      if (tc) { try { call = { name: tc.name, args: JSON.parse(tc.arguments || "{}") }; } catch { call = null; } }
      const orSources = (msg.annotations || [])
        .filter((a) => a?.type === "url_citation" && a?.url_citation?.url)
        .map((a) => ({ url: a.url_citation.url as string, title: a.url_citation.title as string | undefined }));
      const usage = extractUsageCounts(data);
      return {
        text: (msg.content || "").trim(),
        ...(req.reportTokenCost ? { tokenCost: data?.usage?.total_tokens ?? null } : {}),
        ...(prepared ? { inputBudget: prepared.metadata } : {}),
        ...(data?.choices?.[0]?.finish_reason ? { finishReason: data.choices[0].finish_reason } : {}),
        ...(usage ? { usage } : {}),
        functionCall: call,
        ...(orSources.length ? { sources: orSources } : {}),
      };
    } catch (err) {
      // Fetch hides useful transport codes under Error.cause. Preserve only
      // non-secret route metadata, also on the caller's typed abort reason.
      const error = modelDeadline?.aborted && !req.signal?.aborted
        ? Object.assign(new Error(`Recap model exceeded its ${req.generationTimeoutMs! / 60_000}-minute processing budget`), { name: "RecapGenerationDeadlineError" }) : err;
      for (const failure of [error, activeReq.signal?.aborted ? activeReq.signal.reason : undefined]) {
        if (failure instanceof Error && !('credentialContext' in failure)) {
          Object.assign(failure, { provider: attempt.provider, credentialContext: credentialErrorContext(req, attempt) });
        }
      }
      if (!usageSettled && req.feature?.startsWith('recap') && (!(error as { status?: number })?.status ||
        ((error as { status?: number }).status>=500&&(error as { status?: number }).status!==503))) {
        // Unknown is NOT free/zero-cost. Keep a counted attempt, but never invent
        // token usage for a request aborted before provider accounting arrived.
        await recordLLMUsage({userId:req.userId,feature:`${req.feature}-usage-unconfirmed`,model:attempt.model,
          provider:attempt.provider,keySource,keyId,reservation,usage:{promptTokens:0,completionTokens:0,totalTokens:0}});
      }
      await releaseLLMBudget(reservation);
      lastError = error;
      if (isRetryableLLMError(error) && index < attempts.length - 1) continue;
      throw error;
    }
  }
  throw lastError || new Error("LLM call failed without an available attempt");
}

/** Streaming LLM call. Yields normalized text deltas (provider-agnostic). */
export async function* callLLMStream(req: LLMRequest & { userId: string }): AsyncGenerator<string> {
  if(req.useProviderOutputLimit&&req.maxTokens!==undefined)throw new Error('Provider output defaults cannot be combined with an explicit token cap');
  const provider = resolveProvider(req.model);
  if (provider === "openrouter" && req.nativeMedia?.length) {
    throw new Error("Native video context requires a direct Gemini model; OpenRouter models cannot receive YouTube fileData.");
  }
  const attempts = await resolveAttempts(req);
  let upstream: Response | null = null;
  let active: LLMAttempt | null = null;
  let activeReservation: Awaited<ReturnType<typeof reserveLLMBudget>> | null = null;
  let lastError: unknown = null;

  for (let index = 0; index < attempts.length; index++) {
    const attempt = attempts[index];
    const { key, keySource, keyId } = attempt.credential;
    const activeReq = { ...req, model: attempt.model };
    let reservation: Awaited<ReturnType<typeof reserveLLMBudget>>;
    try {
      const outputTokens=await outputAllowance(req,attempt,index,attempts.length);
      reservation = await reserveLLMBudget({
        userId: req.userId, keySource, provider: attempt.provider,
        keyId, model: attempt.model, feature: req.feature, estimatedTokens: estimateRequestTokens({...activeReq,maxTokens:outputTokens}),
      });
    } catch (err) {
      if(req.useProviderOutputLimit&&[429,503].includes((err as { status?: number })?.status)&&index<attempts.length-1){lastError=err;continue;}
      if (err instanceof LLMBudgetError && keySource === "free" && index < attempts.length - 1) {
        lastError = err;
        continue;
      }
      throw err;
    }
    const url = attempt.provider === "gemini" ? geminiNativeUrl(attempt.model, true) : OPENROUTER_URL;
    const headers: Record<string, string> = attempt.provider === "gemini"
      ? { "x-goog-api-key": key, "Content-Type": "application/json" }
      : { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "HTTP-Referer": readerOrigin(), "X-Title": "GoodBrief", "X-OpenRouter-Title": "GoodBrief" };
    const body = attempt.provider === "gemini" ? geminiBody(activeReq) : openRouterBody(activeReq, true);
    try {
      if (attempt.fallbackKind) console.warn(`[llm-fallback] ${req.feature || "unknown"}: streaming via ${attempt.fallbackKind}${attempt.model !== req.model ? ` (${attempt.model})` : ""}`);
      const response = await callLLMWithRetry(url, {
        method: "POST", headers, body: JSON.stringify(body), signal: req.signal,
      }, retriesFor(req, index, attempts.length), 5000, modelTransport(req));
      if (!response.ok) {
        const detail = (await response.text()).slice(0, 300);
        if (response.status === 429) throw rateLimitError(attempt.provider, detail, req, attempt);
        if (response.status === 503) throw transientError(attempt.provider, detail, req, attempt);
        throw new LLMProviderError(attempt.provider, response.status, detail, credentialErrorContext(req, attempt), "stream");
      }
      upstream = response;
      active = attempt;
      activeReservation = reservation;
      break;
    } catch (err) {
      await releaseLLMBudget(reservation);
      lastError = err;
      if (isRetryableLLMError(err) && index < attempts.length - 1) continue;
      throw err;
    }
  }
  if (!upstream || !active || !activeReservation) throw lastError || new Error("LLM stream failed without an available attempt");

  const { keySource, keyId } = active.credential;
  const activeProvider = active.provider;
  const reservation = activeReservation;

  let lastUsage: Parameters<typeof normalizeUsage>[0] = {}; // the final chunk carries usageMetadata/usage
  let emittedText = false;
  // try/finally: an aborted consumer (client disconnect, thrown write) closes
  // this generator via .return(), which would skip a trailing record() and let
  // a user dodge their own cap by aborting every stream (audit 2026-08-02).
  try {
    for await (const parsed of readSSEPayloads(upstream.body, activeProvider)) {
      if (activeProvider === "gemini" && parsed.error) {
        throw geminiStreamError(parsed.error, req, active);
      }
      if (parsed.usageMetadata || parsed.usage) lastUsage = parsed;
      const delta =
        activeProvider === "gemini"
          ? ((parsed.candidates as GeminiCandidate[] | undefined)?.[0]?.content?.parts || [])
              .map((p) => (p?.thought ? "" : p?.text || ""))
              .join("")
          : ((parsed.choices as { delta?: { content?: string } }[] | undefined)?.[0]?.delta?.content);
      if (delta) {
        emittedText = true;
        yield delta;
      }
    }
    if (!emittedText) throw new Error(`${activeProvider} returned an empty stream`);
  } finally {
    await recordLLMUsage({
      userId: req.userId, feature: req.feature, model: active.model, provider: activeProvider, keySource,
      keyId, usage: normalizeUsage(lastUsage), reservation,
    });
  }
}
