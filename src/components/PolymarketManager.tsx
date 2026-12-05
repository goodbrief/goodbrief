import { useSettingsSurface } from "./settings/SettingsSurface";
import { errorMessage } from "@/lib/errorMessage";
import { Modal } from "@/components/ui/modal";
import SourceFollowingControl from "@/components/SourceFollowingControl";
import { useState } from "react";
import { X, Pencil, Trash2, Loader2, Play, Eye, EyeOff, ExternalLink, BarChart3 } from "lucide-react";
import { http } from "@/lib/http";
import { deleteFeed, updateFeedSettings } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import AddPolymarketDialog from "./AddPolymarketDialog";
import FeedSyncBadge from "@/components/FeedSyncBadge";
import FeedRecapPolicy from "@/components/FeedRecapPolicy";
import { formatScheduleConfig, type ScheduleConfig } from "@/components/SchedulePicker";
import type { Feed } from "@/types/rss";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  feeds: Feed[];
  onFeedsChanged: () => void;
  onArticlesChanged?: () => void;
}

function fmtSchedule(cfg: Record<string, unknown>): string {
  return formatScheduleConfig({
    frequency: ((cfg.frequency as string) || "daily") as ScheduleConfig["frequency"],
    hour: typeof cfg.hour === "number" ? cfg.hour : 8,
    day_of_week: typeof cfg.day_of_week === "number" ? cfg.day_of_week : 1,
    every_x_days: typeof cfg.every_x_days === "number" ? cfg.every_x_days : 3,
    reference_date: typeof cfg.reference_date === "string" ? cfg.reference_date : undefined,
    monthly_type: (cfg.monthly_type as ScheduleConfig["monthly_type"]) || "day_of_month",
    day_of_month: typeof cfg.day_of_month === "number" ? cfg.day_of_month : 1,
    week_ordinal: typeof cfg.week_ordinal === "number" ? cfg.week_ordinal : 1,
    monthly_day_of_week: typeof cfg.monthly_day_of_week === "number" ? cfg.monthly_day_of_week : 6,
    month_interval: typeof cfg.month_interval === "number" ? cfg.month_interval : 1,
  });
}

