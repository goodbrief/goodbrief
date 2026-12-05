import { useSettingsSurface } from "./settings/SettingsSurface";
import { errorMessage } from "@/lib/errorMessage";
import { Modal } from "@/components/ui/modal";
import SourceFollowingControl from "@/components/SourceFollowingControl";
import { useEffect, useState } from "react";
import { BookOpen, Loader2, RefreshCw, RotateCcw, Save, Settings2, Trash2, X } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { deleteFeed, patchExtractionConfig, updateFeedSettings } from "@/lib/api";
import { http } from "@/lib/http";
import { AI_FEATURES, AVAILABLE_MODELS, fetchUserPreferences } from "@/lib/preferencesApi";
import { fetchPublicationAdapters, publicationAdapterById, type PublicationAdapterDescriptor } from "@/lib/publicationAdapters";
import { ModelSelect } from "@/components/ModelSelect";
import { Switch } from "@/components/ui/switch";
import FeedRecapPolicy from "@/components/FeedRecapPolicy";
import FeedSyncBadge from "@/components/FeedSyncBadge";
import type { Feed } from "@/types/rss";

const publicationFeature = AI_FEATURES.find((feature) => feature.id === "publication_summary")!;

function modelLabel(value: string): string {
  return AVAILABLE_MODELS.find((model) => model.value === value)?.label || value;
}

