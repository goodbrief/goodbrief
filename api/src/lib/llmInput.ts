/** Opt-in text-only input sizing. Fixed provider hosts; no source URLs fetched,
 * credentials cached, SDKs installed or model names interpolated into hosts. */
export interface TextInput { system?: string; messages: { role: "user" | "assistant"; content: string }[] }
export interface InputMeasure { tokens: number; method: "provider" | "conservative_bytes" }
export interface TextInputTools {
  model: string;
  keyId: string;
  inputLimit: number;
  outputLimit: number;
  /** Actual advertised model ceiling, without the recap input-reserve heuristic. */
  providerOutputLimit?: number;
  signal?: AbortSignal;
  measure(input: TextInput): Promise<InputMeasure>;
}
type Limits = { input: number; output: number; providerOutput?: number };
const limitsCache = new Map<string, { until: number; limits: Limits }>();
const positive = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) > 0;
export function conservativeTextTokens(input: TextInput): number {
  // One UTF-8 byte per token, plus framing. Deliberately NOT chars/4: that
  // heuristic undercounts non-Latin text. This is an estimate, not a tokenizer.
  return Buffer.byteLength(input.system || "", "utf8") + input.messages.reduce((n, m) => n + Buffer.byteLength(m.content, "utf8") + 32, 128);
}
export async function textInputTools(options: {
  model: string; provider: "gemini" | "openrouter"; key: string; keyId: string; signal?: AbortSignal;
  nativeBody(input: TextInput): object;
  transport?: (url: string, init: RequestInit) => Promise<Response>;
}): Promise<TextInputTools> {
  const { model, provider, key, keyId, signal } = options;
  if (!(provider === "gemini" ? /^[a-zA-Z0-9._-]{1,200}$/ : /^[a-zA-Z0-9._:/-]{1,250}$/).test(model)) {
    throw new Error("Cannot size recap input: invalid model identifier");
  }
  const headers = provider === "gemini" ? { "x-goog-api-key": key } : { Authorization: `Bearer ${key}` };
  const fetchJSON = async (url: string, init: RequestInit = {}) => {
    const timeout = AbortSignal.timeout(90_000);
    const response = await (options.transport || fetch)(url, { ...init, headers: { ...headers, "Content-Type": "application/json" },
      redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!response.ok) {
      await response.body?.cancel();
      throw Object.assign(new Error(`Recap input sizing failed: ${provider} HTTP ${response.status}`), { status: response.status });
    }
    return response.json();
  };
  const cacheKey = `${provider}:${model}`;
  let limits = limitsCache.get(cacheKey)?.until > Date.now() ? limitsCache.get(cacheKey)!.limits : undefined;
  if (!limits) {
    const data = await fetchJSON(provider === "gemini"
      ? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}`
      : "https://openrouter.ai/api/v1/models");
    if (provider === "gemini") {
      limits = { input: data.inputTokenLimit, output: data.outputTokenLimit, providerOutput: data.outputTokenLimit };
    } else {
      const entry = data.data?.find((m) => m.id === model);
      // OR context includes generated output. Preserve at least an 8K response
      // allowance where available, and never promise the entire window as input.
      const context = Math.min(entry?.context_length || 0, entry?.top_provider?.context_length || Infinity);
      const output = Math.min(entry?.top_provider?.max_completion_tokens || 8192, Math.floor(context / 4));
      limits = { input: context - output, output,
        providerOutput: positive(entry?.top_provider?.max_completion_tokens)
          ? Math.min(entry.top_provider.max_completion_tokens,context) : context };
    }
    if (!positive(limits.input) || !positive(limits.output)) throw new Error("Cannot size recap input: selected model has no usable context metadata");
    if (limitsCache.size >= 256) limitsCache.delete(limitsCache.keys().next().value!);
    limitsCache.set(cacheKey, { limits, until: Date.now() + 60 * 60_000 });
  }
  return { model, keyId, inputLimit: limits.input, outputLimit: limits.output, providerOutputLimit:limits.providerOutput||limits.output, signal,
    async measure(input) {
      if (provider === "openrouter") return { tokens: conservativeTextTokens(input), method: "conservative_bytes" };
      const data = await fetchJSON(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:countTokens`, {
        method: "POST", body: JSON.stringify({ generateContentRequest: { model: `models/${model}`, ...options.nativeBody(input) } }),
      });
      if (!Number.isSafeInteger(data.totalTokens) || data.totalTokens < 0) throw new Error("Recap input sizing returned an invalid token count");
      return { tokens: data.totalTokens, method: "provider" };
    },
  };
}
