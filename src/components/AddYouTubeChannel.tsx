import { errorMessage } from "@/lib/errorMessage";
import { Modal } from "@/components/ui/modal";
import { useState } from "react";
import { X, Youtube, Loader2, Sparkles } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { syncYouTubeChannel } from "@/lib/api";
import { getCurrentUser } from "@/lib/auth";
import { http } from "@/lib/http";
import { useToast } from "@/hooks/use-toast";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChannelAdded: () => void;
}

export default function AddYouTubeChannel({ open, onOpenChange, onChannelAdded }: Props) {
  const { toast } = useToast();
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [aiSummary, setAiSummary] = useState(true);
  const [adding, setAdding] = useState(false);

  if (!open) return null;

  const handleAdd = async () => {
    if (!url.trim()) return;
    setAdding(true);
    try {
      const user = getCurrentUser();
      if (!user) throw new Error("Not authenticated");

      // The API owns normalization/validation for UI and MCP alike.
      const channelTitle = title.trim() || url.trim();

      // POST /api/feeds returns the inserted row (user_id set server-side),
      // so the old follow-up select for the new feed id is unnecessary.
      const newFeed = await http.post<{ id: string }>("/api/feeds", {
        title: channelTitle,
        url: url.trim(),
        category: "YouTube",
        icon: "🎬",
        feed_type: "youtube",
        extraction_config: { ai_summary_enabled: aiSummary },
      });

      // Auto-sync on add (fire-and-forget)
      if (newFeed?.id) {
        syncYouTubeChannel(newFeed.id).catch(console.error);
      }

      toast({ title: "Channel added", description: `${channelTitle} has been added.` });
      setUrl("");
      setTitle("");
      setAiSummary(true);
      onChannelAdded();
      onOpenChange(false);
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setAdding(false);
    }
  };

  return (
    <Modal label="Add YouTube channel" onClose={() => onOpenChange(false)}><div className="fixed inset-0 z-50 bg-foreground/40 backdrop-blur-sm flex items-end sm:items-center justify-center">
      <div className="bg-background rounded-t-2xl sm:rounded-2xl w-full max-w-md flex flex-col safe-bottom">
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <h2 className="font-serif text-lg font-semibold flex items-center gap-2">
            <Youtube className="w-4 h-4 text-red-500" /> Add YouTube Channel, Playlist or Show
          </h2>
          <button onClick={() => onOpenChange(false)} className="p-1 rounded-lg hover:bg-secondary transition-colors">
            <X className="w-5 h-5 text-muted-foreground" />
          </button>
        </div>
        <div className="p-5 space-y-4">
          <div>
            <label className="text-xs font-medium text-muted-foreground mb-1 block">Channel, Playlist or Show URL *</label>
            <Input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://youtube.com/@channel or playlist?list=PL..."
              autoFocus
            />
            <p className="text-[10px] text-muted-foreground mt-1">YouTube channel URL, @handle, channel ID, playlist URL or /show/ URL</p>
          </div>
          <div>
            <label className="text-xs font-medium text-muted-foreground mb-1 block">Title (optional)</label>
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. a16z Show"
            />
          </div>
          <div className="flex items-center justify-between py-2 px-1">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-primary" />
              <div>
                <p className="text-sm font-medium">Auto-summarize latest video</p>
                <p className="text-[10px] text-muted-foreground">Makes its completed summary available to scheduled news recaps and dedicated Episode Briefs</p>
              </div>
            </div>
            <Switch checked={aiSummary} onCheckedChange={setAiSummary} />
          </div>
          <Button onClick={handleAdd} disabled={adding || !url.trim()} className="w-full">
            {adding ? <><Loader2 className="w-4 h-4 animate-spin mr-2" />Adding…</> : "Add Channel"}
          </Button>
        </div>
      </div>
    </div></Modal>
  );
}
