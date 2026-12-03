import { errorMessage } from "@/lib/errorMessage";
import { Modal } from "@/components/ui/modal";
import { useState, useCallback } from "react";
import { X, Upload, FileText, RefreshCw, Check } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { http, ApiError } from "@/lib/http";
import { getCurrentUser } from "@/lib/auth";

interface BookmarkImporterProps {
  onClose: () => void;
  onImported: () => void;
}

interface ParsedBookmark {
  url: string;
  title: string;
  publishedAt: string;
}

interface FileResult {
  fileName: string;
  tag: string;
  bookmarks: ParsedBookmark[];
  source: "feedly" | "pocket" | "generic";
  status: "pending" | "importing" | "done" | "error";
  imported: number;
}

// ── Pocket export: ril_export.html ───────────────────────────────────────────
// Pocket marks all items with add_date but we override with a fixed date per request
const POCKET_FIXED_DATE = "2021-03-23T00:00:00.000Z";

function isPocketExport(html: string, fileName: string): boolean {
  return (
    /pocket/i.test(fileName) ||
    html.includes("getpocket.com") ||
    /<H1>Pocket/i.test(html) ||
    /ril_export/i.test(fileName)
  );
}

function parsePocketHtml(html: string): { unread: ParsedBookmark[]; archive: ParsedBookmark[] } {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, "text/html");
  const lists = doc.querySelectorAll("ul");
  const unread: ParsedBookmark[] = [];
  const archive: ParsedBookmark[] = [];

  lists.forEach((ul) => {
    const heading = ul.previousElementSibling;
    const isArchive = heading?.textContent?.toLowerCase().includes("read") || false;
    ul.querySelectorAll("a[href]").forEach((a) => {
      const url = a.getAttribute("href");
      const title = a.textContent?.trim() || url || "";
      if (url) {
        (isArchive ? archive : unread).push({ url, title, publishedAt: POCKET_FIXED_DATE });
      }
    });
  });

  // Fallback: just grab all links
  if (unread.length === 0 && archive.length === 0) {
    doc.querySelectorAll("a[href]").forEach((a) => {
      const url = a.getAttribute("href");
      const title = a.textContent?.trim() || url || "";
      if (url && url.startsWith("http")) {
        unread.push({ url, title, publishedAt: POCKET_FIXED_DATE });
      }
    });
  }

  return { unread, archive };
}

// ── Feedly / generic HTML bookmarks ──────────────────────────────────────────
function extractTagFromHtml(html: string, fileName: string): string {
  const h1Match = html.match(/<H1>Feedly\s*-\s*(.+?)<\/H1>/i);
  if (h1Match) return h1Match[1].trim();
  const fileMatch = fileName.match(/^board-(.+?)-bookmarks\.html$/i);
  if (fileMatch) return fileMatch[1].replace(/_/g, " ");
  return "Imported";
}

function parseBookmarkHtml(html: string): ParsedBookmark[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, "text/html");
  const links = doc.querySelectorAll("a[href][add_date]");
  const bookmarks: ParsedBookmark[] = [];
  links.forEach((a) => {
    const url = a.getAttribute("href");
    const addDate = a.getAttribute("add_date");
    const title = a.textContent?.trim();
    if (url && title && addDate) {
      bookmarks.push({
        url,
        title,
        publishedAt: new Date(parseInt(addDate) * 1000).toISOString(),
      });
    }
  });
  return bookmarks;
}

