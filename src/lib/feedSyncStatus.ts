import type { Feed } from "@/types/rss";

export const LIKELY_UNAVAILABLE_ERROR_THRESHOLD = 10;

export interface FeedSyncPresentation {
  level: "ok" | "warn" | "error" | "paused" | "unknown";
  label: string;
  detail: string;
}

function timeAgo(iso: string | undefined, nowMs: number): string | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return null;
  const sec = Math.max(0, Math.round((nowMs - t) / 1000));
  if (sec < 60) return "just now";
  if (sec < 3600) return `${Math.round(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.round(sec / 3600)}h ago`;
  return `${Math.round(sec / 86400)}d ago`;
}

export function isFeedLikelyUnavailable(feed: Feed): boolean {
  const isRss = feed.feedType === undefined || feed.feedType === "rss";
  return isRss && (Number(feed.syncStatus?.consecutive_errors) || 0) >= LIKELY_UNAVAILABLE_ERROR_THRESHOLD;
}

export function computeFeedSyncStatus(feed: Feed, nowMs = Date.now()): FeedSyncPresentation {
  const s = feed.syncStatus;
  const errors = Number(s?.consecutive_errors) || 0;
  const lastSuccessAt = s?.last_success_at || undefined;
  const lastErrorAt = s?.last_error_at || undefined;
  const lastErrorMsg = s?.last_error_msg || undefined;
  const lastAttemptAt = s?.last_attempt_at || undefined;
  const paused = (feed.extractionConfig as Record<string, unknown> | undefined)?.paused === true;

  const successAgo = timeAgo(lastSuccessAt, nowMs);
  const errorAgo = timeAgo(lastErrorAt, nowMs);
  const attemptAgo = timeAgo(lastAttemptAt, nowMs);

  if (paused) {
    return {
      level: "paused",
      label: "Stopped · history retained",
      detail: errors > 0
        ? `${errors} prior failure${errors === 1 ? "" : "s"}; Retry still runs a one-off check.`
        : "Existing content stays searchable. Resume following in source settings.",
    };
  }

  if(s?.health_state==='suspended')return {level:'paused',label:'Automatic work suspended',detail:'Repeated failures stopped automatic attempts. Open Settings → Sources & feeds → Source health to check, fix or retry. History is retained.'};

  if (!lastSuccessAt && !lastErrorAt && !lastAttemptAt) {
    return { level: "unknown", label: "Not synced yet", detail: "Waiting for first run." };
  }

  if (isFeedLikelyUnavailable(feed)) {
    return {
      level: "error",
      label: "Source appears unavailable",
      detail: `${errors} consecutive failures; review in Settings → Sources & feeds → Source health${lastErrorMsg ? ` — ${lastErrorMsg}` : ""}${errorAgo ? ` (last ${errorAgo})` : ""}`,
    };
  }

  if (errors >= 3) {
    return {
      level: "error",
      label: lastSuccessAt ? `No success since ${successAgo}` : "Never succeeded",
      detail: `${errors} consecutive failures${lastErrorMsg ? ` — ${lastErrorMsg}` : ""}${errorAgo ? ` (last ${errorAgo})` : ""}`,
    };
  }

  if (errors > 0) {
    return {
      level: "warn",
      label: successAgo ? `Last OK ${successAgo}` : "Recovering",
      detail: `${errors} error${errors === 1 ? "" : "s"} since${lastErrorMsg ? ` — ${lastErrorMsg}` : ""}${errorAgo ? ` (${errorAgo})` : ""}`,
    };
  }

  if (lastSuccessAt) {
    return { level: "ok", label: `Synced ${successAgo}`, detail: "" };
  }

  return {
    level: "warn",
    label: attemptAgo ? `Attempted ${attemptAgo}` : "Pending",
    detail: lastErrorMsg || "No data captured yet.",
  };
}
