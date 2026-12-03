import { errorMessage } from "@/lib/errorMessage";
import { useState, useEffect, useRef } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Loader2, Save, FolderOpen, FolderPlus, X, Paperclip, Trash2, FileText, Image, Eye } from "lucide-react";
import { http } from "@/lib/http";
import { getCurrentUser } from "@/lib/auth";
import { uploadFile, removeFiles } from "@/lib/storage";
import { toast } from "sonner";
import { getNoteFolders } from "@/lib/notesApi";
import { plainExcerpt } from "@/lib/feedUtils";
import { AttachmentViewer, type Attachment } from "@/components/AttachmentViewer";

function parseAttachments(content: string): Attachment[] {
  const match = content.match(/<!--attachments:(.*?)-->/s);
  if (!match) return [];
  try { return JSON.parse(match[1]); } catch { return []; }
}

function serializeAttachments(content: string, attachments: Attachment[]): string {
  // Remove existing attachment block
  const stripped = content.replace(/\s*<!--attachments:.*?-->/s, "").trimEnd();
  if (attachments.length === 0) return stripped;
  return `${stripped}\n<!--attachments:${JSON.stringify(attachments)}-->`;
}

function isImage(mimeType: string) {
  return mimeType.startsWith("image/");
}

interface NoteEditorProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  notesFeedId: string;
  existingNote?: { id: string; title: string; content: string; noteFolder?: string | null } | null;
  defaultFolder?: string | null;
  onSaved: () => void;
}

