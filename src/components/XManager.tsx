import { errorMessage } from "@/lib/errorMessage";
import { Modal } from "@/components/ui/modal";
import SourceFollowingControl from "@/components/SourceFollowingControl";
import XSourceControls from "@/components/XSourceControls";
import { useState } from "react";
import { X, Pencil, Trash2, Check, Loader2, Eye, EyeOff, RefreshCw, Newspaper } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { http } from "@/lib/http";
import { deleteFeed, syncXFeed, updateFeedSettings } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import FeedSyncBadge from "@/components/FeedSyncBadge";
import FeedRecapPolicy from "@/components/FeedRecapPolicy";
import type { Feed } from "@/types/rss";

const XLogo = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-4.714-6.231-5.401 6.231H2.748l7.73-8.835L1.254 2.25H8.08l4.259 5.632zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
  </svg>
);

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  feeds: Feed[];
  onFeedsChanged: () => void;
  /** Feed IDs included in custom recap mode (undefined = not in custom mode) */
  customRecapFeedIds?: string[] | null;
  onCustomRecapFeedIdsChange?: (ids: string[]) => void;
  showCustomRecapColumn?: boolean;
}

export default function XManager({ open, onOpenChange, feeds, onFeedsChanged, customRecapFeedIds, onCustomRecapFeedIdsChange, showCustomRecapColumn }: Props) {
  const { toast } = useToast();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [editQueryValue, setEditQueryValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [togglingExcludeId, setTogglingExcludeId] = useState<string | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);

  if (!open) return null;

  const startEdit = (feed: Feed) => {
    setEditingId(feed.id);
    setEditValue(feed.title);
    const isNews = feed.feedSubtype === "news" || feed.url.startsWith("x-news://");
    setEditQueryValue(isNews ? (feed.extractionConfig?.news_query || decodeURIComponent(feed.url.replace("x-news://", ""))) : "");
  };

  const saveEdit = async (feedId: string) => {
    if (!editValue.trim()) return;
    setSaving(true);
    try {
      const feed = feeds.find((f) => f.id === feedId);
      const isNewsFeed = feed && (feed.feedSubtype === "news" || feed.url.startsWith("x-news://"));
      const trimmedQuery = editQueryValue.trim();

      const updates: Record<string, unknown> = { title: editValue.trim() };

      if (isNewsFeed && trimmedQuery) {
        updates.url = `x-news://${encodeURIComponent(trimmedQuery)}`;
        // The old code rebuilt {...currentConfig, news_query} — a full replace
        // that dropped no keys — so the server-side jsonb || merge of a
        // single-key patch is equivalent (and preserves keys written by the
        // backend after the feed prop was snapshotted).
        updates.extraction_config_patch = { news_query: trimmedQuery };
      }

      await http.patch(`/api/feeds/${feedId}`, updates);
      toast({ title: isNewsFeed && trimmedQuery ? "Feed updated" : "Account renamed" });
      setEditingId(null);
      onFeedsChanged();
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (feed: Feed) => {
    if (!confirm(`Permanently delete "${feed.title}" and all its stored history (articles, episodes, transcripts, notes and source data)? This cannot be undone. To keep history, cancel and use “Stop following — keep history” instead.`)) return;
    setDeletingId(feed.id);
    try {
      // Articles have ON DELETE CASCADE on feed_id server-side — the old
      // explicit articles pre-delete is no longer needed.
      await deleteFeed(feed.id);
      toast({ title: "Account removed", description: `${feed.title} has been removed.` });
      onFeedsChanged();
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setDeletingId(null);
    }
  };

  const toggleExclude = async (feed: Feed) => {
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
  };

  const handleSync = async (feed: Feed) => {
    setSyncingId(feed.id);
    try {
      const isNewsFeed = feed.feedSubtype === "news" || feed.url.startsWith("x-news://");
      const data = await syncXFeed(feed.id, isNewsFeed ? "news" : undefined);
      if (data?.skipped) {
        toast({ title: "Sync skipped", description: data.reason || "Already checked or another sync is running." });
      } else if (data?.updated) {
        toast({ title: "Sync complete", description: `${data.inserted || 0} added, ${data.updated} updated for ${feed.title}.` });
        onFeedsChanged();
      } else if (data?.inserted === 0) {
        toast({ title: "Up to date", description: `No new ${isNewsFeed ? "articles" : "posts"} for ${feed.title}.` });
      } else {
        toast({ title: "Sync complete", description: `${data?.inserted ?? 0} new ${isNewsFeed ? "articles" : "posts"} added for ${feed.title}.` });
        onFeedsChanged();
      }
    } catch (err: unknown) {
      toast({ title: "Sync failed", description: errorMessage(err), variant: "destructive" });
    } finally {
      setSyncingId(null);
    }
  };

  const toggleCustomRecap = (feedId: string) => {
    if (!customRecapFeedIds || !onCustomRecapFeedIdsChange) return;
    const next = customRecapFeedIds.includes(feedId)
      ? customRecapFeedIds.filter((id) => id !== feedId)
      : [...customRecapFeedIds, feedId];
    onCustomRecapFeedIdsChange(next);
  };

  return (
    <Modal label="XManager" onClose={() => onOpenChange(false)}><div className="fixed inset-0 z-50 bg-foreground/40 backdrop-blur-sm flex items-end sm:items-center justify-center">
      <div className="bg-background rounded-t-2xl sm:rounded-2xl w-full max-w-lg max-h-[80vh] flex flex-col safe-bottom">
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <h2 className="font-serif text-lg font-semibold flex items-center gap-2">
            <XLogo className="w-4 h-4" /> Manage X Sources
          </h2>
          <button onClick={() => onOpenChange(false)} className="p-1 rounded-lg hover:bg-secondary transition-colors">
            <X className="w-5 h-5 text-muted-foreground" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-3">
          {feeds.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-8">No X sources yet</p>
          ) : (
            <div className="space-y-1">
              {feeds.map((feed) => {
                const isNewsFeed = feed.feedSubtype === "news" || feed.url.startsWith("x-news://");
                const newsQuery = feed.extractionConfig?.news_query || feed.url.replace("x-news://", "");
                const handle = isNewsFeed ? null : feed.url.replace("x://@", "@");
                const inCustomRecap = customRecapFeedIds?.includes(feed.id) ?? false;
                return (
                  <div key={feed.id} className="flex flex-col gap-1 px-3 py-2.5 rounded-lg hover:bg-secondary/50 transition-colors group">
                    <div className="flex items-center gap-2">
                      {editingId === feed.id ? (
                        <div className="flex-1 flex flex-col gap-1.5">
                          <div className="flex items-center gap-1">
                            <Input
                              value={editValue}
                              onChange={(e) => setEditValue(e.target.value)}
                              className="flex-1 h-8 text-sm"
                              placeholder="Feed name"
                              autoFocus
                              onKeyDown={(e) => { if (e.key === "Enter") saveEdit(feed.id); if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setEditingId(null); } }}
                            />
                            <Button size="sm" variant="ghost" onClick={() => saveEdit(feed.id)} disabled={saving} className="h-8 w-8 p-0">
                              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => setEditingId(null)} className="h-8 w-8 p-0">
                              <X className="w-3.5 h-3.5" />
                            </Button>
                          </div>
                          {isNewsFeed && (
                            <Input
                              value={editQueryValue}
                              onChange={(e) => setEditQueryValue(e.target.value)}
                              className="h-8 text-sm font-mono"
                              placeholder="Search query"
                              onKeyDown={(e) => { if (e.key === "Enter") saveEdit(feed.id); if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setEditingId(null); } }}
                            />
                          )}
                        </div>
                      ) : (
                        <>
                          {isNewsFeed
                            ? <Newspaper className="w-3.5 h-3.5 flex-shrink-0 text-muted-foreground" />
                            : <span className="text-sm font-bold flex-shrink-0 leading-none">𝕏</span>
                          }
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-medium truncate">{feed.title}</p>
                            {isNewsFeed
                              ? <p className="text-[10px] text-muted-foreground font-mono truncate">{decodeURIComponent(newsQuery)}</p>
                              : <p className="text-[10px] text-muted-foreground truncate">{handle}</p>
                            }
                            <div className="mt-0.5"><FeedSyncBadge feed={feed} /></div>
                          </div>
                          <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                            <Button size="sm" variant="ghost" onClick={() => handleSync(feed)} disabled={syncingId === feed.id} className="h-7 w-7 p-0" title="Sync now">
                              {syncingId === feed.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5 text-muted-foreground" />}
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => startEdit(feed)} className="h-7 w-7 p-0" title="Rename">
                              <Pencil className="w-3.5 h-3.5 text-muted-foreground" />
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => handleDelete(feed)} disabled={deletingId === feed.id} className="h-7 w-7 p-0">
                              {deletingId === feed.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5 text-destructive" />}
                            </Button>
                          </div>
                        </>
                      )}
                    </div>

                    {editingId !== feed.id && (
                      <div className="flex flex-col gap-1.5 ml-5 mt-0.5">
                        <div className="flex items-center gap-2">
                          {feed.excludeFromAll ? (
                            <EyeOff className="w-3 h-3 text-muted-foreground/60" />
                          ) : (
                            <Eye className="w-3 h-3 text-muted-foreground/60" />
                          )}
                          <span className="text-[11px] text-muted-foreground">Show in All Articles</span>
                          <Switch
                            checked={!feed.excludeFromAll}
                            onCheckedChange={() => toggleExclude(feed)}
                            disabled={togglingExcludeId === feed.id}
                            className="h-4 w-7 ml-auto"
                          />
                        </div>

                        <SourceFollowingControl feed={feed} onFeedsChanged={onFeedsChanged} />

                        <XSourceControls feed={feed} onFeedsChanged={onFeedsChanged} />

                        <FeedRecapPolicy feed={feed} onFeedsChanged={onFeedsChanged} />

                        {showCustomRecapColumn && (
                          <div className="flex items-center gap-2">
                            <span className="text-[11px] w-3 text-center flex-shrink-0">📰</span>
                            <span className="text-[11px] text-muted-foreground">Include in custom X selection</span>
                            <Switch
                              checked={inCustomRecap}
                              onCheckedChange={() => toggleCustomRecap(feed.id)}
                              className="h-4 w-7 ml-auto"
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div></Modal>
  );
}
