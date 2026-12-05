import { errorMessage } from "@/lib/errorMessage";
import { Modal } from "@/components/ui/modal";
import { useState, useRef, useEffect } from "react";
import {
  X, Rss, Loader2, Search, Globe, ExternalLink,
  ChevronRight, ChevronDown, Eye, Plus, Calendar, Users, FileText
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { addFeed } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import { http } from "@/lib/http";
import { formatDistanceToNow } from "date-fns";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onFeedAdded: () => void;
}

interface FeedResult {
  title: string;
  url: string;
  description: string;
  siteUrl: string;
  siteName: string;
  favicon: string | null;
  subscribers?: number;
  language?: string;
}

interface GroupedResults {
  [siteName: string]: FeedResult[];
}

interface PreviewItem {
  title: string;
  excerpt: string;
  published_at: string;
  image_url: string | null;
}

interface FeedPreview {
  title: string;
  description: string;
  siteUrl: string;
  items: PreviewItem[];
  hydrationPolicy?: {
    hydrateContent: boolean;
    mode: "article_pages" | "feed_content" | "known_incompatible";
    reason: string;
    automatic: boolean;
  };
}

function normalizeFeedUrl(rawUrl: string): string | null {
  try {
    return new URL(/^https?:\/\//i.test(rawUrl.trim()) ? rawUrl.trim() : `https://${rawUrl.trim()}`).toString();
  } catch {
    return null;
  }
}

function hydrationConfig(preview: FeedPreview | null, override: boolean | null): Record<string, unknown> {
  const policy = preview?.hydrationPolicy;
  if (!policy) return {};
  const hydrateContent = override ?? policy.hydrateContent;
  return {
    hydrate_content: hydrateContent,
    hydration_policy_auto: override === null,
    hydration_policy_mode: override === null ? policy.mode : (hydrateContent ? "article_pages" : "feed_content"),
    hydration_policy_reason: override === null ? policy.reason : "Chosen during feed setup.",
  };
}

function HydrationPolicyControl({
  preview,
  override,
  onOverride,
}: {
  preview: FeedPreview;
  override: boolean | null;
  onOverride: (value: boolean) => void;
}) {
  const policy = preview.hydrationPolicy;
  if (!policy) return null;
  const enabled = override ?? policy.hydrateContent;
  const heading = enabled
    ? "Fetch each article page"
    : policy.mode === "feed_content"
      ? "Use the full text already in this feed"
      : "Keep this feed as supplied";

  return (
    <div className="border-l-2 border-primary bg-secondary/35 px-3 py-2.5">
      <div className="flex items-start gap-2.5">
        <FileText className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-primary" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <p className="text-[11px] font-semibold leading-tight text-foreground">{heading}</p>
            <span className="text-[9px] uppercase tracking-wide text-muted-foreground/70">
              {override === null ? "Auto" : "Your choice"}
            </span>
          </div>
          <p className="mt-1 text-[10px] leading-relaxed text-muted-foreground">{policy.reason}</p>
          <div className="mt-2 flex items-center justify-between gap-3">
            <span className="text-[10px] font-medium text-foreground">Fetch article pages</span>
            <Switch checked={enabled} onCheckedChange={onOverride} className="h-4 w-7" />
          </div>
        </div>
      </div>
    </div>
  );
}

function isYcLaunchesFeedUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.startsWith("http") ? rawUrl : `https://${rawUrl}`);
    const hostname = parsed.hostname.toLowerCase().replace(/^www\./, "");
    const pathname = parsed.pathname.replace(/\/+$/, "") || "/";
    return parsed.protocol === "https:" && hostname === "ycombinator.com" && pathname === "/launches";
  } catch {
    return false;
  }
}

const SRF_BILDER_FEED_URL = "https://www.srf.ch/news/bnf/rss/19032223";
const SRF_BILDER_SUBTYPE = "srf_bilder_der_woche";

function isSrfBilderFeedUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.startsWith("http") ? rawUrl : `https://${rawUrl}`);
    const hostname = parsed.hostname.toLowerCase().replace(/^www\./, "");
    const pathname = parsed.pathname.replace(/\/+$/, "") || "/";
    return parsed.protocol === "https:" && hostname === "srf.ch" && pathname === "/news/bnf/rss/19032223";
  } catch {
    return false;
  }
}

