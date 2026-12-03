import { Modal } from "@/components/ui/modal";
import { useState, useEffect } from "react";
import { X, Download, FileText, Image as ImageIcon, Loader2 } from "lucide-react";
import { downloadFile } from "@/lib/storage";

export interface Attachment {
  name: string;
  path: string;
  size: number;
  mimeType: string;
}

interface AttachmentViewerProps {
  attachment: Attachment;
  onClose: () => void;
}

export function AttachmentViewer({ attachment, onClose }: AttachmentViewerProps) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [verifiedType, setVerifiedType] = useState("");


  const isPdf = verifiedType === "application/pdf";
  const isImage = ["image/png", "image/jpeg", "image/webp"].includes(verifiedType);

  useEffect(() => {
    let objectUrl: string | null = null;
    let disposed = false;
    setLoading(true); setError(null); setVerifiedType(""); setBlobUrl(null);
    downloadFile("note-attachments", attachment.path).then(({ data, error }) => {
      if (disposed) return;
      if (error || !data) {
        setError("Failed to load attachment");
        setLoading(false);
        return;
      }
      objectUrl = URL.createObjectURL(data);
      setVerifiedType(data.type);
      setBlobUrl(objectUrl);
      setLoading(false);
    });
    return () => { disposed = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [attachment.path]);

  const handleDownload = () => {
    if (!blobUrl) return;
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = attachment.name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  return (
    <Modal label={attachment.name} onClose={onClose}><div
      className="fixed inset-0 z-[100] bg-black/80 flex flex-col"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      {/* Header */}
      <div className="flex items-center gap-3 px-4 py-3 bg-background/95 border-b border-border flex-shrink-0">
        {isPdf
          ? <FileText className="w-4 h-4 text-muted-foreground flex-shrink-0" />
          : <ImageIcon className="w-4 h-4 text-muted-foreground flex-shrink-0" />
        }
        <span className="flex-1 text-sm font-medium truncate">{attachment.name}</span>
        <span className="text-xs text-muted-foreground mr-2">{(attachment.size / 1024).toFixed(0)} KB</span>
        <button
          onClick={handleDownload}
          disabled={!blobUrl}
          title="Download"
          className="p-1.5 rounded-lg hover:bg-secondary transition-colors text-muted-foreground hover:text-foreground disabled:opacity-40"
        >
          <Download className="w-4 h-4" />
        </button>
        <button
          onClick={onClose}
          className="p-1.5 rounded-lg hover:bg-secondary transition-colors text-muted-foreground hover:text-foreground"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-hidden flex items-center justify-center p-4">
        {loading && (
          <div className="flex flex-col items-center gap-3 text-muted-foreground">
            <Loader2 className="w-8 h-8 animate-spin" />
            <span className="text-sm">Loading…</span>
          </div>
        )}
        {error && (
          <div className="text-destructive text-sm">{error}</div>
        )}
        {!loading && !error && blobUrl && isPdf && (
          <iframe
            src={blobUrl}
            sandbox=""
            referrerPolicy="no-referrer"
            className="w-full h-full rounded-lg bg-white"
            title={attachment.name}
          />
        )}
        {!loading && !error && blobUrl && isImage && (
          <img
            src={blobUrl}
            alt={attachment.name}
            className="max-w-full max-h-full object-contain rounded-lg"
          />
        )}
        {!loading && !error && blobUrl && !isPdf && !isImage && (
          <div className="flex flex-col items-center gap-4 text-muted-foreground">
            <FileText className="w-16 h-16" />
            <p className="text-sm">Preview not available for this file type.</p>
            <button
              onClick={handleDownload}
              className="flex items-center gap-2 px-4 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:opacity-90 transition-opacity"
            >
              <Download className="w-4 h-4" /> Download
            </button>
          </div>
        )}
      </div>
    </div></Modal>
  );
}
