import { useSettingsSurface } from "./settings/SettingsSurface";
import { errorMessage } from "@/lib/errorMessage";
import { Modal } from "@/components/ui/modal";
import { useEffect, useState } from "react";
import { X, Pencil, Trash2, Check, Loader2, Eye, EyeOff, NotebookPen, FolderX } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { http } from "@/lib/http";
import { useToast } from "@/hooks/use-toast";
import { updateFeedSettings } from "@/lib/api";
import FeedRecapPolicy from "@/components/FeedRecapPolicy";
import {
  getNoteFoldersWithCounts,
  renameNoteFolder,
  deleteNoteFolder,
} from "@/lib/notesApi";
import type { Feed } from "@/types/rss";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  feeds: Feed[];
  onFeedsChanged: () => void;
  onArticlesChanged?: () => void;
}

// Notes are modelled as a single feed (feed_type='notes', url='notes://local')
// per user. Notes are articles inside that feed grouped by `note_folder`. This
// modal manages the feed's settings (rename + show-in-All toggle) and the set
// of folders (rename / delete).

export default function NotesManager({ open, onOpenChange, feeds, onFeedsChanged, onArticlesChanged }: Props) {
  const surface = useSettingsSurface();
  const { toast } = useToast();
  const notesFeed = feeds.find((f) => f.feedType === "notes") || null;

  const [folders, setFolders] = useState<{ folder: string; count: number }[]>([]);
  const [loading, setLoading] = useState(false);
  const [editingFolder, setEditingFolder] = useState<string | null>(null);
  const [editingFeedTitle, setEditingFeedTitle] = useState(false);
  const [editValue, setEditValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !notesFeed) return;
    setLoading(true);
    getNoteFoldersWithCounts(notesFeed.id)
      .then(setFolders)
      .catch((e) => toast({ title: "Error", description: e.message, variant: "destructive" }))
      .finally(() => setLoading(false));
  }, [open, notesFeed, toast]);

  if (!open) return null;

  const reloadFolders = async () => {
    if (!notesFeed) return;
    try {
      setFolders(await getNoteFoldersWithCounts(notesFeed.id));
    } catch (e: unknown) {
      toast({ title: "Error", description: errorMessage(e), variant: "destructive" });
    }
  };

  const startEditFeed = () => {
    if (!notesFeed) return;
    setEditingFeedTitle(true);
    setEditValue(notesFeed.title);
  };

  const saveEditFeed = async () => {
    if (!notesFeed || !editValue.trim()) return;
    setSaving(true);
    try {
      await http.patch(`/api/feeds/${notesFeed.id}`, { title: editValue.trim() });
      toast({ title: "Renamed" });
      setEditingFeedTitle(false);
      onFeedsChanged();
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const toggleExclude = async () => {
    if (!notesFeed) return;
    setSaving(true);
    try {
      await updateFeedSettings(notesFeed.id, { exclude_from_all: !notesFeed.excludeFromAll });
      toast({ title: !notesFeed.excludeFromAll ? "Hidden from All Articles" : "Visible in All Articles" });
      onFeedsChanged();
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const startEditFolder = (folder: string) => {
    setEditingFolder(folder);
    setEditValue(folder);
  };

  const saveEditFolder = async (oldName: string) => {
    if (!notesFeed || !editValue.trim() || editValue.trim() === oldName) {
      setEditingFolder(null);
      return;
    }
    setSaving(true);
    try {
      await renameNoteFolder(notesFeed.id, oldName, editValue.trim());
      toast({ title: "Folder renamed" });
      setEditingFolder(null);
      await reloadFolders();
      onArticlesChanged?.();
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteFolder = async (folder: string, count: number, deleteNotes: boolean) => {
    if (!notesFeed) return;
    const verb = deleteNotes ? `delete ${count} note${count === 1 ? "" : "s"}` : "unfile";
    if (!confirm(`This will ${verb} in "${folder}". Continue?`)) return;
    setBusy(folder);
    try {
      await deleteNoteFolder(notesFeed.id, folder, deleteNotes);
      toast({ title: deleteNotes ? "Folder and notes deleted" : "Folder cleared (notes unfiled)" });
      await reloadFolders();
      onArticlesChanged?.();
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal enabled={!surface.embedded} label="Notes" onClose={() => onOpenChange(false)}><div className={surface.outer}>
      <div className={surface.inner("bg-background rounded-t-2xl sm:rounded-2xl w-full max-w-lg max-h-[80vh] flex flex-col safe-bottom")}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <h2 className="font-serif text-lg font-semibold flex items-center gap-2">
            <NotebookPen className="w-4 h-4" /> Manage Notes
            <span className="text-xs text-muted-foreground font-normal">
              {folders.length} folder{folders.length === 1 ? "" : "s"}
            </span>
          </h2>
          <button onClick={() => onOpenChange(false)} className="p-1 rounded-lg hover:bg-secondary transition-colors">
            <X className="w-5 h-5 text-muted-foreground" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-3">
          {!notesFeed ? (
            <p className="text-sm text-muted-foreground text-center py-8">
              You don't have a Notes feed yet. Use <span className="font-medium">+ New Note</span> in the sidebar to create one.
            </p>
          ) : (
            <>
              {/* Feed-level settings */}
              <div className="rounded-xl border border-border p-3 bg-secondary/20 space-y-2">
                <div className="flex items-center gap-2">
                  <span className="text-sm flex-shrink-0">📝</span>
                  {editingFeedTitle ? (
                    <>
                      <Input
                        value={editValue}
                        onChange={(e) => setEditValue(e.target.value)}
                        className="flex-1 h-8 text-sm"
                        autoFocus
                        onKeyDown={(e) => { if (e.key === "Enter") saveEditFeed(); if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setEditingFeedTitle(false); } }}
                      />
                      <Button size="sm" variant="ghost" onClick={saveEditFeed} disabled={saving} className="h-7 w-7 p-0">
                        {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setEditingFeedTitle(false)} className="h-7 w-7 p-0">
                        <X className="w-3.5 h-3.5" />
                      </Button>
                    </>
                  ) : (
                    <>
                      <p className="text-sm font-medium flex-1 truncate">{notesFeed.title}</p>
                      <Button size="sm" variant="ghost" onClick={startEditFeed} className="h-7 w-7 p-0" title="Rename">
                        <Pencil className="w-3.5 h-3.5 text-muted-foreground" />
                      </Button>
                    </>
                  )}
                </div>
                <label className="flex items-center gap-2 text-[11px] text-muted-foreground">
                  {notesFeed.excludeFromAll ? (
                    <EyeOff className="w-3 h-3 text-muted-foreground/60" />
                  ) : (
                    <Eye className="w-3 h-3 text-muted-foreground/60" />
                  )}
                  <span>Show in All Articles</span>
                  <Switch
                    checked={!notesFeed.excludeFromAll}
                    onCheckedChange={toggleExclude}
                    disabled={saving}
                    className="h-4 w-7 ml-auto"
                  />
                </label>
                <FeedRecapPolicy feed={notesFeed} onFeedsChanged={onFeedsChanged} />
              </div>

              {/* Folders */}
              <div className="space-y-1">
                <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground px-1">Folders</p>
                {loading ? (
                  <div className="flex justify-center py-6">
                    <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
                  </div>
                ) : folders.length === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-6">No folders yet — create a note in a folder to add one.</p>
                ) : (
                  folders.map(({ folder, count }) => (
                    <div key={folder} className="flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-secondary/50 group">
                      {editingFolder === folder ? (
                        <>
                          <Input
                            value={editValue}
                            onChange={(e) => setEditValue(e.target.value)}
                            className="flex-1 h-8 text-sm"
                            autoFocus
                            onKeyDown={(e) => { if (e.key === "Enter") saveEditFolder(folder); if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setEditingFolder(null); } }}
                          />
                          <Button size="sm" variant="ghost" onClick={() => saveEditFolder(folder)} disabled={saving} className="h-7 w-7 p-0">
                            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setEditingFolder(null)} className="h-7 w-7 p-0">
                            <X className="w-3.5 h-3.5" />
                          </Button>
                        </>
                      ) : (
                        <>
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-medium truncate">{folder}</p>
                            <p className="text-[10px] text-muted-foreground">{count} note{count === 1 ? "" : "s"}</p>
                          </div>
                          <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                            <Button size="sm" variant="ghost" onClick={() => startEditFolder(folder)} className="h-7 w-7 p-0" title="Rename folder">
                              <Pencil className="w-3.5 h-3.5 text-muted-foreground" />
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => handleDeleteFolder(folder, count, false)}
                              disabled={busy === folder}
                              className="h-7 w-7 p-0"
                              title="Clear folder (keep notes, unfile them)"
                            >
                              {busy === folder ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FolderX className="w-3.5 h-3.5 text-muted-foreground" />}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => handleDeleteFolder(folder, count, true)}
                              disabled={busy === folder}
                              className="h-7 w-7 p-0"
                              title="Delete folder and all notes in it"
                            >
                              {busy === folder ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5 text-destructive" />}
                            </Button>
                          </div>
                        </>
                      )}
                    </div>
                  ))
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div></Modal>
  );
}
