import { readerOrigin } from "./publicOrigins.js";
import { createHash } from "node:crypto";
import { getPool, query, queryRows } from "./db.js";
import { getAuth } from "./firebase.js";
import { getSecret } from "./secrets.js";
import { escapeHtml } from "./html.js";
import { PodcastSttInputError } from "./podcastSttModels.js";
import { ReadBudgetError } from "./boundedReadDb.js";
import { StoryDeadlineError, STORY_CALL_MS, STORY_RUN_MS } from './storyExecution.js';
import { safeDiagnostics, processingErrorDiagnostics, transportFailureCode, type ProcessingDiagnostics } from './processingDiagnostics.js';
import { GeminiSttHttpError,SttTransportError } from './geminiSttRouting.js';
import {processingFailureGroup} from './processingFailureGroup.js';
import {MetricWorkPendingError} from './metricProgress.js';
import { YOUTUBE_ACCESS_DENIED } from './youtubeAvailability.js';

const FUNCTION = "processing-failure-notification";
const KEY_LABELS: Record<string, string> = { 'own-gemini': 'Your main Gemini key', 'own-gemini-grounding': 'Your paid Gemini key (search, stories and optional backup)', 'own-openrouter': 'Your OpenRouter key', 'own-xai': 'Your xAI key' };
export type FailureOutcome = "retrying" | "stopped" | "partial";
export const NEWSLETTER_TRANSPORT_REASON='The newsletter extraction connection failed. No provider quota response was received; this is not evidence of free-tier throttling.';
export const NEWSLETTER_LINKS_REASON='This email appears to be a property alert, but its listing links could not be verified. The original email is retained for manual review; no guessed listings were saved.';
export interface ProcessingFailure {
  userId: string;
  job: string;
  title: string;
  stage: string;
  articleId?: string;
  storyId?: string;
  runId?: string;
  nextRetryAt?: Date|string|null;
  diagnostics?: Partial<ProcessingDiagnostics>;
  error: unknown;
  automatic: boolean;
  outcome: FailureOutcome;
}

/** Never return provider response bodies: they may contain signed URLs, keys,
 * prompts or document contents. Recognize causes, then use fixed safe copy. */