export default function PublicationManager({ open, onOpenChange, feeds, onChanged }: { open: boolean; onOpenChange: (open: boolean) => void; feeds: Feed[]; onChanged: () => void }) {
  const surface = useSettingsSurface();
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [model, setModel] = useState("");
  const [modelOverride, setModelOverride] = useState(false);
  const [globalModel, setGlobalModel] = useState(publicationFeature.defaultModel);
  const [adapters, setAdapters] = useState<PublicationAdapterDescriptor[]>([]);
  const { toast } = useToast();

  useEffect(() => {
    if (!open) return;
    void Promise.all([fetchPublicationAdapters(), fetchUserPreferences()])
      .then(([catalog, prefs]) => {
        setAdapters(catalog);
        setGlobalModel(prefs.model_preferences?.publication_summary || publicationFeature.defaultModel);
      })
      .catch(() => setAdapters([]));
  }, [open]);

  if (!open) return null;
  const publications = feeds.filter((feed) => feed.feedType === "publication");
  const cfg = (feed: Feed) => feed.extractionConfig || {};
  const adapterFor = (feed: Feed) => {
    const config = cfg(feed);
    return publicationAdapterById(adapters, config.publication_adapter || (config.manual ? "manual_upload" : "pdf_feed"));
  };

  const run = async (feed: Feed) => {
    setBusy(feed.id);
    try { await http.post(`/api/publications/sources/${feed.id}/sync`, {}); toast({ title: "Publication checked" }); }
    catch (error: unknown) { toast({ title: "Sync failed", description: errorMessage(error), variant: "destructive" }); }
    finally { setBusy(null); onChanged(); }
  };
  const toggleConfig = async (feed: Feed, key: string, value: boolean) => {
    setBusy(feed.id);
    try { await patchExtractionConfig(feed.id, { [key]: value }); onChanged(); }
    catch (error: unknown) { toast({ title: "Could not save", description: errorMessage(error), variant: "destructive" }); }
    finally { setBusy(null); }
  };
  const remove = async (feed: Feed) => {
    if (!confirm(`Permanently delete "${feed.title}" and all its stored history (articles, episodes, transcripts, notes and source data)? This cannot be undone. ${cfg(feed).manual === true ? "" : "To keep history, cancel and use “Stop following — keep history” instead."}`)) return;
    setBusy(feed.id);
    try { await deleteFeed(feed.id); onChanged(); }
    catch (error: unknown) { toast({ title: "Could not delete", description: errorMessage(error), variant: "destructive" }); }
    finally { setBusy(null); }
  };
  const beginEditing = (feed: Feed) => {
    const config = cfg(feed);
    const adapter = adapterFor(feed);
    setEditing(feed.id);
    setPrompt(String(config.publication_prompt || adapter?.defaultPrompt || ""));
    setModel(String(config.publication_model || globalModel));
    setModelOverride(!!config.publication_model);
  };
  const saveCustomization = async (feed: Feed) => {
    setBusy(feed.id);
    const adapter = adapterFor(feed);
    const inheritedPrompt = adapter?.defaultPrompt?.trim() || "";
    const normalizedPrompt = prompt.trim();
    try {
      await patchExtractionConfig(feed.id, {
        publication_prompt: !normalizedPrompt || normalizedPrompt === inheritedPrompt ? null : normalizedPrompt,
        publication_model: modelOverride ? (model.trim() || globalModel) : null,
      });
      setEditing(null); onChanged(); toast({ title: "Publication analysis settings saved" });
    } catch (error: unknown) { toast({ title: "Could not save", description: errorMessage(error), variant: "destructive" }); }
    finally { setBusy(null); }
  };

  return <Modal enabled={!surface.embedded} label="Publications" onClose={() => onOpenChange(false)}><div className={surface.outer}>
    <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl bg-background shadow-xl sm:rounded-2xl">
      <div className="flex items-center justify-between border-b border-border px-5 py-4"><div><h2 className="flex items-center gap-2 font-serif text-lg font-semibold"><BookOpen className="h-4 w-4 text-primary" /> Manage publications</h2><p className="mt-0.5 text-xs text-muted-foreground">Source adapters, issue analysis, and scheduled-news-recap participation.</p></div><button onClick={() => onOpenChange(false)} className="rounded-lg p-1 hover:bg-secondary"><X className="h-5 w-5 text-muted-foreground" /></button></div>
      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        {!publications.length && <p className="py-10 text-center text-sm text-muted-foreground">No publications yet.</p>}
        {publications.map((feed) => {
          const config = cfg(feed);
          const adapter = adapterFor(feed);
          const manual = adapter?.id === "manual_upload" || config.manual === true;
          const customPrompt = !!String(config.publication_prompt || "").trim();
          const customModel = !!String(config.publication_model || "").trim();
          return <div key={feed.id} className="overflow-hidden rounded-xl border border-border bg-background">
            <div className="p-4">
              <div className="flex items-start gap-3"><span className="text-xl">📚</span><div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold">{feed.title}</p><div className="mt-1 flex flex-wrap items-center gap-1.5"><span className="rounded-full bg-secondary px-2 py-0.5 text-[10px] font-medium">{adapter?.label || "Unknown publication adapter"}</span><FeedSyncBadge feed={feed} /></div><p className="mt-1 truncate text-[10px] text-muted-foreground">{manual ? adapter?.description : feed.url}</p></div>{!manual && <button onClick={() => run(feed)} disabled={busy === feed.id} className="rounded-lg p-2 hover:bg-secondary" title="Check for issues">{busy === feed.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4 text-muted-foreground" />}</button>}<button onClick={() => remove(feed)} disabled={busy === feed.id} className="rounded-lg p-2 hover:bg-secondary"><Trash2 className="h-4 w-4 text-destructive" /></button></div>
              {!manual && <div className="mt-4 grid gap-3 border-t border-border pt-3 sm:grid-cols-2"><div className="flex items-center gap-3"><div className="flex-1"><p className="text-xs font-medium">Analyze new issues</p><p className="text-[10px] text-muted-foreground">Use the effective model and your key; never backfill older archive issues</p></div><Switch checked={config.auto_process !== false} onCheckedChange={(checked) => toggleConfig(feed, "auto_process", checked)} /></div></div>}
              <div className="mt-3 flex items-center gap-3"><div className="flex-1"><p className="text-xs font-medium">Show in All Articles</p></div><Switch checked={!feed.excludeFromAll} onCheckedChange={async (checked) => { setBusy(feed.id); try { await updateFeedSettings(feed.id, { exclude_from_all: !checked }); onChanged(); } finally { setBusy(null); } }} /></div>
              <SourceFollowingControl feed={feed} onFeedsChanged={onChanged} />
              <FeedRecapPolicy feed={feed} onFeedsChanged={onChanged} />
            </div>
            <div className="border-t border-border bg-secondary/15 px-4 py-3">
              {editing === feed.id ? <div className="space-y-4">
                <div><div className="flex items-center justify-between gap-3"><div><p className="text-xs font-medium">Issue-analysis model</p><p className="text-[10px] text-muted-foreground">Global PDF Publication Brief model: {modelLabel(globalModel)}</p></div><Switch checked={modelOverride} onCheckedChange={(checked) => { setModelOverride(checked); if (!checked) setModel(globalModel); }} /></div>{modelOverride && <div className="mt-2"><ModelSelect value={model} defaultModel={publicationFeature.defaultModel} onChange={setModel} featureId="publication_summary" /></div>}</div>
                <div><div className="flex items-center justify-between gap-2"><div><p className="text-xs font-medium">Publication structure</p><p className="text-[10px] text-muted-foreground">{adapter?.defaultPrompt ? `Starts from the ${adapter.label} registry default.` : "No adapter-specific default; the global prompt applies."}</p></div>{adapter?.defaultPrompt && <button onClick={() => setPrompt(adapter.defaultPrompt || "")} className="inline-flex items-center gap-1 text-[10px] text-primary hover:underline"><RotateCcw className="h-3 w-3" /> Reset</button>}</div><textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} rows={9} maxLength={12000} className="mt-2 w-full resize-y rounded-lg bg-background px-3 py-2 font-mono text-xs outline-none ring-1 ring-border focus:ring-primary" placeholder="Recurring sections, figures, and issue structure…" /><p className="mt-1 text-right text-[10px] text-muted-foreground">{prompt.length.toLocaleString()} / 12,000</p></div>
                <div className="flex justify-end gap-2"><button onClick={() => setEditing(null)} className="rounded-lg border border-border px-3 py-1.5 text-xs">Cancel</button><button onClick={() => saveCustomization(feed)} disabled={busy === feed.id} className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground"><Save className="h-3.5 w-3.5" /> Save analysis settings</button></div>
              </div> : <button onClick={() => beginEditing(feed)} className="flex w-full items-center justify-between text-left"><div><p className="text-xs font-medium">Issue analysis</p><p className="mt-0.5 text-[10px] text-muted-foreground">{customModel ? `Model override: ${modelLabel(config.publication_model)}` : `Global model: ${modelLabel(globalModel)}`} · {customPrompt ? "Custom structure" : adapter?.defaultPrompt ? "Adapter structure default" : "Global structure only"}</p></div><Settings2 className="h-4 w-4 text-muted-foreground" /></button>}
            </div>
          </div>;
        })}
      </div>
    </div>
  </div></Modal>;
}