export default function PolymarketManager({ open, onOpenChange, feeds, onFeedsChanged, onArticlesChanged }: Props) {
  const surface = useSettingsSurface();
  const { toast } = useToast();
  const [editFeed, setEditFeed] = useState<Feed | null>(null);
  const [busy, setBusy] = useState<{ id: string; action: "run" | "delete" | "exclude" } | null>(null);

  if (!open) return null;

  const polymarketFeeds = feeds.filter((f) => f.feedType === "polymarket");

  const handleDelete = async (feed: Feed) => {
    if (!confirm(`Permanently delete "${feed.title}" and all its stored history (articles, episodes, transcripts, notes and source data)? This cannot be undone. To keep history, cancel and use “Stop following — keep history” instead.`)) return;
    setBusy({ id: feed.id, action: "delete" });
    try {
      // Articles + crawler_data_points CASCADE server-side on feed delete.
      await deleteFeed(feed.id);
      toast({ title: "Tracker deleted" });
      onFeedsChanged();
      onArticlesChanged?.();
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  const handleRunNow = async (feed: Feed) => {
    setBusy({ id: feed.id, action: "run" });
    try {
      const data = await http.post<{ title?: string }>("/api/feeds/polymarket-fetch", { feed_id: feed.id });
      toast({ title: "Snapshot taken", description: data?.title || "New article created." });
      onArticlesChanged?.();
    } catch (err: unknown) {
      toast({ title: "Run failed", description: errorMessage(err), variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };


  const handleToggleExclude = async (feed: Feed) => {
    setBusy({ id: feed.id, action: "exclude" });
    try {
      await updateFeedSettings(feed.id, { exclude_from_all: !feed.excludeFromAll });
      toast({ title: feed.excludeFromAll ? "Visible in All" : "Hidden from All" });
      onFeedsChanged();
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal enabled={!surface.embedded} label="Prediction markets" onClose={() => onOpenChange(false)}><div className={surface.outer} onClick={surface.embedded ? undefined : () => onOpenChange(false)}>
      <div
        className={surface.inner("bg-background rounded-2xl shadow-2xl w-full max-w-3xl max-h-[90vh] overflow-hidden flex flex-col")}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between p-4 border-b border-border">
          <div className="flex items-center gap-2">
            <BarChart3 className="w-5 h-5 text-primary" />
            <h2 className="text-base font-semibold">Manage prediction trackers</h2>
            <span className="text-xs text-muted-foreground">
              {polymarketFeeds.length} feed{polymarketFeeds.length === 1 ? "" : "s"}
            </span>
          </div>
          <button onClick={() => onOpenChange(false)} className="p-1.5 rounded-lg hover:bg-secondary transition-colors">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-2">
          {polymarketFeeds.length === 0 && (
            <div className="text-center py-12 text-sm text-muted-foreground">
              No prediction trackers yet.<br />
              Use the <span className="font-medium">+</span> next to <em>Predictions</em> in the sidebar to track one.
            </div>
          )}
          {polymarketFeeds.map((feed) => {
            const cfg = (feed.extractionConfig || {}) as Record<string, unknown>;
            const paused = !!cfg.paused;
            const slug = (cfg.event_slug as string) || feed.url.split("/event/")?.[1]?.split(/[?#]/)?.[0] || "";
            const endDate = cfg.end_date as string | undefined;
            const isBusy = busy?.id === feed.id;
            return (
              <div key={feed.id} className="border border-border rounded-xl p-3 bg-secondary/20">
                <div className="flex items-start gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-semibold truncate">{feed.title}</div>
                    <div className="text-[11px] text-muted-foreground mt-0.5 flex items-center gap-2 flex-wrap">
                      <span>{fmtSchedule(cfg)}</span>
                      {paused && <span className="text-amber-700 dark:text-amber-400">· paused</span>}
                      {feed.excludeFromAll && <span>· hidden from All</span>}
                      {endDate && <span>· resolves {endDate.slice(0, 10)}</span>}
                    </div>
                    <div className="mt-1"><FeedSyncBadge feed={feed} /></div>
                  </div>
                  <a
                    href={`https://polymarket.com/event/${slug}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[11px] text-muted-foreground hover:text-primary inline-flex items-center gap-1 flex-shrink-0"
                    title="Open on Polymarket"
                  >
                    Open <ExternalLink className="w-3 h-3" />
                  </a>
                </div>

                <div className="mt-3 flex items-center gap-1 flex-wrap">
                  <button
                    onClick={() => handleRunNow(feed)}
                    disabled={isBusy}
                    className="px-2 py-1 text-xs rounded-lg hover:bg-secondary inline-flex items-center gap-1 text-foreground disabled:opacity-50"
                    title="Take a snapshot now"
                  >
                    {isBusy && busy?.action === "run" ? <Loader2 className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3" />}
                    Run now
                  </button>
                  <button
                    onClick={() => handleToggleExclude(feed)}
                    disabled={isBusy}
                    className="px-2 py-1 text-xs rounded-lg hover:bg-secondary inline-flex items-center gap-1 text-foreground disabled:opacity-50"
                    title={feed.excludeFromAll ? "Show in All view" : "Hide from All view"}
                  >
                    {isBusy && busy?.action === "exclude" ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : feed.excludeFromAll ? (
                      <Eye className="w-3 h-3" />
                    ) : (
                      <EyeOff className="w-3 h-3" />
                    )}
                    {feed.excludeFromAll ? "Show in All" : "Hide from All"}
                  </button>
                  <button
                    onClick={() => setEditFeed(feed)}
                    disabled={isBusy}
                    className="px-2 py-1 text-xs rounded-lg hover:bg-secondary inline-flex items-center gap-1 text-foreground disabled:opacity-50"
                    title="Edit settings"
                  >
                    <Pencil className="w-3 h-3" />
                    Edit
                  </button>
                  <div className="flex-1" />
                  <button
                    onClick={() => handleDelete(feed)}
                    disabled={isBusy}
                    className="px-2 py-1 text-xs rounded-lg hover:bg-destructive/10 inline-flex items-center gap-1 text-destructive disabled:opacity-50"
                    title="Delete this tracker (also deletes all snapshots + articles)"
                  >
                    {isBusy && busy?.action === "delete" ? <Loader2 className="w-3 h-3 animate-spin" /> : <Trash2 className="w-3 h-3" />}
                    Delete
                  </button>
                </div>

                <SourceFollowingControl feed={feed} onFeedsChanged={onFeedsChanged} />

                <FeedRecapPolicy feed={feed} onFeedsChanged={onFeedsChanged} className="mt-2" />

              </div>
            );
          })}
        </div>
      </div>

      {editFeed && (
        <AddPolymarketDialog
          open={!!editFeed}
          editFeed={editFeed}
          onClose={() => setEditFeed(null)}
          onAdded={() => {
            setEditFeed(null);
            onFeedsChanged();
          }}
        />
      )}
    </div></Modal>
  );
}
