import { PodcastSttInputError } from './podcastSttModels.js';
import { safeDiagnostics, TRANSPORT_CODES } from './processingDiagnostics.js';
import {SttTransportError} from './geminiSttRouting.js';

interface PodcastError extends Error {
  code?: string;
  cause?: PodcastError;
  status?: number;
  provider?: string;
  credentialContext?: { model?: string };
  sttRouting?: Partial<import("./processingDiagnostics.js").ProcessingDiagnostics>;
}

export function podcastFailureDiagnostics(error: unknown, context: {
  stage: string; provider: string; model: string; attempt: number; elapsedSeconds: number;
}) {
  const e = error as PodcastError;
  const message = String(e?.message || '').slice(0, 2000);
  // Match application-generated prefixes, not arbitrary numbers in a body.
  const sourceStatus = message.match(/^Podcast audio returned ([45]\d\d)\b/);
  const providerStatus = message.match(/^(?:Gemini (?:file upload(?: start)?|file status|audio transcription)|xAI STT|OpenRouter STT) ([45]\d\d)\b/);
  const typedProvider = ['gemini', 'openrouter', 'xai','publisher'].includes(e?.provider) ? e.provider : undefined;
  const httpStatus = Number(sourceStatus?.[1] || providerStatus?.[1] || (typedProvider ? e?.status : undefined)) || undefined;
  let transportCode: string | undefined;
  let cause = e;
  const seen = new Set();
  for (let depth = 0; cause && depth < 5 && !seen.has(cause); depth++, cause = cause.cause) {
    seen.add(cause);
    if (TRANSPORT_CODES.has(cause.code)) { transportCode = cause.code; break; }
  }
  const operation = message==='Podcast transcription timed out' ? 'processing_budget' : error instanceof SttTransportError ? error.operation : /^Podcast audio /.test(message) ? 'audio_download'
    : /^Gemini file upload start /.test(message) ? 'file_upload_start'
    : /^Gemini file upload /.test(message) ? 'file_upload'
    : /^Gemini (?:file status|audio processing)/.test(message) ? 'file_processing'
    : context.stage === 'Audio transcription' ? 'transcription'
    : context.stage === 'Speaker identification' ? 'speaker_identification'
    : context.stage === 'Episode recap delivery' ? 'recap_delivery' : 'summary';
  const code = message==='Podcast transcription timed out' ? 'processing_timeout'
    : error instanceof PodcastSttInputError ? (error.timingDiagnostics ? 'transcript_timing_invalid' : 'transcription_input_or_output_invalid')
    : /KeyRequiredError$/.test(String(e?.name)) ? 'missing_key'
    : /BudgetError$/.test(String(e?.name)) ? 'usage_budget'
    : sourceStatus ? 'audio_source_http_error'
    : httpStatus === 402 ? 'provider_billing'
    : httpStatus === 401 ? 'provider_authentication'
    : httpStatus === 403 ? 'provider_access_denied'
    : httpStatus === 429 ? 'provider_rate_limit'
    : httpStatus && httpStatus >= 500 ? 'provider_unavailable'
    : httpStatus ? 'provider_request_rejected'
    : transportCode || /fetch failed|timed?\s*out|timeout/i.test(message) || ['TimeoutError', 'AbortError'].includes(e?.name) ? 'transport_failure'
    : e instanceof SyntaxError || /invalid structured|JSON|schema/i.test(message) ? 'invalid_structured_result'
    : /empty|no transcript turns|no usable/i.test(message) ? 'empty_result' : 'processing_failure';
  return safeDiagnostics({ ...context, code, operation, httpStatus, transportCode, maxAttempts: 4,
    keyId: e?.sttRouting?.keyId, primaryKeyTier: e?.sttRouting?.primaryKeyTier,
    primaryHttpStatus: e?.sttRouting?.primaryHttpStatus, backupAttempted: e?.sttRouting?.backupAttempted,
    provider: message==='Podcast transcription timed out' ? 'internal' : sourceStatus ? 'publisher' : typedProvider || context.provider,
    model: typedProvider ? e?.credentialContext?.model || context.model : context.model,
  })!;
}
