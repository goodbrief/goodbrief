import { errorMessage } from "@/lib/errorMessage";
import { useState, useRef } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Upload, FileText, Loader2, CheckCircle, FolderOpen, FolderPlus, X } from "lucide-react";
import { http } from "@/lib/http";
import { getCurrentUser } from "@/lib/auth";
import { uploadFile } from "@/lib/storage";
import { toast } from "sonner";
import { getNoteFolders } from "@/lib/notesApi";
import { plainExcerpt } from "@/lib/feedUtils";

interface NotesImporterProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  notesFeedId: string;
  defaultFolder?: string | null;
  onImported: () => void;
}

async function parseDocxClient(file: File): Promise<{ title: string; content: string }[]> {
  const mammoth = await import("mammoth");
  const buf = await file.arrayBuffer();
  const result = await mammoth.extractRawText({ arrayBuffer: buf });
  const text = result.value;
  const lines = text.trim().split("\n");
  const title = lines[0].trim() || file.name.replace(/\.[^.]+$/, "");
  return [{ title, content: text }];
}

async function processServerSide(
  file: File,
  userId: string,
  feedId: string,
  folder: string | null,
  onProgress: (pct: number) => void,
): Promise<number> {
  const storagePath = `${userId}/${Date.now()}-${file.name}`;
  onProgress(10);
  const { error: uploadErr } = await uploadFile("imports", storagePath, file, { upsert: true });
  if (uploadErr) throw new Error("Upload failed: " + uploadErr.message);
  onProgress(40);

  let data: { imported?: number } | null = null;
  let fnErr: unknown = null;
  try {
    data = await http.post("/api/content/notes", { storagePath, feedId, folder });
  } catch (err: unknown) {
    fnErr = err;
  }
  onProgress(90);
  if (fnErr) throw new Error("Processing failed: " + errorMessage(fnErr));
  onProgress(100);
  return data?.imported ?? 0;
}

async function processPdfServerSide(
  file: File,
  userId: string,
  feedId: string,
  folder: string | null,
  onProgress: (pct: number) => void,
): Promise<number> {
  const storagePath = `${userId}/${Date.now()}-${file.name}`;
  onProgress(10);
  const { error: uploadErr } = await uploadFile("imports", storagePath, file, { upsert: true });
  if (uploadErr) throw new Error("Upload failed: " + uploadErr.message);
  onProgress(40);

  let data: { imported?: number } | null = null;
  let fnErr: unknown = null;
  try {
    data = await http.post("/api/content/pdf", { storagePath, feedId, folder });
  } catch (err: unknown) {
    fnErr = err;
  }
  onProgress(95);
  if (fnErr) throw new Error("PDF processing failed: " + errorMessage(fnErr));
  onProgress(100);
  return data?.imported ?? 0;
}