export function processingFailureReason(error: unknown): string {
  if(error instanceof Error && error.message===YOUTUBE_ACCESS_DENIED)return YOUTUBE_ACCESS_DENIED;
  if(error instanceof Error&&error.name==='MetricIncompleteError')return 'Some chart series could not be verified. Completed observations are retained; review per-chart results. This is not evidence of a timeout, network outage or quota failure.';
  if(error instanceof SttTransportError)return `${error.provider==='publisher'?'The audio publisher':'Gemini'} connection failed during ${error.operation.replace(/_/g,' ')}. No HTTP quota response was received; free-tier throttling is not established and no second paid transcription was started automatically.`;
  if(error instanceof MetricWorkPendingError)return 'Chart checks saved their completed series before reaching this attempt’s work slice. Remaining checks need another attempt; no incomplete research report was published. This is not a provider quota or API key failure.';
  const transport = transportFailureCode(error);
  if (transport) return /TIMEOUT|ETIMEDOUT/.test(transport)
    ? `The provider connection reached its transport time limit (${transport}). No quota response was received; this is not evidence of free-tier throttling.`
    : `The provider connection failed (${transport}). No quota response was received; this is not evidence of a free-tier capacity limit.`;
  if (error instanceof GeminiSttHttpError) {
    if (error.status === 402) return "Gemini rejected the request with HTTP 402 (payment required). Review billing for the recorded key route or enable your saved paid Gemini backup. This is not a network failure.";
    if (error.status === 503) return "Gemini returned HTTP 503 (service unavailable/high demand). This is a provider response, not a confirmed network failure; it does not by itself prove free-tier throttling.";
    if (error.status === 429) return "Gemini returned HTTP 429 (quota or rate limit). Review the key route and usage limits below; this is not a network failure.";
    if (error.status === 401 || error.status === 403) return `Gemini rejected access (HTTP ${error.status}). Check the selected key and model permissions; this is not a network failure.`;
  }
  const providerFailure=processingErrorDiagnostics(error);
  if (providerFailure.provider && providerFailure.httpStatus) {
    const label=({gemini:'Gemini',openrouter:'OpenRouter',xai:'xAI',publisher:'The source publisher',internal:'GoodBrief'} as Record<string,string>)[providerFailure.provider];
    if(providerFailure.httpStatus===402)return `${label} rejected processing with HTTP 402 (payment required). Check billing or spending limits for the recorded key route; this is not a network failure.`;
    if(providerFailure.httpStatus===503)return `${label} returned HTTP 503 (service unavailable/high demand). This is a provider response, not a confirmed network failure; it does not by itself prove free-tier throttling.`;
    if(providerFailure.httpStatus===429)return `${label} returned HTTP 429 (quota or rate limit). Review the key route and usage limits below; this is not a network failure.`;
    if([401,403].includes(providerFailure.httpStatus))return `${label} rejected access (HTTP ${providerFailure.httpStatus}). Check the selected key and model permissions; this is not a network failure.`;
  }
  if(error instanceof StoryDeadlineError)return error.kind==='call'
    ? `The model did not finish this step within ${STORY_CALL_MS/60000} minutes. Completed research steps are saved for retry; this is a call deadline, not evidence of an API key or quota problem.`
    : `This research attempt reached its ${STORY_RUN_MS/60000}-minute execution budget. Completed research steps are saved for retry; the check is incomplete, not a no-change result.`;
  // These errors contain only fixed application copy, never provider payloads.
  if (error instanceof PodcastSttInputError) return error.message;
  if (error instanceof Error && (error.name === "PodcastSummaryBudgetError" || error.name === "PublicationInputBudgetError")) return error.message;
  if (error instanceof ReadBudgetError) return "GoodBrief's library search reached its database time limit or was busy. This is not a provider quota or API key problem.";
  const raw = String((error as { message?: string })?.message || error);
  // Fixed authored newsletter errors are stored safely and read again by
  // Source Health. Preserve these exact known strings, never arbitrary bodies.
  if(raw===NEWSLETTER_TRANSPORT_REASON || raw===NEWSLETTER_LINKS_REASON)return raw;
  if(raw==='Podcast transcription timed out')return 'Podcast transcription reached its shared 25-minute work budget. This is an execution deadline, not evidence of a network outage or provider quota; no further paid fallback was started.';
  if (raw === "Recap model exceeded its 8-minute processing budget") return "The recap model did not finish within its 8-minute call budget. This is a GoodBrief execution deadline, not evidence of quota exhaustion or a network outage.";
  if (raw === "Recap model exceeded its 60-minute processing budget") return "The recap model did not finish within its 60-minute reasoning-model budget. No incomplete recap was published. Automatic retries stopped because the provider may still bill this unfinished attempt; review before explicitly retrying.";
  if (raw === "Recap generation exceeded its 70-minute work budget") return "The recap reached its 70-minute background work budget. Completed paid steps are retained; no incomplete recap was published. Automatic retries stopped to avoid uncertain duplicate charges.";
  if ((error as { name?: string })?.name==='RecapUncertainStepError') return "An earlier paid recap step has an uncertain outcome. Automatic retries stopped to avoid duplicate charges; completed steps remain saved for explicit recovery.";
  if ((error as { name?: string })?.name==='RecapCheckpointError') return "Recap progress could not be safely saved. Automatic retries stopped to avoid repeating paid processing.";
  if (raw === "Recap generation exceeded its 25-minute work budget") return "The recap reached its 25-minute work budget. No incomplete recap was published; this is an execution deadline, not a provider quota error.";
  if (raw === "Recap generation lease expired or was replaced; no recap published") return "This recap attempt expired or was replaced by another attempt. Publication was blocked to avoid a duplicate recap or email; inspect the latest saved recap before retrying.";
  if(raw==='Research call budget exhausted')return "This research check reached its bounded model-call limit. Review the scope if it keeps failing; this is not a provider quota problem.";
  if (/recap email delivery failed/i.test(raw)) return "The recap is saved in GoodBrief, but its email could not be delivered. Open GoodBrief to read it.";
  if (/URL returned (?:401|403)|Podcast audio returned (?:401|403)/i.test(raw)) {
    return "The audio publisher blocked the transcription service's download (HTTP 403/401). This is a source-access problem, not an API key or quota error. Try again later or use an accessible audio source.";
  }
  if (/URL returned 404|Podcast audio returned 404/i.test(raw)) return "The publisher's audio file was not found (HTTP 404). Refresh the feed or check the original episode.";
  if (/audio download returned a non-audio response/i.test(raw)) return "The publisher returned a web page instead of audio. Check the original episode or try again later.";
  if (/input token count exceeds|context.{0,30}(?:limit|length|window)|maximum.{0,30}tokens/i.test(raw)) return "The input exceeds the selected model's context limit. Retrying the same input unchanged will not help; a smaller input or a model with sufficient capacity is needed.";
  if (/KeyRequiredError$/.test(String((error as { name?: string })?.name))) return "A required personal API key is missing. Add it in AI Settings, then retry.";
  if (/API_KEY_INVALID|invalid.{0,20}api.{0,10}key|\b401\b/i.test(raw)) return "The provider rejected the API credential. Test or replace your key in AI Settings.";
  if (/quota|rate limit|RESOURCE_EXHAUSTED|\b429\b|budget|spend.?cap/i.test(raw)) return "The provider quota, spending limit or your GoodBrief usage budget was reached. Check usage and backup keys in AI Settings.";
  // Before the provider-status pattern: /UNAVAILABLE/i also matches the word
  // "unavailable", which is how a video-access message was emailed as a network outage.
  if (/unavailable video|video.{0,40}unavailable|private video|deleted video/i.test(raw)) return "The video is unavailable to the model. Check that the original video is public and accessible.";
  if (/\b503\b|UNAVAILABLE|high demand|timeout|timed out|fetch failed|ECONN/i.test(raw)) return "The provider or network is temporarily unavailable. Try again later.";
  if (/transcript timestamps|timestamps outside|invalid.{0,20}timestamp/i.test(raw)) return "The transcription model returned invalid timestamps or times outside the episode. No invalid transcript was accepted; review the speech-to-text model before retrying.";
  if (/empty|no usable|no transcript turns/i.test(raw)) return "The model returned no usable transcript or summary. Try again or select another model.";
  if (/invalid structured|JSON|schema/i.test(raw)) return "The model returned an invalid structured result. Try again or select another model.";
  if (/^(Invalid research response|Research cited unknown evidence|Material update has no evidence|Completed research has no selected evidence|Research report needs inline source links|Report contains an unverified source link|Report contains disallowed HTML)$/.test(raw)) return "The research report failed source-citation validation. No update was published. Try again or select another model.";
  if (raw === 'Research generation reached its output limit') return "The research model exhausted its output allowance. No partial report was published; completed chart checks are retained. This is not a network, API-key or quota error.";
  if (/^(Research incomplete; required checks could not be verified|External research returned no cited evidence)$/.test(raw)) return "The research could not verify the required sources. This is an incomplete check, not confirmation that nothing changed.";
  const status = raw.match(/(?:error|failed|STT|transcription|upload)\s*\(?([45]\d\d)\b/i)?.[1];
  return status
    ? `The provider rejected processing (HTTP ${status}). The summary was not completed; try again or check the selected model's input requirements.`
    : "Processing could not finish. Try again; if it keeps failing, contact the GoodBrief administrator.";
}

interface FailureNotice extends Record<string, unknown> {
  article_id?: string;
  story_id?: string;
  job?: string;
  outcome?: string;
  title?: string;
  reason?: string;
  stage?: string;
  next_retry_at?: string;
  diagnostics?: Parameters<typeof safeDiagnostics>[0];
}

export function processingFailureEmail(details: FailureNotice): { subject: string; html: string; text: string } {
  const recovered=details.outcome==='recovered';
  const recap=typeof details.job==='string'&&details.job.startsWith('recap:');
  const retryTime=details.next_retry_at&&Number.isFinite(Date.parse(details.next_retry_at)) ? new Date(details.next_retry_at).toISOString() : null;
  const status = recovered ? "Processing recovered" : details.outcome === "retrying" ? "Processing delayed" : details.outcome === "partial" ? "Recap incomplete" : "Processing failed";
  const next = recovered ? "The check completed successfully. Open the story to see its outcome; a successful check may find no material change and publish no new article."
    : details.outcome === "retrying" && retryTime && recap ? `This recap becomes eligible to retry at ${retryTime} (UTC). It can run on the next hourly check while enabled. Completed recap steps are reused.`
    : details.outcome === "retrying" && retryTime && details.story_id ? `The next automatic story check is scheduled for ${retryTime} (UTC), provided the story remains enabled. Completed research steps are preserved. See Activity for the latest status.`
    : details.outcome === "retrying" && retryTime ? `Automatic processing can retry after ${retryTime} (UTC) while this item remains eligible.`
    : details.outcome === "retrying"
    ? "Automatic processing will retry while this item remains eligible and automation is enabled. You can also retry manually. Repeated failures for this item are grouped, not emailed on every attempt."
    : details.outcome === "partial"
      ? "Some content could not be included. The rest of the recap may still be available."
      : details.story_id ? "Automatic processing could not complete; no further retry is queued for this run. Automatic story research is paused in Source Health until you review or retry it."
      : "This attempt is finished; no further retry is queued for this run. Open GoodBrief to retry or adjust the settings. Future scheduled runs are unaffected.";
  const grouping=details.failure_group ? 'Similar failures on this provider, model and your key are grouped for 24 hours rather than emailed for every item. Review AI Settings for the recorded key route.' : '';
  const reader = readerOrigin();
  const path = details.story_id ? `/?story=${encodeURIComponent(details.story_id)}&storyTab=activity`
    : details.article_id ? `/?article=${encodeURIComponent(details.article_id)}`
    : recap ? "/?view=whatsnew&recapKind=briefings" : "/";
  const url = reader + path;
  const linkText=details.story_id?'View story activity in GoodBrief':recap?'Open recaps in GoodBrief':'View the item in GoodBrief';
  const healthLink = grouping && !recap ? `${reader}/?panel=source-health` : null;
  const diagnostic=safeDiagnostics(details.diagnostics);
  const facts=recovered?[]:[
    diagnostic?.code?`Diagnostic: ${diagnostic.code}`:'',
    diagnostic?.provider?`Service: ${diagnostic.provider}`:'',
    diagnostic?.operation?`Operation: ${diagnostic.operation}`:'',
    diagnostic?.httpStatus?`HTTP status: ${diagnostic.httpStatus}`:'',
    diagnostic?.transportCode?`Network code: ${diagnostic.transportCode}`:'',
    diagnostic?.keyId ? `Key route: ${KEY_LABELS[diagnostic.keyId]}` : '',
    diagnostic?.primaryKeyTier && diagnostic.primaryKeyTier !== 'unspecified' ? `Main key tier (declared in settings): ${diagnostic.primaryKeyTier}` : '',
    diagnostic?.primaryHttpStatus ? `Main Gemini response: HTTP ${diagnostic.primaryHttpStatus}` : '',
    diagnostic?.backupAttempted !== undefined ? `Paid Gemini backup: ${diagnostic.backupAttempted ? 'attempted; did not complete transcription' : 'not attempted'}` : '',
    diagnostic?.model?`Model: ${diagnostic.model}`:'',
    diagnostic?.attempt&&diagnostic?.maxAttempts?`Attempt: ${diagnostic.attempt} of ${diagnostic.maxAttempts}`:'',
    diagnostic?.elapsedSeconds!==undefined?`Attempt duration: ${diagnostic.elapsedSeconds} seconds`:'',
  ].filter(Boolean);
  return {
    subject: `[GoodBrief] ${status}: ${String(details.title).replace(/[\r\n]/g, " ").slice(0, 140)}`,
    html: `<html lang="en" dir="ltr"><head><title>${status} — GoodBrief</title></head><body><div lang="en" dir="ltr" style="font-family:sans-serif;line-height:1.5"><h1>${status}</h1><p><b>${escapeHtml(details.title)}</b></p>${recovered?'':`<p><b>Failed step:</b> ${escapeHtml(details.stage)}</p><p>${escapeHtml(details.reason)}</p>`}${facts.length?`<ul>${facts.map(f=>`<li>${escapeHtml(f)}</li>`).join('')}</ul>`:''}<p>${next}</p><p><a href="${escapeHtml(url)}">${linkText}</a></p>${grouping?`<p>${grouping}</p>`:''}${healthLink?`<p><a href="${healthLink}">Review Source Health</a></p>`:''}</div></body></html>`,
    text:[status,String(details.title),...(recovered?[]:[`Failed step: ${details.stage}`,details.reason]),...facts,next,`${linkText}: ${url}`,grouping,healthLink?`Review Source Health: ${healthLink}`:''].filter(Boolean).join('\n\n'),
  };
}

/** error_logs is a durable outbox as well as the admin audit. A per-owner/job
 * advisory lock serializes enqueue across instances. No provider payloads. */
export async function reportProcessingFailure(opts: ProcessingFailure): Promise<void> {
  if (!opts.automatic) return;
  const group=processingFailureGroup(opts.error,opts.diagnostics,opts.outcome);
  let client;
  try {
    client = await getPool().connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`failure:${opts.userId}:${opts.job}`]);
    const existing = await client.query(
      `SELECT id FROM error_logs WHERE user_id = $1 AND function_name = $2
       AND details->>'job' = $3 AND details->>'outcome' = $4
       AND details->>'delivery' IN ('pending', 'sent', 'grouped')
       AND created_at > now() - interval '24 hours' LIMIT 1`,
      [opts.userId, FUNCTION, opts.job, opts.outcome],
    );
    if (!existing.rows.length) {
      // Keep an owner/item record even when another item already notified the
      // same provider failure. Grouped children never enter the send queue.
      const parent=group?(await client.query(`SELECT id FROM error_logs WHERE user_id=$1 AND function_name=$2
        AND details->>'failure_group'=$3 AND details->>'delivery' IN ('sent','resolved')
        AND alert_sent_at IS NOT NULL
        AND created_at>now()-interval '24 hours' ORDER BY created_at LIMIT 1`,[opts.userId,FUNCTION,group])).rows[0]:null;
      // A final/partial failure supersedes an undelivered retry notice.
      await client.query(`UPDATE error_logs SET details = details || '{"delivery":"superseded"}'::jsonb
        WHERE user_id = $1 AND function_name = $2 AND details->>'job' = $3 AND details->>'delivery' = 'pending'`,
      [opts.userId, FUNCTION, opts.job]);
      const details = { job: opts.job, title: opts.title.slice(0, 300), stage: opts.stage,
        article_id: opts.articleId, story_id:opts.storyId,run_id:opts.runId,next_retry_at:opts.nextRetryAt,
        reason: processingFailureReason(opts.error), diagnostics:safeDiagnostics({...processingErrorDiagnostics(opts.error),...opts.diagnostics}),
        outcome: opts.outcome, delivery:parent?'grouped':'pending',...(group?{failure_group:group}:{}),...(parent?{grouped_with:parent.id}:{}) };
      await client.query(`INSERT INTO error_logs (source, function_name, user_id, level, message, details, is_critical)
        VALUES ('cron', $1, $2, 'error', $3, $4::jsonb, true)`,
      [FUNCTION, opts.userId, `${opts.stage}: ${details.reason}`, JSON.stringify(details)]);
    }
    await client.query("COMMIT");
  } catch {
    if (client) await client.query("ROLLBACK").catch(() => undefined);
    console.error("Could not persist processing failure notification", { job: opts.job, userId: opts.userId });
  } finally { client?.release(); }
  await flushProcessingFailureEmails(opts.userId);
}

