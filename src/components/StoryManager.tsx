import { useSettingsSurface } from "./settings/SettingsSurface";
import { errorMessage } from "@/lib/errorMessage";
import { Modal } from "@/components/ui/modal";
import { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { X, Pencil, Trash2, Check, Loader2, Archive, ArchiveRestore } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { updateStory, deleteStory } from "@/lib/storiesApi";
import { useToast } from "@/hooks/use-toast";
import type { Story } from "@/types/stories";
import StoryScheduleControl from './stories/StoryScheduleControl';

interface Props {
  selectedStory?: string | null;
  charts?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  stories: Story[];
  onStoriesChanged: () => void;
}

function StorySettingsLink({ story, charts }: { story: Story; charts?: boolean }) {
  const location = useLocation();
  const current = new URLSearchParams(location.search);
  const sameStory = current.get("story") === story.id;
  const tab = charts ? "metrics" : (sameStory && current.get("storyTab")) || "ai";
  const target = new URLSearchParams({ story: story.id, storyTab: tab });
  const metric = current.get("metric");
  if (sameStory && metric) target.set("metric", metric);
  return <Link className="text-sm font-medium underline" to={{ search: "?" + target, hash: sameStory ? location.hash : "" }}>{story.name}</Link>;
}

export default function StoryManager({ open, onOpenChange, stories, selectedStory, charts, onStoriesChanged }: Props) {
  const surface = useSettingsSurface();
  const { toast } = useToast();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editField, setEditField] = useState<"name" | "description">("name");
  const [editValue, setEditValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [archivingId, setArchivingId] = useState<string | null>(null);


  if (!open) return null;

  const startEdit = (story: Story, field: "name" | "description") => {
    setEditingId(story.id);
    setEditField(field);
    setEditValue(field === "name" ? story.name : story.description);
  };

  const saveEdit = async (storyId: string) => {
    if (editField === "name" && !editValue.trim()) return;
    setSaving(true);
    try {
      await updateStory(storyId, { [editField]: editValue.trim() });
      toast({ title: editField === "name" ? "Story renamed" : "Description updated" });
      setEditingId(null);
      onStoriesChanged();
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (story: Story) => {
    if (!confirm(`Delete "${story.name}"? This will remove the story and unlink all its articles.`)) return;
    setDeletingId(story.id);
    try {
      // Single transactional delete server-side (story + links + automations + chat + metrics + history)
      await deleteStory(story.id);
      toast({ title: "Story deleted", description: `"${story.name}" has been removed.` });
      onStoriesChanged();
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setDeletingId(null);
    }
  };

  const handleArchive = async (story: Story) => {
    const newArchived = !story.archived;
    setArchivingId(story.id);
    try {
      const updates: Parameters<typeof updateStory>[1] = { archived: newArchived };
      // Archived stories are excluded by the scheduler; retain the schedule for restore.
      await updateStory(story.id, updates);
      toast({ title: newArchived ? "Story archived" : "Story restored", description: newArchived ? "Monitoring stopped; history and schedule retained for restore." : `"${story.name}" is active again.` });
      onStoriesChanged();
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setArchivingId(null);
    }
  };

  return (
    <Modal enabled={!surface.embedded} label="Manage stories" onClose={() => onOpenChange(false)}><div className={surface.outer}>
      <div className={surface.inner("bg-background rounded-t-2xl sm:rounded-2xl w-full max-w-lg max-h-[80vh] flex flex-col safe-bottom")}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <h2 className="font-serif text-lg font-semibold">Manage Stories</h2>
          <button onClick={() => onOpenChange(false)} className="p-1 rounded-lg hover:bg-secondary transition-colors">
            <X className="w-5 h-5 text-muted-foreground" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-3">
          {stories.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-8">No stories yet</p>
          ) : (
            <div className="space-y-1">
              {stories.filter(s => !s.archived).sort((a,b) => Number(b.id === selectedStory) - Number(a.id === selectedStory)).map((story) => (
                <div key={story.id} className="flex flex-col gap-1 px-3 py-2.5 rounded-lg hover:bg-secondary/50 transition-colors group">
                  <div className="flex items-center gap-2">
                    {editingId === story.id ? (
                      <>
                        <span className="text-xs text-muted-foreground flex-shrink-0 w-14">{editField === "name" ? "Name:" : "Desc.:"}</span>
                        <Input
                          value={editValue}
                          onChange={(e) => setEditValue(e.target.value)}
                          className="flex-1 h-8 text-sm"
                          autoFocus
                          onKeyDown={(e) => { if (e.key === "Enter") saveEdit(story.id); if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setEditingId(null); } }}
                        />
                        <Button size="sm" variant="ghost" onClick={() => saveEdit(story.id)} disabled={saving}>
                          {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setEditingId(null)}>
                          <X className="w-3.5 h-3.5" />
                        </Button>
                      </>
                    ) : (
                      <>
                        <span className="text-sm flex-shrink-0">{story.icon}</span>
                        <div className="flex-1 min-w-0">
                          {surface.embedded ? <StorySettingsLink story={story} charts={charts} /> : <p className="text-sm font-medium truncate">{story.name}</p>}
                          <p className="text-xs text-muted-foreground truncate">
                            {story.description || "No description"}
                          </p>
                        </div>
                        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                          <Button size="sm" variant="ghost" onClick={() => startEdit(story, "name")} className="h-7 w-7 p-0" title="Rename">
                            <Pencil className="w-3.5 h-3.5 text-muted-foreground" />
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => handleArchive(story)} disabled={archivingId === story.id} className="h-7 w-7 p-0" title="Stop monitoring — keep history">
                            {archivingId === story.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Archive className="w-3.5 h-3.5 text-muted-foreground" />}
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => handleDelete(story)} disabled={deletingId === story.id} className="h-7 w-7 p-0" title="Delete">
                            {deletingId === story.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5 text-destructive" />}
                          </Button>
                        </div>
                      </>
                    )}
                  </div>
                  {editingId!==story.id&&<StoryScheduleControl key={`${story.id}:${story.configVersion}`} story={story} onChanged={onStoriesChanged}/>}
                </div>
              ))}

              {/* Archived stories */}
              {stories.some(s => s.archived) && (
                <div className="pt-3 mt-3 border-t border-border">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground px-1 mb-2">Archived</p>
                  {stories.filter(s => s.archived).map((story) => (
                    <div key={story.id} className="flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-secondary/50 transition-colors group opacity-60">
                      <span className="text-sm flex-shrink-0">{story.icon}</span>
                      <p className="text-sm font-medium truncate flex-1">{story.name}</p>
                      <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                        <Button size="sm" variant="ghost" onClick={() => handleArchive(story)} disabled={archivingId === story.id} className="h-7 w-7 p-0" title="Restore">
                          {archivingId === story.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArchiveRestore className="w-3.5 h-3.5 text-muted-foreground" />}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => handleDelete(story)} disabled={deletingId === story.id} className="h-7 w-7 p-0" title="Delete">
                          {deletingId === story.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5 text-destructive" />}
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div></Modal>
  );
}
