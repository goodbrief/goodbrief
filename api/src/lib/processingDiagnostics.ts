/** Persist only bounded, explicitly allowed diagnostic fields. Never serialize
 * an Error, its cause, provider response, URL or credential context. */
export interface ProcessingDiagnostics {
  code: string;
  model?: string;
  provider?: string;
  operation?: string;
  httpStatus?: number;
  transportCode?: string;
  keyId?: string;
  primaryKeyTier?: string;
  primaryHttpStatus?: number;
  backupAttempted?: boolean;
  attempt: number;
  maxAttempts: number;
  elapsedSeconds: number;
}

export const TRANSPORT_CODES = new Set([
  'ETIMEDOUT', 'ECONNRESET', 'EPIPE', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET', 'ABORT_ERR',
]);

/** Read only an allowlisted code; never persist a cause, message or URL. */
export function transportFailureCode(error: unknown): string | undefined {
  const seen = new Set<unknown>();
  let current = error;
  for (let depth = 0; depth < 8 && current && typeof current === 'object' && !seen.has(current); depth++) {
    seen.add(current);
    const e = current as { code?: unknown; cause?: unknown };
    if (typeof e.code === 'string' && TRANSPORT_CODES.has(e.code)) return e.code;
    current = e.cause;
  }
  return undefined;
}

/** Shared by story Activity, operator logs and user notifications. */
export function processingErrorDiagnostics(error: unknown) {
  const e = error as { provider?: unknown; status?: unknown; credentialContext?: { keyId?: unknown; model?: unknown } } | null;
  const safe = safeDiagnostics({ provider: e?.provider, httpStatus: e?.status,
    keyId: e?.credentialContext?.keyId, model: e?.credentialContext?.model,
    transportCode: transportFailureCode(error) })!;
  return { provider: safe.provider, httpStatus: safe.httpStatus, keyId: safe.keyId,
    model: safe.model, transportCode: safe.transportCode };
}

export function safeDiagnostics(value: Partial<Record<keyof ProcessingDiagnostics, unknown>>) {
  if (!value || typeof value !== 'object') return undefined;
  const identifier = (s: unknown) => typeof s === 'string' && /^[a-z0-9_]{1,60}$/.test(s) ? s : undefined;
  const model = typeof value.model === 'string' && /^(?:xai-stt|gemini-[a-z0-9.-]+|grok-[a-z0-9.-]+|[a-z0-9~._-]+\/[a-z0-9~._:/-]+)$/i.test(value.model) && value.model.length <= 200 ? value.model : undefined;
  const count = (n: unknown, max: number) => Number.isInteger(n) && Number(n) >= 0 && Number(n) <= max ? Number(n) : undefined;
  return {
    code: identifier(value.code), model,
    provider: ['gemini', 'openrouter', 'xai', 'publisher', 'internal'].includes(value.provider as string) ? value.provider as string : undefined,
    operation: identifier(value.operation),
    httpStatus: Number.isInteger(value.httpStatus) && typeof value.httpStatus === "number" && value.httpStatus >= 400 && value.httpStatus <= 599 ? value.httpStatus : undefined,
    transportCode: typeof value.transportCode === "string" && TRANSPORT_CODES.has(value.transportCode) ? value.transportCode : undefined,
    keyId: ['own-gemini', 'own-gemini-grounding', 'own-openrouter', 'own-xai'].includes(value.keyId as string) ? value.keyId as string : undefined,
    primaryKeyTier: ['free', 'paid', 'unspecified'].includes(value.primaryKeyTier as string) ? value.primaryKeyTier as string : undefined,
    primaryHttpStatus: [402, 429, 503].includes(value.primaryHttpStatus as number) ? value.primaryHttpStatus as number : undefined,
    backupAttempted: typeof value.backupAttempted === 'boolean' ? value.backupAttempted : undefined,
    attempt: count(value.attempt, 1000), maxAttempts: count(value.maxAttempts, 1000), elapsedSeconds: count(value.elapsedSeconds, 7200),
  };
}