// ── Main component ────────────────────────────────────────────────────────────
export default function BookmarkImporter({ onClose, onImported }: BookmarkImporterProps) {
  const { toast } = useToast();
  const [dragOver, setDragOver] = useState(false);
  const [files, setFiles] = useState<FileResult[]>([]);
  const [importing, setImporting] = useState(false);
  const [done, setDone] = useState(false);


  const processFiles = useCallback((fileList: FileList) => {
    const promises = Array.from(fileList).map((file) => {
      return new Promise<FileResult[]>((resolve) => {
        const reader = new FileReader();
        reader.onload = (e) => {
          const html = e.target?.result as string;

          if (isPocketExport(html, file.name)) {
            const { unread, archive } = parsePocketHtml(html);
            const results: FileResult[] = [];
            if (unread.length > 0) {
              results.push({ fileName: file.name, tag: "Pocket – Unread", bookmarks: unread, source: "pocket", status: "pending", imported: 0 });
            }
            if (archive.length > 0) {
              results.push({ fileName: file.name, tag: "Pocket – Archive", bookmarks: archive, source: "pocket", status: "pending", imported: 0 });
            }
            if (results.length === 0) {
              // Empty export - still show it
              results.push({ fileName: file.name, tag: "Pocket", bookmarks: [], source: "pocket", status: "pending", imported: 0 });
            }
            resolve(results);
          } else {
            const tag = extractTagFromHtml(html, file.name);
            const bookmarks = parseBookmarkHtml(html);
            resolve([{ fileName: file.name, tag, bookmarks, source: "feedly", status: "pending", imported: 0 }]);
          }
        };
        reader.readAsText(file);
      });
    });
    Promise.all(promises).then((nested) => setFiles(nested.flat()));
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer.files.length > 0) processFiles(e.dataTransfer.files);
  }, [processFiles]);

  const handleFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) processFiles(e.target.files);
  };

  const handleImport = async () => {
    setImporting(true);
    const user = getCurrentUser();
    if (!user) { toast({ title: "Not authenticated", variant: "destructive" }); setImporting(false); return; }

    // ── Ensure bookmark feeds exist ──────────────────────────────────────────
    // user_id is forced server-side from the auth context on both lookup and create.
    const getFeedId = async (url: string, title: string) => {
      let feed: { id: string } | null = null;
      try {
        const rows = await http.get<{ id: string }[]>("/api/feeds", { query: { url } });
        feed = rows?.[0] ?? null;
      } catch {
        // lookup errors were swallowed by the old shim (destructured data only) —
        // fall through to the create path
        feed = null;
      }
      if (!feed) {
        const icon = url.includes("pocket") ? "📥" : "🔖";
        try {
          feed = await http.post<{ id: string }>("/api/feeds", {
            title, url, category: "Bookmarks", icon,
            feed_type: "rss", exclude_from_all: true, include_in_recaps: false,
          });
        } catch (err: unknown) {
          throw new Error("Failed to create feed: " + errorMessage(err));
        }
      }
      return feed!.id;
    };

    for (let fi = 0; fi < files.length; fi++) {
      const f = files[fi];
      setFiles((prev) => prev.map((p, i) => i === fi ? { ...p, status: "importing" } : p));

      try {
        const isPocket = f.source === "pocket";
        const feedUrl = isPocket ? "bookmarks://pocket" : "bookmarks://feedly";
        const feedTitle = isPocket ? "Pocket Bookmarks" : "Feedly Bookmarks";
        const feedId = await getFeedId(feedUrl, feedTitle);

        // Get or create tag (POST 409 = already exists — refetch and reuse)
        let tagRow: { id: string } | null = null;
        try {
          const tags = await http.get<{ id: string; name: string }[]>("/api/tags");
          tagRow = tags.find((t) => t.name === f.tag) ?? null;
        } catch {
          tagRow = null;
        }
        if (!tagRow) {
          const hue = Math.floor(Math.random() * 360);
          try {
            tagRow = await http.post<{ id: string }>("/api/tags", {
              name: f.tag, color: `hsl(${hue}, 50%, 45%)`,
            });
          } catch (err: unknown) {
            if (err instanceof ApiError && err.status === 409) {
              const tags = await http.get<{ id: string; name: string }[]>("/api/tags").catch(() => [] as { id: string; name: string }[]);
              tagRow = tags.find((t) => t.name === f.tag) ?? null;
            }
            if (!tagRow) { console.error("Tag creation error:", err); continue; }
          }
        }

        // Server-side dedup: ignore_duplicates → ON CONFLICT (user_id, url)
        // DO NOTHING. Only newly inserted rows come back, so `imported` still
        // counts new bookmarks only (replaces the old client-side URL scan).
        let imported = 0;

        for (let i = 0; i < f.bookmarks.length; i += 50) {
          const batch = f.bookmarks.slice(i, i + 50);
          const rows = batch.map((b) => ({
            feed_id: feedId,
            title: b.title,
            url: b.url,
            published_at: b.publishedAt,
            is_read: true,
            is_starred: false,
          }));
          let inserted: { id: string }[];
          try {
            inserted = await http.post<{ id: string }[]>("/api/articles", { rows, ignore_duplicates: true });
          } catch (err) {
            console.error("Insert error:", err);
            continue;
          }
          if (inserted && inserted.length > 0) {
            imported += inserted.length;
            const pairs = inserted.map((a) => ({ article_id: a.id, tag_id: tagRow!.id }));
            // tag-link failures were ignored by the old shim call — keep that
            await http.post("/api/articles/tags-bulk", { pairs }).catch((err) => console.error("Tag link error:", err));
          }
        }

        setFiles((prev) => prev.map((p, i) => i === fi ? { ...p, status: "done", imported } : p));
      } catch (err: unknown) {
        console.error("Import error:", err);
        setFiles((prev) => prev.map((p, i) => i === fi ? { ...p, status: "error" } : p));
      }
    }

    setImporting(false);
    setDone(true);
    const total = files.reduce((s, f) => s + f.bookmarks.length, 0);
    toast({ title: "Bookmarks imported!", description: `${total} bookmarks processed across ${files.length} list${files.length !== 1 ? "s" : ""}.` });
    onImported();
  };

  const totalBookmarks = files.reduce((s, f) => s + f.bookmarks.length, 0);
  const sourceLabel = files.some(f => f.source === "pocket") && files.some(f => f.source === "feedly")
    ? "Feedly & Pocket"
    : files.some(f => f.source === "pocket") ? "Pocket" : "Feedly";

  return (
    <Modal label="Import bookmarks" onClose={onClose} closeDisabled={importing}><div className="fixed inset-0 z-50 bg-foreground/40 backdrop-blur-sm flex items-end sm:items-center justify-center">
      <div className="bg-background rounded-t-2xl sm:rounded-2xl w-full max-w-lg max-h-[85vh] flex flex-col safe-bottom">
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <h2 className="font-serif text-lg font-semibold">Import Bookmarks</h2>
          <button onClick={onClose} disabled={importing} className="p-1 rounded-lg hover:bg-secondary transition-colors">
            <X className="w-5 h-5 text-muted-foreground" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {files.length === 0 ? (
            <>
              <div
                onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                onDragLeave={() => setDragOver(false)}
                onDrop={handleDrop}
                className={`border-2 border-dashed rounded-xl p-8 text-center transition-colors ${dragOver ? "border-primary bg-primary/5" : "border-border"}`}
              >
                <Upload className="w-8 h-8 mx-auto text-muted-foreground mb-3" />
                <p className="text-sm font-medium text-foreground mb-1">Drop bookmark HTML files here</p>
                <p className="text-xs text-muted-foreground mb-4">Supports Feedly boards and GetPocket exports</p>
                <label className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-secondary text-sm font-medium cursor-pointer hover:bg-surface-hover transition-colors">
                  <FileText className="w-4 h-4" /> Choose Files
                  <input type="file" accept=".html,.htm" multiple onChange={handleFileInput} className="hidden" />
                </label>
              </div>
              <div className="mt-4 space-y-2">
                <p className="text-xs font-medium text-muted-foreground">Supported formats:</p>
                <div className="flex gap-2 flex-wrap">
                  <span className="text-xs px-2 py-1 rounded-lg bg-secondary text-foreground">📥 GetPocket — ril_export.html</span>
                  <span className="text-xs px-2 py-1 rounded-lg bg-secondary text-foreground">🔖 Feedly — board-*-bookmarks.html</span>
                </div>
              </div>
            </>
          ) : (
            <>
              <p className="text-sm text-muted-foreground mb-3">
                Found <strong className="text-foreground">{totalBookmarks}</strong> bookmarks from <strong className="text-foreground">{sourceLabel}</strong>:
              </p>
              <div className="space-y-2 max-h-80 overflow-y-auto">
                {files.map((f, i) => (
                  <div key={i} className="flex items-center gap-3 px-3 py-2.5 rounded-lg bg-secondary text-sm">
                    {f.status === "done" ? (
                      <Check className="w-4 h-4 text-primary flex-shrink-0" />
                    ) : f.status === "importing" ? (
                      <RefreshCw className="w-4 h-4 animate-spin text-primary flex-shrink-0" />
                    ) : f.status === "error" ? (
                      <span className="text-destructive text-xs">✕</span>
                    ) : (
                      <FileText className="w-4 h-4 text-muted-foreground flex-shrink-0" />
                    )}
                    <div className="flex-1 min-w-0">
                      <p className="font-medium truncate">{f.tag}</p>
                      <p className="text-xs text-muted-foreground">
                        {f.bookmarks.length} bookmarks
                        {f.status === "done" && ` · ${f.imported} new`}
                      </p>
                    </div>
                    <span className="text-xs px-2 py-0.5 rounded-full bg-primary/10 text-primary flex-shrink-0">
                      {f.source === "pocket" ? "📥 Pocket" : "🔖 Feedly"}
                    </span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        {files.length > 0 && !done && (
          <div className="p-5 border-t border-border">
            <button
              onClick={handleImport}
              disabled={importing}
              className="w-full flex items-center justify-center gap-2 py-2.5 rounded-lg bg-primary text-primary-foreground font-medium text-sm hover:opacity-90 transition-opacity disabled:opacity-50"
            >
              {importing && <RefreshCw className="w-4 h-4 animate-spin" />}
              Import {totalBookmarks} Bookmarks
            </button>
          </div>
        )}

        {done && (
          <div className="p-5 border-t border-border">
            <button onClick={onClose} className="w-full py-2.5 rounded-lg bg-primary text-primary-foreground font-medium text-sm hover:opacity-90 transition-opacity">
              Done
            </button>
          </div>
        )}
      </div>
    </div></Modal>
  );
}
