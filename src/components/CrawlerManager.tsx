import { useSettingsSurface } from "./settings/SettingsSurface";
import { errorMessage } from "@/lib/errorMessage";
import { Modal } from "@/components/ui/modal";
import SourceFollowingControl from "@/components/SourceFollowingControl";
import { useState } from "react";
import { X, Pencil, Trash2, Loader2, Play, Globe, RefreshCw, Eye, EyeOff, PauseCircle } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { http } from "@/lib/http";
import { useToast } from "@/hooks/use-toast";
import { updateFeedSettings, deleteFeed } from "@/lib/api";
import AddCrawlerDialog from "./AddCrawlerDialog";
import FeedRecapPolicy from "@/components/FeedRecapPolicy";
import FeedSyncBadge from "@/components/FeedSyncBadge";
import CrawlerDataView from "@/components/CrawlerDataView";
import { formatScheduleConfig, type ScheduleConfig } from "@/components/SchedulePicker";
import type { Feed } from "@/types/rss";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  feeds: Feed[];
  onFeedsChanged: () => void;
  onArticlesChanged?: () => void;
}

/** Adapts raw extraction_config to a ScheduleConfig and delegates to the shared formatter */
function formatCrawlerSchedule(cfg: Record<string, unknown>): string {
  return formatScheduleConfig({
    frequency: ((cfg.frequency as string) || (cfg.schedule as string) || "daily") as ScheduleConfig["frequency"],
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

export default function CrawlerManager({ open, onOpenChange, feeds, onFeedsChanged, onArticlesChanged }: Props) {
  const surface = useSettingsSurface();
  const { toast } = useToast();
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [editFeed, setEditFeed] = useState<Feed | null>(null);
  const [togglingExcludeId, setTogglingExcludeId] = useState<string | null>(null);

  if (!open) return null;

  const crawlers = feeds.filter((f) => f.feedType === "crawler");

  const handleDelete = async (feed: Feed) => {
    if (!confirm(`Permanently delete "${feed.title}" and all its stored history (articles, episodes, transcripts, notes and source data)? This cannot be undone. To keep history, cancel and use “Stop following — keep history” instead.`)) return;
    setDeletingId(feed.id);
    try {
      // Articles (and crawler_data_points) CASCADE server-side — the explicit
      // articles pre-delete is no longer needed.
      await deleteFeed(feed.id);
      toast({ title: "Crawler deleted" });
      onFeedsChanged();
      onArticlesChanged?.();
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setDeletingId(null);
    }
  };

  const handleRunNow = async (feed: Feed) => {
    setRunningId(feed.id);
    try {
      // user_id is taken from the auth context server-side; force is forwarded
      // through the adapter wrapper. http throws ApiError on failure (caught below).
      const data = await http.post<{ status: string }>("/api/feeds/crawl", { feed_id: feed.id, force: true });
      const status = data?.status;
      if (status === "changed") {
        toast({ title: "Changes detected", description: "A new article has been created." });
        onArticlesChanged?.();
      } else if (status === "no_relevant_change" || status === "unchanged") {
        toast({ title: "No changes", description: "Nothing relevant changed on the page." });
      } else if (status === "initial_snapshot") {
        toast({ title: "Snapshot captured", description: "First snapshot taken. Future runs will compare against this." });
        onArticlesChanged?.();
      } else {
        toast({ title: "Crawl complete", description: `Status: ${status}` });
        onArticlesChanged?.();
      }
      onFeedsChanged();
    } catch (err: unknown) {
      toast({ title: "Crawl failed", description: errorMessage(err), variant: "destructive" });
    } finally {
      setRunningId(null);
    }
  };


  return (
    <>
      <Modal enabled={!surface.embedded} label="Web crawlers" onClose={() => onOpenChange(false)}><div className={surface.outer}>
        <div className={surface.inner("bg-background rounded-t-2xl sm:rounded-2xl w-full max-w-lg max-h-[80vh] flex flex-col safe-bottom shadow-xl")}>
          <div className="flex items-center justify-between px-5 py-4 border-b border-border flex-shrink-0">
            <div className="flex items-center gap-2.5">
              <Globe className="w-5 h-5 text-primary" />
              <h2 className="font-serif text-lg font-semibold">Web Crawlers</h2>
            </div>
            <button onClick={() => onOpenChange(false)} className="p-1 rounded-lg hover:bg-secondary transition-colors">
              <X className="w-5 h-5 text-muted-foreground" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-3">
            {crawlers.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-8">No crawlers yet</p>
            ) : (
              <div className="space-y-2">
                {crawlers.map((feed) => {
                    const cfg = feed.extractionConfig || {};
                  const schedule = (cfg.schedule as string) || "daily";
                  const prompt = (cfg.extraction_prompt as string) || "";
                  const isPaused = !!(cfg.paused as boolean);
                  return (
                    <div key={feed.id} className="border border-border rounded-xl p-3.5 space-y-2.5">
                      <div className="flex items-start gap-2">
                        <span className="text-lg flex-shrink-0 mt-0.5">🕷️</span>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium truncate">{feed.title}</p>
                          <p className="text-xs text-muted-foreground truncate">{feed.url}</p>
                          <div className="mt-1"><FeedSyncBadge feed={feed} /></div>
                        </div>
                        <div className="flex items-center gap-1 flex-shrink-0">
                          <button
                            onClick={() => handleRunNow(feed)}
                            disabled={!!runningId}
                            title="Run now"
                            className="p-1.5 rounded-lg hover:bg-secondary transition-colors text-primary disabled:opacity-50"
                          >
                            {runningId === feed.id
                              ? <Loader2 className="w-4 h-4 animate-spin" />
                              : <Play className="w-4 h-4" />}
                          </button>
                          <button
                            onClick={() => setEditFeed(feed)}
                            title="Edit"
                            className="p-1.5 rounded-lg hover:bg-secondary transition-colors"
                          >
                            <Pencil className="w-4 h-4 text-muted-foreground" />
                          </button>
                          <button
                            onClick={() => handleDelete(feed)}
                            disabled={deletingId === feed.id}
                            className="p-1.5 rounded-lg hover:bg-destructive/10 transition-colors"
                          >
                            {deletingId === feed.id
                              ? <Loader2 className="w-4 h-4 animate-spin" />
                              : <Trash2 className="w-4 h-4 text-destructive" />}
                          </button>
                        </div>
                      </div>
                      {prompt && (
                        <p className="text-xs text-muted-foreground bg-secondary/50 rounded-lg px-3 py-2 leading-relaxed line-clamp-2">
                          {prompt}
                        </p>
                      )}
                      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        {isPaused ? (
                          <PauseCircle className="w-3 h-3 text-muted-foreground" />
                        ) : (
                          <RefreshCw className="w-3 h-3" />
                        )}
                        <span className={isPaused ? "text-warning font-medium" : ""}>
                          {isPaused ? "Paused" : formatCrawlerSchedule(cfg)}
                        </span>
                        {!isPaused && feed.category && feed.category !== "Crawlers" && (
                          <>
                            <span>·</span>
                            <span>{feed.category}</span>
                          </>
                        )}
                      </div>
                      <div className="flex items-center gap-2 pt-1 border-t border-border/50">
                        {feed.excludeFromAll ? (
                          <EyeOff className="w-3 h-3 text-muted-foreground/60" />
                        ) : (
                          <Eye className="w-3 h-3 text-muted-foreground/60" />
                        )}
                        <span className="text-[11px] text-muted-foreground">Show in All Articles</span>
                        <Switch
                          checked={!feed.excludeFromAll}
                          onCheckedChange={async () => {
                            setTogglingExcludeId(feed.id);
                            try {
                              await updateFeedSettings(feed.id, { exclude_from_all: !feed.excludeFromAll });
                              toast({ title: !feed.excludeFromAll ? "Hidden from All Articles" : "Visible in All Articles" });
                              onFeedsChanged();
                            } catch (err: unknown) {
                              toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
                            } finally {
                              setTogglingExcludeId(null);
                            }
                          }}
                          disabled={togglingExcludeId === feed.id}
                          className="h-4 w-7 ml-auto"
                        />
                      </div>
                      <CrawlerDataView feed={feed} />
                      <SourceFollowingControl feed={feed} onFeedsChanged={onFeedsChanged} />
                      <FeedRecapPolicy feed={feed} onFeedsChanged={onFeedsChanged} />
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div></Modal>

      {editFeed && (
        <AddCrawlerDialog
          open={!!editFeed}
          onClose={() => setEditFeed(null)}
          onAdded={() => { onFeedsChanged(); setEditFeed(null); }}
          editFeed={editFeed}
        />
      )}
    </>
  );
}
