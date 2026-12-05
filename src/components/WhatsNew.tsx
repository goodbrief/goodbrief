import { RecapImage } from "./RecapImage";
import { placedRecapWidgets } from "../../api/src/lib/recapWidgetOrder";
import { civilClock } from "../../api/src/lib/civilTime";
import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import type { DigestRunResponse } from "@/lib/api";
import { errorMessage } from "@/lib/errorMessage";
import { legacyRecapFor } from "@/adapters/registry";
import CustomRecapDialog, { type CustomRecapRequest } from "./CustomRecapDialog";
import { recapTitle, recapLabel, recapPreview } from "@/lib/recapPresentation";
import { assertDigestRunSucceeded,digestRunIsPending } from "@/lib/api";
import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { Sunrise, Sunset, RefreshCw, Sparkles, ExternalLink, Search, MessageSquareText, Youtube, Headphones, Check, Loader2, ChevronDown, Link as LinkIcon } from "lucide-react";
import { http } from "@/lib/http";
import { reconcileRecapAudio } from "@/lib/recapAudio";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useToast } from "@/hooks/use-toast";
import { saveUserPreferences } from "@/lib/preferencesApi";
import { useRouteField } from "@/hooks/useAppRoute";
import { RecapInputDetails } from "./RecapInputDetails";
import MarketOffHours, { type MarketOffHoursQuote } from "./MarketOffHours";

interface ArticleRef {
  ref: number;
  title: string;
  source: string;
  url: string;
  articleId?: string;
  /** Set when the article has a thumbnail-worthy image rehosted on our
   *  cached-image route. Renderer auto-attaches it under any bullet that
   *  cites this ref. Populated server-side in digests.ts:articleRefs. */
  imageUrl?: string;
  /** Up to 3 gallery images for the same article (lead image + first gallery
   *  shots). Newer digests populate this; older ones only have imageUrl. */
  imageUrls?: string[];
  /** Full caption+orientation photo gallery for recap_section feeds (SRF
   *  "Bilder der Woche"). Rendered full-width, portraits 2-up, with captions. */
  gallery?: GalleryPhoto[];
  recapSection?: string;
}

interface GalleryPhoto {
  url: string;
  caption?: string;
  alt?: string;
  portrait?: boolean;
}

/** A leading emoji cluster (incl. ZWJ sequences, flags, skin-tone modifiers,
 *  variation selectors) plus its trailing space. The recap prompt makes every
 *  bullet start with a relevant emoji, so we use it AS the list marker rather
 *  than rendering a redundant ● disc next to it. */
const LEADING_EMOJI =
  /^((?:\p{Extended_Pictographic}|\p{Regional_Indicator}{2})(?:\u200D\p{Extended_Pictographic}|\uFE0F|[\u{1F3FB}-\u{1F3FF}])*)\s*/u;

/** Gallery-image URLs (up to 3) for the first thumb-bearing [[N]] ref in a
 *  line, or null. Lets the bullet/paragraph render path attach a thumbnail row
 *  without re-running the citation regex inside RichText. Mirrors the same
 *  per-line logic the email render does in digests.ts:sendDigestEmail. */
export function pickThumbsForLine(line: string, refs: ArticleRef[]): string[] | null {
  const m = line.matchAll(/\[\[(\d+)\]\]/g);
  for (const match of m) {
    const ref = refs.find((r) => r.ref === parseInt(match[1]));
    if (ref?.imageUrls?.length) return ref.imageUrls.slice(0, 3);
    if (ref?.imageUrl) return [ref.imageUrl];
  }
  return null;
}

/** The full photo gallery for the first cited ref that has one (recap_section
 *  feeds like SRF "Bilder der Woche"), or null. Takes precedence over the 3-up
 *  thumbnail strip — rendered full-width with captions, portraits paired 2-up. */
export function pickGalleryForLine(line: string, refs: ArticleRef[]): GalleryPhoto[] | null {
  const m = line.matchAll(/\[\[(\d+)\]\]/g);
  for (const match of m) {
    const ref = refs.find((r) => r.ref === parseInt(match[1]));
    if (ref?.gallery?.length) return ref.gallery;
  }
  return null;
}

/** Group a gallery into rows: two consecutive portraits → one 2-up row;
 *  everything else (landscape, or a lone portrait) → its own full-width row. */
export function groupGallery(items: GalleryPhoto[]): GalleryPhoto[][] {
  const rows: GalleryPhoto[][] = [];
  for (let i = 0; i < items.length; ) {
    if (items[i].portrait && items[i + 1]?.portrait) {
      rows.push([items[i], items[i + 1]]);
      i += 2;
    } else {
      rows.push([items[i]]);
      i += 1;
    }
  }
  return rows;
}

/** The 📸 photo section: each photo full-width (portraits paired 2-up) with the
 *  caption underneath. Spans only — the parent is an inline flex column. */
export function RecapGallery({ items }: { items: GalleryPhoto[] }) {
  return (
    <span className="block mt-2 space-y-2">
      {groupGallery(items).map((row, ri) => (
        <span key={ri} className={row.length === 2 ? "grid grid-cols-2 gap-2" : "block"}>
          {row.map((it) => (
            <span key={it.url} className="block">
              <RecapImage src={it.url} alt={it.alt || it.caption || ""} loading="lazy" className="block w-full h-auto rounded-md"
                caption={it.caption && <span className="block text-[11px] text-muted-foreground mt-1 leading-snug">{it.caption}</span>} />
            </span>
          ))}
        </span>
      ))}
    </span>
  );
}