export default function NoteEditor({ open, onOpenChange, notesFeedId, existingNote, defaultFolder, onSaved }: NoteEditorProps) {
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [folder, setFolder] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [existingFolders, setExistingFolders] = useState<string[]>([]);
  const [showFolderSuggestions, setShowFolderSuggestions] = useState(false);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [previewAtt, setPreviewAtt] = useState<Attachment | null>(null);
  const folderRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      const rawContent = existingNote?.content ?? "";
      setTitle(existingNote?.title ?? "");
      setAttachments(parseAttachments(rawContent));
      // Show content without the attachment block
      setContent(rawContent.replace(/\s*<!--attachments:.*?-->/s, "").trimEnd());
      setFolder(existingNote?.noteFolder ?? defaultFolder ?? "");
      getNoteFolders(notesFeedId).then(setExistingFolders).catch(console.error);
    }
  }, [open, existingNote, defaultFolder, notesFeedId]);

  // Close folder suggestions on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (folderRef.current && !folderRef.current.contains(e.target as Node)) {
        setShowFolderSuggestions(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const filteredFolders = existingFolders.filter(f =>
    !folder || f.toLowerCase().includes(folder.toLowerCase())
  );

  const handleAttachFile = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const user = getCurrentUser();
    if (!user) return;

    setUploadingFile(true);
    try {
      const newAttachments: Attachment[] = [];
      for (const file of Array.from(files)) {
        const ext = file.name.split(".").pop() || "";
        const path = `${user.id}/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
        const { error } = await uploadFile("note-attachments", path, file);
        if (error) { toast.error(`Failed to upload ${file.name}`); continue; }
        newAttachments.push({ name: file.name, path, size: file.size, mimeType: file.type });
      }
      setAttachments(prev => [...prev, ...newAttachments]);
      if (newAttachments.length > 0) toast.success(`${newAttachments.length} file(s) attached`);
    } finally {
      setUploadingFile(false);
    }
  };

  const removeAttachment = async (idx: number) => {
    const att = attachments[idx];
    await removeFiles("note-attachments", [att.path]);
    setAttachments(prev => prev.filter((_, i) => i !== idx));
  };

  const handleSave = async () => {
    if (!title.trim()) { toast.error("Please add a title"); return; }
    setSaving(true);
    try {
      const user = getCurrentUser();
      if (!user) throw new Error("Not authenticated");

      const noteFolder = folder.trim() || null;
      const fullContent = serializeAttachments(content, attachments);

      if (existingNote) {
        await http.patch(`/api/articles/${existingNote.id}`, {
          title: title.trim(),
          content: fullContent,
          excerpt: plainExcerpt(content),
          note_folder: noteFolder,
        });
        toast.success("Note updated");
      } else {
        // user_id is forced server-side from the auth context
        await http.post("/api/articles", {
          rows: [{
            feed_id: notesFeedId,
            title: title.trim(),
            content: fullContent,
            excerpt: plainExcerpt(content),
            url: `note://${crypto.randomUUID()}`,
            content_source: "note",
            is_read: false,
            is_starred: false,
            note_folder: noteFolder,
          }],
        });
        toast.success("Note saved");
      }
      onSaved();
      onOpenChange(false);
    } catch (err: unknown) {
      toast.error(errorMessage(err) || "Failed to save note");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl h-[85vh] flex flex-col gap-0 p-0">
        <DialogHeader className="px-6 pt-6 pb-4 border-b border-border">
          <DialogTitle>{existingNote ? "Edit Note" : "New Note"}</DialogTitle>
        </DialogHeader>
        <div className="flex-1 flex flex-col gap-3 px-6 py-4 overflow-hidden">
          <Input
            placeholder="Title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="text-base font-semibold"
          />

          {/* Folder picker */}
          <div className="relative" ref={folderRef}>
            <div className="flex items-center gap-2 px-3 py-2 rounded-lg border border-border bg-secondary/30 text-sm">
              <FolderOpen className="w-4 h-4 text-muted-foreground flex-shrink-0" />
              <input
                className="flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
                placeholder="Folder (optional)"
                value={folder}
                onChange={(e) => { setFolder(e.target.value); setShowFolderSuggestions(true); }}
                onFocus={() => setShowFolderSuggestions(true)}
              />
              {folder && (
                <button onClick={() => setFolder("")} className="text-muted-foreground hover:text-foreground">
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {showFolderSuggestions && (filteredFolders.length > 0 || folder.trim()) && (
              <div className="absolute top-full left-0 right-0 z-50 mt-1 rounded-lg border border-border bg-background shadow-lg overflow-hidden">
                {filteredFolders.map(f => (
                  <button
                    key={f}
                    className="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-secondary transition-colors text-left"
                    onMouseDown={(e) => { e.preventDefault(); setFolder(f); setShowFolderSuggestions(false); }}
                  >
                    <FolderOpen className="w-3.5 h-3.5 text-muted-foreground" />
                    {f}
                  </button>
                ))}
                {folder.trim() && !existingFolders.includes(folder.trim()) && (
                  <button
                    className="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-secondary transition-colors text-left text-primary"
                    onMouseDown={(e) => { e.preventDefault(); setShowFolderSuggestions(false); }}
                  >
                    <FolderPlus className="w-3.5 h-3.5" />
                    Create "{folder.trim()}"
                  </button>
                )}
              </div>
            )}
          </div>

          <Textarea
            placeholder="Write your note here… Markdown is supported."
            value={content}
            onChange={(e) => setContent(e.target.value)}
            className="flex-1 resize-none font-mono text-sm leading-relaxed min-h-0"
            style={{ height: "100%" }}
          />

          {/* Attachments */}
          {attachments.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Attachments</p>
              <div className="space-y-1">
                {attachments.map((att, idx) => (
                  <div key={idx} className="flex items-center gap-2 px-3 py-2 rounded-lg bg-secondary/50 group">
                    {isImage(att.mimeType)
                      ? <Image className="w-4 h-4 text-muted-foreground flex-shrink-0" />
                      : <FileText className="w-4 h-4 text-muted-foreground flex-shrink-0" />
                    }
                    <span className="flex-1 text-sm truncate">{att.name}</span>
                    <span className="text-xs text-muted-foreground">{(att.size / 1024).toFixed(0)} KB</span>
                    <button
                      onClick={() => setPreviewAtt(att)}
                      title="Preview"
                      className="opacity-0 group-hover:opacity-100 p-1 hover:text-foreground text-muted-foreground transition-all"
                    >
                      <Eye className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => removeAttachment(idx)}
                      className="opacity-0 group-hover:opacity-100 p-1 hover:text-destructive text-muted-foreground transition-all"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <DialogFooter className="px-6 pb-6 pt-3 border-t border-border flex items-center justify-between">
          <div className="flex items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => handleAttachFile(e.target.files)}
            />
            <Button
              variant="outline"
              size="sm"
              onClick={() => fileRef.current?.click()}
              disabled={uploadingFile}
              className="gap-1.5"
            >
              {uploadingFile ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Paperclip className="w-3.5 h-3.5" />}
              Attach
            </Button>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button onClick={handleSave} disabled={saving}>
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              {existingNote ? "Update" : "Save Note"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
      {previewAtt && <AttachmentViewer attachment={previewAtt} onClose={() => setPreviewAtt(null)} />}
    </Dialog>
  );
}