/** Called on success, including manual recovery, so an unsent stale failure
 * cannot arrive after the item has completed. History remains auditable. */
export async function resolveProcessingFailure(userId: string, job: string): Promise<void> {
  let client;
  try {
    client=await getPool().connect();
    await client.query('BEGIN');
    await client.query("SET LOCAL statement_timeout='5s'");
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`failure:${userId}:${job}`]);
    const resolved=await client.query(`UPDATE error_logs SET details=details||'{"delivery":"resolved"}'::jsonb
      WHERE user_id=$1 AND function_name=$2 AND details->>'job'=$3
      AND details->>'outcome'<>'recovered' AND details->>'delivery' IN ('pending','sent','grouped') RETURNING details,alert_sent_at`,[userId,FUNCTION,job]);
    // Only previously notified story owners get recovery mail; concurrent success
    // callbacks cannot enqueue a second notice. Older alerts lacked story_id.
    const notified=resolved.rows.find(r=>r.alert_sent_at);
    if(notified&&!notified.details.failure_group&&job.startsWith('story:')) {
      const details={...notified.details,story_id:job.slice(6),outcome:'recovered',delivery:'pending'};
      delete details.last_delivery_attempt_at;
      await client.query(`INSERT INTO error_logs(source,function_name,user_id,level,message,details,is_critical)
        VALUES('cron',$1,$2,'info','Story research recovered',$3::jsonb,false)`,[FUNCTION,userId,JSON.stringify(details)]);
    }
    await client.query('COMMIT');
  }catch{if(client)await client.query('ROLLBACK').catch(()=>undefined);console.error('Could not resolve processing failure notification',{userId,job});}
  finally{client?.release();}
  if(job.startsWith('story:'))await flushProcessingFailureEmails(userId);
}

