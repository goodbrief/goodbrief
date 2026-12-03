import {createHash} from 'node:crypto';
import {processingErrorDiagnostics,safeDiagnostics} from './processingDiagnostics.js';

/** Group only explicit provider responses on an identified user's key. Never
 * infer a shared key outage from a content failure or uncertain transport. */
export function processingFailureGroup(error: unknown, diagnostic: unknown, outcome: string): string | null {
  const typed=processingErrorDiagnostics(error);
  const safe=safeDiagnostics({...typed,...(diagnostic && typeof diagnostic==='object'?diagnostic:{})});
  if(!safe?.keyId || !['gemini','openrouter','xai'].includes(safe.provider||'') || ![401,402,403,429,503].includes(safe.httpStatus || 0))return null;
  return createHash('sha256').update(JSON.stringify([safe.provider,safe.keyId,safe.model||'',safe.httpStatus,outcome])).digest('hex');
}
