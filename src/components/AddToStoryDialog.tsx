import { zoneLabel } from "@/lib/scheduleTimeZone";
import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import { errorMessage } from "@/lib/errorMessage";
import { useState, useEffect } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Loader2, Sparkles, Check, Plus, Zap } from "lucide-react";
import { http } from "@/lib/http";
import { createStory, linkArticleToStory } from "@/lib/storiesApi";
import { useToast } from "@/hooks/use-toast";

interface AddToStoryDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  articleId: string;
  articleTitle: string;
}

interface AISuggestion {
  name: string;
  description: string;
  existingDatasetId: string | null;
  existingDatasetName: string | null;
  existingStoryId?: string | null;
  existingStoryName?: string | null;
  isUpdate: boolean;
}

export default function AddToStoryDialog({ open, onOpenChange, articleId, articleTitle }: AddToStoryDialogProps) {
  const { zone } = useReaderTimeZone();
  const { toast } = useToast();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [suggestion, setSuggestion] = useState<AISuggestion | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  // schedule is always "daily" — no user input needed
  const [isUpdate, setIsUpdate] = useState(false);
  const [existingStoryId, setExistingStoryId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setSuggestion(null); setName(""); setDescription("");
      setIsUpdate(false); setExistingStoryId(null); setError(null);
      return;
    }
    generateSuggestion();
  }, [open, articleId]);

  async function generateSuggestion() {
    setLoading(true); setError(null);
    try {
      const data = await http.post<AISuggestion & { error?: string }>("/api/stories/generate-entry", { articleId });
      if (data.error) throw new Error(data.error);
      setSuggestion(data); setName(data.name); setDescription(data.description);
      setIsUpdate(data.isUpdate); setExistingStoryId(data.existingDatasetId || data.existingStoryId);
    } catch (err: unknown) {
      console.error("AI suggestion failed:", err);
      setError(errorMessage(err) || "Failed to generate suggestion");
    } finally { setLoading(false); }
  }

  const handleSave = async () => {
    if (!name.trim()) return;
    setSaving(true);
    try {
      if (isUpdate && existingStoryId) {
        await linkArticleToStory(existingStoryId, articleId, `Update: ${articleTitle}`);
        toast({ title: "Article added", description: `Added to "${name}"` });
      } else {
        const story = await createStory(name.trim(), description.trim(), "📊", "daily");
        await linkArticleToStory(story.id, articleId);
        toast({ title: "Story created", description: `"${name}" created with this article` });
      }
      onOpenChange(false);
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally { setSaving(false); }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-primary" />
            {isUpdate ? "Add to Existing Story" : "Follow Story"}
          </DialogTitle>
        </DialogHeader>
        {loading && (
          <div className="flex flex-col items-center gap-3 py-8">
            <Loader2 className="w-6 h-6 animate-spin text-primary" />
            <p className="text-sm text-muted-foreground">Analyzing article…</p>
          </div>
        )}
        {error && !loading && (
          <div className="py-4 text-center">
            <p className="text-sm text-destructive mb-3">{error}</p>
            <Button variant="outline" size="sm" onClick={generateSuggestion}>Retry</Button>
          </div>
        )}
        {!loading && !error && suggestion && (
          <div className="space-y-4 pt-2">
            {isUpdate && existingStoryId && (
              <div className="px-3 py-2 rounded-lg bg-secondary/50 border border-border text-sm">
                <p className="text-muted-foreground">
                  Found existing story <strong className="text-foreground">"{suggestion.existingDatasetName || suggestion.existingStoryName}"</strong> on this topic.
                </p>
                <button onClick={() => { setIsUpdate(false); setExistingStoryId(null); }} className="text-xs text-primary underline mt-1">
                  Create new instead
                </button>
              </div>
            )}
            {!isUpdate && (
              <>
                <div>
                  <label className="text-xs font-medium text-muted-foreground mb-1.5 block">Name</label>
                  <Input value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Startup X, AI Regulation…" />
                </div>
                <div>
                  <label className="text-xs font-medium text-muted-foreground mb-1.5 block">Monitoring prompt</label>
                  <Textarea value={description} onChange={e => setDescription(e.target.value)} placeholder="What to monitor and track about this topic…" rows={3} />
                  <p className="text-[10px] text-muted-foreground mt-1">Guides the AI on what articles to match</p>
                </div>
                <div className="flex items-center gap-2 text-[11px] text-muted-foreground px-1">
                  <Zap className="w-3.5 h-3.5 text-primary flex-shrink-0" />
                  <span>Auto-enrichment runs <strong className="text-foreground">daily at 7 AM</strong> ({zoneLabel(zone)} time)</span>
                </div>
              </>
            )}
            <Button onClick={handleSave} disabled={saving || !name.trim()} className="w-full gap-2">
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : isUpdate ? <Check className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
              {saving ? "Saving…" : isUpdate ? `Add to "${name}"` : "Follow Story"}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