interface WeatherDay {
  label: string; code: number; emoji: string; min: number; max: number;
  sunshine?: number; precipMm?: number; precipProb?: number; windKmh?: number; uv?: number; waterTemp?: number;
}
interface WeatherData {
  city: string;
  days: WeatherDay[];
}

interface StockData {
  label: string;
  price: string;
  currency: string;
  change1: number | null;
  change2: number | null;
  timeframe: string;
  timeframe2?: string;
  offHours?: MarketOffHoursQuote;
}

interface DigestData {
  title?: string;
  text: string;
  refs: ArticleRef[];
  widgets?: ({ key: string; placement: string } & (
    { renderer: "weather"; data: WeatherData[] } | { renderer: "markets"; data: StockData[] }
  ))[];
  weather?: WeatherData[];
  stocks?: StockData[];
  input_budget?: import("./RecapInputDetails").RecapInputCoverage;
}

interface DigestRow {
  id: string;
  digest_type: string;
  is_test?: boolean;
  content: string;
  period_start: string;
  period_end: string;
  article_count: number;
  created_at: string;
  custom_prompt?: string;
  audio_url?: string;
  audio_generation_in_progress?: boolean;
  read_at?: string;
}

interface Digest {
  id: string;
  digestType: string;
  isTest: boolean;
  data: DigestData;
  periodStart: string;
  periodEnd: string;
  articleCount: number;
  createdAt: string;
  customPrompt?: string | null;
  audioUrl?: string | null;
  audioInProgress?: boolean;
  readAt: string | null;
}

function parseDigestContent(raw: string): DigestData {
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed.text === "string" && Array.isArray(parsed.refs)) return parsed;
  } catch {
    // Legacy plain text format
  }
  return { text: raw, refs: [] };
}

