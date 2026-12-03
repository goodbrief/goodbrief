import { errorMessage } from "@/lib/errorMessage";
import { useState } from "react";
import { PauseCircle, PlayCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { patchExtractionConfig } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import type { Feed } from "@/types/rss";

/** Changes ingestion only: never deletes content or rewrites recap/visibility policy. */
export default function SourceFollowingControl({ feed, onFeedsChanged, className = "" }: {
  feed: Feed; onFeedsChanged: () => void; className?: string;
}) {
  const [saving, setSaving] = useState(false);
  const { toast } = useToast();
  const config = feed.extractionConfig as Record<string, unknown> | undefined;
  const stopped = config?.paused === true;
  const agentNews = feed.feedType === "agent_news";
  const email = feed.feedType === "newsletter";
  // These containers have no subscription to stop. Manual uploads remain explicit.
  if (["web", "notes"].includes(feed.feedType || "") || feed.url.startsWith("bookmarks://") || config?.manual === true) return null;
  const toggle = async () => {
    setSaving(true);
    try {
      await patchExtractionConfig(feed.id, { paused: !stopped });
      onFeedsChanged();
      toast({ title: agentNews ? (stopped ? "Deliveries resumed" : "Deliveries stopped — history kept") : stopped ? "Following resumed" : "Stopped following — history kept",
        description: "Existing content stays searchable. Visibility and news recap settings are unchanged." });
    } catch (error: unknown) {
      toast({ title: "Could not update source", description: errorMessage(error), variant: "destructive" });
    } finally { setSaving(false); }
  };
  return <div className={`rounded-lg border border-border bg-secondary/20 p-3 ${className}`}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="flex items-center gap-1.5 text-xs font-medium">
        {stopped ? <PauseCircle className="h-3.5 w-3.5" /> : <PlayCircle className="h-3.5 w-3.5" />}
        {stopped ? "Stopped · history retained" : agentNews ? "Accepting deliveries" : "Following"}
      </p>
      <Button type="button" size="sm" variant="outline" disabled={saving} onClick={toggle}
        aria-label={`${agentNews ? (stopped ? "Resume deliveries" : "Stop deliveries") : stopped ? "Resume following" : "Stop following"} ${feed.title}`}
        className="h-auto min-h-8 whitespace-normal text-xs">
        {saving ? "Saving…" : agentNews ? (stopped ? "Resume deliveries" : "Stop deliveries — keep history") : stopped ? "Resume following" : "Stop following — keep history"}
      </Button>
    </div>
    <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
      {agentNews ? "Stopping rejects new deliveries without deleting history. Retrying an already accepted delivery still returns its receipt." : email
        ? "Stopping ignores new incoming emails and pauses queued processing. It does not unsubscribe at the publisher; ignored emails are not recovered on resume."
        : "Stopping pauses automatic checks and source processing. History stays searchable; explicit one-off actions still work."}
      {" "}Work already running may finish. All Articles visibility and news recap inclusion are separate settings.
    </p>
  </div>;
}