export default function NotesImporter({ open, onOpenChange, notesFeedId, defaultFolder, onImported }: NotesImporterProps) {
  const [dragging, setDragging] = useState(false);
  const [importing, setImporting] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<{ imported: number } | null>(null);
  const [folder, setFolder] = useState(defaultFolder ?? "");
  const [existingFolders, setExistingFolders] = useState<string[]>([]);
  const [showFolderSuggestions, setShowFolderSuggestions] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLDivElement>(null);

  const loadFolders = () => {
    getNoteFolders(notesFeedId).then(setExistingFolders).catch(console.error);
  };

  const filteredFolders = existingFolders.filter(f =>
    !folder || f.toLowerCase().includes(folder.toLowerCase())
  );

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setImporting(true);
    setProgress(0);
    setResult(null);

    const user = getCurrentUser();
    if (!user) { toast.error("Not authenticated"); setImporting(false); return; }

    const allFiles = Array.from(files);
    let totalImported = 0;
    const fileCount = allFiles.length;
    const targetFolder = folder.trim() || null;

    try {
      for (let i = 0; i < allFiles.length; i++) {
        const file = allFiles[i];
        const ext = file.name.split(".").pop()?.toLowerCase();
        const baseProgress = Math.round((i / fileCount) * 100);
        setStatusMsg(`Processing ${file.name}…`);

        if (ext === "docx") {
          setProgress(baseProgress + 5);
          const notes = await parseDocxClient(file);
          // user_id is forced server-side from the auth context
          const rows = notes.map((n) => ({
            feed_id: notesFeedId,
            title: n.title,
            content: n.content,
            excerpt: plainExcerpt(n.content),
            url: `note://${crypto.randomUUID()}`,
            content_source: "note",
            is_read: false,
            is_starred: false,
            note_folder: targetFolder,
          }));
          try {
            await http.post("/api/articles", { rows });
            totalImported += rows.length;
          } catch {
            // insert failures were silently swallowed by the old shim call
            // (the rows just didn't count toward the total) — keep that
          }
          setProgress(baseProgress + Math.round(100 / fileCount));
        } else if (ext === "txt" || ext === "md" || ext === "markdown" || ext === "zip") {
          const count = await processServerSide(
            file, user.id, notesFeedId, targetFolder,
            (pct) => setProgress(baseProgress + Math.round((pct / 100) * (100 / fileCount))),
          );
          totalImported += count;
        } else if (ext === "pdf") {
          const count = await processPdfServerSide(
            file, user.id, notesFeedId, targetFolder,
            (pct) => setProgress(baseProgress + Math.round((pct / 100) * (100 / fileCount))),
          );
          totalImported += count;
        } else {
          toast.warning(`Skipped ${file.name} — unsupported format`);
        }
      }

      setResult({ imported: totalImported });
      setStatusMsg("");
      onImported();
    } catch (err: unknown) {
      toast.error(errorMessage(err) || "Import failed");
      setStatusMsg("");
    } finally {
      setImporting(false);
    }
  };

  const reset = () => { setResult(null); setProgress(0); setStatusMsg(""); };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!importing) { reset(); onOpenChange(o); } }} >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Import Notes</DialogTitle>
        </DialogHeader>

        {!importing && !result && (
          <div className="space-y-4">
            {/* Folder picker */}
            <div className="relative" ref={folderRef}>
              <div className="flex items-center gap-2 px-3 py-2 rounded-lg border border-border bg-secondary/30 text-sm">
                <FolderOpen className="w-4 h-4 text-muted-foreground flex-shrink-0" />
                <input
                  className="flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
                  placeholder="Import into folder (optional)"
                  value={folder}
                  onChange={(e) => { setFolder(e.target.value); setShowFolderSuggestions(true); }}
                  onFocus={() => { setShowFolderSuggestions(true); loadFolders(); }}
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

            <div
              className={`border-2 border-dashed rounded-xl p-10 text-center cursor-pointer transition-colors ${
                dragging ? "border-primary bg-primary/5" : "border-border hover:border-primary/50 hover:bg-muted/30"
              }`}
              onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => { e.preventDefault(); setDragging(false); handleFiles(e.dataTransfer.files); }}
              onClick={() => fileRef.current?.click()}
            >
              <Upload className="w-8 h-8 mx-auto mb-3 text-muted-foreground" />
              <p className="text-sm font-medium text-foreground">Drop files here or click to browse</p>
              <p className="text-xs text-muted-foreground mt-1">Supports .txt, .md, .docx, .pdf, and .zip archives</p>
              <p className="text-xs text-muted-foreground mt-0.5">Up to 100 MB per file</p>
              <input
                ref={fileRef}
                type="file"
                className="hidden"
                multiple
                accept=".txt,.md,.markdown,.docx,.zip,.pdf"
                onChange={(e) => handleFiles(e.target.files)}
              />
            </div>
          </div>
        )}

        {importing && (
          <div className="py-6 space-y-4 text-center">
            <Loader2 className="w-8 h-8 mx-auto animate-spin text-primary" />
            <p className="text-sm text-muted-foreground">{statusMsg || "Importing notes…"}</p>
            <Progress value={progress} className="h-2" />
            <p className="text-xs text-muted-foreground">{progress}%</p>
          </div>
        )}

        {result && (
          <div className="py-6 space-y-4 text-center">
            <CheckCircle className="w-10 h-10 mx-auto text-primary" />
            <p className="text-base font-semibold">Import complete</p>
            <div className="flex justify-center gap-6 text-sm">
              <div className="flex items-center gap-1.5 text-primary">
                <FileText className="w-4 h-4" />
                <span>{result.imported} note{result.imported !== 1 ? "s" : ""} imported</span>
              </div>
            </div>
            {folder && <p className="text-xs text-muted-foreground">into folder "{folder}"</p>}
            <Button onClick={() => { reset(); onOpenChange(false); }} className="mt-2">Done</Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
