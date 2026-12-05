import { useSettingsSurface } from "./settings/SettingsSurface";
import { errorMessage } from "@/lib/errorMessage";
import { Modal } from "@/components/ui/modal";
import SourceFollowingControl from "@/components/SourceFollowingControl";
import { useState } from "react";
import { X, Pencil, Trash2, Check, Loader2, Youtube, Sparkles, Eye, EyeOff } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { http } from "@/lib/http";
import { deleteFeed, updateFeedSettings, patchExtractionConfig } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import FeedRecapPolicy from "@/components/FeedRecapPolicy";
import FeedSyncBadge from "@/components/FeedSyncBadge";
import type { Feed } from "@/types/rss";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  feeds: Feed[];
  onFeedsChanged: () => void;
}

export default function YouTubeManager({ open, onOpenChange, feeds, onFeedsChanged }: Props) {
  const surface = useSettingsSurface();
  const { toast } = useToast();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [togglingAiId, setTogglingAiId] = useState<string | null>(null);
  const [togglingExcludeId, setTogglingExcludeId] = useState<string | null>(null);

  if (!open) return null;

  const startEdit = (feed: Feed) => {
    setEditingId(feed.id);
    setEditValue(feed.title);
  };

  const saveEdit = async (feedId: string) => {
    if (!editValue.trim()) return;
    setSaving(true);
    try {
      await http.patch(`/api/feeds/${feedId}`, { title: editValue.trim() });
      toast({ title: "Channel renamed" });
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
      // Articles CASCADE server-side on feed delete — no pre-delete needed.
      await deleteFeed(feed.id);
      toast({ title: "Channel deleted", description: `${feed.title} has been removed.` });
      onFeedsChanged();
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setDeletingId(null);
    }
  };

  const toggleAiSummary = async (feed: Feed) => {
    setTogglingAiId(feed.id);
    try {
      const currentConfig = (feed.extractionConfig || {}) as Record<string, unknown>;
      const newEnabled = !currentConfig.ai_summary_enabled;
      // The old code rebuilt {...currentConfig, ai_summary_enabled} — a pure
      // merge that drops no keys, so the server-side jsonb || patch is exactly
      // equivalent (and race-free).
      await patchExtractionConfig(feed.id, { ai_summary_enabled: newEnabled });
      toast({ title: newEnabled ? "Automatic video summaries enabled" : "Automatic video summaries disabled" });
      onFeedsChanged();
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setTogglingAiId(null);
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

  return (
    <Modal enabled={!surface.embedded} label="YouTube channels" onClose={() => onOpenChange(false)}><div className={surface.outer}>
      <div className={surface.inner("bg-background rounded-t-2xl sm:rounded-2xl w-full max-w-lg max-h-[80vh] flex flex-col safe-bottom")}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <div>
            <h2 className="font-serif text-lg font-semibold flex items-center gap-2">
              <Youtube className="w-4 h-4 text-destructive" /> Manage YouTube Channels
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">Video summary automation; completed summaries can power scheduled news recaps and dedicated Episode Briefs.</p>
          </div>
          <button onClick={() => onOpenChange(false)} className="p-1 rounded-lg hover:bg-secondary transition-colors">
            <X className="w-5 h-5 text-muted-foreground" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-3">
          {feeds.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-8">No YouTube channels yet</p>
          ) : (
            <div className="space-y-1">
              {feeds.map((feed) => (
                <div key={feed.id} className="flex flex-col gap-1 px-3 py-2.5 rounded-lg hover:bg-secondary/50 transition-colors group">
                  <div className="flex items-center gap-2">
                    {editingId === feed.id ? (
                      <>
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
                        <span className="text-sm flex-shrink-0">🎬</span>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium truncate">{feed.title}</p>
                          <p className="text-[10px] text-muted-foreground truncate">
                            {feed.url.replace("youtube://", "")}
                          </p>
                          <div className="mt-0.5"><FeedSyncBadge feed={feed} /></div>
                        </div>
                        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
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
                    <div className="flex flex-col gap-1.5 ml-6 mt-0.5">
                      <div className="flex items-center gap-2">
                        <Sparkles className="w-3 h-3 text-primary/70" />
                        <div className="flex-1 min-w-0">
                          <p className="text-[11px] text-foreground/90">Auto-summarize latest video</p>
                          <p className="text-[10px] text-muted-foreground">Makes the summary available to news recaps and Episode Briefs</p>
                        </div>
                        <Switch
                          checked={!!feed.extractionConfig?.ai_summary_enabled}
                          onCheckedChange={() => toggleAiSummary(feed)}
                          disabled={togglingAiId === feed.id}
                          className="h-4 w-7 ml-auto"
                        />
                      </div>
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
                      <FeedRecapPolicy feed={feed} onFeedsChanged={onFeedsChanged} />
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