export default function AddFeedDialog({ open, onOpenChange, onFeedAdded }: Props) {
  const { toast } = useToast();
  const [tab, setTab] = useState<"search" | "manual">("search");

  // Search state
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [grouped, setGrouped] = useState<GroupedResults>({});
  const [expandedSites, setExpandedSites] = useState<Set<string>>(new Set());
  const [searched, setSearched] = useState(false);

  // Preview state
  const [previewFeed, setPreviewFeed] = useState<FeedResult | null>(null);
  const [preview, setPreview] = useState<FeedPreview | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewHydrationOverride, setPreviewHydrationOverride] = useState<boolean | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);

  // Manual state
  const [url, setUrl] = useState("");
  const [useProxyFetch, setUseProxyFetch] = useState(false);
  const [hasBrightDataKey, setHasBrightDataKey] = useState<boolean | null>(null);
  const [useSrfBilderPreset, setUseSrfBilderPreset] = useState(false);
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("Uncategorized");
  const [manualPreview, setManualPreview] = useState<FeedPreview | null>(null);
  const [manualPreviewUrl, setManualPreviewUrl] = useState<string | null>(null);
  const [manualPreviewError, setManualPreviewError] = useState<string | null>(null);
  const [manualHydrationOverride, setManualHydrationOverride] = useState<boolean | null>(null);
  const [analyzingManual, setAnalyzingManual] = useState(false);
  const [adding, setAdding] = useState(false);

  const searchTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const manualAnalysisSequence = useRef(0);

  useEffect(() => {
    if (!open) {
      setQuery(""); setGrouped({}); setSearched(false);
      setPreviewFeed(null); setPreview(null); setPreviewUrl(null); setPreviewHydrationOverride(null);
      setUrl(""); setTitle(""); setCategory("Uncategorized"); setUseProxyFetch(false); setUseSrfBilderPreset(false);
      setManualPreview(null); setManualPreviewUrl(null); setManualPreviewError(null); setManualHydrationOverride(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setHasBrightDataKey(null);
    http.get<{ api_keys?: Record<string, unknown> }>("/api/auth/api-keys")
      .then((data) => setHasBrightDataKey(typeof data.api_keys?.brightdata === "string" && !!String(data.api_keys.brightdata).trim()))
      .catch(() => setHasBrightDataKey(false));
  }, [open]);

  useEffect(() => {
    const analysisId = ++manualAnalysisSequence.current;
    if (!open || tab !== "manual" || !url.trim() || isYcLaunchesFeedUrl(url) || isSrfBilderFeedUrl(url)) {
      setManualPreview(null);
      setManualPreviewUrl(null);
      setManualPreviewError(null);
      setAnalyzingManual(false);
      return;
    }
    const feedUrl = normalizeFeedUrl(url);
    if (!feedUrl) return;
    setAnalyzingManual(true);
    setManualPreviewError(null);
    const timer = setTimeout(async () => {
      try {
        const data = await http.post<FeedPreview>("/api/feeds/preview", { url: feedUrl });
        if (analysisId !== manualAnalysisSequence.current) return;
        setManualPreview(data);
        setManualPreviewUrl(feedUrl);
        setManualHydrationOverride(null);
      } catch (err: unknown) {
        if (analysisId !== manualAnalysisSequence.current) return;
        setManualPreview(null);
        setManualPreviewUrl(feedUrl);
        setManualPreviewError(errorMessage(err) || "Feed analysis failed");
      } finally {
        if (analysisId === manualAnalysisSequence.current) setAnalyzingManual(false);
      }
    }, 650);
    return () => clearTimeout(timer);
  }, [open, tab, url]);


  if (!open) return null;

  const doSearch = async (q: string) => {
    if (q.trim().length < 2) { setGrouped({}); setSearched(false); return; }
    setSearching(true);
    try {
      const data = await http.post<{ results?: GroupedResults }>("/api/feeds/search", { query: q.trim() });
      setGrouped(data.results || {});
      setSearched(true);
      // Auto-expand single sites
      const sites = Object.keys(data.results || {});
      if (sites.length <= 3) setExpandedSites(new Set(sites));
      else setExpandedSites(new Set([sites[0]]));
    } catch {
      setGrouped({});
    } finally {
      setSearching(false);
    }
  };

  const handleQueryChange = (v: string) => {
    setQuery(v);
    if (searchTimeout.current) clearTimeout(searchTimeout.current);
    searchTimeout.current = setTimeout(() => doSearch(v), 500);
  };

  const loadPreview = async (feed: FeedResult) => {
    setPreviewFeed(feed);
    setPreview(null);
    setPreviewUrl(null);
    setPreviewHydrationOverride(null);
    setLoadingPreview(true);
    try {
      const data = await http.post<FeedPreview>("/api/feeds/preview", { url: feed.url });
      setPreview(data);
      setPreviewUrl(feed.url);
    } catch {
      setPreview(null);
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleAddFromSearch = async (feed: FeedResult) => {
    setAdding(true);
    try {
      const analyzed = previewUrl === feed.url && preview
        ? preview
        : await http.post<FeedPreview>("/api/feeds/preview", { url: feed.url });
      const override = previewUrl === feed.url ? previewHydrationOverride : null;
      await addFeed(
        { title: feed.title, url: feed.url, category: "Uncategorized", icon: "📡" },
        { extractionConfig: hydrationConfig(analyzed, override) },
      );
      toast({ title: "Feed added", description: `${feed.title} has been added.` });
      onFeedAdded();
      onOpenChange(false);
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setAdding(false);
    }
  };

  const handleManualAdd = async () => {
    if (!url.trim()) return;
    setAdding(true);
    try {
      const feedUrl = normalizeFeedUrl(url);
      if (!feedUrl) throw new Error("Enter a valid feed URL.");
      const isYcLaunches = isYcLaunchesFeedUrl(feedUrl);
      const isSrfBilder = useSrfBilderPreset && isSrfBilderFeedUrl(feedUrl);
      if (useProxyFetch && hasBrightDataKey !== true) {
        throw new Error("Add your Bright Data key in Settings → Connections → Provider keys before enabling proxy fetch.");
      }
      const feedTitle = title.trim() || (isYcLaunches
        ? "Y Combinator Launches"
        : isSrfBilder
          ? "SRF Bilder der Woche"
          : new URL(feedUrl).hostname.replace("www.", ""));
      let analyzed = manualPreviewUrl === feedUrl ? manualPreview : null;
      if (!analyzed && !isYcLaunches && !isSrfBilder && !useProxyFetch) {
        analyzed = await http.post<FeedPreview>("/api/feeds/preview", { url: feedUrl });
      }
      const extractionConfig: Record<string, unknown> = {
        ...hydrationConfig(analyzed, manualHydrationOverride),
        ...(useProxyFetch && !isYcLaunches && !isSrfBilder
          ? { fetch_via: "brightdata", min_hours_between_syncs: 24 }
          : {}),
      };
      await addFeed({
        title: feedTitle,
        url: feedUrl,
        category,
        icon: isYcLaunches ? "🚀" : isSrfBilder ? "📸" : "📡",
        feedType: "rss",
        feedSubtype: isSrfBilder ? SRF_BILDER_SUBTYPE : undefined,
        excludeFromAll: isSrfBilder ? true : undefined,
        includeInRecaps: isSrfBilder ? true : undefined,
      }, { extractionConfig });
      toast({ title: "Feed added", description: `${feedTitle} has been added.` });
      setUrl(""); setTitle(""); setCategory("Uncategorized"); setUseProxyFetch(false); setUseSrfBilderPreset(false);
      setManualPreview(null); setManualPreviewUrl(null); setManualHydrationOverride(null);
      onFeedAdded();
      onOpenChange(false);
    } catch (err: unknown) {
      toast({ title: "Error", description: errorMessage(err), variant: "destructive" });
    } finally {
      setAdding(false);
    }
  };

  const toggleSite = (site: string) => {
    setExpandedSites(prev => {
      const next = new Set(prev);
      if (next.has(site)) next.delete(site);
                else next.add(site);
      return next;
    });
  };

  const siteEntries = Object.entries(grouped);
  const totalResults = Object.values(grouped).flat().length;

  return (
    <Modal label="Add feed" onClose={() => onOpenChange(false)}><div className="fixed inset-0 z-50 bg-foreground/40 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="bg-background rounded-t-2xl sm:rounded-2xl w-full max-w-2xl flex flex-col overflow-hidden safe-bottom"
        style={{ maxHeight: "calc(100vh - 2rem)", minHeight: 480 }}>

        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-border flex-shrink-0">
          <h2 className="font-serif text-lg font-semibold flex items-center gap-2">
            <Rss className="w-4 h-4" /> Add Feed
          </h2>
          <button onClick={() => onOpenChange(false)} className="p-1 rounded-lg hover:bg-secondary transition-colors">
            <X className="w-5 h-5 text-muted-foreground" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-border flex-shrink-0">
          {(["search", "manual"] as const).map(t => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`flex-1 px-4 py-2.5 text-sm font-medium transition-colors capitalize
                ${tab === t
                  ? "border-b-2 border-primary text-foreground"
                  : "text-muted-foreground hover:text-foreground"}`}
            >
              {t === "search" ? "🔍 Search Feeds" : "🔗 Add by URL"}
            </button>
          ))}
        </div>

        {tab === "search" && (
          <div className="flex flex-1 min-h-0">
            {/* Left: search + results */}
            <div className={`flex flex-col ${previewFeed ? "w-[52%]" : "w-full"} border-r border-border transition-all`}>
              <div className="p-3 border-b border-border flex-shrink-0">
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                  <Input
                    value={query}
                    onChange={e => handleQueryChange(e.target.value)}
                    placeholder="Search by topic, publication name…"
                    className="pl-9 h-9 text-sm"
                    autoFocus
                  />
                  {searching && <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 animate-spin text-muted-foreground" />}
                </div>
              </div>

              <div className="flex-1 overflow-y-auto">
                {!searched && !searching && (
                  <div className="flex flex-col items-center justify-center h-full py-12 text-center px-6">
                    <Search className="w-8 h-8 text-muted-foreground/40 mb-3" />
                    <p className="text-sm text-muted-foreground">Search for feeds by topic, site name, or keyword</p>
                    <p className="text-xs text-muted-foreground/60 mt-1">e.g. "technology", "BBC", "climate"</p>
                  </div>
                )}

                {searched && siteEntries.length === 0 && !searching && (
                  <div className="flex flex-col items-center justify-center h-full py-12 text-center px-6">
                    <Globe className="w-8 h-8 text-muted-foreground/40 mb-3" />
                    <p className="text-sm text-muted-foreground">No feeds found for "{query}"</p>
                    <button onClick={() => setTab("manual")} className="text-xs text-primary hover:underline mt-2">
                      Add by URL instead →
                    </button>
                  </div>
                )}

                {siteEntries.length > 0 && (
                  <div className="p-2">
                    <p className="text-[10px] text-muted-foreground px-2 py-1">
                      {totalResults} feed{totalResults !== 1 ? "s" : ""} from {siteEntries.length} site{siteEntries.length !== 1 ? "s" : ""}
                    </p>
                    {siteEntries.map(([site, feeds]) => {
                      const isExpanded = expandedSites.has(site);
                      const isMulti = feeds.length > 1;
                      return (
                        <div key={site} className="mb-1">
                          {/* Site header */}
                          <button
                            onClick={() => isMulti ? toggleSite(site) : loadPreview(feeds[0])}
                            className={`w-full flex items-center gap-2 px-2 py-2 rounded-lg text-left hover:bg-secondary/60 transition-colors
                              ${previewFeed?.url === feeds[0]?.url && !isMulti ? "bg-secondary" : ""}`}
                          >
                            {feeds[0].favicon ? (
                              <img src={feeds[0].favicon} alt="" className="w-4 h-4 rounded-sm flex-shrink-0 object-cover" onError={e => (e.currentTarget.style.display = "none")} />
                            ) : (
                              <Globe className="w-4 h-4 text-muted-foreground flex-shrink-0" />
                            )}
                            <div className="flex-1 min-w-0">
                              <span className="text-sm font-medium truncate block">{site}</span>
                              {!isMulti && (
                                <span className="text-[10px] text-muted-foreground truncate block">{feeds[0].title !== site ? feeds[0].title : feeds[0].description}</span>
                              )}
                            </div>
                            {isMulti ? (
                              <>
                                <span className="text-[10px] text-muted-foreground bg-secondary px-1.5 py-0.5 rounded-full flex-shrink-0">
                                  {feeds.length} feeds
                                </span>
                                {isExpanded ? <ChevronDown className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" /> : <ChevronRight className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />}
                              </>
                            ) : (
                              <div className="flex items-center gap-1 flex-shrink-0">
                                <button
                                  onClick={e => { e.stopPropagation(); loadPreview(feeds[0]); }}
                                  className="p-1 rounded hover:bg-background/80 transition-colors"
                                  title="Preview"
                                >
                                  <Eye className="w-3.5 h-3.5 text-muted-foreground" />
                                </button>
                                <button
                                  onClick={e => { e.stopPropagation(); handleAddFromSearch(feeds[0]); }}
                                  disabled={adding}
                                  className="p-1 rounded hover:bg-background/80 transition-colors"
                                  title="Add feed"
                                >
                                  <Plus className="w-3.5 h-3.5 text-primary" />
                                </button>
                              </div>
                            )}
                          </button>

                          {/* Expanded sub-feeds */}
                          {isMulti && isExpanded && (
                            <div className="ml-4 border-l border-border pl-2 mt-0.5 space-y-0.5">
                              {feeds.map(feed => (
                                <button
                                  key={feed.url}
                                  onClick={() => loadPreview(feed)}
                                  className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left hover:bg-secondary/60 transition-colors
                                    ${previewFeed?.url === feed.url ? "bg-secondary" : ""}`}
                                >
                                  <Rss className="w-3 h-3 text-muted-foreground flex-shrink-0" />
                                  <div className="flex-1 min-w-0">
                                    <span className="text-xs font-medium truncate block">{feed.title}</span>
                                    {feed.description && (
                                      <span className="text-[10px] text-muted-foreground truncate block">{feed.description}</span>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-1 flex-shrink-0">
                                    <button
                                      onClick={e => { e.stopPropagation(); loadPreview(feed); }}
                                      className="p-1 rounded hover:bg-background/80 transition-colors"
                                      title="Preview"
                                    >
                                      <Eye className="w-3 h-3 text-muted-foreground" />
                                    </button>
                                    <button
                                      onClick={e => { e.stopPropagation(); handleAddFromSearch(feed); }}
                                      disabled={adding}
                                      className="p-1 rounded hover:bg-background/80 transition-colors"
                                      title="Add"
                                    >
                                      <Plus className="w-3 h-3 text-primary" />
                                    </button>
                                  </div>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* Right: preview panel */}
            {previewFeed && (
              <div className="flex flex-col w-[48%] overflow-hidden">
                {/* Preview header */}
                <div className="px-4 py-3 border-b border-border flex-shrink-0">
                  <div className="flex items-start gap-2">
                    {previewFeed.favicon ? (
                      <img src={previewFeed.favicon} alt="" className="w-5 h-5 rounded mt-0.5 flex-shrink-0 object-cover" onError={e => (e.currentTarget.style.display = "none")} />
                    ) : (
                      <Rss className="w-4 h-4 text-muted-foreground mt-0.5 flex-shrink-0" />
                    )}
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold truncate">{preview?.title || previewFeed.title}</p>
                      {preview?.description && (
                        <p className="text-[10px] text-muted-foreground mt-0.5 line-clamp-2">{preview.description}</p>
                      )}
                      {previewFeed.subscribers && (
                        <div className="flex items-center gap-1 mt-1">
                          <Users className="w-2.5 h-2.5 text-muted-foreground" />
                          <span className="text-[10px] text-muted-foreground">{previewFeed.subscribers.toLocaleString()} subscribers</span>
                        </div>
                      )}
                    </div>
                  </div>
                  {!loadingPreview && preview?.hydrationPolicy && (
                    <div className="mt-3">
                      <HydrationPolicyControl
                        preview={preview}
                        override={previewHydrationOverride}
                        onOverride={setPreviewHydrationOverride}
                      />
                    </div>
                  )}
                  <Button
                    size="sm"
                    onClick={() => handleAddFromSearch(previewFeed)}
                    disabled={adding}
                    className="w-full mt-3 h-8 text-xs"
                  >
                    {adding ? <Loader2 className="w-3.5 h-3.5 animate-spin mr-1" /> : <Plus className="w-3.5 h-3.5 mr-1" />}
                    Add this feed
                  </Button>
                  {previewFeed.siteUrl && (
                    <a href={previewFeed.siteUrl} target="_blank" rel="noopener noreferrer"
                      className="flex items-center gap-1 text-[10px] text-muted-foreground hover:text-primary transition-colors mt-1.5">
                      <ExternalLink className="w-2.5 h-2.5" /> Visit website
                    </a>
                  )}
                </div>

                {/* Preview articles */}
                <div className="flex-1 overflow-y-auto">
                  {loadingPreview ? (
                    <div className="flex items-center justify-center py-12">
                      <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
                    </div>
                  ) : preview?.items?.length ? (
                    <div className="p-2 space-y-0.5">
                      <p className="text-[10px] text-muted-foreground px-2 py-1 uppercase tracking-wide font-medium">Recent articles</p>
                      {preview.items.map((item, i) => (
                        <div key={i} className="px-2 py-2 rounded-lg hover:bg-secondary/40 transition-colors">
                          <p className="text-xs font-medium leading-tight line-clamp-2">{item.title}</p>
                          {item.excerpt && (
                            <p className="text-[10px] text-muted-foreground mt-0.5 line-clamp-2 leading-relaxed">{item.excerpt}</p>
                          )}
                          <div className="flex items-center gap-1 mt-1">
                            <Calendar className="w-2.5 h-2.5 text-muted-foreground/60" />
                            <span className="text-[9px] text-muted-foreground/60">
                              {formatDistanceToNow(new Date(item.published_at), { addSuffix: true })}
                            </span>
                            {item.image_url && (
                              <span className="text-[9px] text-muted-foreground/50 ml-1">📷</span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : preview && (
                    <div className="flex flex-col items-center justify-center py-12 text-center px-4">
                      <p className="text-xs text-muted-foreground">Could not load preview</p>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {tab === "manual" && (
          <div className="p-5 space-y-4 overflow-y-auto">
            <div>
              <p className="text-[10px] text-muted-foreground mb-1.5 uppercase tracking-wide font-medium">Supported sources</p>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => { setUrl("https://www.ycombinator.com/launches"); setTitle("Y Combinator Launches"); setCategory("Startups"); setUseProxyFetch(false); setUseSrfBilderPreset(false); }}
                  className="rounded-lg border border-border/60 bg-secondary/30 px-3 py-2 text-left hover:border-primary/40 hover:bg-secondary/50 transition-colors"
                >
                  <span className="text-sm">🚀</span><span className="ml-2 text-xs font-medium">YC Launches</span>
                </button>
                <button
                  type="button"
                  onClick={() => { setUrl(SRF_BILDER_FEED_URL); setTitle("SRF Bilder der Woche"); setCategory("Switzerland"); setUseProxyFetch(false); setUseSrfBilderPreset(true); }}
                  className="rounded-lg border border-border/60 bg-secondary/30 px-3 py-2 text-left hover:border-primary/40 hover:bg-secondary/50 transition-colors"
                >
                  <span className="text-sm">📸</span><span className="ml-2 text-xs font-medium">SRF Bilder der Woche</span>
                </button>
              </div>
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Feed URL *</label>
              <Input
                value={url}
                onChange={e => { setUrl(e.target.value); if (!isSrfBilderFeedUrl(e.target.value)) setUseSrfBilderPreset(false); }}
                placeholder="https://example.com/feed.xml"
                autoFocus
              />
              <p className="text-[10px] text-muted-foreground mt-1">RSS, Atom, or one of the supported source presets above</p>
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Title (optional)</label>
              <Input
                value={title}
                onChange={e => setTitle(e.target.value)}
                placeholder="Auto-detected from URL"
              />
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Category</label>
              <Input
                value={category}
                onChange={e => setCategory(e.target.value)}
                placeholder="Uncategorized"
              />
            </div>
            {!isYcLaunchesFeedUrl(url) && !isSrfBilderFeedUrl(url) && analyzingManual && (
              <div className="flex items-center gap-2 border-l-2 border-muted-foreground/30 bg-secondary/25 px-3 py-2 text-[10px] text-muted-foreground">
                <Loader2 className="h-3 w-3 animate-spin" /> Checking feed format and article-text coverage…
              </div>
            )}
            {!isYcLaunchesFeedUrl(url) && !isSrfBilderFeedUrl(url) && !analyzingManual &&
              manualPreview && manualPreviewUrl === normalizeFeedUrl(url) && (
                <HydrationPolicyControl
                  preview={manualPreview}
                  override={manualHydrationOverride}
                  onOverride={setManualHydrationOverride}
                />
              )}
            {!isYcLaunchesFeedUrl(url) && !isSrfBilderFeedUrl(url) && !analyzingManual &&
              manualPreviewError && manualPreviewUrl === normalizeFeedUrl(url) && (
                <div className="border-l-2 border-destructive/60 bg-destructive/5 px-3 py-2 text-[10px] leading-relaxed text-muted-foreground">
                  Feed analysis could not complete: {manualPreviewError}. Check the URL, or use Bright Data if the source blocks cloud requests.
                </div>
              )}
            {isYcLaunchesFeedUrl(url) ? (
              <div className="p-2.5 rounded-lg bg-secondary/40 border border-border/60 text-[11px] text-muted-foreground leading-snug">
                <span className="font-medium text-foreground">YC Launches is supported directly.</span> Each launch becomes a normal article and is checked hourly—no proxy or AI extraction cost.
              </div>
            ) : isSrfBilderFeedUrl(url) ? (
              <label className="flex items-start gap-2 p-2.5 rounded-lg bg-secondary/40 border border-border/60 cursor-pointer">
                <input
                  type="checkbox"
                  checked={useSrfBilderPreset}
                  onChange={e => setUseSrfBilderPreset(e.target.checked)}
                  className="mt-0.5 accent-primary"
                />
                <div className="text-[11px] text-muted-foreground leading-snug">
                  <span className="font-medium text-foreground">Track only SRF Bilder der Woche.</span> Saves the complete captioned gallery directly, hides it from All Articles by default, and includes it in scheduled news recaps. No proxy or AI extraction cost.
                </div>
              </label>
            ) : (
              <label className="flex items-start gap-2 p-2.5 rounded-lg bg-secondary/40 border border-border/60 cursor-pointer">
                <input
                  type="checkbox"
                  checked={useProxyFetch}
                  onChange={e => setUseProxyFetch(e.target.checked)}
                  disabled={hasBrightDataKey !== true}
                  className="mt-0.5 accent-primary"
                />
                <div className="text-[11px] text-muted-foreground leading-snug">
                  <span className="font-medium text-foreground">Route via Bright Data</span> — for sources that block datacenter IPs (you'll see "fetch failed" otherwise). Polls every 24h by default. Costs ~$0.0015 per fetch and always uses your key.
                  {hasBrightDataKey === false && <span className="mt-1 block text-amber-600">Add your key first in Settings → Connections → Provider keys.</span>}
                  {hasBrightDataKey === null && <span className="mt-1 block">Checking your saved key…</span>}
                </div>
              </label>
            )}
            <Button onClick={handleManualAdd} disabled={adding || !url.trim()} className="w-full">
              {adding ? <><Loader2 className="w-4 h-4 animate-spin mr-2" />Adding…</> : "Add Feed"}
            </Button>
          </div>
        )}
      </div>
    </div></Modal>
  );
}
