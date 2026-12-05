import { useSettingsSurface } from "./settings/SettingsSurface";
import { errorMessage } from "@/lib/errorMessage";
import SourceFollowingControl from "@/components/SourceFollowingControl";
import { useState, useEffect } from "react";
import { Modal } from "@/components/ui/modal";
import { X, Pencil, Trash2, Check, Loader2, FolderPen, Eye, EyeOff, RefreshCw, ShieldAlert } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { http } from "@/lib/http";
import { deleteFeed, updateFeedSettings, patchExtractionConfig, syncFeed } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import FeedRecapPolicy from "@/components/FeedRecapPolicy";
import FeedAdvancedSettings from "@/components/FeedAdvancedSettings";
import FeedSyncBadge from "@/components/FeedSyncBadge";
import type { Feed } from "@/types/rss";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  feeds: Feed[];
  onFeedsChanged: () => void;
}

export default function FeedManager({ open, onOpenChange, feeds, onFeedsChanged }: Props) {
  const surface = useSettingsSurface();
  const { toast } = useToast();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editField, setEditField] = useState<"title" | "category">("title");
  const [editValue, setEditValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [proxyTogglingId, setProxyTogglingId] = useState<string | null>(null);
  const [hasBrightDataKey, setHasBrightDataKey] = useState<boolean | null>(null);

  useEffect(() => {
    if (!open) return;
    setHasBrightDataKey(null);
    http.get<{ api_keys?: Record<string, unknown> }>("/api/auth/api-keys")
      .then((data) => setHasBrightDataKey(typeof data.api_keys?.brightdata === "string" && !!String(data.api_keys.brightdata).trim()))
      .catch(() => setHasBrightDataKey(false));
  }, [open]);


  if (!open) return null;

  // Only show RSS/web feeds — every other source type has its own manager.
  // Bookmarks (url 'bookmarks://*') are also a separate manager even though
  // they share feed_type='rss' for legacy reasons. The synthetic "🌐 Web
  // Discovery" feed (feed_type='web', url='web-discovery://auto') is a
  // passive bucket for story-enrichment search hits — auto-created server-side,
  // not user-managed, so it has no settings to expose.
  const rssFeeds = feeds.filter(f =>
    f.feedType !== "agent_news" &&
    f.feedType !== "newsletter" &&
    f.feedType !== "youtube" &&
    f.feedType !== "podcast" &&
    f.feedType !== "publication" &&
    f.feedType !== "crawler" &&
    f.feedType !== "x" &&
    f.feedType !== "polymarket" &&
    f.feedType !== "notes" &&
    f.feedType !== "web" &&
    !f.url?.startsWith("bookmarks://") &&
    !f.url?.startsWith("web-discovery://") &&
    !f.url?.includes("feeds.finance.yahoo.com")
  );

  const startEdit = (feed: Feed, field: "title" | "category") => {
    setEditingId(feed.id);
    setEditField(field);
    setEditValue(field === "title" ? feed.title : feed.category);
  };

  const saveEdit = async (feedId: string) => {
    if (!editValue.trim()) return;
    setSaving(true);
    try {
      const update = editField === "title" ? { title: editValue.trim() } : { category: editValue.trim() };
      await http.patch(`/api/feeds/${feedId}`, update);
      toast({ title: editField === "title" ? "Feed renamed" : "Category updated" });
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
      // Articles CASCADE server-side on feed deletion — the old explicit
      // articles pre-delete via the shim is no longer needed.
      await deleteFeed(feed.id);
      toast({ title: "Feed deleted", description: `${feed.title} and its articles have been removed.` });
      onFeedsChanged();
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setDeletingId(null);
    }
  };

  const retryFeed = async (feed: Feed) => {
    setRetryingId(feed.id);
    try {
      // Server-side reset on feed_sync_status — replaces the old client-side
      // JSONB key-stripping of extraction_config.
      await http.post(`/api/feeds/${feed.id}/reset-sync-status`);
      const result = await syncFeed(feed.id);
      toast({
        title: "Feed checked",
        description: `${result.inserted} new article${result.inserted === 1 ? "" : "s"}; automatic error backoff cleared.`,
      });
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setRetryingId(null);
      onFeedsChanged();
    }
  };


  const toggleExclude = async (feed: Feed) => {
    setTogglingId(feed.id);
    try {
      await updateFeedSettings(feed.id, { exclude_from_all: !feed.excludeFromAll });
      toast({ title: !feed.excludeFromAll ? "Hidden from All Articles" : "Visible in All Articles" });
      onFeedsChanged();
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setTogglingId(null);
    }
  };

  const toggleProxy = async (feed: Feed) => {
    const cfg = (feed.extractionConfig || {}) as Record<string, unknown>;
    // "on" means proxy via Bright Data (the standard). Legacy fetch_via_firecrawl
    // is also treated as on. Toggling off drops every proxy-related key.
    const isOn = cfg.fetch_via === "brightdata" || cfg.fetch_via === "firecrawl" || cfg.fetch_via_firecrawl === true;
    const next = !isOn;
    if (next && hasBrightDataKey !== true) {
      toast({
        title: "Bright Data key required",
        description: "Add your personal key in Settings → Connections → Provider keys before enabling proxy fetch.",
        variant: "destructive",
      });
      return;
    }
    setProxyTogglingId(feed.id);
    try {
      const patch: Record<string, unknown> = next
        ? {
            fetch_via: "brightdata",
            fetch_via_firecrawl: null, // clear legacy flag
            min_hours_between_syncs: typeof cfg.min_hours_between_syncs === "number" ? cfg.min_hours_between_syncs : 24,
          }
        : { fetch_via: null, fetch_via_firecrawl: null, min_hours_between_syncs: null };
      await patchExtractionConfig(feed.id, patch);
      toast({
        title: next ? "Proxy fetch enabled" : "Proxy fetch disabled",
        description: next ? "Polls every 24h via Bright Data; images rehosted to GCS." : "Reverted to hourly direct fetch.",
      });
      onFeedsChanged();
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setProxyTogglingId(null);
    }
  };

  return (
    <Modal enabled={!surface.embedded} label="Feeds" onClose={() => onOpenChange(false)}><div className={surface.outer}>
      <div className={surface.inner("bg-background rounded-t-2xl sm:rounded-2xl w-full max-w-lg max-h-[80vh] flex flex-col safe-bottom")}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <h2 className="font-serif text-lg font-semibold">Manage Feeds</h2>
          <button onClick={() => onOpenChange(false)} className="p-1 rounded-lg hover:bg-secondary transition-colors">
            <X className="w-5 h-5 text-muted-foreground" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-3">
          {rssFeeds.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-8">No feeds yet</p>
          ) : (
            <div className="space-y-1">
              {rssFeeds.map((feed) => (
                <div key={feed.id} className="flex flex-col gap-1 px-3 py-2.5 rounded-lg hover:bg-secondary/50 transition-colors group">
                  <div className="flex items-center gap-2">
                    {editingId === feed.id ? (
                      <>
                        <span className="text-xs text-muted-foreground flex-shrink-0 w-14">{editField === "title" ? "Name:" : "Cat.:"}</span>
                        <Input
                          value={editValue}
                          onChange={(e) => setEditValue(e.target.value)}
                          className="flex-1 h-8 text-sm"
                          autoFocus
                          onKeyDown={(e) => { if (e.key === "Enter") saveEdit(feed.id); if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setEditingId(null); } }}
                        />
                        <Button size="sm" variant="ghost" onClick={() => saveEdit(feed.id)} disabled={saving}>
                          {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setEditingId(null)}>
                          <X className="w-3.5 h-3.5" />
                        </Button>
                      </>
                    ) : (
                      <>
                        <span className="text-sm flex-shrink-0">{feed.icon}</span>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium truncate">{feed.title}</p>
                          <p className="text-[10px] text-muted-foreground truncate">
                            {feed.category && <span className="text-primary/70">{feed.category}</span>}
                            {feed.category && " · "}
                            {feed.url.startsWith("web-discovery://") ? "Auto-discovered articles" : feed.url}
                          </p>
                          <div className="flex items-center gap-2 mt-0.5">
                            <FeedSyncBadge feed={feed} />
                            {(() => {
                              const errors = feed.syncStatus?.consecutive_errors || 0;
                              if (errors < 3) return null;
                              return (
                                <button
                                  onClick={(e) => { e.stopPropagation(); retryFeed(feed); }}
                                  disabled={retryingId === feed.id}
                                  className="text-[10px] text-primary hover:underline flex items-center gap-0.5"
                                >
                                  {retryingId === feed.id ? <Loader2 className="w-2.5 h-2.5 animate-spin" /> : <RefreshCw className="w-2.5 h-2.5" />}
                                  Retry
                                </button>
                              );
                            })()}
                          </div>
                        </div>
                        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                          <Button size="sm" variant="ghost" onClick={() => startEdit(feed, "title")} className="h-7 w-7 p-0" title="Rename">
                            <Pencil className="w-3.5 h-3.5 text-muted-foreground" />
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => startEdit(feed, "category")} className="h-7 w-7 p-0" title="Edit category">
                            <FolderPen className="w-3.5 h-3.5 text-muted-foreground" />
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => handleDelete(feed)} disabled={deletingId === feed.id} className="h-7 w-7 p-0">
                            {deletingId === feed.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5 text-destructive" />}
                          </Button>
                        </div>
                      </>
                    )}
                  </div>
                  {/* Feed settings row */}
                  {editingId !== feed.id && (
                    <div className="flex flex-col gap-1 ml-6 mt-0.5">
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
                          disabled={togglingId === feed.id}
                          className="h-4 w-7 ml-auto"
                        />
                      </div>
                      {(() => {
                        const cfg = feed.extractionConfig || {};
                        const provider = cfg.fetch_via === "brightdata" || cfg.fetch_via === "firecrawl"
                          ? cfg.fetch_via
                          : cfg.fetch_via_firecrawl ? "firecrawl" : null;
                        const enabled = provider !== null;
                        return (
                          <div className="flex items-center gap-2">
                            <ShieldAlert className={`w-3 h-3 ${enabled ? "text-amber-500" : "text-muted-foreground/60"}`} />
                            <span className="text-[11px] text-muted-foreground">
                              Proxy fetch (Bright Data)
                              {enabled && (
                                <span className="ml-1 text-muted-foreground/70">
                                  · every {cfg.min_hours_between_syncs || 24}h
                                  {provider === "firecrawl" && <span className="text-amber-600/80"> · legacy: Firecrawl</span>}
                                </span>
                              )}
                              {!enabled && hasBrightDataKey === false && (
                                <span className="ml-1 text-amber-600">· personal key required</span>
                              )}
                            </span>
                            <Switch
                              checked={enabled}
                              onCheckedChange={() => toggleProxy(feed)}
                              disabled={proxyTogglingId === feed.id || (!enabled && hasBrightDataKey !== true)}
                              className="h-4 w-7 ml-auto"
                            />
                          </div>
                        );
                      })()}
                      <SourceFollowingControl feed={feed} onFeedsChanged={onFeedsChanged} />
                      <FeedRecapPolicy feed={feed} onFeedsChanged={onFeedsChanged} />
                      <FeedAdvancedSettings feed={feed} onFeedsChanged={onFeedsChanged} />
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div></Modal>
  );
}