/** Also drained hourly by the existing recap cron. Row locks + Resend's
 * idempotency key prevent concurrent sends/crash retries from duplicating mail.
 * Failed delivery remains pending; never reruns the paid processing operation. */
export async function flushProcessingFailureEmails(userId?: string): Promise<void> {
  try {
    // Do not retry a possibly accepted send beyond the provider's 24h
    // idempotency window. The unsent/uncertain alert remains in the audit.
    await query(`UPDATE error_logs SET details=details||'{"delivery":"expired"}'::jsonb
      WHERE function_name=$1 AND details->>'delivery'='pending' AND created_at<=now()-interval '24 hours'
      ${userId?"AND user_id=$2":""}`,userId?[FUNCTION,userId]:[FUNCTION]);
    const pending = await queryRows(`SELECT id FROM error_logs WHERE function_name = $1
      AND details->>'delivery' = 'pending' ${userId ? "AND user_id = $2" : ""}
      ORDER BY (details ? 'last_delivery_attempt_at'),
        COALESCE((details->>'last_delivery_attempt_at')::timestamptz, created_at), created_at
      LIMIT ${userId ? 1 : 5}`, userId ? [FUNCTION, userId] : [FUNCTION]);
    for (const item of pending) {
      const client = await getPool().connect();
      try {
        await client.query("BEGIN");
        await client.query("SET LOCAL statement_timeout = '5s'");
        const { rows } = await client.query(`SELECT id, user_id, details FROM error_logs
          WHERE id = $1 AND details->>'delivery' = 'pending' FOR UPDATE SKIP LOCKED`, [item.id]);
        const row = rows[0];
        if (row) {
          // Decide suppression against an actually accepted send, never merely
          // another pending item that could recover before any mail is sent.
          const group=row.details?.failure_group;
          if(typeof group==='string'&&/^[a-f0-9]{64}$/.test(group)) {
            await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`failure-group:${row.user_id}:${group}`]);
            const sent=await client.query(`SELECT id FROM error_logs WHERE user_id=$1 AND function_name=$2
              AND id<>$3 AND details->>'failure_group'=$4 AND alert_sent_at IS NOT NULL
              AND created_at>now()-interval '24 hours' ORDER BY created_at LIMIT 1`,[row.user_id,FUNCTION,row.id,group]);
            if(sent.rows.length) {
              await client.query(`UPDATE error_logs SET details=details||jsonb_build_object('delivery','grouped','grouped_with',$2::text) WHERE id=$1`,[row.id,sent.rows[0].id]);
              await client.query('COMMIT');continue;
            }
          }
          const profile = await client.query("SELECT approved FROM profiles WHERE user_id = $1", [row.user_id]);
          const user = profile.rows[0]?.approved === true ? await getAuth().getUser(row.user_id) : null;
          if (!user?.email || !user.emailVerified || user.disabled) {
            await client.query(`UPDATE error_logs SET details = details || '{"delivery":"ineligible"}'::jsonb WHERE id = $1`, [row.id]);
          } else {
            const key = await getSecret("RESEND_API_KEY");
            if (!key) throw new Error("Missing email service credential");
            const res = await fetch("https://api.resend.com/emails", {
              method: "POST", signal: AbortSignal.timeout(8_000),
              headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json",
                "Idempotency-Key": `processing-failure-${createHash("sha256").update(String(row.id)).digest("hex")}` },
              body: JSON.stringify({ from: "GoodBrief Alerts <alerts@example.com>", to: [user.email], ...processingFailureEmail(row.details) }),
            });
            if (!res.ok) throw new Error(`Email service HTTP ${res.status}`);
            await client.query(`UPDATE error_logs SET alert_sent_at = now(), details = details || '{"delivery":"sent"}'::jsonb WHERE id = $1`, [row.id]);
          }
        }
        await client.query("COMMIT");
      } catch {
        await client.query("ROLLBACK").catch(() => undefined);
        // Rotate failed deliveries behind unattempted ones so a permanently
        // unreachable recipient cannot starve other owners' notifications.
        await client.query(`UPDATE error_logs SET details = details || jsonb_build_object('last_delivery_attempt_at', now())
          WHERE id = $1 AND details->>'delivery' = 'pending'`, [item.id]).catch(() => undefined);
        console.error("Processing failure email delivery deferred", { notificationId: item.id });
      } finally { client.release(); }
    }
  } catch { console.error("Processing failure email queue unavailable"); }
}
