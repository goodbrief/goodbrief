import { errorMessage } from "@/lib/errorMessage";
import { Modal } from "@/components/ui/modal";
import SettingsSectionBody from "./settings/SettingsSectionBody";
import SettingsSectionHeader from "./settings/SettingsSectionHeader";
import { useSettingsSurface } from "./settings/SettingsSurface";
import { useState, useCallback } from "react";
import { useEscapeKey } from "@/hooks/useEscapeKey";
import { parseOPML } from "@/lib/feedUtils";
import { importFeedsToDb, syncAllFeeds } from "@/lib/api";
import { Upload, FileText, RefreshCw } from "lucide-react";
import { useToast } from "@/hooks/use-toast";

interface FeedImporterProps {
  onClose: () => void;
  onBack?: () => void;
  onFeedsChanged: () => void;
}

interface ParsedFeed {
  title: string;
  url: string;
  category: string;
  icon: string;
}

export default function FeedImporter({ onClose, onBack, onFeedsChanged }: FeedImporterProps) {
  const surface = useSettingsSurface();
  const { toast } = useToast();
  const [dragOver, setDragOver] = useState(false);
  const [imported, setImported] = useState<ParsedFeed[]>([]);
  const [error, setError] = useState("");
  const [importing, setImporting] = useState(false);

  useEscapeKey(onClose, surface.embedded);

  const processFile = useCallback((file: File) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const text = e.target?.result as string;
        const parsed = parseOPML(text);
        const feeds: ParsedFeed[] = parsed.map((f) => ({
          title: f.title,
          url: f.url,
          category: f.category,
          icon: "📡",
        }));
        setImported(feeds);
        setError("");
      } catch {
        setError("Failed to parse file. Please upload a valid OPML/XML file.");
      }
    };
    reader.readAsText(file);
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files[0];
    if (file) processFile(file);
  }, [processFile]);

  const handleFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) processFile(file);
  };

  const handleImport = async () => {
    setImporting(true);
    try {
      await importFeedsToDb(imported);
      toast({ title: "Feeds imported!", description: `${imported.length} feeds added. Syncing articles…` });
      onFeedsChanged();
      onClose();
    } catch (err: unknown) {
      toast({ title: "Import failed", description: errorMessage(err), variant: "destructive" });
    } finally {
      setImporting(false);
    }
  };

  return (
    <Modal label="Import feeds" onClose={onClose} enabled={!surface.embedded}><div className={surface.outer}>
      <div className={surface.inner("bg-background rounded-t-2xl sm:rounded-2xl w-full max-w-md max-h-[80vh] flex flex-col safe-bottom")}>
        <SettingsSectionHeader title="Import feeds" onBack={onBack} onClose={onClose} />

        <SettingsSectionBody>
          {imported.length === 0 ? (
            <>
              <div
                onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                onDragLeave={() => setDragOver(false)}
                onDrop={handleDrop}
                className={`border-2 border-dashed rounded-xl p-8 text-center transition-colors ${dragOver ? "border-primary bg-primary/5" : "border-border"}`}
              >
                <Upload className="w-8 h-8 mx-auto text-muted-foreground mb-3" />
                <p className="text-sm font-medium text-foreground mb-1">Drop OPML file here</p>
                <p className="text-xs text-muted-foreground mb-4">or click to browse</p>
                <label className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-secondary text-sm font-medium cursor-pointer hover:bg-surface-hover transition-colors">
                  <FileText className="w-4 h-4" /> Choose File
                  <input type="file" accept=".opml,.xml" onChange={handleFileInput} className="hidden" />
                </label>
              </div>
              {error && <p className="text-xs text-destructive mt-3">{error}</p>}
              <p className="text-xs text-muted-foreground mt-5">Export feeds from Feedly or other readers as OPML files.</p>
            </>
          ) : (
            <>
              <p className="text-sm text-muted-foreground mb-3">
                Found <strong className="text-foreground">{imported.length}</strong> feeds:
              </p>
              <div className="space-y-1 max-h-60 overflow-y-auto">
                {imported.map((feed, i) => (
                  <div key={i} className="flex items-center gap-2 px-3 py-2 rounded-lg bg-secondary text-sm">
                    <span>📡</span>
                    <span className="flex-1 truncate">{feed.title}</span>
                    <span className="text-xs text-muted-foreground">{feed.category}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </SettingsSectionBody>

        {imported.length > 0 && (
          <div className="p-5 border-t border-border">
            <button onClick={handleImport} disabled={importing} className="w-full flex items-center justify-center gap-2 py-2.5 rounded-lg bg-primary text-primary-foreground font-medium text-sm hover:opacity-90 transition-opacity disabled:opacity-50">
              {importing && <RefreshCw className="w-4 h-4 animate-spin" />}
              Import {imported.length} Feeds
            </button>
          </div>
        )}
      </div>
    </div></Modal>
  );
}
