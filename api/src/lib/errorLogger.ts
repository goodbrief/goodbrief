import { readerOrigin } from "./publicOrigins.js";
import { query, queryOne } from "./db.js";
import { getAuth } from "./firebase.js";
import { getSecret } from "./secrets.js";
import { isManagedSourceError } from './managedSourceError.js';
import { randomUUID } from 'node:crypto';
import { adminSignal, adminAlertExecution } from './adminAlertPolicy.js';
import { evaluateAdminAlerts } from './adminAlerts.js';
import { escapeHtml } from './html.js';

interface LogErrorOpts {
  source?: "api" | "cron" | "client" | "auth" | "pwa";
  functionName: string;
  userId?: string;
  level?: "error" | "warn" | "info";
  message: string;
  details?: Record<string, unknown>;
  /** Original error object. Only explicitly whitelisted, non-secret
   * credential-routing fields are copied into the persisted alert details. */
  error?: unknown;
}

const ALERT_THROTTLE_MS = 60 * 60 * 1000; // max 1 alert per category per hour

/** Patterns that mark an error as critical (API key/quota/billing failures). */
const CRITICAL_PATTERNS: { pattern: RegExp; category: string }[] = [
  { pattern: /API_KEY_INVALID|API key expired|Invalid Gemini API key|invalid.*api.*key/i, category: "api_key_invalid" },
  { pattern: /billing account.*exceed|RESOURCE_EXHAUSTED|quota exceeded|over.quota/i, category: "quota_exceeded" },
  { pattern: /SpendCapReached|spend cap.*reach/i, category: "x_spend_cap" },
  // The owner-paid-key tripwire should never fire; if it does, it means a
  // key-resolution regression is billing the owner. Alert immediately.
  { pattern: /OwnerKeyLeak|owner's paid API key/i, category: "owner_key_leak" },
  { pattern: /xAI TTS error.*(401|403|429)/i, category: "xai_tts_failure" },
  { pattern: /youtube.*(quotaExceeded|dailyLimitExceeded)/i, category: "youtube_quota" },
];

function isCredentialRequiredError(error: unknown): boolean {
  return typeof (error as { name?: string })?.name === "string" && /KeyRequiredError$/.test((error as { name?: string }).name);
}

function classifyCritical(message: string, details?: Record<string, unknown>): { critical: boolean; category: string | null } {
  const combined = `${message} ${details ? JSON.stringify(details) : ""}`;
  for (const { pattern, category } of CRITICAL_PATTERNS) {
    if (pattern.test(combined)) return { critical: true, category };
  }
  return { critical: false, category: null };
}

type CredentialAlertContext = {
  provider: string;
  key_source: "global" | "custom" | "free";
  key_id: string;
  model?: string;
  feature?: string;
};

/** Duck-type the safe metadata carried by typed LLM quota/transient errors without importing
 * llm.ts (which would create a logger -> llm -> usage -> logger cycle). */
function credentialAlertContext(error: unknown): CredentialAlertContext | null {
  const context = (error as { credentialContext?: Partial<import("./llm.js").LLMCredentialErrorContext> })?.credentialContext;
  if (!context || !["global", "custom", "free"].includes(context.keySource)) return null;
  if (typeof context.keyId !== "string" || typeof (error as { provider?: string })?.provider !== "string") return null;
  return {
    provider: (error as { provider?: string }).provider,
    key_source: context.keySource,
    key_id: context.keyId,
    ...(typeof context.model === "string" ? { model: context.model } : {}),
    ...(typeof context.feature === "string" ? { feature: context.feature } : {}),
  };
}

async function affectedUser(userId?: string): Promise<{ email: string | null; displayName: string | null }> {
  if (!userId) return { email: null, displayName: null };
  const firebaseLookup = (async () => {
    try {
      return await getAuth().getUser(userId);
    } catch {
      return null;
    }
  })();
  const [firebaseUser, profile] = await Promise.all([
    firebaseLookup,
    queryOne(`SELECT display_name FROM profiles WHERE user_id = $1`, [userId]).catch(() => null),
  ]);
  return {
    email: firebaseUser?.email?.trim() || null,
    displayName: profile?.display_name || firebaseUser?.displayName || null,
  };
}

function userAlertCopy(category: string, opts: LogErrorOpts, context: CredentialAlertContext): { subject: string; html: string } {
  const providerLabels: Record<string, string> = {
    gemini: "Gemini",
    openrouter: "OpenRouter",
    xai: "xAI",
    x: "X Data API",
    brightdata: "Bright Data",
    firecrawl: "Firecrawl",
    youtube: "YouTube Data API",
  };
  const provider = providerLabels[context.provider] || context.provider;
  const providerHtml = escapeHtml(provider);
  const quota = category === "quota_exceeded";
  const missing = category === "api_key_missing";
  const heading = quota ? `${provider} quota reached` : missing ? `${provider} credential missing` : `${provider} API key needs attention`;
  const explanation = quota
    ? `GoodBrief could not finish <b>${escapeHtml(context.feature || opts.functionName)}</b> because ${providerHtml} reported a quota or rate limit for your API key.`
    : missing
      ? `GoodBrief could not run <b>${escapeHtml(context.feature || opts.functionName)}</b> because no compatible ${providerHtml} credential is saved for your account.`
    : `GoodBrief could not use your ${providerHtml} API key while running <b>${escapeHtml(context.feature || opts.functionName)}</b>.`;
  return {
    subject: `[GoodBrief] ${heading}`.replace(/[\r\n]+/g, " "),
    html: `<div style="font-family:sans-serif;line-height:1.5">
      <h2>${escapeHtml(heading)}</h2>
      <p>${explanation}</p>
      ${context.model ? `<p><b>Model:</b> ${escapeHtml(context.model)}</p>` : ""}
      <p>${quota ? "Automatic work will retry when applicable. You can wait for the provider quota to reset or configure a backup model/key; manual actions can be tried again." : missing ? "Add the required personal credential, then retry the affected feature. GoodBrief will never substitute another user's or a shared provider key." : "Please test or replace the key."}</p>
      <p><a href="${readerOrigin()}/">Open GoodBrief</a>, then choose AI Settings.</p>
      <p style="color:#666;font-size:12px;margin-top:24px">No API key value is stored in this alert or sent by email. Similar notifications are limited to one per hour.</p>
    </div>`,
  };
}

/** Send a credential alert only to its affected owner. Admin system failures
 * use the durable incident evaluator, never this hourly path. Throttling is
 * scoped by recipient and non-secret key purpose so one user cannot suppress
 * another user's notification. */
async function maybeSendAlert(
  category: string,
  opts: LogErrorOpts,
  context: CredentialAlertContext | null,
): Promise<{ sent: boolean; scope: string; target: "user" | "owner"; affectedEmail: string | null }> {
  const user = await affectedUser(opts.userId);
  const toUser = context?.key_source === "custom" && !!opts.userId && !!user.email;
  // Admin notifications use the persistent incident policy below, never this
  // hourly credential path. Failed owner lookup is NOT permission to forward
  // somebody else's BYOK/feed problem to the administrator.
  if (!toUser) return {sent:false,scope:'system-incident-policy',target:'owner',affectedEmail:null};
  const target = "user" as const;
  const recipient = user.email!;
  const scope = `user:${opts.userId}:${context!.key_id}`;
  const since = new Date(Date.now() - ALERT_THROTTLE_MS).toISOString();
  const recent = await queryOne(
    `SELECT id FROM error_logs
     WHERE alert_sent_at IS NOT NULL AND alert_sent_at > $1
       AND details->>'alert_category' = $2 AND details->>'alert_scope' = $3
     ORDER BY alert_sent_at DESC LIMIT 1`,
    [since, category, scope],
  );
  if (recent) return { sent: false, scope, target, affectedEmail: user.email };

  try {
    const resendKey = await getSecret("RESEND_API_KEY");
    if (!resendKey) return { sent: false, scope, target, affectedEmail: user.email };
    const userCopy = userAlertCopy(category, opts, context!);
    const subject = userCopy.subject;
    const body = userCopy.html;
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: "GoodBrief Alerts <alerts@example.com>",
        to: [recipient],
        subject,
        html: body,
      }),
    });
    return { sent: res.ok, scope, target, affectedEmail: user.email };
  } catch (e) {
    console.error("Failed to send alert email:", e);
    return { sent: false, scope, target, affectedEmail: user.email };
  }
}

