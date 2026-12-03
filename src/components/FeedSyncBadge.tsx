import { Check, AlertTriangle, AlertOctagon, Clock, PauseCircle } from "lucide-react";
import type { Feed } from "@/types/rss";
import { computeFeedSyncStatus, type FeedSyncPresentation } from "@/lib/feedSyncStatus";

interface Props {
  feed: Feed;
  /** Where the badge is rendered — controls how compact the label gets. */
  variant?: "row" | "inline";
}

const LEVEL_STYLES: Record<FeedSyncPresentation["level"], { dot: string; text: string; icon: import("lucide-react").LucideIcon }> = {
  ok: { dot: "bg-emerald-500", text: "text-emerald-700 dark:text-emerald-400", icon: Check },
  warn: { dot: "bg-amber-500", text: "text-amber-700 dark:text-amber-400", icon: AlertTriangle },
  error: { dot: "bg-red-500", text: "text-red-700 dark:text-red-400", icon: AlertOctagon },
  paused: { dot: "bg-muted-foreground/50", text: "text-muted-foreground", icon: PauseCircle },
  unknown: { dot: "bg-muted-foreground/40", text: "text-muted-foreground", icon: Clock },
};

export default function FeedSyncBadge({ feed, variant = "row" }: Props) {
  const status = computeFeedSyncStatus(feed);
  const styles = LEVEL_STYLES[status.level];
  const Icon = styles.icon;
  const title = status.detail ? `${status.label} · ${status.detail}` : status.label;

  if (variant === "inline") {
    return (
      <span title={title} className={`inline-flex items-center gap-1 text-[11px] ${styles.text}`}>
        <span className={`inline-block w-1.5 h-1.5 rounded-full ${styles.dot}`} />
        {status.label}
      </span>
    );
  }

  return (
    <div title={title} className={`inline-flex items-center gap-1.5 text-[11px] ${styles.text}`}>
      <Icon className="w-3 h-3" />
      <span className="font-medium">{status.label}</span>
      {status.detail && status.level !== "ok" && (
        <span className="text-muted-foreground truncate max-w-[280px]">· {status.detail}</span>
      )}
    </div>
  );
}
