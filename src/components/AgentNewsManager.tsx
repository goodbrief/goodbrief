import { useSettingsSurface } from "./settings/SettingsSurface";
import { errorMessage } from "@/lib/errorMessage";
import { Modal } from "@/components/ui/modal";
import { useState } from "react";
import { Bot, Copy, Loader2, Trash2, X } from "lucide-react";
import { http } from "@/lib/http";
import { deleteFeed, updateFeedSettings } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import SourceFollowingControl from "./SourceFollowingControl";
import FeedRecapPolicy from "./FeedRecapPolicy";
import type { Feed } from "@/types/rss";

export default function AgentNewsManager({ open, onOpenChange, feeds, onFeedsChanged }: {
  open: boolean; onOpenChange: (open: boolean) => void; feeds: Feed[]; onFeedsChanged: () => void;
}) {
  const surface = useSettingsSurface();
  const [title, setTitle] = useState("");
  const [drafts, setDrafts] = useState<Record<string,string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const { toast } = useToast();
  if (!open) return null;
  const run = async (id: string, action: () => Promise<unknown>, message: string) => {
    setBusy(id);
    try { await action(); onFeedsChanged(); toast({ title: message }); }
    catch (error: unknown) { toast({ title: "Could not update Agent News", description: errorMessage(error), variant: "destructive" }); }
    finally { setBusy(null); }
  };
  return <Modal enabled={!surface.embedded} label="Agent News" onClose={() => onOpenChange(false)}><div className={surface.outer}>
    <section aria-labelledby="agent-news-heading" className={surface.inner("bg-background rounded-t-2xl sm:rounded-2xl w-full max-w-xl max-h-[90dvh] flex flex-col safe-bottom")}>
      <header className="p-5 border-b border-border flex items-start gap-3">
        <Bot className="w-5 h-5 text-primary mt-1" />
        <div className="flex-1"><h2 id="agent-news-heading" className="text-lg font-semibold">Agent News</h2>
          <p className="text-xs text-muted-foreground mt-1">Research and private file attachments delivered by your connected agents. No email forwarding.</p></div>
        <Button variant="ghost" size="icon" aria-label="Close Agent News" onClick={() => onOpenChange(false)}><X className="w-4 h-4" /></Button>
      </header>
      <div className="p-4 overflow-y-auto space-y-4">
        <p className="text-xs text-muted-foreground leading-relaxed">
          Enable <strong>Deliver Agent News</strong> for your client in <a href="?panel=connections&sub=assistants" className="text-primary underline">MCP settings</a>.
          {" "}Channel management requires the separate Sources permission. Existing connections are not granted new rights automatically.
        </p>
        <form className="flex gap-2" onSubmit={e => { e.preventDefault(); if (title.trim()) void run("new", async () => {
          await http.post("/api/feeds", { title: title.trim(), feed_type: "agent_news", category: "Agent News", icon: "🤖", include_in_recaps: true });
          setTitle("");
        }, "Agent News channel created"); }}>
          <Input aria-label="New channel name" value={title} onChange={e => setTitle(e.target.value)} placeholder="Grok daily research" maxLength={200} />
          <Button type="submit" disabled={busy !== null || !title.trim()}>Create channel</Button>
        </form>
        {!feeds.some(f => f.feedType === "agent_news") && <p className="text-sm text-muted-foreground py-4">Create a channel, then give its ID to your agent. Reports appear as searchable articles.</p>}
        {feeds.filter(f => f.feedType === "agent_news").map(feed => <div key={feed.id} className="rounded-xl border border-border p-3 space-y-3">
          <div className="flex items-center gap-2">
            <Input aria-label={`Channel name: ${feed.title}`} value={drafts[feed.id] ?? feed.title} maxLength={200}
              onChange={e => setDrafts(prev => ({ ...prev, [feed.id]: e.target.value }))} />
            <Button size="sm" variant="outline" disabled={busy !== null || !(drafts[feed.id] || "").trim() || drafts[feed.id] === feed.title}
              onClick={() => run(feed.id, () => http.patch(`/api/feeds/${feed.id}`, { title: drafts[feed.id].trim() }), "Channel renamed")}>Save</Button>
            <Button size="icon" variant="ghost" aria-label={`Delete ${feed.title} and history`} disabled={busy !== null} onClick={() => {
              if (confirm(`Permanently delete "${feed.title}" and all delivered articles and history? To keep history, cancel and stop deliveries instead.`)) void run(feed.id, () => deleteFeed(feed.id), "Channel and history deleted");
            }}><Trash2 className="w-4 h-4 text-destructive" /></Button>
          </div>
          <div className="flex flex-wrap gap-2 items-center text-xs text-muted-foreground">
            <code className="break-all flex-1">{feed.id}</code>
            <Button size="sm" variant="ghost" onClick={async () => {
              try { await navigator.clipboard.writeText(feed.id); toast({ title: "Channel ID copied" }); }
              catch { toast({ title: "Copy failed; select the channel ID above", variant: "destructive" }); }
            }}><Copy className="w-3 h-3 mr-1" />Copy ID</Button>
            {busy === feed.id && <Loader2 className="w-3 h-3 animate-spin" />}
          </div>
          <SourceFollowingControl feed={feed} onFeedsChanged={onFeedsChanged} />
          <label className="flex items-center justify-between gap-3 text-xs">
            Show in All Articles
            <Switch checked={!feed.excludeFromAll} disabled={busy !== null} onCheckedChange={checked =>
              run(feed.id, () => updateFeedSettings(feed.id, { exclude_from_all: !checked }), "Visibility updated")} />
          </label>
          <FeedRecapPolicy feed={feed} onFeedsChanged={onFeedsChanged} />
        </div>)}
      </div>
    </section>
  </div></Modal>;
}
