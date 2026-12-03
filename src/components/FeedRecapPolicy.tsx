import { errorMessage } from "@/lib/errorMessage";
import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, MessageSquareText, Newspaper, Sparkles } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { updateFeedSettings } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import type { Feed } from "@/types/rss";

interface Props {
  feed: Feed;
  onFeedsChanged: () => void;
  className?: string;
}

/** Independent per-feed policy for the general scheduled/custom recap pool.
 * This is intentionally separate from both All Articles visibility and
 * episode-level auto-summary/transcription controls. */
export default function FeedRecapPolicy({ feed, onFeedsChanged, className = "" }: Props) {
  const { toast } = useToast();
  const isEpisodeSource = feed.feedType === "youtube" || feed.feedType === "podcast";
  const [included, setIncluded] = useState(feed.includeInRecaps ?? true);
  const [signalOnly, setSignalOnly] = useState(feed.recapSignalOnly ?? false);
  const [priority, setPriority] = useState(feed.recapPriority ?? "normal");
  const [placement, setPlacement] = useState(feed.recapPlacement ?? "topics");
  const [prompt, setPrompt] = useState(feed.recapPrompt ?? "");
  const [savedPrompt, setSavedPrompt] = useState((feed.recapPrompt ?? "").trim());
  const [promptExpanded, setPromptExpanded] = useState(Boolean(feed.recapPrompt));
  const [saving, setSaving] = useState<"include" | "signal" | "prompt" | "priority" | "placement" | null>(null);

  useEffect(() => {
    setIncluded(feed.includeInRecaps ?? true);
    setSignalOnly(feed.recapSignalOnly ?? false);
    setPriority(feed.recapPriority ?? "normal");
    setPlacement(feed.recapPlacement ?? "topics");
    setPrompt(feed.recapPrompt ?? "");
    setSavedPrompt((feed.recapPrompt ?? "").trim());
    setPromptExpanded(Boolean(feed.recapPrompt));
  }, [feed.id, feed.includeInRecaps, feed.recapSignalOnly, feed.recapPrompt, feed.recapPriority, feed.recapPlacement]);

  const savePresentation = async (kind: "priority" | "placement", value: string) => {
    const oldPriority = priority, oldPlacement = placement;
    setSaving(kind);
    if (kind === "priority") setPriority(value as "normal" | "high");
    else setPlacement(value as "topics" | "research");
    try {
      await updateFeedSettings(feed.id, kind === "priority"
        ? { recap_priority: value as "normal" | "high" }
        : { recap_placement: value as "topics" | "research" });
      toast({ title: "Scheduled news recap policy saved" });
      onFeedsChanged();
    } catch (error: unknown) {
      setPriority(oldPriority); setPlacement(oldPlacement);
      toast({ title: "Update failed", description: errorMessage(error), variant: "destructive" });
    } finally { setSaving(null); }
  };

  const setIncludePolicy = async (checked: boolean) => {
    const previous = included;
    setIncluded(checked);
    setSaving("include");
    try {
      await updateFeedSettings(feed.id, { include_in_recaps: checked });
      toast({
        title: checked ? "Included in scheduled news recaps" : "Excluded from scheduled news recaps",
        description: checked
          ? isEpisodeSource
            ? "Completed episode summaries can now contribute to morning, evening, and custom news recaps."
            : "This is independent of whether the source appears in All Articles."
          : "The source still syncs and remains available in its own feed.",
      });
      onFeedsChanged();
    } catch (error: unknown) {
      setIncluded(previous);
      toast({ title: "Update failed", description: errorMessage(error), variant: "destructive" });
    } finally {
      setSaving(null);
    }
  };

  const setSignalPolicy = async (checked: boolean) => {
    const previous = signalOnly;
    setSignalOnly(checked);
    setSaving("signal");
    try {
      await updateFeedSettings(feed.id, { recap_signal_only: checked });
      toast({
        title: checked ? "High-signal filter enabled" : "All eligible items included",
        description: checked
          ? "Routine noise is scanned but only material developments can enter a recap."
          : "Items from this source follow the normal recap selection rules.",
      });
      onFeedsChanged();
    } catch (error: unknown) {
      setSignalOnly(previous);
      toast({ title: "Update failed", description: errorMessage(error), variant: "destructive" });
    } finally {
      setSaving(null);
    }
  };

  const savePrompt = async () => {
    const normalized = prompt.trim();
    setSaving("prompt");
    try {
      await updateFeedSettings(feed.id, { recap_prompt: normalized || null });
      setPrompt(normalized);
      setSavedPrompt(normalized);
      toast({
        title: normalized ? "Recap focus saved" : "Recap focus cleared",
        description: normalized
          ? signalOnly
            ? "This now defines what high signal means for this source."
            : "This source-specific focus will guide recap selection and emphasis."
          : "This source now follows only the active recap's general instructions.",
      });
      onFeedsChanged();
    } catch (error: unknown) {
      toast({ title: "Update failed", description: errorMessage(error), variant: "destructive" });
    } finally {
      setSaving(null);
    }
  };

  const promptDirty = prompt.trim() !== savedPrompt;

  return (
    <div className={`rounded-lg border border-border/60 overflow-hidden bg-background/50 ${className}`}>
      <div className="flex items-center gap-2 px-2.5 py-2">
        <Newspaper className="w-3.5 h-3.5 text-muted-foreground/70" />
        <div className="flex-1 min-w-0">
          <p className="text-[11px] font-medium text-foreground/90">Include in scheduled news recaps</p>
          <p className="text-[10px] text-muted-foreground">
            {isEpisodeSource
              ? "Completed episode summaries only by default; Episode Brief automation is separate"
              : "Morning, evening, and custom news recaps; independent of All Articles"}
          </p>
        </div>
        <Switch
          checked={included}
          onCheckedChange={setIncludePolicy}
          disabled={saving !== null}
          className="h-4 w-7"
        />
      </div>

      {included && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 px-2.5 py-2 border-t border-border/50">
            <label className="space-y-1 text-[11px] font-medium">
              <span>Recap priority</span>
              <select aria-label="Recap priority" value={priority} disabled={saving !== null}
                onChange={e => savePresentation("priority", e.target.value)}
                className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-xs disabled:opacity-50">
                <option value="normal">Normal</option><option value="high">High</option>
              </select>
              <span className="block text-[10px] font-normal leading-relaxed text-muted-foreground">High favors relevant items before input limits and gives findings more emphasis—not greater factual trust.</span>
            </label>
            <label className="space-y-1 text-[11px] font-medium">
              <span>Recap placement</span>
              <select aria-label="Recap placement" value={placement} disabled={saving !== null}
                onChange={e => savePresentation("placement", e.target.value)}
                className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-xs disabled:opacity-50">
                <option value="topics">Within news topics</option><option value="research">Separate: Research &amp; Tracking</option>
              </select>
              <span className="block text-[10px] font-normal leading-relaxed text-muted-foreground">Keep research and practical updates together after the news. Empty sections are omitted.</span>
            </label>
          </div>
          <div className="flex items-start gap-2 px-2.5 py-2 border-t border-border/50 bg-secondary/20">
            <Sparkles className="w-3.5 h-3.5 mt-0.5 text-primary/75" />
            <div className="flex-1 min-w-0">
              <p className="text-[11px] font-medium text-foreground/90">High-signal only</p>
              <p className="text-[10px] leading-relaxed text-muted-foreground">
                Scan this source before scheduled news recaps, but admit only material developments. A custom focus below defines what signal means here.
              </p>
            </div>
            <Switch
              checked={signalOnly}
              onCheckedChange={setSignalPolicy}
              disabled={saving !== null}
              className="h-4 w-7 mt-0.5"
            />
          </div>

          <div className="border-t border-border/50">
            <button
              type="button"
              onClick={() => setPromptExpanded((value) => !value)}
              className="w-full flex items-start gap-2 px-2.5 py-2 text-left hover:bg-secondary/20 transition-colors"
            >
              <MessageSquareText className="w-3.5 h-3.5 mt-0.5 text-muted-foreground/70" />
              <div className="flex-1 min-w-0">
                <p className="text-[11px] font-medium text-foreground/90">
                  Scheduled news recap focus <span className="font-normal text-muted-foreground">(optional)</span>
                </p>
                <p className="text-[10px] leading-relaxed text-muted-foreground truncate">
                  {savedPrompt || "Define what to look for in this source"}
                </p>
              </div>
              {promptExpanded
                ? <ChevronDown className="w-3.5 h-3.5 mt-0.5 text-muted-foreground" />
                : <ChevronRight className="w-3.5 h-3.5 mt-0.5 text-muted-foreground" />}
            </button>

            {promptExpanded && (
              <div className="px-2.5 pb-2.5 space-y-2 bg-secondary/10">
                <textarea
                  value={prompt}
                  onChange={(event) => setPrompt(event.target.value)}
                  maxLength={4000}
                  rows={4}
                  placeholder="Example: Surface only zoning decisions, major construction projects, school closures, tax changes, or local companies making consequential moves. Ignore routine events, sports, and minor incidents."
                  className="w-full rounded-md border border-border bg-background px-2.5 py-2 text-xs leading-relaxed outline-none focus:ring-1 focus:ring-primary resize-y"
                />
                <div className="flex items-center gap-2">
                  <span className="text-[10px] text-muted-foreground mr-auto">
                    {prompt.length}/4000 · Used only for scheduled news recap screening and emphasis
                  </span>
                  {savedPrompt && (
                    <button
                      type="button"
                      onClick={() => setPrompt("")}
                      disabled={saving !== null}
                      className="text-[10px] text-muted-foreground hover:text-foreground disabled:opacity-50"
                    >
                      Clear
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={savePrompt}
                    disabled={!promptDirty || saving !== null}
                    className="rounded-md bg-primary px-2.5 py-1 text-[10px] font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-40"
                  >
                    {saving === "prompt" ? "Saving…" : "Save focus"}
                  </button>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