function ArticleRefBadge({ refNum, refs, onOpenArticle }: { refNum: number; refs: ArticleRef[]; onOpenArticle?: (id: string) => void }) {
  const ref = refs.find((r) => r.ref === refNum);
  if (!ref) return <sup className="text-xs text-muted-foreground">[{refNum}]</sup>;

  const canOpenInApp = !!ref.articleId && !!onOpenArticle;
  const isExternal = !canOpenInApp;

  const handleClick = (e: React.SyntheticEvent) => {
    e.stopPropagation();
    if (canOpenInApp) {
      onOpenArticle!(ref.articleId!);
    }
    // For external URLs, the <a> tag handles navigation naturally
  };

  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>
          {isExternal ? (
            <a
              href={ref.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center align-super ml-0.5 mr-0.5"
              onClick={(e) => e.stopPropagation()}
            >
              <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-primary/15 text-primary text-[10px] font-bold hover:bg-primary/25 transition-colors cursor-pointer">
                {refNum}
              </span>
            </a>
          ) : (
            <span
              role="button"
              tabIndex={0}
              className="inline-flex items-center align-super ml-0.5 mr-0.5 cursor-pointer"
              onClick={handleClick}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") handleClick(e); }}
            >
              <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-chart-2/20 text-chart-2 text-[10px] font-bold hover:bg-chart-2/30 transition-colors cursor-pointer">
                {refNum}
              </span>
            </span>
          )}
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-xs p-3 space-y-1">
          <p className="text-sm font-medium leading-tight">{ref.title}</p>
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className="bg-secondary px-1.5 py-0.5 rounded text-[11px] font-medium">{ref.source}</span>
            {isExternal ? <ExternalLink className="w-3 h-3 flex-shrink-0" /> : <span className="text-[10px]">📖 open in app</span>}
          </div>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/** Render a text segment, replacing [[N]] with hover badges and **bold** / *italic* with elements */
function RichText({ text, refs, onOpenArticle }: { text: string; refs: ArticleRef[]; onOpenArticle?: (id: string) => void }) {
  const parts = useMemo(() => {
    // Split on [[N]], grouped refs like [[4], [12]], **bold**, *italic*, and __underline__
    const regex = /(\[\[[\d,\s[\]]+\]\]|\[\[\d+\]\]|\*\*[^*]+\*\*|\*[^*]+\*|__[^_]+__)/g;
    const segments: React.ReactNode[] = [];
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    let key = 0;

    while ((match = regex.exec(text)) !== null) {
      if (match.index > lastIndex) {
        segments.push(<span key={key++}>{text.slice(lastIndex, match.index)}</span>);
      }
      const m = match[0];
      if (m.startsWith("[[")) {
        const nums = m.match(/\d+/g);
        if (nums) {
          nums.forEach((n) => {
            segments.push(<ArticleRefBadge key={key++} refNum={parseInt(n)} refs={refs} onOpenArticle={onOpenArticle} />);
          });
        }
      } else if (m.startsWith("**")) {
        segments.push(<strong key={key++} className="font-semibold text-foreground">{m.slice(2, -2)}</strong>);
      } else if (m.startsWith("__")) {
        segments.push(<span key={key++} className="underline decoration-primary/40">{m.slice(2, -2)}</span>);
      } else if (m.startsWith("*")) {
        segments.push(<em key={key++} className="italic text-muted-foreground">{m.slice(1, -1)}</em>);
      }
      lastIndex = match.index + m.length;
    }
    if (lastIndex < text.length) {
      segments.push(<span key={key++}>{text.slice(lastIndex)}</span>);
    }
    return segments;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, refs, onOpenArticle]);

  return <>{parts}</>;
}

function WeatherSection({ data }: { data: WeatherData[] }) {
  if (!data || data.length === 0) return null;
  const dayLabels = data[0].days.map(d => d.label);
  const cols = dayLabels.length;
  const hasExtraMetrics = data.some(w => w.days.some(d => d.sunshine != null || d.precipMm != null || d.windKmh != null || d.uv != null || d.waterTemp != null));
  return (
    <div className="mt-4 pt-3 border-t border-border/50">
      <p className="text-sm font-bold text-foreground mb-2">☀️ Weather</p>
      <div className="overflow-x-auto rounded-lg border border-border/60">
        <div className="grid text-xs" style={{ gridTemplateColumns: `minmax(60px, auto) repeat(${cols}, 1fr)` }}>
          <div className="bg-muted/50 px-2.5 py-1.5 border-b border-border/40" />
          {dayLabels.map((l, i) => (
            <div key={i} className="bg-muted/50 text-center font-semibold text-muted-foreground px-1.5 py-1.5 border-b border-border/40">{l}</div>
          ))}
          {data.map((w, wi) => {
            const rowBg = wi % 2 === 1 ? "bg-muted/25" : "";
            const borderClass = wi > 0 ? "border-t border-border/30" : "";
            return (
              <div key={wi} className="contents">
                <div className={`font-semibold text-foreground px-2.5 py-1.5 whitespace-nowrap ${rowBg} ${borderClass}`}>{w.city}</div>
                {w.days.map((d, di) => (
                  <div key={di} className={`text-center py-1.5 px-1 text-foreground/80 tabular-nums ${rowBg} ${borderClass}`}>
                    <span>{d.emoji}</span> <span className="text-muted-foreground">{d.min}°</span>/<span className="font-medium">{d.max}°</span>
                  </div>
                ))}
                {hasExtraMetrics && (
                  <>
                    <div className={`${rowBg} px-2.5`} />
                    {w.days.map((d, di) => (
                      <div key={`m${di}`} className={`text-center text-[10px] text-muted-foreground pb-1.5 leading-tight ${rowBg}`}>
                        {[
                          d.sunshine != null ? `☀️${d.sunshine}h` : "",
                          d.precipMm != null ? `🌧️${d.precipMm}mm` : "",
                          d.windKmh != null ? `💨${d.windKmh}` : "",
                          d.uv != null ? `UV${d.uv}` : "",
                          d.waterTemp != null ? `🌊${d.waterTemp}°` : "",
                        ].filter(Boolean).join(" ")}
                      </div>
                    ))}
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function StockSection({ data }: { data: StockData[] }) {
  if (!data || data.length === 0) return null;
  const hasTf2 = !!data[0].timeframe2;
  const fmtChange = (v: number | null) => {
    if (v == null) return <span className="text-muted-foreground">—</span>;
    const positive = v >= 0;
    return (
      <span className={`font-semibold tabular-nums ${positive ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}>
        {positive ? "+" : ""}{v.toFixed(2)}%
      </span>
    );
  };
  return (
    <div className="mt-4 pt-3 border-t border-border/50">
      <p className="text-sm font-bold text-foreground mb-2">📈 Markets</p>
      <div className="overflow-x-auto rounded-lg border border-border/60">
        <div className="grid text-xs" style={{ gridTemplateColumns: `minmax(80px, auto) auto auto${hasTf2 ? " auto" : ""}` }}>
          <div className="bg-muted/50 px-2.5 py-1.5 border-b border-border/40" />
          <div className="bg-muted/50 text-right font-semibold text-muted-foreground px-2.5 py-1.5 border-b border-border/40">Price</div>
          <div className="bg-muted/50 text-right font-semibold text-muted-foreground px-2.5 py-1.5 border-b border-border/40">{data[0].timeframe}</div>
          {hasTf2 && <div className="bg-muted/50 text-right font-semibold text-muted-foreground px-2.5 py-1.5 border-b border-border/40">{data[0].timeframe2}</div>}
          {data.map((s, i) => {
            const rowBg = i % 2 === 1 ? "bg-muted/25" : "";
            const borderClass = i > 0 ? "border-t border-border/30" : "";
            return (
              <div key={i} className="contents">
                <div className={`font-semibold text-foreground px-2.5 py-2 whitespace-nowrap ${rowBg} ${borderClass}`}>{s.label}</div>
                <div className={`text-right text-foreground/80 px-2.5 py-2 whitespace-nowrap tabular-nums ${rowBg} ${borderClass}`}>{s.price}</div>
                <div className={`text-right px-2.5 py-2 ${rowBg} ${borderClass}`}>{fmtChange(s.change1)}</div>
                {hasTf2 && <div className={`text-right px-2.5 py-2 ${rowBg} ${borderClass}`}>{fmtChange(s.change2)}</div>}
                {s.offHours && <div className={`col-span-full px-2.5 pb-2 ${rowBg}`}><MarketOffHours quote={s.offHours} snapshot /></div>}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function RecapWidgets({ data, header = false }: { data: DigestData; header?: boolean }) {
  if (!Array.isArray(data.widgets)) return header ? null : <>
    {data.weather && <WeatherSection data={data.weather} />}
    {data.stocks && <StockSection data={data.stocks} />}
  </>;
  return <>{placedRecapWidgets(data.widgets, header).map(widget =>
    widget.renderer === "weather" ? <WeatherSection key={widget.key} data={widget.data} />
    : widget.renderer === "markets" ? <StockSection key={widget.key} data={widget.data} /> : null
  )}</>;
}

const PAGE_SIZE = 15;

export default function WhatsNew({ onOpenArticle }: { onOpenArticle?: (id: string) => void }) {
  const { displayZone: timeZone } = useReaderTimeZone();
  const [digestId, setDigestId] = useRouteField("digest");
  const [action, setAction] = useRouteField("action", true);
  const requestedDigest = useRef(digestId);
  requestedDigest.current = digestId;
  const [loadError, setLoadError] = useState(false);
  const [digests, setDigests] = useState<Digest[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  const [kind, setKind] = useRouteField("recapKind");
  const requestedList = useRef({ digestId, kind });
  requestedList.current = { digestId, kind };
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set());
  const [savingRead, setSavingRead] = useState<Set<string>>(new Set());
  const readRequests = useRef(new Set<string>());
  const readRevision = useRef(0);
  const savedRead = useRef(new Map<string, { version: number; readAt: string | null }>());
  const readGeneration = useRef(0);
  const listEpoch = useRef(0);
  const isExpanded = (id: string) => digestId === id || expandedIds.has(id) || (!collapsedIds.has(id) && !digests.find(d => d.id === id)?.readAt);
  const toggleExpanded = (digest: Digest) => {
    const expanded = isExpanded(digest.id);
    setExpandedIds(prev => { const next = new Set(prev); next.delete(digest.id); if (!expanded) next.add(digest.id); return next; });
    setCollapsedIds(prev => { const next = new Set(prev); next.delete(digest.id); if (expanded) next.add(digest.id); return next; });
    if (expanded && !digest.readAt) void saveRead(digest, true);
  };
  const [generatingAudioFor, setGeneratingAudioFor] = useState<Set<string>>(new Set());
  const [audioNeedsCheck, setAudioNeedsCheck] = useState<Set<string>>(new Set());
  const audioRequests = useRef(new Map<string, AbortController>());
  const sentinelRef = useRef<HTMLDivElement>(null);
  const { toast } = useToast();

  const saveRead = async (digest: Digest, isRead: boolean) => {
    if (readRequests.current.has(digest.id)) return;
    const generation = readGeneration.current;
    readRequests.current.add(digest.id);
    setSavingRead(prev => new Set(prev).add(digest.id));
    try {
      const row = await http.patch<{ id: string; read_at: string | null }>(`/api/digests/${encodeURIComponent(digest.id)}/read`, { is_read: isRead }, { timeoutMs: 10000 });
      if (generation !== readGeneration.current) return;
      savedRead.current.set(digest.id, { version: ++readRevision.current, readAt: row.read_at });
      setDigests(prev => prev.map(d => d.id === digest.id ? { ...d, readAt: row.read_at } : d));
    } catch {
      if (generation === readGeneration.current) toast({ title: "Read status could not be confirmed", description: "Try again, or reload to check the saved status.", variant: "destructive" });
    } finally {
      readRequests.current.delete(digest.id);
      if (generation === readGeneration.current) setSavingRead(prev => { const next = new Set(prev); next.delete(digest.id); return next; });
    }
  };

  const toggleRead = (digest: Digest) => {
    if (isExpanded(digest.id) || digest.readAt) setExpandedIds(prev => new Set(prev).add(digest.id));
    if (digest.readAt) setCollapsedIds(prev => { const next = new Set(prev); next.delete(digest.id); return next; });
    void saveRead(digest, !digest.readAt);
  };

  useEffect(() => () => {
    readGeneration.current++;
    for (const controller of audioRequests.current.values()) controller.abort();
    audioRequests.current.clear();
  }, []);

  const generatePodcastEpisode = useCallback(async (digestId: string, opts?: { fromDeepLink?: boolean; observeOnly?: boolean }) => {
    if (audioRequests.current.has(digestId)) return;
    const controller = new AbortController();
    audioRequests.current.set(digestId, controller);
    setGeneratingAudioFor((prev) => new Set(prev).add(digestId));
    // Immediate feedback so the user knows something is happening — especially when arriving
    // via an email deep link and the digest entry might be off-screen.
    if (!opts?.observeOnly) toast({
      title: "🎧 Preparing your podcast episode…",
      description: "Long recaps can take several minutes. You can leave this page; the episode will appear in your feed when ready.",
      duration: 6000,
    });
    if (opts?.fromDeepLink) {
      // Poll for the digest element to appear in the DOM (React may not have rendered yet
      // when this fires) and then scroll to it. Try up to 2 seconds at 50ms intervals.
      const start = Date.now();
      const tryScroll = () => {
        if (controller.signal.aborted) return;
        const el = document.querySelector(`[data-digest-id="${digestId}"]`);
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          return;
        }
        if (Date.now() - start < 2000) {
          setTimeout(tryScroll, 50);
        }
      };
      tryScroll();
    }
    try {
      const result = await reconcileRecapAudio(digestId, { start: !opts?.observeOnly, signal: controller.signal });
      if (controller.signal.aborted) return;
      setDigests((prev) => prev.map((d) => d.id === digestId
        ? { ...d, audioInProgress: false, ...(result.state === "ready" ? { audioUrl: result.audioUrl } : {}) } : d));
      setAudioNeedsCheck((prev) => {
        const next = new Set(prev);
        if (result.state === "unconfirmed") next.add(digestId); else next.delete(digestId);
        return next;
      });
      if (result.state === "ready") toast({ title: "🎧 Podcast episode ready", description: "Find this recap in your podcast app.", duration: 6000 });
      else if (result.state === "failed") toast({ title: "Audio generation failed", description: result.message, variant: "destructive" });
      else if (result.state === "idle") toast({ title: "No active audio generation", description: "No saved episode was found. You can explicitly start generation again." });
      else toast({ title: "Audio status not yet confirmed", description: "The episode may still finish. Check its status here or in your podcast feed; no duplicate generation was started." });
    } finally {
      if (audioRequests.current.get(digestId) === controller) audioRequests.current.delete(digestId);
      if (!controller.signal.aborted) setGeneratingAudioFor((prev) => {
          const next = new Set(prev);
          next.delete(digestId);
          return next;
        });
    }
  }, [toast]);

  const mapRow = (d: DigestRow, requestReadVersion: number): Digest => ({
    id: d.id,
    digestType: d.digest_type,
    isTest: d.is_test === true,
    data: parseDigestContent(d.content),
    periodStart: d.period_start,
    periodEnd: d.period_end,
    articleCount: d.article_count,
    createdAt: d.created_at,
    customPrompt: d.custom_prompt || null,
    audioUrl: d.audio_url || null,
    audioInProgress: d.audio_generation_in_progress === true,
    readAt: (savedRead.current.get(d.id)?.version ?? 0) > requestReadVersion ? savedRead.current.get(d.id)!.readAt : d.read_at || null,
  });

  const loadDigests = async () => {
    const epoch = ++listEpoch.current;
    setLoadingMore(false);
    setLoading(true);
    setLoadError(false);
    const target = digestId;
    const requestReadVersion = readRevision.current;
    try {
      const data = target
        ? [await http.get<DigestRow>(`/api/digests/${encodeURIComponent(target)}`)]
        : await http.get<DigestRow[]>("/api/digests", { query: { limit: PAGE_SIZE, ...(kind !== "all" ? { kind } : {}) } });
      if (target !== requestedDigest.current || kind !== requestedList.current.kind || epoch !== listEpoch.current) return;
      const rows = (data || []).map(d => mapRow(d, requestReadVersion));
      setDigests(rows);
      setHasMore(!target && rows.length >= PAGE_SIZE);
    } catch (err) {
      console.error("Failed to load digests", err);
      if (target === requestedDigest.current && kind === requestedList.current.kind && epoch === listEpoch.current) { setDigests([]); setLoadError(true); }
    } finally {
      if (target === requestedDigest.current && kind === requestedList.current.kind && epoch === listEpoch.current) setLoading(false);
    }
  };

  const loadMore = useCallback(async () => {
    if (loading || loadingMore || !hasMore || digestId || digests.length === 0) return;
    setLoadingMore(true);
    const epoch = listEpoch.current;
    const requestReadVersion = readRevision.current;
    try {
      const last = digests[digests.length - 1];
      const data = await http.get<DigestRow[]>("/api/digests", {
        query: { limit: PAGE_SIZE, before: last.createdAt, ...(kind !== "all" ? { kind } : {}) },
      });
      if (kind !== requestedList.current.kind || requestedList.current.digestId || epoch !== listEpoch.current) return;
      const rows = (data || []).map(d => mapRow(d, requestReadVersion));
      setDigests((prev) => [...prev, ...rows]);
      setHasMore(rows.length >= PAGE_SIZE);
    } catch (err) {
      console.error("Failed to load more digests", err);
    } finally {
      if (epoch === listEpoch.current) setLoadingMore(false);
    }
  }, [loading, loadingMore, hasMore, digests, kind, digestId]);

  useEffect(() => {
    loadDigests();
    return () => { listEpoch.current++; };
  }, [digestId, kind]);

  // Resume existing work on reopening the page without issuing another POST.
  useEffect(() => {
    for (const digest of digests) {
      if (!digest.audioUrl && digest.audioInProgress) void generatePodcastEpisode(digest.id, { observeOnly: true });
    }
  }, [digests, generatePodcastEpisode]);

  useEffect(() => {
    const resume = () => {
      if (document.visibilityState === "hidden") return;
      for (const id of audioNeedsCheck) void generatePodcastEpisode(id, { observeOnly: true });
    };
    window.addEventListener("online", resume);
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.removeEventListener("online", resume);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [audioNeedsCheck, generatePodcastEpisode]);

  useEffect(() => {
    if (loading || !hasMore || digestId) return;
    const el = sentinelRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => { if (entries[0].isIntersecting) loadMore(); },
      { rootMargin: "300px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [loading, hasMore, loadMore, digestId]);

  // Mark latest digest as seen so the banner in ArticleList auto-dismisses
  useEffect(() => {
    if (!digestId && digests.length > 0) {
      const id = digests[0].id;
      localStorage.setItem("lastSeenDigestId", id);
      saveUserPreferences({ last_seen_digest_id: id }).catch(console.error);
    }
  }, [digests, digestId]);

  // Auto-trigger podcast generation from URL params (?digest=<id>&action=generate-podcast)
  // Used by the "Generate podcast episode" button in digest emails.
  useEffect(() => {
    if (digests.length === 0) return;
    if (action !== "generate-podcast") return;
    if (!digestId) return;
    const digest = digests.find((d) => d.id === digestId);
    if (!digest) return;
    setAction(null); // consume action, keep the reusable recap destination
    if (!digest.audioUrl) generatePodcastEpisode(digestId, { fromDeepLink: true, observeOnly: digest.audioInProgress });
  }, [digests, generatePodcastEpisode, action, digestId, setAction]);

  const generateCustomRecap = async (request: CustomRecapRequest): Promise<boolean> => {
    if (generating) return false;
    setGenerating(true);
    try {
      const data = await http.post<DigestRunResponse>("/api/digests/generate", { force: true, ...request });
      const pending=digestRunIsPending(data);
      if(!pending)assertDigestRunSucceeded(data);
      toast(pending?{title:"Custom recap is running",description:"Running in the background. Return here or refresh when it finishes."}:{ title: "Custom recap generated", description: "Your summary is ready." });
      setDigestId(null); setKind("all");
      if (!digestId && kind === "all") await loadDigests();
      return true;
    } catch (error: unknown) {
      toast({ title: "Could not generate recap", description: errorMessage(error) || "Try again later.", variant: "destructive" });
      return false;
    } finally { setGenerating(false); }
  };

  const formatDate = (dateStr: string) => {
    const d = new Date(dateStr);
    const now = new Date();
    const key = (date: Date) => timeZone ? civilClock(date, timeZone).toISOString().slice(0, 10) : date.toDateString();
    const isToday = key(d) === key(now);
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayKey = timeZone
      ? new Date(+civilClock(now, timeZone) - 86400000).toISOString().slice(0, 10)
      : key(yesterday);
    const isYesterday = key(d) === yesterdayKey;
    if (isToday) return "Today";
    if (isYesterday) return "Yesterday";
    return d.toLocaleDateString("en-US", { timeZone, weekday: "long", month: "short", day: "numeric" });
  };

  const formatTime = (dateStr: string) => {
    const d = new Date(dateStr);
    return d.toLocaleTimeString("en-US", { timeZone, hour: "numeric", minute: "2-digit", hour12: true });
  };

  // Group digests by date
  const grouped: Record<string, Digest[]> = {};
  for (const d of digests) {
    const key = new Date(d.createdAt).toLocaleDateString("en-CA", { timeZone });
    if (!grouped[key]) grouped[key] = [];
    grouped[key].push(d);
  }

  return (
    <div className="w-full min-w-0">
      {digestId && <button className="text-sm text-primary underline" onClick={() => setDigestId(null)}>All recaps</button>}
      {loadError && <p role="alert">Could not open this recap. It may be unavailable or belong to another account.</p>}

      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2 sm:px-7">
        <nav aria-label="Recap types" className="flex items-center gap-1">
          {([["all","All"],["briefings","Briefings"],["episodes","Episode briefs"]] as const).map(([value,label])=><button key={value} onClick={()=>{setDigestId(null);setKind(value);}} aria-pressed={kind===value} className={`rounded-md px-3 py-2 text-sm transition-colors ${kind===value?"bg-secondary font-medium text-foreground":"text-muted-foreground hover:bg-secondary/60"}`}>{label}</button>)}
        </nav>
        <button onClick={()=>setCustomOpen(true)} disabled={generating} className="inline-flex items-center gap-2 rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-secondary hover:text-foreground"><MessageSquareText className="h-4 w-4"/>Custom recap</button>
      </div>
      <CustomRecapDialog open={customOpen} onOpenChange={setCustomOpen} generating={generating} onGenerate={generateCustomRecap}/>
      {loading ? <div role="status" aria-label="Loading recaps" className="space-y-4 px-4 py-5 sm:px-7"><Skeleton className="h-8 w-48"/><Skeleton className="h-32 w-full"/><Skeleton className="h-32 w-full"/></div> : digests.length === 0 ? (
        <div className="text-center py-16 space-y-3">
          <Sparkles className="w-10 h-10 text-muted-foreground mx-auto" />
          <p className="text-muted-foreground">{kind === "episodes" ? "No episode briefs yet." : kind === "briefings" ? "No briefings yet." : "No recaps yet."}</p>
          <p className="text-sm text-muted-foreground">
            Your enabled recap schedules and completed episode briefs appear here. You can also generate a recap above.
          </p>
        </div>
      ) : (
        Object.entries(grouped).map(([dateKey, dayDigests]) => (
          <div key={dateKey} className="min-w-0">
            <h2 className="border-b border-border bg-muted/30 px-4 py-2 text-xs font-medium text-muted-foreground sm:px-7">
              {formatDate(dayDigests[0].createdAt)}
            </h2>
            {dayDigests.map((digest) => {
              const LegacyIcon = legacyRecapFor(digest.digestType)?.Icon;
              return (
              <div
                key={digest.id}
                data-digest-id={digest.id}
                className="border-b border-border px-4 py-5 sm:px-7 space-y-3"
              >
                <div className="flex flex-wrap items-start gap-3">
                  {digest.digestType === "youtube_episode" ? (
                    <Youtube className="w-5 h-5 text-chart-2" />
                  ) : digest.digestType === "podcast_episode" ? (
                    <Headphones className="w-5 h-5 text-chart-2" />
                  ) : digest.customPrompt || digest.digestType.startsWith("custom") ? (
                    <MessageSquareText className="w-5 h-5 text-primary" />
                  ) : LegacyIcon ? (
                    <LegacyIcon className="w-5 h-5 text-chart-4" />
                  ) : digest.digestType === "morning" ? (
                    <Sunrise className="w-5 h-5 text-primary" />
                  ) : (
                    <Sunset className="w-5 h-5 text-destructive" />
                  )}
                  <div className="min-w-0 flex-1"><div className="flex items-start gap-2">{!digest.readAt && <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" title="Unread"><span className="sr-only">Unread</span></span>}<button className={`text-left text-[15px] text-article-title hover:underline ${digest.readAt ? "font-medium" : "font-semibold"}`} aria-expanded={isExpanded(digest.id)} aria-controls={`recap-body-${digest.id}`} disabled={digestId===digest.id} onClick={()=>toggleExpanded(digest)}>{recapTitle(digest)}</button></div><p className="mt-1 text-xs text-muted-foreground">{recapLabel(digest)}</p></div>
                  <button onClick={()=>setDigestId(digest.id)} aria-label={`Open link to ${recapTitle(digest)}`} title="Open recap permalink" className="rounded-md p-2 text-muted-foreground hover:bg-secondary"><LinkIcon className="h-4 w-4"/></button>
                  <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">
                    {formatTime(digest.createdAt)} · {digest.articleCount} article{digest.articleCount !== 1 ? "s" : ""}
                  </span>
                </div>

                {isExpanded(digest.id) ? <div id={`recap-body-${digest.id}`} className="space-y-3">
                {/* Source episode for YouTube and followed-podcast recaps */}
                <RecapInputDetails coverage={digest.data.input_budget} refs={digest.data.refs} onOpenArticle={onOpenArticle} />
                {(digest.digestType === "youtube_episode" || digest.digestType === "podcast_episode") && digest.data.refs[0] && (
                  <a
                    href={digest.data.refs[0].url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-2 py-1 text-muted-foreground hover:text-foreground transition-colors group"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {digest.digestType === "youtube_episode"
                      ? <Youtube className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />
                      : <Headphones className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />}
                    <p className="text-xs text-foreground font-medium truncate group-hover:underline">Open original episode</p>
                    <ExternalLink className="w-3 h-3 text-muted-foreground flex-shrink-0 ml-auto" />
                  </a>
                )}

                {/* Episode digests use custom_prompt internally as their article id. */}
                {digest.customPrompt && digest.digestType !== "youtube_episode" && digest.digestType !== "podcast_episode" && (
                  <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-primary/10 border border-primary/20">
                    <Search className="w-3.5 h-3.5 text-primary mt-0.5 flex-shrink-0" />
                    <p className="text-xs text-primary font-medium italic">"{digest.customPrompt}"</p>
                  </div>
                )}

                <RecapWidgets data={digest.data} header />
                <div className="max-w-[110ch] text-sm text-foreground leading-relaxed space-y-1">
                    {digest.data.text.split("\n").map((line, i) => {
                      if (!line.trim()) return null;
                      // Markdown ## headers (legacy YouTube digests)
                      const mdHeaderMatch = line.match(/^#{2,4}\s+(.+)$/);
                      if (mdHeaderMatch) {
                        return (
                          <h3 key={i} className="text-sm font-bold text-foreground mt-4 mb-1 tracking-wide">
                            <RichText text={mdHeaderMatch[1]} refs={digest.data.refs} onOpenArticle={onOpenArticle} />
                          </h3>
                        );
                      }
                      // Bold headers like **🤖 Tech** or **🎯 Executive Summary**
                      const headerMatch = line.match(/^\*\*(.+?)\*\*\s*$/);
                      if (headerMatch) {
                        return (
                          <h3 key={i} className="text-sm font-bold text-foreground mt-4 mb-1 tracking-wide">
                            <RichText text={headerMatch[1]} refs={digest.data.refs} onOpenArticle={onOpenArticle} />
                          </h3>
                        );
                      }
                      // Horizontal rules (legacy YouTube digests)
                      if (line.match(/^-{3,}$/) || line.match(/^\*{3,}$/)) return null;
                      // Bullet points: -, * require a trailing space (so we don't catch minus
                      // signs or *italic*); filled-circle/dot glyphs (•●▪‣◦·) are unambiguous
                      // bullets, so the trailing space is optional (the model often omits it).
                      const bulletMatch = line.match(/^(?:[-*]\s+|[•●▪‣◦·]\s*)(\S.*)$/);
                      if (bulletMatch) {
                        const raw = bulletMatch[1];
                        // Every bullet leads with an emoji (recap prompt) — use it
                        // AS the marker instead of a redundant ● disc; ● is the
                        // fallback only if an emoji is somehow missing.
                        const lead = raw.match(LEADING_EMOJI);
                        const marker = lead ? lead[1] : "●";
                        const text = lead ? raw.slice(lead[0].length) : raw;
                        const gallery = pickGalleryForLine(text, digest.data.refs);
                        const thumbs = gallery ? null : pickThumbsForLine(text, digest.data.refs);
                        return (
                          <div key={i} className="flex gap-2.5 py-1 pl-1">
                            <span className={lead ? "flex-shrink-0 mt-0.5" : "text-primary/70 mt-0.5 flex-shrink-0 text-xs"}>{marker}</span>
                            <span className="flex-1">
                              <RichText text={text} refs={digest.data.refs} onOpenArticle={onOpenArticle} />
                              {gallery && <RecapGallery items={gallery} />}
                              {thumbs && (
                                <span
                                  className="grid gap-1.5 mt-2"
                                  style={{
                                    gridTemplateColumns: `repeat(${thumbs.length}, minmax(0, 1fr))`,
                                    maxWidth: thumbs.length === 1 ? "280px" : undefined,
                                  }}
                                >
                                  {thumbs.map((u) => (
                                    <RecapImage
                                      key={u}
                                      src={u}
                                      alt=""
                                      loading="lazy"
                                      className="block w-full rounded-md object-cover"
                                      style={{ aspectRatio: "4 / 3" }}
                                    />
                                  ))}
                                </span>
                              )}
                            </span>
                          </div>
                        );
                      }
                      // Section header (a whole-line-bold theme title, e.g.
                      // **🚗 New Cars** / **📸 Bilder der Woche**) — extra top
                      // spacing so sections breathe (esp. after a photo gallery).
                      if (/^\*\*.+\*\*$/.test(line.trim())) {
                        return (
                          <p key={i} className="text-[15px] font-semibold mt-5 mb-1 first:mt-0">
                            <RichText text={line.trim()} refs={digest.data.refs} onOpenArticle={onOpenArticle} />
                          </p>
                        );
                      }
                      // Regular text
                      const gallery = pickGalleryForLine(line, digest.data.refs);
                      const thumbs = gallery ? null : pickThumbsForLine(line, digest.data.refs);
                      return (
                        <p key={i} className="py-0.5">
                          <RichText text={line} refs={digest.data.refs} onOpenArticle={onOpenArticle} />
                          {gallery && <RecapGallery items={gallery} />}
                          {thumbs && (
                            <span
                              className="grid gap-1.5 mt-2"
                              style={{
                                gridTemplateColumns: `repeat(${thumbs.length}, minmax(0, 1fr))`,
                                maxWidth: thumbs.length === 1 ? "280px" : undefined,
                              }}
                            >
                              {thumbs.map((u) => (
                                <RecapImage
                                  key={u}
                                  src={u}
                                  alt=""
                                  loading="lazy"
                                  className="block w-full rounded-md object-cover"
                                  style={{ aspectRatio: "4 / 3" }}
                                />
                              ))}
                            </span>
                          )}
                        </p>
                      );
                    })}
                  </div>
                <RecapWidgets data={digest.data} />

                </div> : <p className="line-clamp-3 max-w-[110ch] text-sm leading-relaxed text-article-excerpt"><RichText text={recapPreview(digest.data.text)} refs={digest.data.refs} onOpenArticle={onOpenArticle}/></p>}

                {/* Generate podcast episode button */}
                <div className="flex flex-wrap items-center gap-3 pt-1">
                  {!digestId && <button onClick={()=>toggleExpanded(digest)} className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground" aria-expanded={isExpanded(digest.id)}><ChevronDown className={`h-3.5 w-3.5 ${isExpanded(digest.id)?"rotate-180":""}`}/>{isExpanded(digest.id)?"Collapse":"Read recap"}</button>}
                  <button onClick={()=>toggleRead(digest)} disabled={savingRead.has(digest.id)} aria-label={`${digest.readAt ? "Mark unread" : "Mark read"}: ${recapTitle(digest)}`} className="text-xs text-muted-foreground hover:text-foreground disabled:opacity-50">{savingRead.has(digest.id) ? "Saving…" : digest.readAt ? "Mark unread" : "Mark read"}</button>
                  {digest.audioUrl ? (
                    <div className="inline-flex items-center gap-1.5 text-xs font-medium px-2 py-1 rounded-full bg-green-500/10 text-green-700 dark:text-green-400">
                      <Check className="w-3.5 h-3.5" />
                      <span>Episode in your podcast feed</span>
                    </div>
                  ) : generatingAudioFor.has(digest.id) ? (
                    <div className="inline-flex items-center gap-1.5 text-xs font-medium px-2 py-1 rounded-full bg-primary/10 text-primary">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Preparing episode / checking saved audio…</span>
                    </div>
                  ) : (
                    <button
                      onClick={() => generatePodcastEpisode(digest.id, { observeOnly: audioNeedsCheck.has(digest.id) })}
                      className="inline-flex items-center gap-1.5 text-xs px-2 py-1 rounded-full border border-border hover:bg-primary/10 hover:text-primary hover:border-primary/30 transition-colors"
                    >
                      <Headphones className="w-3.5 h-3.5" />
                      <span>{audioNeedsCheck.has(digest.id) ? "Check audio status" : "Generate podcast episode"}</span>
                    </button>
                  )}
                </div>
              </div>
              );
            })}
          </div>
        ))
      )}
      {hasMore && (
        <div ref={sentinelRef} className="flex items-center justify-center py-6">
          {loadingMore && <RefreshCw className="w-4 h-4 animate-spin text-muted-foreground" />}
        </div>
      )}
    </div>
  );
}
