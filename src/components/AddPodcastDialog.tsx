import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import type { FeedRow } from "@/types/apiRows";
import { errorMessage } from "@/lib/errorMessage";
import { useEffect, useRef, useState } from "react";
import { Headphones, Loader2, Search, X, Rss, Clock, Sparkles, Users, ExternalLink } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { http } from "@/lib/http";
import { syncPodcastFeed } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import { Modal } from "@/components/ui/modal";

interface PodcastResult {
  id: string;
  title: string;
  author: string;
  feedUrl: string;
  appleUrl: string;
  artworkUrl: string;
  genres: string[];
  episodeCount: number | null;
}

interface PodcastPreview {
  feedUrl: string;
  appleShowId: string | null;
  title: string;
  description: string;
  author: string | null;
  siteUrl: string | null;
  artworkUrl: string | null;
  language: string | null;
  episodes: Array<{ title: string; description: string; publishedAt: string; durationSeconds: number | null }>;
}

function duration(seconds: number | null): string {
  if (!seconds) return "";
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m`;
}

export default function AddPodcastDialog({ open, onOpenChange, onPodcastAdded }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPodcastAdded: () => void;
}) {
  const { displayZone: timeZone } = useReaderTimeZone();
  const { toast } = useToast();
  const [tab, setTab] = useState<"search" | "url">("search");
  const [query, setQuery] = useState("");
  const [manualUrl, setManualUrl] = useState("");
  const [results, setResults] = useState<PodcastResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [preview, setPreview] = useState<PodcastPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [autoTranscribe, setAutoTranscribe] = useState(false);
  const [speakerNames, setSpeakerNames] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (open) return;
    setQuery(""); setManualUrl(""); setResults([]); setSearched(false); setPreview(null);
    setAutoTranscribe(false); setSpeakerNames("");
  }, [open]);
  if (!open) return null;

  const search = async (value: string) => {
    if (value.trim().length < 2) { setResults([]); setSearched(false); return; }
    setSearching(true);
    try {
      const data = await http.post<{ results: PodcastResult[] }>("/api/podcast/discover", { query: value.trim() });
      setResults(data.results || []); setSearched(true);
    } catch (error: unknown) {
      toast({ title: "Search failed", description: errorMessage(error), variant: "destructive" });
    } finally { setSearching(false); }
  };

  const changeQuery = (value: string) => {
    setQuery(value);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => search(value), 400);
  };

  const loadPreview = async (url: string) => {
    setPreview(null); setPreviewing(true);
    try {
      const data = await http.post<PodcastPreview>("/api/podcast/preview", { url });
      setPreview(data);
      setSpeakerNames(data.author || "");
    } catch (error: unknown) {
      toast({ title: "Podcast not found", description: errorMessage(error), variant: "destructive" });
    } finally { setPreviewing(false); }
  };

  const add = async () => {
    if (!preview) return;
    setAdding(true);
    try {
      const existing = await http.get<FeedRow[]>("/api/feeds", { query: { url: preview.feedUrl } });
      if (existing.length) {
        throw new Error(existing[0].feed_type === "podcast"
          ? "You already follow this podcast"
          : "This RSS URL is already followed as another feed. Remove that feed first, then add it as a podcast.");
      }
      const names = speakerNames.split(/[,\n]/).map((name) => name.trim()).filter(Boolean).slice(0, 20);
      const feed = await http.post<FeedRow>("/api/feeds", {
        title: preview.title,
        url: preview.feedUrl,
        category: "Podcasts",
        icon: "🎙️",
        feed_type: "podcast",
        extraction_config: {
          auto_transcribe: autoTranscribe,
          speaker_names: names,
          author: preview.author,
          language: preview.language,
          artwork_url: preview.artworkUrl,
          site_url: preview.siteUrl,
          ...(preview.appleShowId ? { apple_show_id: preview.appleShowId } : {}),
          history_limit: 20,
        },
      });
      if (feed?.id) {
        // Make the episodes visible before closing. Long STT is drained by the
        // separate hourly processor so feed sync never waits for transcription.
        await syncPodcastFeed(feed.id);
      }
      toast({
        title: "Podcast followed",
        description: autoTranscribe ? "Episodes are ready; the latest will enter the hourly Episode Brief queue using your saved keys." : "Episodes are ready. Create Episode Briefs only when you want them.",
      });
      onPodcastAdded(); onOpenChange(false);
    } catch (error: unknown) {
      toast({ title: "Couldn't follow podcast", description: errorMessage(error), variant: "destructive" });
    } finally { setAdding(false); }
  };

  return (
    <Modal label="Add podcast" onClose={() => onOpenChange(false)}><div className="fixed inset-0 z-50 bg-foreground/40 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4">
      <div className="bg-background rounded-t-2xl sm:rounded-2xl w-full max-w-4xl max-h-[92vh] overflow-hidden flex flex-col shadow-xl safe-bottom">
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <div>
            <h2 className="font-serif text-lg font-semibold flex items-center gap-2"><Headphones className="w-4 h-4 text-primary" /> Follow a Podcast</h2>
            <p className="text-xs text-muted-foreground mt-0.5">Find the official RSS feed, preview recent episodes, then choose when AI processing runs.</p>
          </div>
          <button onClick={() => onOpenChange(false)} className="p-1.5 rounded-lg hover:bg-secondary"><X className="w-5 h-5" /></button>
        </div>
        <div className="flex border-b border-border">
          <button onClick={() => setTab("search")} className={`flex-1 py-2.5 text-sm font-medium ${tab === "search" ? "border-b-2 border-primary" : "text-muted-foreground"}`}><Search className="inline w-3.5 h-3.5 mr-1.5" />Search podcasts</button>
          <button onClick={() => setTab("url")} className={`flex-1 py-2.5 text-sm font-medium ${tab === "url" ? "border-b-2 border-primary" : "text-muted-foreground"}`}><Rss className="inline w-3.5 h-3.5 mr-1.5" />RSS or Apple URL</button>
        </div>
        <div className="flex flex-col md:flex-row flex-1 min-h-0">
          <div className="md:w-[44%] border-b md:border-b-0 md:border-r border-border flex flex-col min-h-[260px]">
            <div className="p-3 border-b border-border">
              {tab === "search" ? (
                <div className="relative"><Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" /><Input value={query} onChange={(e) => changeQuery(e.target.value)} placeholder="Search by show, host, or topic…" className="pl-9" autoFocus />{searching && <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 animate-spin" />}</div>
              ) : (
                <div className="flex gap-2"><Input value={manualUrl} onChange={(e) => setManualUrl(e.target.value)} placeholder="RSS feed or podcasts.apple.com URL" autoFocus /><Button onClick={() => loadPreview(manualUrl)} disabled={!manualUrl.trim() || previewing}>{previewing ? <Loader2 className="w-4 h-4 animate-spin" /> : "Identify"}</Button></div>
              )}
            </div>
            <div className="overflow-y-auto p-2 flex-1">
              {tab === "search" && !searched && !searching && <div className="text-center px-6 py-12 text-sm text-muted-foreground"><Headphones className="w-8 h-8 mx-auto mb-3 opacity-30" />Search Apple Podcasts to identify the canonical show and RSS feed.</div>}
              {tab === "search" && searched && !results.length && <p className="text-sm text-muted-foreground text-center py-10">No podcasts found.</p>}
              {results.map((item) => (
                <button key={item.id} onClick={() => loadPreview(item.appleUrl || item.id)} className="w-full flex gap-3 p-2.5 rounded-xl hover:bg-secondary text-left transition-colors">
                  <img src={item.artworkUrl} alt="" className="w-14 h-14 rounded-xl object-cover bg-secondary flex-shrink-0" />
                  <div className="min-w-0 flex-1"><p className="text-sm font-semibold line-clamp-2">{item.title}</p><p className="text-xs text-muted-foreground truncate mt-0.5">{item.author}</p><p className="text-[10px] text-muted-foreground/70 mt-1 truncate">{item.genres.slice(0, 3).join(" · ")}{item.episodeCount ? ` · ${item.episodeCount} episodes` : ""}</p></div>
                </button>
              ))}
            </div>
          </div>
          <div className="md:w-[56%] overflow-y-auto p-5">
            {previewing ? <div className="h-full flex items-center justify-center text-sm text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin mr-2" />Reading the official feed…</div> : !preview ? (
              <div className="h-full min-h-[280px] flex items-center justify-center text-center text-sm text-muted-foreground px-8">Select a result to verify its publisher, artwork, and recent playable episodes.</div>
            ) : (
              <div className="space-y-5">
                <div className="flex gap-4"><img src={preview.artworkUrl || ""} alt="" className="w-24 h-24 rounded-2xl object-cover bg-secondary" /><div className="min-w-0"><h3 className="font-serif text-xl font-semibold leading-tight">{preview.title}</h3><p className="text-sm text-muted-foreground mt-1">{preview.author}</p>{preview.siteUrl && <a href={preview.siteUrl} target="_blank" rel="noreferrer" className="text-xs text-primary inline-flex items-center gap-1 mt-2">Publisher site <ExternalLink className="w-3 h-3" /></a>}</div></div>
                <p className="text-xs text-muted-foreground line-clamp-4 leading-relaxed">{preview.description}</p>
                <div className="rounded-xl border border-border overflow-hidden"><div className="px-3 py-2 bg-secondary/50 text-xs font-semibold">Recent episodes</div>{preview.episodes.slice(0, 4).map((episode) => <div key={`${episode.publishedAt}-${episode.title}`} className="px-3 py-2.5 border-t border-border"><p className="text-xs font-medium line-clamp-2">{episode.title}</p><p className="text-[10px] text-muted-foreground mt-1 flex gap-2"><span>{new Date(episode.publishedAt).toLocaleDateString(undefined, { timeZone })}</span>{episode.durationSeconds && <span className="flex items-center gap-1"><Clock className="w-2.5 h-2.5" />{duration(episode.durationSeconds)}</span>}</p></div>)}</div>
                <div className="rounded-xl bg-secondary/60 p-3 space-y-3">
                  <div className="flex items-center justify-between gap-3"><div className="flex gap-2"><Sparkles className="w-4 h-4 text-primary mt-0.5" /><div><p className="text-sm font-medium">Automatically create Episode Briefs</p><p className="text-[11px] text-muted-foreground">Transcribes and summarizes the latest episode. Off by default because it uses your own provider quotas; scheduled news recap participation is configured separately.</p></div></div><Switch checked={autoTranscribe} onCheckedChange={setAutoTranscribe} /></div>
                  <div><label className="text-[11px] font-medium flex items-center gap-1.5 mb-1"><Users className="w-3 h-3" />Known recurring speakers (optional)</label><Input value={speakerNames} onChange={(e) => setSpeakerNames(e.target.value)} placeholder="Harry Stebbings, Jason Lemkin, Rory O'Driscoll" className="h-8 text-xs" /><p className="text-[10px] text-muted-foreground mt-1">Improves name spelling and evidence-based Speaker 0/1 mapping; it never forces an unsupported identity.</p></div>
                </div>
                <Button onClick={add} disabled={adding} className="w-full">{adding ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Following…</> : <><Headphones className="w-4 h-4 mr-2" />Follow {preview.title}</>}</Button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div></Modal>
  );
}