/** Log an error to the error_logs table. Never throws.
 *  Shorthand: logError("routeName", err) */
export async function logError(optsOrName: LogErrorOpts | string, err?: unknown): Promise<void> {
  try {
    const opts: LogErrorOpts = typeof optsOrName === "string"
      ? { functionName: optsOrName, message: (err as Error)?.message || String(err), details: (err as Error)?.stack ? { stack: (err as Error).stack } : undefined, error: err }
      : optsOrName;

    const credential = credentialAlertContext(opts.error);
    const sourceManaged=isManagedSourceError(opts.functionName,opts.message);
    const baseDetails=sourceManaged?{...(opts.details||{}),managed_source:true}:opts.details;
    const safeDetails = credential ? { ...(baseDetails || {}), ...credential } : baseDetails;
    const normalizedOpts = { ...opts, details: safeDetails };
    const signal=adminSignal(normalizedOpts);
    const classified = classifyCritical(opts.message, safeDetails);
    const { critical, category } = isCredentialRequiredError(opts.error)
      ? { critical: true, category: "api_key_missing" }
      : classified;

    let alertSent = false;
    let alertMeta: { scope: string; target: "user" | "owner"; affectedEmail: string | null } | null = null;
    if (critical && category) {
      const alert = await maybeSendAlert(category, normalizedOpts, credential);
      alertSent = alert.sent;
      alertMeta = alert;
    }
    const classifiedDetails = critical
      ? {
          ...(safeDetails || {}),
          alert_category: category,
          ...(alertMeta ? {
            alert_scope: alertMeta.scope,
            alert_target: alertMeta.target,
            affected_user_email: alertMeta.affectedEmail,
          } : {}),
        }
      : safeDetails;
    const detailsWithCat = signal ? {...classifiedDetails,admin_signal:signal,
      admin_execution:adminAlertExecution.getStore()||randomUUID()} : classifiedDetails;

    await query(
      `INSERT INTO error_logs (source, function_name, user_id, level, message, details, is_critical, alert_sent_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        opts.source || "api",
        opts.functionName,
        opts.userId || null,
        opts.level || "error",
        opts.message,
        detailsWithCat ? JSON.stringify(detailsWithCat) : null,
        critical,
        alertSent ? new Date().toISOString() : null,
      ],
    );
    if(signal?.urgent) await evaluateAdminAlerts();
  } catch (e) {
    console.error("Failed to log error:", e);
  }
}
