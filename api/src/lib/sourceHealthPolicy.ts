import type { FeedConfig } from "../feeds/types.js";
/** Pure review policy shared by HTTP, MCP and report snapshots.
 * No new network requests, provider calls or raw error messages in projections. */
import { YOUTUBE_ACCESS_DENIED } from './youtubeAvailability.js';
export interface HealthFeed extends Record<string, unknown> {
  id?: string;
  title?: string;
  url?: string;
  feed_type?: string;
  feed_subtype?: string;
  extraction_config?: FeedConfig;
  manual?: boolean;
  paused?: boolean;
  quiet?: boolean;
  can_probe?: boolean;
  auto_transcribe?: boolean;
  ai_summary_enabled?: boolean;
  auto_process?: boolean;
  review_mode?: string;
  state?: string;
  reason?: string;
  probe_result?: string;
  keep_until?: string | Date;
  probe_at?: string | Date;
  last_arrival?: string | Date;
  created_at?: string | Date;
}

export interface HealthWork extends Record<string, unknown> {
  kind?: string;
  state?: string;
  title?: string;
  reason?: string;
  feed_id?: string;
  processing_status?: string;
  diagnostic?: string;
  private_error?: string;
  probe_at?: string | Date;
  auto_apply_at?: string | Date;
  keep_until?: string | Date;
}

export function healthSourceMode(feed: HealthFeed): 'collection' | 'market' | 'tracker' | 'subscription' {
  if (feed.manual || feed.extraction_config?.manual || /^(bookmarks|notes|story|publication):\/\//i.test(feed.url || '')
      || ['notes','web','story'].includes(feed.feed_type)) return 'collection';
  try {
    const url = new URL(feed.url);
    if (url.hostname === 'feeds.finance.yahoo.com' && url.pathname.startsWith('/rss/')) return 'market';
  } catch { /* internal source schemes */ }
  return feed.feed_type === 'polymarket' ? 'tracker' : 'subscription';
}

export function sourceNeedsAttention(feed: HealthFeed, now = new Date()): boolean {
  if (feed.paused || feed.review_mode === 'collection') return false;
  // Acknowledge silence without disguising an unresolved fetch/key failure.
  const acknowledged = feed.keep_until && new Date(feed.keep_until) > now;
  return feed.state==='suspended' || feed.state==='retrying'&&Number(feed.failures)>0
    || (!acknowledged && feed.quiet) || Number(feed.current_processing_failures || 0) > 0;
}

export function feedRecommendation(feed: HealthFeed) {
  if (feed.paused || feed.review_mode === 'collection') return {action:null, label:'No cleanup needed', explanation:'History is retained; this source is not being polled for new articles.'};
  if (feed.reason === 'size' && feed.state !== 'healthy')
    return {action:null,label:'Review feed size limit',explanation:'The publisher archive exceeds our bounded download limit. Use a smaller feed or contact support; repeating the same request will not fix its size.'};
  if (feed.probe_requested) return {action:null,label:'Diagnostic already queued',explanation:'The next daily maintenance run will check availability without AI or paid providers.'};
  if (['credentials','quota'].includes(feed.reason) && feed.state !== 'healthy')
    return {action:null,label:'Review keys or budget',explanation:'Fix the provider setting before allowing another processing attempt.'};
  if (feed.state === 'suspended' && feed.reason === 'unavailable' && feed.probe_result === 'unavailable'
      && feed.probe_at && Date.now()-new Date(feed.probe_at).getTime() >= 0
      && Date.now()-new Date(feed.probe_at).getTime() < 86400000)
    return {action:'stop',label:'Stop following; keep history',explanation:'Repeated failures and a recent diagnostic both found the source missing.'};
  if ((feed.quiet || feed.state === 'suspended') && feed.can_probe)
    return {action:'check',label:'Check availability (no AI)',explanation:'Queue a free diagnostic for daily maintenance; this does not generate summaries.'};
  if (feed.state === 'retrying') return {action:null,label:'Wait for bounded recovery',explanation:'An automatic attempt is already scheduled; do not reset its recovery budget.'};
  if (feed.state === 'suspended') return {action:null,label:'Review source settings',explanation:'Automatic attempts are stopped. Check the source URL, access requirements or provider configuration before allowing one recovery attempt.'};
  if (feed.keep_until && new Date(feed.keep_until) > new Date()) return {action:null,label:'Quiet source already acknowledged',explanation:'Silence reminders are deferred until your keep-until date; failure protection remains active.'};
  if (feed.quiet) return {action:'keep',label:'Acknowledge quiet source for 90 days',explanation:'No new arrivals is not proof of a broken source. Review the original source or adjust its expected interval.'};
  return {action:null,label:'No source action needed',explanation:feed.review_mode === 'market' ? 'Market news is irregular. No article-arrival deadline is assumed.' : 'Review any individual failed items below separately.'};
}

