import { useSettingsSurface } from "./settings/SettingsSurface";
import { errorMessage } from "@/lib/errorMessage";
import { Modal } from "@/components/ui/modal";
import SourceFollowingControl from "@/components/SourceFollowingControl";
import { useEffect, useState } from "react";
import { Check, ChevronDown, ChevronRight, Eye, EyeOff, Headphones, Loader2, Pencil, RefreshCw, RotateCcw, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { deleteFeed, patchExtractionConfig, syncPodcastFeed, updateFeedSettings } from "@/lib/api";
import { fetchAISettingsDefaults, fetchAISettingsPreferences } from "@/lib/preferencesApi";
import { http } from "@/lib/http";
import { useToast } from "@/hooks/use-toast";
import FeedSyncBadge from "@/components/FeedSyncBadge";
import FeedRecapPolicy from "@/components/FeedRecapPolicy";
import type { Feed } from "@/types/rss";

export default function PodcastManager({ open, onOpenChange, feeds, onFeedsChanged }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  feeds: Feed[];
  onFeedsChanged: () => void;
}) {
  const surface = useSettingsSurface();
  const { toast } = useToast();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [speakerDraft, setSpeakerDraft] = useState<Record<string, string>>({});
  const [promptDraft, setPromptDraft] = useState<Record<string, string>>({});
  const [defaultPrompt, setDefaultPrompt] = useState("");

  useEffect(() => {
    if (!open) return;
    Promise.all([fetchAISettingsDefaults(), fetchAISettingsPreferences()])
      .then(([defaults, preferences]) => setDefaultPrompt(preferences.podcast_episode_recap?.customPrompt?.trim() || defaults.prompts.podcast_episode || ""))
      .catch(() => {});
    setSpeakerDraft(Object.fromEntries(feeds.map((feed) => [feed.id, (feed.extractionConfig?.speaker_names || []).join(", ")])));
    setPromptDraft(Object.fromEntries(feeds.map((feed) => [feed.id, String(feed.extractionConfig?.custom_prompt || "")])));
  }, [open, feeds]);
  if (!open) return null;

  const run = async (feed: Feed, action: () => Promise<unknown>, success: string) => {
    setBusyId(feed.id);
    try { await action(); toast({ title: success }); onFeedsChanged(); }
    catch (error: unknown) { toast({ title: "Update failed", description: errorMessage(error), variant: "destructive" }); }
    finally { setBusyId(null); }
  };

  const saveDetails = async (feed: Feed) => run(feed, async () => {
    const names = (speakerDraft[feed.id] || "").split(/[,\n]/).map((name) => name.trim()).filter(Boolean).slice(0, 20);
    await patchExtractionConfig(feed.id, { speaker_names: names, custom_prompt: (promptDraft[feed.id] || "").trim() || null });
  }, "Podcast AI settings saved");

  return (
    <Modal enabled={!surface.embedded} label="Podcasts" onClose={() => onOpenChange(false)}><div className={surface.outer}>
      <div className={surface.inner("bg-background rounded-t-2xl sm:rounded-2xl w-full max-w-2xl max-h-[88vh] flex flex-col safe-bottom")}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-border"><div><h2 className="font-serif text-lg font-semibold flex items-center gap-2"><Headphones className="w-4 h-4 text-primary" /> Manage Podcasts</h2><p className="text-xs text-muted-foreground">Dedicated Episode Brief automation and prompts; scheduled news recap controls are labelled separately.</p></div><button onClick={() => onOpenChange(false)} className="p-1.5 rounded hover:bg-secondary"><X className="w-5 h-5" /></button></div>
        <div className="overflow-y-auto p-3 space-y-2">
          {!feeds.length && <p className="text-sm text-muted-foreground text-center py-10">No podcasts followed yet.</p>}
          {feeds.map((feed) => {
            const cfg = feed.extractionConfig || {};
            const expanded = expandedId === feed.id;
            const custom = !!(promptDraft[feed.id] || "").trim();
            return <div key={feed.id} className="border border-border rounded-xl overflow-hidden">
              <div className="p-3 flex gap-3 items-center">
                {cfg.artwork_url ? <img src={cfg.artwork_url} alt="" className="w-12 h-12 rounded-xl object-cover bg-secondary" /> : <div className="w-12 h-12 rounded-xl bg-secondary flex items-center justify-center">🎙️</div>}
                <div className="flex-1 min-w-0">
                  {editingId === feed.id ? <div className="flex gap-1"><Input value={title} onChange={(e) => setTitle(e.target.value)} className="h-8" autoFocus /><Button size="sm" variant="ghost" onClick={() => run(feed, () => http.patch(`/api/feeds/${feed.id}`, { title: title.trim() }), "Podcast renamed").then(() => setEditingId(null))}><Check className="w-4 h-4" /></Button></div> : <><p className="text-sm font-semibold truncate">{feed.title}</p><p className="text-[10px] text-muted-foreground truncate">{cfg.author || feed.url}</p><FeedSyncBadge feed={feed} /></>}
                </div>
                <Button variant="ghost" size="sm" className="h-8 w-8 p-0" onClick={() => { setEditingId(feed.id); setTitle(feed.title); }}><Pencil className="w-3.5 h-3.5" /></Button>
                <Button variant="ghost" size="sm" className="h-8 w-8 p-0" disabled={busyId === feed.id} onClick={() => run(feed, () => syncPodcastFeed(feed.id), "Podcast synced")}><RefreshCw className={`w-3.5 h-3.5 ${busyId === feed.id ? "animate-spin" : ""}`} /></Button>
                <Button variant="ghost" size="sm" className="h-8 w-8 p-0" onClick={() => { if (confirm(`Permanently delete "${feed.title}" and all its stored history (articles, episodes, transcripts, notes and source data)? This cannot be undone. To keep history, cancel and use “Stop following — keep history” instead.`)) run(feed, () => deleteFeed(feed.id), "Podcast deleted"); }}><Trash2 className="w-3.5 h-3.5 text-destructive" /></Button>
              </div>
              <div className="px-3 pb-3 grid sm:grid-cols-2 gap-2">
                <div className="flex items-center gap-2 rounded-lg bg-secondary/50 px-2.5 py-2"><div className="flex-1"><p className="text-xs">Auto-create latest Episode Brief</p><p className="text-[10px] text-muted-foreground">Transcribe, identify speakers, and summarize</p></div><Switch checked={cfg.auto_transcribe === true} disabled={busyId === feed.id} onCheckedChange={(checked) => run(feed, () => patchExtractionConfig(feed.id, { auto_transcribe: checked }), checked ? "Automatic Episode Briefs enabled" : "Automatic Episode Briefs disabled")} /></div>
                <div className="flex items-center gap-2 rounded-lg bg-secondary/50 px-2.5 py-2">{feed.excludeFromAll ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}<span className="text-xs flex-1">Show in All Articles</span><Switch checked={!feed.excludeFromAll} disabled={busyId === feed.id} onCheckedChange={() => run(feed, () => updateFeedSettings(feed.id, { exclude_from_all: !feed.excludeFromAll }), "Visibility updated")} /></div>
                <SourceFollowingControl feed={feed} onFeedsChanged={onFeedsChanged} className="sm:col-span-2" />
                <FeedRecapPolicy feed={feed} onFeedsChanged={onFeedsChanged} className="sm:col-span-2" />
              </div>
              <button onClick={() => setExpandedId(expanded ? null : feed.id)} className="w-full border-t border-border px-3 py-2 flex items-center gap-2 text-xs text-muted-foreground hover:bg-secondary/40">{expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}Episode Brief speakers & prompt <span className="ml-auto">{custom ? "Custom Episode Brief" : "Global Episode Brief"}</span></button>
              {expanded && <div className="border-t border-border p-3 space-y-3">
                <div><label className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Known recurring speakers</label><Input value={speakerDraft[feed.id] || ""} onChange={(e) => setSpeakerDraft((prev) => ({ ...prev, [feed.id]: e.target.value }))} placeholder="Names separated by commas" className="mt-1 h-8 text-xs" /></div>
                <div><div className="flex items-center justify-between"><label className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Episode Brief prompt</label>{custom && <button onClick={() => setPromptDraft((prev) => ({ ...prev, [feed.id]: "" }))} className="text-[10px] text-muted-foreground flex items-center gap-1"><RotateCcw className="w-3 h-3" />Use global Episode Brief prompt</button>}</div><Textarea value={custom ? promptDraft[feed.id] : defaultPrompt} onChange={(e) => setPromptDraft((prev) => ({ ...prev, [feed.id]: e.target.value === defaultPrompt ? "" : e.target.value }))} rows={9} className="mt-1 text-xs font-mono" /><p className="text-[10px] text-muted-foreground mt-1">{custom ? "This show overrides the global Podcast Episode Brief prompt. It does not change scheduled news recap selection." : "Showing the global Podcast Episode Brief default. Editing creates a show-specific Episode Brief override."}</p></div>
                <Button size="sm" onClick={() => saveDetails(feed)} disabled={busyId === feed.id}>{busyId === feed.id && <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />}Save Episode Brief settings</Button>
              </div>}
            </div>;
          })}
        </div>
      </div>
    </div></Modal>
  );
}
