import { errorMessage } from "@/lib/errorMessage";
import { Modal } from "@/components/ui/modal";
import SettingsSectionBody from "./settings/SettingsSectionBody";
import SettingsSectionHeader from "./settings/SettingsSectionHeader";
import { useSettingsSurface } from "./settings/SettingsSurface";
import { useState } from "react";
import { X, Pencil, Trash2, Check, Loader2, Tag, Plus } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { http } from "@/lib/http";
import { getCurrentUser } from "@/lib/auth";
import { useToast } from "@/hooks/use-toast";
import type { Tag as TagType } from "@/types/rss";
import SettingsBackButton from './SettingsBackButton';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onBack?: () => void;
  tags: TagType[];
  onTagsChanged: () => void;
}

export default function TagManager({ open, onOpenChange, onBack, tags, onTagsChanged }: Props) {
  const surface = useSettingsSurface();
  const { toast } = useToast();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [newTagName, setNewTagName] = useState("");
  const [creating, setCreating] = useState(false);

  if (!open) return null;

  const startEdit = (tag: TagType) => {
    setEditingId(tag.id);
    setEditValue(tag.name);
  };

  const saveEdit = async (tagId: string) => {
    if (!editValue.trim()) return;
    setSaving(true);
    try {
      await http.patch(`/api/tags/${tagId}`, { name: editValue.trim() });
      toast({ title: "Tag renamed" });
      setEditingId(null);
      onTagsChanged();
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (tag: TagType) => {
    if (!confirm(`Delete tag "${tag.name}"? It will be removed from all articles.`)) return;
    setDeletingId(tag.id);
    try {
      // article_tags rows are removed server-side via ON DELETE CASCADE.
      await http.del(`/api/tags/${tag.id}`);
      toast({ title: "Tag deleted", description: `"${tag.name}" has been removed.` });
      onTagsChanged();
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setDeletingId(null);
    }
  };

  const handleCreate = async () => {
    const name = newTagName.trim();
    if (!name) return;
    setCreating(true);
    try {
      const user = getCurrentUser();
      if (!user) throw new Error("Not authenticated");
      // No color sent — the DB default applies, like the old direct insert.
      // (createTagInDb is NOT used here: it assigns a random color.)
      await http.post("/api/tags", { name });
      toast({ title: "Tag created", description: `#${name} added.` });
      setNewTagName("");
      onTagsChanged();
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setCreating(false);
    }
  };

  return (
    <Modal label="Tags" onClose={() => onOpenChange(false)} enabled={!surface.embedded}><div className={surface.outer}>
      <div className={surface.inner("bg-background rounded-t-2xl sm:rounded-2xl w-full max-w-lg max-h-[80vh] flex flex-col safe-bottom")}>
        <SettingsSectionHeader title="Tags" onBack={onBack} onClose={() => onOpenChange(false)} />

        {/* New tag input */}
        <div className="px-4 py-3 border-b border-border">
          <div className="flex items-center gap-2">
            <Input
              placeholder="New tag name…"
              value={newTagName}
              onChange={(e) => setNewTagName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") handleCreate(); }}
              className="flex-1 h-9 text-sm"
            />
            <Button size="sm" onClick={handleCreate} disabled={creating || !newTagName.trim()} className="gap-1.5">
              {creating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
              Add
            </Button>
          </div>
        </div>

        <SettingsSectionBody>
          {tags.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-8">No tags yet — create one above</p>
          ) : (
            <div className="space-y-1">
              {tags.map((tag) => (
                <div key={tag.id} className="flex items-center gap-2 px-3 py-2.5 rounded-lg hover:bg-secondary/50 transition-colors group">
                  {editingId === tag.id ? (
                    <>
                      <span
                        className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                        style={{ backgroundColor: tag.color || "hsl(175, 50%, 38%)" }}
                      />
                      <Input
                        value={editValue}
                        onChange={(e) => setEditValue(e.target.value)}
                        className="flex-1 h-8 text-sm"
                        autoFocus
                        onKeyDown={(e) => { if (e.key === "Enter") saveEdit(tag.id); if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setEditingId(null); } }}
                      />
                      <Button size="sm" variant="ghost" onClick={() => saveEdit(tag.id)} disabled={saving}>
                        {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setEditingId(null)}>
                        <X className="w-3.5 h-3.5" />
                      </Button>
                    </>
                  ) : (
                    <>
                      <span
                        className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                        style={{ backgroundColor: tag.color || "hsl(175, 50%, 38%)" }}
                      />
                      <span className="flex-1 text-sm font-medium truncate">#{tag.name}</span>
                      <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                        <Button size="sm" variant="ghost" onClick={() => startEdit(tag)} className="h-7 w-7 p-0" title="Rename">
                          <Pencil className="w-3.5 h-3.5 text-muted-foreground" />
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => handleDelete(tag)} disabled={deletingId === tag.id} className="h-7 w-7 p-0">
                          {deletingId === tag.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5 text-destructive" />}
                        </Button>
                      </div>
                    </>
                  )}
                </div>
              ))}
            </div>
          )}
        </SettingsSectionBody>
      </div>
    </div></Modal>
  );
}
