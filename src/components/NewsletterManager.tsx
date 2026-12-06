import SettingsSectionBody from "./settings/SettingsSectionBody";
import { errorMessage } from "@/lib/errorMessage";
import SourceFollowingControl from "@/components/SourceFollowingControl";
import { useState } from "react";
import { X, Pencil, Trash2, Check, Loader2, Copy, Eye, EyeOff } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { http } from "@/lib/http";
import { deleteFeed, updateFeedSettings } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import FeedRecapPolicy from "@/components/FeedRecapPolicy";
import FeedSyncBadge from "@/components/FeedSyncBadge";
import type { Feed } from "@/types/rss";

interface Props {
  feeds: Feed[];
  onFeedsChanged: () => void;
}

export default function NewsletterManager({ feeds, onFeedsChanged }: Props) {
  const { toast } = useToast();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editField, setEditField] = useState<"title" | "category">("title");
  const [editValue, setEditValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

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
      toast({ title: editField === "title" ? "Newsletter renamed" : "Category updated" });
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
      // Articles CASCADE server-side on feed delete — pre-delete no longer needed.
      await deleteFeed(feed.id);
      toast({ title: "Newsletter deleted", description: `${feed.title} has been removed.` });
      onFeedsChanged();
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setDeletingId(null);
    }
  };

  const handleCopy = async (address: string, feedId: string) => {
    await navigator.clipboard.writeText(address);
    setCopiedId(feedId);
    setTimeout(() => setCopiedId(null), 2000);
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

  return (
    <SettingsSectionBody>
      {feeds.length === 0 ? (
        <p className="text-sm text-muted-foreground text-center py-8">No newsletters yet</p>
      ) : (
        <div className="space-y-1">
          {feeds.map((feed) => (
            <div key={feed.id} className="flex flex-col gap-1 px-3 py-2.5 rounded-lg hover:bg-secondary/50 transition-colors">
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
                    <span className="text-sm flex-shrink-0">{feed.icon || "📧"}</span>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <p className="text-sm font-medium truncate">{feed.title}</p>
                        {feed.feedSubtype && (
                          <span className="text-[9px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded bg-primary/10 text-primary">{feed.feedSubtype}</span>
                        )}
                      </div>
                      {feed.newsletterAddress && (
                        <p className="text-[10px] text-muted-foreground truncate font-mono">{feed.newsletterAddress}</p>
                      )}
                      <div className="mt-0.5"><FeedSyncBadge feed={feed} /></div>
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                      {feed.newsletterAddress && (
                        <Button size="sm" variant="ghost" onClick={() => handleCopy(feed.newsletterAddress!, feed.id)} className="h-7 w-7 p-0" title="Copy email address">
                          {copiedId === feed.id ? <Check className="w-3.5 h-3.5 text-primary" /> : <Copy className="w-3.5 h-3.5 text-muted-foreground" />}
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" onClick={() => startEdit(feed, "title")} className="h-7 w-7 p-0" title="Rename">
                        <Pencil className="w-3.5 h-3.5 text-muted-foreground" />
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
                  <SourceFollowingControl feed={feed} onFeedsChanged={onFeedsChanged} />
                  <FeedRecapPolicy feed={feed} onFeedsChanged={onFeedsChanged} />
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </SettingsSectionBody>
  );
}
