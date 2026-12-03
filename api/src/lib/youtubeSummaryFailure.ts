import { getPool } from './db.js';
import { asLLMErrorResponse } from './llmErrors.js';
import { isRetryableLLMError } from './llm.js';
import { LLMBudgetError } from './llmUsage.js';
import { processingErrorDiagnostics } from './processingDiagnostics.js';
import { YOUTUBE_ACCESS_DENIED } from './youtubeAvailability.js';

/** A media-request 403 does not establish a broken key or a private video.
 * Only fixed copy and allowlisted diagnostics may cross the API/log boundary. */
export function youtubeSummaryFailure(error: unknown) {
  const diagnostic = processingErrorDiagnostics(error);
  const mapped = asLLMErrorResponse(error);
  const status = diagnostic.httpStatus;
  const retryable = isRetryableLLMError(error) || error instanceof LLMBudgetError;
  const raw = error instanceof Error ? error.message : '';
  if ((error instanceof TypeError && !diagnostic.transportCode) || error instanceof ReferenceError
    || (error as Error)?.name==='OwnerKeyLeakError'
    || /syntax error|column .* does not exist|relation .* does not exist|unsupported.{0,30}(model|parameter)|model.{0,30}not found|unknown.{0,30}(model|parameter)/i.test(raw)) return {
    status: 500 as const, error: 'GoodBrief could not complete the YouTube summary because of an application or model configuration error. No new summary was saved; the administrator diagnostics retain this failure.',
    reason: 'format', terminal: true, retryable: false, managed: false,
    diagnostics: { ...diagnostic, code: 'youtube_internal_error', operation: 'youtube_summary' },
  };
  if (diagnostic.provider === 'gemini' && status === 403) return {
    status: 403 as const, error: YOUTUBE_ACCESS_DENIED, reason: 'access', terminal: true,
    retryable: false, managed: true, diagnostics: { ...diagnostic, code: 'youtube_access_denied', operation: 'youtube_summary' },
  };
  if (status === 401 || status === 402 || /KeyRequiredError$/.test((error as Error)?.name || '')) return {
    status: 403 as const,
    error: status === 402 ? 'Gemini rejected this request with HTTP 402 (payment required). Review billing for your selected key in AI Settings before retrying.'
      : 'Gemini could not authorize this request. Check your saved Gemini key and selected model in AI Settings before retrying.',
    reason: 'credentials', terminal: true, retryable: false, managed: true,
    diagnostics: { ...diagnostic, code: 'provider_access_or_billing', operation: 'youtube_summary' },
  };
  if (mapped) return { ...mapped, error: mapped.status===429
      ? 'The provider quota or your GoodBrief usage budget was reached. Review usage in AI Settings; check Source Health for retry status.'
      : mapped.status===503 ? 'Gemini is temporarily unavailable. Try again later; check Source Health for retry status.' : mapped.error,
    reason: mapped.status === 429 ? 'quota' : 'temporary', terminal: false,
    retryable, managed: true, diagnostics: { ...diagnostic, code: 'youtube_provider_unavailable', operation: 'youtube_summary' } };
  // Preserve the existing recent-upload response without returning a raw body.
  if (diagnostic.provider === 'gemini' && status === 400) return {
    status: 422 as const, error: 'Gemini could not process this video. New uploads or livestreams may not be ready yet; wait until processing finishes. If it persists, review the video and selected model input requirements.',
    reason: 'format', terminal: false, retryable: false, managed: true,
    diagnostics: { ...diagnostic, code: 'youtube_input_rejected', operation: 'youtube_summary' },
  };
  const empty = error instanceof Error && error.message === 'Empty YouTube summary';
  const unavailable = error instanceof Error && error.message === 'Unavailable video';
  return { status: unavailable ? 422 as const : 500 as const,
    error: unavailable ? 'The video is unavailable to Gemini. Check the original video; a new upload or livestream may still be processing.'
      : empty ? 'Gemini returned no usable summary. No summary was saved. You can retry manually.'
      : 'The video summary could not finish. No new summary was saved. Review Source Health or contact the GoodBrief administrator if it persists.',
    reason: unavailable ? 'access' : 'temporary', terminal: unavailable, retryable,
    managed: empty || unavailable || !!diagnostic.httpStatus || !!diagnostic.transportCode,
    diagnostics: { ...diagnostic, code: empty ? 'youtube_empty_summary' : unavailable ? 'youtube_unavailable' : 'youtube_summary_failed', operation: 'youtube_summary' },
  };
}

/** The existing article trigger counts the real attempt exactly once. Fence
 * against a concurrent success/deletion, and never manufacture a retry clock
 * for a disabled, paused or superseded source. This does not enqueue paid work. */
export async function recordYouTubeSummaryFailure(userId: string, articleId: string, failure: ReturnType<typeof youtubeSummaryFailure>) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL statement_timeout='5s'");
    const { rows } = await client.query(`SELECT a.ai_summary_attempts,
      coalesce(f.extraction_config->>'ai_summary_enabled','false')='true'
      AND coalesce(f.extraction_config->>'paused','false')<>'true'
      AND a.id=(SELECT id FROM articles WHERE user_id=a.user_id AND feed_id=a.feed_id
        AND content_source='youtube' AND lower(btrim(title)) NOT IN ('private video','deleted video','unavailable video')
        ORDER BY published_at DESC,id DESC LIMIT 1) AS automatic
      FROM articles a JOIN feeds f ON f.id=a.feed_id AND f.user_id=a.user_id
      WHERE a.id=$1 AND a.user_id=$2 AND a.content_source='youtube' AND a.ai_summary IS NULL FOR UPDATE OF a`, [articleId,userId]);
    if (!rows.length) { await client.query('COMMIT'); return { recorded: false, retrying: false }; }
    // Retryable provider capacity replies do not consume the finite content
    // budget; Source Health still counts every real failed request.
    const attempts = Number(rows[0].ai_summary_attempts || 0) + (failure.retryable ? 0 : 1);
    await client.query(`UPDATE articles SET ai_summary_attempts=$3,ai_summary_last_attempt_at=clock_timestamp()
      WHERE id=$1 AND user_id=$2`, [articleId,userId,attempts]);
    const canRetry = rows[0].automatic && !failure.terminal && attempts < 4;
    const reason = !rows[0].automatic && !failure.terminal ? 'manual_review' : failure.reason;
    const result = await client.query(`UPDATE source_health_work SET reason=$3,
      state=CASE WHEN $4 AND failures<4 THEN 'retrying' ELSE 'suspended' END,
      next_retry_at=CASE WHEN $4 AND failures<4 THEN next_retry_at ELSE NULL END,
      suspended_at=CASE WHEN $4 AND failures<4 THEN NULL ELSE coalesce(suspended_at,now()) END,
      version=version+1,updated_at=now()
      WHERE user_id=$1 AND work_key=$2 RETURNING state`, [userId,`youtube:${articleId}`,reason,canRetry]);
    await client.query('COMMIT');
    return { recorded: true, retrying: result.rows[0]?.state === 'retrying' };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}
