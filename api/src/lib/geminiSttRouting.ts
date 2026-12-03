import type { CredentialKeyId } from './llmCredentials.js';

/** HTTP failure from our Gemini transport, not a number inferred from a body. */
export class GeminiSttHttpError extends Error {
  readonly provider = 'gemini';
  constructor(public readonly status: number, public readonly operation: string) {
    super(`Gemini ${operation} ${status}`);
    this.name = 'GeminiSttHttpError';
  }
}
/** Runtime cause is kept for transport-code extraction only, never serialized. */
export class SttTransportError extends Error {
  constructor(public readonly provider:'gemini'|'publisher',public readonly operation:string,cause:unknown) {
    super(`${provider} fetch failed during ${operation}`,{cause});this.name='SttTransportError';
  }
}

export interface SttRouting {
  keyId: CredentialKeyId;
  primaryKeyTier: 'free' | 'paid' | 'unspecified';
  primaryHttpStatus?: number;
  backupAttempted: boolean;
}

export function attachSttRouting(error: unknown, routing: SttRouting): unknown {
  // Preserve validation/credential error classes and transport causes. Only this
  // non-secret routing record is passed to the persistent diagnostic sanitizer.
  if (error instanceof Error) Object.defineProperty(error, 'sttRouting', { value: routing, configurable: true });
  return error;
}
