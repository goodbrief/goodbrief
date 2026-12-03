import { createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';

// One HTTP execution may log the same failure at several layers. Never count
// those records as independent attempts. No request bodies or URLs are retained.
export const adminAlertExecution = new AsyncLocalStorage<string>();
export const ADMIN_ALERT_FUNCTION = 'admin-action-notification';
export interface AdminSignal {
  fingerprint: string; category: string; operation: string; model: string;
  urgent: boolean; work_key?: string;
}
const label = (value: unknown) => typeof value === 'string' && /^[a-z0-9][a-z0-9_./ -]{0,99}$/i.test(value)
  && !/Bearer|AIza|sk-|secret|password|token/i.test(value) ? value : 'not recorded';

/** Only trusted server errors enter this policy. Browser telemetry and ordinary
 * publisher/content/BYOK failures belong to the owner and Source Health. */
export function adminSignal(opts: {functionName:string; message:string; source?:string; level?:string; details?:Record<string, unknown>; error?:unknown}): AdminSignal|null {
  const fn=opts.functionName, d=opts.details||{};
  if ((opts.level && opts.level!=='error') || ['client','pwa'].includes(opts.source||'') ||
      /^(audit-|admin-action-|processing-failure-notification|pwa-diagnostics|csp-report)/.test(fn)) return null;
  const message=`${opts.message} ${opts.error instanceof Error ? opts.error.message : ''}`;
  let category='',urgent=false;
  if (/OwnerKeyLeak|owner's paid API key/i.test(message)) {category='credential_isolation';urgent=true;}
  else if (/syntax error|column .* does not exist|relation .* does not exist|function .* does not exist|SQLSTATE|invalid input syntax/i.test(message)) {category='database_contract';urgent=true;}
  else if (/unsupported.{0,30}(model|parameter)|model.{0,30}not found|unknown.{0,30}(model|parameter)/i.test(message)) {category='provider_contract';urgent=true;}
  else if (/TypeError|ReferenceError|is not a function|cannot read properties/i.test(message)) {
    category='application';urgent=opts.error instanceof TypeError||opts.error instanceof ReferenceError;
  }
  else if (/schema|invalid.argument|structured.{0,30}(invalid|failed)|invalid structured|JSON/i.test(message)) category='provider_result';
  // A user's credential must never become an admin notification simply because
  // its owner lookup failed. Shared infrastructure credentials remain eligible.
  else if (/API_KEY_INVALID|invalid.{0,20}key|missing.{0,20}key|key.{0,20}required|401|402|403|billing|quota|429|RESOURCE_EXHAUSTED|spend.?cap/i.test(message)) {
    if (d.key_source==='custom' || d.managed_source || /KeyRequiredError$/.test((opts.error as { name?: string })?.name||'')) return null;
    if (!/resend|smtp|firebase|cloud.sql|database|shared|youtube.*quota/i.test(`${fn} ${message}`)) return null;
    category='infrastructure_credentials';
  } else if (/503|502|504|timeout|timed out|ECONN|fetch failed|unavailable/i.test(message)) category='availability';
  else category='processing';
  const contract=['database_contract','provider_contract','application','provider_result','credential_isolation'].includes(category);
  if (!contract && (d.managed_source || /^(sync-all-feeds|fetch-feed|fetch-youtube|fetch-x-feed|fetch-x-news|crawl-feed|polymarket-fetch|hydrate|process-podcast|process-publication|newsletter)/.test(fn))) return null;
  // Invalid source XML/JSON is not a provider contract. A concrete SQL/code error
  // still escapes this exclusion, so our own adapter bugs remain visible.
  if (category==='provider_result' && /^(sync-all-feeds|fetch-feed|crawl-feed)/.test(fn)) return null;
  const operation=label(fn), model=label(d.model);
  const fingerprint=createHash('sha256').update(JSON.stringify([operation,category,model,label(d.provider)])).digest('hex');
  const uuid=(v:unknown)=>typeof v==='string'&&/^[a-f0-9-]{36}$/i.test(v);
  const work_key=uuid(d.story_id)?`story:${d.story_id}`:uuid(d.feed_id)?`sync:${d.feed_id}`:
    uuid(d.article_id)&&/podcast|youtube|publication/.test(fn)?`${fn.includes('podcast')?'podcast':fn.includes('youtube')?'youtube':'publication'}:${d.article_id}`:undefined;
  return {fingerprint,category,operation,model,urgent,...(work_key?{work_key}:{})};
}

export interface IncidentEvidence {
  urgent?: boolean;
  attempts?: number;
  windows?: number;
  first_seen?: string | Date;
  last_seen?: string | Date;
  last_execution_seen?: string | Date;
}

export function adminActionable(row:IncidentEvidence):boolean {
  // Three distinct executions AND three half-hour observation windows spanning
  // at least an hour. Daily jobs fit within the 72-hour evidence window too.
  return row.urgent===true || (Number(row.attempts)>=3 && Number(row.windows)>=3 &&
    new Date(row.last_execution_seen ?? row.last_seen).getTime()-new Date(row.first_seen).getTime()>=3600000);
}
export const adminActions:Record<string,string>={
  credential_isolation:'Investigate credential isolation immediately. Do not substitute another user’s key; inspect protected logs and stop the affected path if necessary.',
  database_contract:'Check the deployed code against the database schema and migrations. Fix the confirmed query/contract and add a regression test.',
  provider_contract:'Check the provider endpoint, configured model and supported request parameters. Correct the request or model configuration and test it.',
  provider_result:'Repeated invalid provider results need investigation. Check schema compatibility, validation and model settings before retrying unchanged.',
  application:'Investigate the named operation for a reproducible code error and add a regression test.',
  infrastructure_credentials:'Check the application service credential, permission, quota or billing configuration. Never use a user’s key as a shared fallback.',
  availability:'Check the provider/service status and timeout behaviour. Bounded recovery has not prevented recurring failures; investigate before increasing retry limits.',
  processing:'Inspect the named operation and latest log ID. Identify the confirmed cause before retrying or changing configuration.',
};