export function processingReview<T extends HealthWork>(work: T, feed: HealthFeed, podcastEnabled = true) {
  const manualReview=['story','youtube'].includes(work.kind)&&work.reason==='manual_review';
  const placeholder = work.kind === 'youtube' && /^(private|deleted|unavailable) video$/i.test((work.title || '').trim());
  const current = ['podcast','youtube'].includes(work.kind) ? work.target_id === feed?.latest_episode_id : true;
  const enabled = work.kind === 'podcast' ? feed?.auto_transcribe && podcastEnabled
    : work.kind === 'youtube' ? feed?.ai_summary_enabled
    : work.kind === 'publication' ? feed?.auto_process : true;
  const retained = work.kind === 'story' ? work.story_archived : feed?.paused;
  const automatic = !placeholder && current && !!enabled && !retained;
  const retryBlock = placeholder ? 'The publisher marks this video private, deleted or unavailable. Retrying cannot make it public.'
    : retained ? 'Following is stopped or this story is archived.'
    : !current ? 'Older episode: automatic processing only considers the latest episode. Open this item to retry it manually.'
    : !enabled ? 'Automatic processing is disabled. Open this item to retry manually or enable automation in its source settings.'
    : work.kind === 'story' && !work.story_schedule ? 'This story has no automatic schedule. Open it to run a manual check.' : null;
  const running = ['pending','processing','transcribing','identifying','summarizing','mapping','mapping_speakers'].includes(work.processing_status);
  const canRetry = automatic && !retryBlock && !running;
  const issue = manualReview ? work.kind==='youtube'
      ? 'The manual video summary failed. No automatic retry is queued for this item. Open the video to retry manually or review its source settings.'
      : 'The manual check failed. No automatic retry is queued for that run; future scheduled checks remain enabled.'
    : placeholder ? 'Video is private, deleted or unavailable.'
    : work.kind==='youtube' && work.reason==='access' ? YOUTUBE_ACCESS_DENIED
    : work.diagnostic || (work.reason === 'quota' ? 'The last attempt reached provider quota or a usage budget.'
      : work.reason === 'credentials' ? 'The last attempt failed because a key, permission or billing setting needs attention.'
      : work.reason === 'temporary' ? 'The exact cause of this historical failure was not retained. It is not evidence that the source is broken.'
      : 'The last attempt could not complete.');
  return {...work, state:manualReview?'review':work.reason==='superseded'?'historical':work.state,
    historical:!canRetry&&!running, can_retry:canRetry, retry_blocked_reason:running?'Processing is already queued or running. Follow its outcome in Action results.':manualReview?issue:retryBlock,
    needs_attention:canRetry, diagnostic:running?'Recovery is in progress; the previous failure is not a new failure.':issue,
    recommendation: running ? {action:null,label:'Recovery in progress',explanation:'No additional retry is needed.'} : !canRetry
      ? {action:null,label:placeholder?'Keep unavailable item in history':'Manual review only',explanation:retryBlock}
      : work.kind==='youtube' && work.reason==='access'
        ? {action:null,label:'Review video access and AI settings',explanation:'No automatic retry is queued for this access denial. Check the original video; do not change keys solely because one new upload or livestream failed.'}
      : ['credentials','quota'].includes(work.reason)
        ? {action:null,label:'Review keys or budget',explanation:'The saved error describes the last attempt, not the current health of your key.'}
        : work.kind==='podcast' && work.reason==='format'
          ? {action:null,label:'Review transcription model',explanation:'The selected model returned invalid or incomplete transcription. Review the speech-to-text model before explicitly retrying; no model or paid-provider switch is automatic.'}
        : work.state === 'retrying' && !manualReview
          ? {action:null,label:'Wait for scheduled recovery',explanation:'This item still has a bounded automatic recovery scheduled.'}
          : {action:'retry',label:'Allow one processing retry',explanation:'The next eligible worker run may use your provider quota. No backlog is processed.'}};
}
