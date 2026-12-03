import type { ArticleRow } from "@/types/apiRows";
import { errorMessage } from "@/lib/errorMessage";
import { useRef, useEffect, useLayoutEffect, useState, useMemo } from "react";
import { parseMarkdown, addTargetBlank, sanitizeHtml } from "@/lib/markdownUtils";
import { motion } from "framer-motion";
import { useSwipe } from "@/hooks/useSwipe";
import { ArrowLeft, Star, Share2, ExternalLink, FileText, Newspaper, Loader2, Sparkles, Paperclip, Image as ImageIcon, Pencil, Headphones, RefreshCw, ChevronDown, ChevronUp, Download } from "lucide-react";
import NoteEditor from "./NoteEditor";
import ArticleNotesPanel from "./ArticleNotesPanel";
import { AttachmentViewer, type Attachment as NoteAttachment } from "./AttachmentViewer";
import { extractYouTubeVideoIds, getSourceIcon, getSourceLabel as getArticleSourceLabel, isYouTubeUrl } from "@/lib/sourceIcons";
import { extractEmbeddedArticleMedia, stripHandledMediaPlaceholders } from "@/lib/embeddedMedia";
import { timeAgo, shareArticle } from "@/lib/feedUtils";
import { fetchArticleContent, fetchXStoryPosts } from "@/lib/api";
import { http, ApiError } from "@/lib/http";
import { createSignedUrl } from "@/lib/storage";
import { installNewsletterLinkBridge } from "@/lib/newsletterLinks";
import QuickTagger from "./QuickTagger";
import AddToStoryDialog from "./AddToStoryDialog";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import type { Article, Tag } from "@/types/rss";
import XPostView, { stripXComments } from "./XPostView";
import PublicationIssueView from "./PublicationIssueView";




function parseNoteAttachments(content: string | null | undefined): NoteAttachment[] {
  if (!content) return [];
  const match = content.match(/<!--attachments:(.*?)-->/s);
  if (!match) return [];
  try { return JSON.parse(match[1]); } catch { return []; }
}

function NoteAttachmentPanel({ attachments }: { attachments: NoteAttachment[] }) {
  const [previewAtt, setPreviewAtt] = useState<NoteAttachment | null>(null);
  if (attachments.length === 0) return null;
  return (
    <>
      <div className="mt-6 pt-4 border-t border-border">
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-2 flex items-center gap-1.5">
          <Paperclip className="w-3.5 h-3.5" /> Attachments
        </p>
        <div className="space-y-1.5">
          {attachments.map((att, i) => (
            <button
              key={i}
              onClick={() => setPreviewAtt(att)}
              className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg bg-secondary/50 hover:bg-secondary transition-colors text-left group"
            >
              {att.mimeType.startsWith("image/")
                ? <ImageIcon className="w-4 h-4 text-muted-foreground flex-shrink-0" />
                : <FileText className="w-4 h-4 text-muted-foreground flex-shrink-0" />
              }
              <span className="flex-1 text-sm truncate">{att.name}</span>
              <span className="text-xs text-muted-foreground">{(att.size / 1024).toFixed(0)} KB</span>
              <ExternalLink className="w-3.5 h-3.5 text-muted-foreground opacity-0 group-hover:opacity-100 flex-shrink-0" />
            </button>
          ))}
        </div>
      </div>
      {previewAtt && <AttachmentViewer attachment={previewAtt} onClose={() => setPreviewAtt(null)} />}
    </>
  );
}

interface ArticleViewProps {
  article: Article;
  tags: Tag[];
  onBack: () => void;
  onNext?: () => void;
  onToggleStar: () => void;
  onTagsChanged: () => void;
  onTagCreated: () => void;
  onArticleUpdated?: (id: string, updates: Partial<Article>) => void;
  notesFeedId?: string | null;
}

interface NewsletterContentProps {
  html: string | null | undefined;
}

interface TextOnlyContentProps {
  html: string;
}

const SHORT_CONTENT_THRESHOLD = 500;

interface PodcastEpisodeState {
  status: "pending" | "transcribing" | "mapping" | "summarizing" | "complete" | "failed";
  error?: string | null;
  audio_url: string;
  audio_mime_type?: string | null;
  duration_seconds?: number | null;
  word_count?: number;
  turn_count?: number;
  stt_provider?: string | null;
  stt_model?: string | null;
  ai_summary?: string | null;
}

interface PodcastTranscriptTurn {
  speaker_id: number | null;
  speaker_name: string;
  start: number;
  end: number;
  text: string;
}

function podcastTimestamp(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`
    : `${minutes}:${String(secs).padStart(2, "0")}`;
}

const PAYWALL_INDICATORS = [
  "pointer-events-none", "invisible", "blur(", "paywall", "subscribe to read",
  "sign up to continue", "members only", "premium content", "login to read",
];

function isContentUsable(content: string): boolean {
  if (!content) return false;
  const text = content.replace(/<[^>]*>/g, "").trim();
  if (text.length < SHORT_CONTENT_THRESHOLD) return false;
  const lower = content.toLowerCase();
  const paywallHits = PAYWALL_INDICATORS.filter(p => lower.includes(p));
  if (paywallHits.length >= 2) return false;
  return true;
}

function isContentShort(content: string): boolean {
  if (!content) return true;
  return !isContentUsable(content);
}

export default function ArticleView({ article, tags, onBack, onNext, onToggleStar, onTagsChanged, onTagCreated, onArticleUpdated, notesFeedId }: ArticleViewProps) {
  const handleShare = () => shareArticle(article.title, ["agent_news","story_update"].includes(article.contentSource || '')
    ? `${window.location.origin}/?article=${encodeURIComponent(article.id)}` : article.url);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [textOnly, setTextOnly] = useState(false);
  const [loadingContent, setLoadingContent] = useState(false);
  const [loadingStoryPosts, setLoadingStoryPosts] = useState(false);
  const [enrichedContent, setEnrichedContent] = useState<string | null>(null);
  const [contentSource, setContentSource] = useState<string | null>(article.contentSource || null);
  const [showAiSummary, setShowAiSummary] = useState(!!article.aiSummary);
  const [storyDialogOpen, setStoryDialogOpen] = useState(false);
  const [ytSummaryLoading, setYtSummaryLoading] = useState(false);
  const [ytSummary, setYtSummary] = useState<string | null>(article.aiSummary || null);
  const [podcastEpisode, setPodcastEpisode] = useState<PodcastEpisodeState | null>(null);
  const [podcastSummary, setPodcastSummary] = useState<string | null>(article.aiSummary || null);
  const [podcastLoading, setPodcastLoading] = useState(false);
  const [podcastTranscript, setPodcastTranscript] = useState<PodcastTranscriptTurn[] | null>(null);
  const [transcriptLoading, setTranscriptLoading] = useState(false);
  const [showTranscript, setShowTranscript] = useState(false);
  const [editNoteOpen, setEditNoteOpen] = useState(false);
  const [localArticle, setLocalArticle] = useState(article);
  const [webExtractionFailed, setWebExtractionFailed] = useState(false);
  const { toast } = useToast();
  const swipeHandlers = useSwipe({ onSwipeRight: onBack, onSwipeLeft: onNext });

  // Keep localArticle in sync when the prop changes (e.g. navigating to another note)
  useEffect(() => {
    setLocalArticle(article);
    setContentSource(article.contentSource || null);
    setEnrichedContent(null);
    setShowAiSummary(!!article.aiSummary);
    setYtSummary(article.aiSummary || null);
    setPodcastSummary(article.aiSummary || null);
    setPodcastEpisode(null);
    setPodcastTranscript(null);
    setShowTranscript(false);
    setWebExtractionFailed(false);
  }, [article]);

  const isAgentNews = ["agent_news","story_update"].includes(localArticle.contentSource || '');
  const isNote = localArticle.contentSource === "note" || localArticle.url?.startsWith("note://");
  const isNewsletter = localArticle.url.startsWith("newsletter://");
  const isYouTube = localArticle.contentSource === "youtube" || !!isYouTubeUrl(localArticle.url);
  const isPodcast = localArticle.contentSource === "podcast";
  const isPublication = localArticle.contentSource === "publication";
  const isCrawler = localArticle.contentSource === "crawler";
  const isPolymarket = localArticle.contentSource === "polymarket" || localArticle.url.startsWith("https://polymarket.com/");
  // X news stories (x.com/i/news/…) are NOT tweets: they carry HTML content
  // (summary + on-demand "posts behind this story" cards) and render through
  // the normal prose path, not the plain-text XPostView.
  const isXNewsStory = localArticle.url.includes("x.com/i/news/");
  const isXPost = !isXNewsStory && (localArticle.url.startsWith("https://x.com/") || localArticle.url.startsWith("https://twitter.com/"));
  const hasContent = (c: string | null | undefined) => c && c.trim().length > 0 && c !== "<p>Empty email</p>";
  const rawDisplayContent = contentSource === "ai"
    ? localArticle.aiSummary
    : enrichedContent || localArticle.content;
  const displayContent = isXPost
    ? stripXComments(rawDisplayContent)
    : stripHandledMediaPlaceholders(rawDisplayContent);
  const primaryYouTubeId = isYouTubeUrl(localArticle.url);
  const articleVideoIds = [
    ...(primaryYouTubeId ? [primaryYouTubeId] : []),
    ...extractYouTubeVideoIds([localArticle.content, enrichedContent].filter(Boolean).join("\n")),
  ].filter((id, index, all) => all.indexOf(id) === index).slice(0, 3);
  const articleEmbeddedMedia = extractEmbeddedArticleMedia(
    [localArticle.content, enrichedContent].filter(Boolean).join("\n"),
    localArticle.url,
    3,
  );
  // contentSource='web' means an upstream pipeline (e.g. articleImages.ts for
  // Bright Data feeds) already gave us full curated content. Skip the auto
  // re-fetch even if isContentShort says so — that path runs the generic
  // extractMainContent which doesn't honor per-feed selectors and would
  // overwrite the curated gallery+body with nav/related-cars junk.
  const hasCuratedFullContent = contentSource === "web";
  // contentLoaded === false: light list row — Index is fetching the full row
  // (GET /:id) right now. The auto web-fetch/AI path must NOT fire on the
  // temporarily-empty content; a pending spinner renders instead.
  const contentPending = localArticle.contentLoaded === false;
  const needsFullFetch = !isAgentNews && !contentPending && !webExtractionFailed && !isNewsletter && !isYouTube && !isPodcast && !isPublication && !isNote && !isCrawler && !isPolymarket && !isXPost && !isXNewsStory && !hasCuratedFullContent && !enrichedContent && isContentShort(localArticle.content);
  const canToggleAi = !isYouTube && !isPodcast && !isPublication && !isNote && !!(localArticle.aiSummary && localArticle.content && localArticle.aiSummary !== localArticle.content);

  const sourceLabel = localArticle.contentSource==='story_update' ? "Followed story · research update" : isAgentNews ? "Agent News · submitted research" : contentSource === "ai" ? "AI Summary" : contentSource === "web" ? "Full Article" : contentSource === "newsletter" ? "Newsletter" : contentSource === "podcast" ? "Podcast RSS" : contentSource === "publication" ? "PDF publication" : "Feed";

  // useLayoutEffect fires synchronously after DOM update but before paint,
  // preventing any visible scroll shift when content loads or article changes.
  useLayoutEffect(() => {
    if (scrollContainerRef.current) scrollContainerRef.current.scrollTop = 0;
  }, [article.id, enrichedContent]);

  // Auto-fetch full article content when it's short/missing. needsFullFetch is
  // a dep so the fetch still fires after a light row's content merge lands and
  // turns out to be a genuinely-short teaser (contentPending gated it until then).
  useEffect(() => {
    if (!needsFullFetch || loadingContent) return;
    handleFetchContent();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [article.id, needsFullFetch]);

  useEffect(() => {
    if (!isPodcast) return;
    http.get<PodcastEpisodeState>(`/api/podcast/episodes/${article.id}`)
      .then((episode) => {
        setPodcastEpisode(episode);
        if (episode.ai_summary) setPodcastSummary(episode.ai_summary);
      })
      .catch((err) => toast({ title: "Could not load podcast episode", description: err.message, variant: "destructive" }));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [article.id, isPodcast]);

  useEffect(() => {
    if (!isPodcast || !["transcribing", "mapping", "summarizing"].includes(podcastEpisode?.status || "")) return;
    const timer = window.setInterval(() => {
      http.get<PodcastEpisodeState>(`/api/podcast/episodes/${article.id}`).then((episode) => {
        setPodcastEpisode(episode);
        if (episode.ai_summary) {
          setPodcastSummary(episode.ai_summary);
          setShowAiSummary(true);
          onArticleUpdated?.(article.id, { aiSummary: episode.ai_summary });
        }
      }).catch(() => undefined);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [article.id, isPodcast, podcastEpisode?.status, onArticleUpdated]);

  const handlePodcastProcess = async (regenerate = false, retranscribe = false) => {
    setPodcastLoading(true);
    setPodcastEpisode((current) => current ? { ...current, status: retranscribe || !current.turn_count ? "transcribing" : "summarizing", error: null } : current);
    try {
      const result = await http.post<{ summary: string }>(`/api/podcast/episodes/${article.id}/process`, { regenerate, retranscribe });
      setPodcastSummary(result.summary);
      setShowAiSummary(true);
      onArticleUpdated?.(article.id, { aiSummary: result.summary });
      const episode = await http.get<PodcastEpisodeState>(`/api/podcast/episodes/${article.id}`);
      setPodcastEpisode(episode);
      if (retranscribe) setPodcastTranscript(null);
      toast({ title: retranscribe ? "Episode retranscribed" : regenerate ? "Recap regenerated" : "Podcast recap ready" });
    } catch (err: unknown) {
      const episode = await http.get<PodcastEpisodeState>(`/api/podcast/episodes/${article.id}`).catch(() => null);
      if (episode) {
        setPodcastEpisode(episode);
        if (episode.ai_summary) {
          setPodcastSummary(episode.ai_summary);
          setShowAiSummary(true);
          onArticleUpdated?.(article.id, { aiSummary: episode.ai_summary });
          toast({ title: "Podcast recap ready" });
          return;
        }
        if (["transcribing", "mapping", "summarizing"].includes(episode.status)) {
          toast({
            title: "Podcast processing continues",
            description: "The long browser request ended, but the durable backend job is still running. This page will keep updating automatically.",
          });
          return;
        }
      }
      toast({ title: "Podcast processing failed", description: episode?.error || errorMessage(err) || "Check your speech and recap model keys in AI Settings.", variant: "destructive" });
    } finally {
      setPodcastLoading(false);
    }
  };

  const handleTranscriptToggle = async () => {
    const next = !showTranscript;
    setShowTranscript(next);
    if (!next || podcastTranscript) return;
    setTranscriptLoading(true);
    try {
      const data = await http.get<{ turns: PodcastTranscriptTurn[] }>(`/api/podcast/episodes/${article.id}/transcript`);
      setPodcastTranscript(Array.isArray(data.turns) ? data.turns : []);
    } catch (err: unknown) {
      toast({ title: "Could not load transcript", description: errorMessage(err), variant: "destructive" });
    } finally {
      setTranscriptLoading(false);
    }
  };

  const handleTranscriptExport = async () => {
    setTranscriptLoading(true);
    try {
      let turns = podcastTranscript;
      if (!turns) {
        const data = await http.get<{ turns: PodcastTranscriptTurn[] }>(`/api/podcast/episodes/${article.id}/transcript`);
        turns = Array.isArray(data.turns) ? data.turns : [];
        setPodcastTranscript(turns);
      }
      if (!turns.length) throw new Error("No transcript turns are available yet");
      const text = [
        `Podcast: ${article.feedTitle}`,
        `Episode: ${article.title}`,
        `Published: ${new Date(article.publishedAt).toISOString()}`,
        `Source: ${article.url}`,
        "",
        ...turns.map((turn) => `[${podcastTimestamp(turn.start)}] ${turn.speaker_name}: ${turn.text}`),
        "",
      ].join("\n");
      const blobUrl = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = blobUrl;
      link.download = `${article.title.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 100) || "podcast"}-transcript.txt`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(blobUrl);
      toast({ title: "Transcript exported" });
    } catch (err: unknown) {
      toast({ title: "Could not export transcript", description: errorMessage(err), variant: "destructive" });
    } finally {
      setTranscriptLoading(false);
    }
  };

  // On-demand: load the posts an X news story is based on (costs paid X API
  // post-reads — deliberately a button, never automatic).
  const handleLoadStoryPosts = async () => {
    setLoadingStoryPosts(true);
    try {
      const result = await fetchXStoryPosts(article.id);
      setEnrichedContent(result.content);
      setContentSource("web");
      onArticleUpdated?.(article.id, { content: result.content, contentSource: "web" });
    } catch (err: unknown) {
      toast({ title: "Failed to load posts", description: errorMessage(err) || "Could not fetch story posts", variant: "destructive" });
    } finally {
      setLoadingStoryPosts(false);
    }
  };

  const handleFetchContent = async (allowAiSummary = false) => {
    setLoadingContent(true);
    try {
      const result = await fetchArticleContent(article.id, article.url, article.title, allowAiSummary);
      if (result.extractionFailed) {
        setWebExtractionFailed(true);
        return;
      }
      setEnrichedContent(result.content);
      setContentSource(result.source);
      setWebExtractionFailed(false);
      onArticleUpdated?.(article.id, {
        content: result.content,
        contentSource: result.source,
        ...(result.source === "ai" ? { aiSummary: result.content } : {}),
      });
    } catch (err: unknown) {
      console.error("Failed to fetch article content:", err);
      toast({
        title: "Failed to load",
        description: errorMessage(err) || "Could not fetch article content",
        variant: "destructive",
      });
    } finally {
      setLoadingContent(false);
    }
  };


  const handleYouTubeSummary = async (regenerate = false) => {
    if (ytSummary && !regenerate) {
      setShowAiSummary(!showAiSummary);
      return;
    }
    setYtSummaryLoading(true);
    try {
      const data = await http.post<{ summary?: string; cached?: boolean; error?: string }>("/api/stories/summarize-youtube", {
        article_id: article.id,
        regenerate,
      }, {retry:false}); // A provider 429 is not proof that this paid POST never ran.
      if (data?.summary) {
        setYtSummary(data.summary);
        setShowAiSummary(true);
        onArticleUpdated?.(article.id, { aiSummary: data.summary });
        toast({
          title: regenerate ? "Summary regenerated" : data.cached ? "Summary loaded" : "Summary generated",
          description: regenerate ? "Fresh AI summary generated" : data.cached ? "Previously generated summary" : "AI summary with key insights",
        });
      } else {
        throw new Error(data?.error || "No summary returned");
      }
    } catch (err: unknown) {
      // The API returns 422 { unavailable: true } when Gemini can't access the
      // video — surface the dedicated toast (the old shim discarded non-2xx
      // bodies, so this branch was unreachable and fell through to "Summary failed").
      if (err instanceof ApiError && (err.body as { unavailable?: boolean })?.unavailable) {
        toast({
          title: "Video can't be summarized",
          description: errorMessage(err) || "Gemini couldn't access this video (private, age-gated, members-only, geo-restricted, or removed).",
          variant: "destructive",
        });
      } else {
        toast({ title: "Summary failed", description: errorMessage(err), variant: "destructive" });
      }
    } finally {
      setYtSummaryLoading(false);
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, x: 20 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: 20 }}
      transition={{ duration: 0.2, ease: "easeOut" }}
      {...swipeHandlers}
      className="flex flex-col h-full"
    >
      <div className="sticky top-0 z-10 flex items-center justify-between px-2 h-11 border-b border-border bg-background/95 backdrop-blur-sm safe-top">
        <button onClick={onBack} className="flex items-center gap-1.5 px-3 h-8 rounded-lg text-sm font-medium text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors active:bg-secondary">
          <ArrowLeft className="w-5 h-5" /><span>Back</span>
        </button>
        <div className="flex items-center gap-1">
          {hasContent(displayContent) && (
            <button
              onClick={() => setTextOnly(!textOnly)}
              className={`p-2 rounded-lg hover:bg-secondary transition-colors ${textOnly ? "bg-secondary text-primary" : ""}`}
              title={textOnly ? "Show original" : "Text only"}
            >
              {textOnly ? <Newspaper className="w-4 h-4" /> : <FileText className="w-4 h-4 text-muted-foreground" />}
            </button>
          )}
          {isNote && notesFeedId && (
            <button onClick={() => setEditNoteOpen(true)} className="p-2 rounded-lg hover:bg-secondary transition-colors" title="Edit note">
              <Pencil className="w-4 h-4 text-muted-foreground" />
            </button>
          )}
          <button onClick={onToggleStar} className="p-2 rounded-lg hover:bg-secondary transition-colors">
            <Star className={`w-4 h-4 ${localArticle.isStarred ? "fill-primary text-primary" : "text-muted-foreground"}`} />
          </button>
          <button onClick={() => setStoryDialogOpen(true)} className="p-2 rounded-lg hover:bg-secondary transition-colors" title="Add to story">
            <Sparkles className="w-4 h-4 text-muted-foreground" />
          </button>
          <button onClick={handleShare} className="p-2 rounded-lg hover:bg-secondary transition-colors">
            <Share2 className="w-4 h-4 text-muted-foreground" />
          </button>
          {!isNewsletter && !isNote && !isAgentNews && (() => {
            const isXNews = localArticle.url?.includes("x.com/i/news/");
            const externalUrl = isXNews
              ? `https://x.com/search?q=${encodeURIComponent(localArticle.title)}`
              : localArticle.url;
            return (
              <a href={externalUrl} target="_blank" rel="noopener noreferrer" className="p-2 rounded-lg hover:bg-secondary transition-colors" title={isXNews ? "Search on X" : "Open source"}>
                <ExternalLink className="w-4 h-4 text-muted-foreground" />
              </a>
            );
          })()}
        </div>
      </div>

      <div ref={scrollContainerRef} className="flex-1 w-full overflow-y-auto overflow-x-hidden px-5 py-6 sm:px-7 xl:px-10 2xl:px-12">
        <div className="mx-auto w-full max-w-3xl">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-primary uppercase tracking-wider">
          {isPodcast && <Headphones className="w-3.5 h-3.5" aria-hidden="true" />}
          {article.feedTitle}
        </span>
        <h1 className="font-serif text-2xl sm:text-3xl font-bold leading-tight text-article-title mb-3 mt-1">{article.title}</h1>
        <div className="flex items-center gap-2 mb-3 mt-1">
          <Badge variant="outline" className="text-[10px] px-1.5 py-0 font-medium">{sourceLabel}</Badge>
          {canToggleAi && (
            <button
              onClick={() => setShowAiSummary(!showAiSummary)}
              className="text-[10px] text-primary underline underline-offset-2 hover:opacity-80"
            >
              {showAiSummary ? "Show original" : "Show AI summary"}
            </button>
          )}
          {webExtractionFailed && !localArticle.aiSummary && (
            <button
              onClick={() => handleFetchContent(true)}
              disabled={loadingContent}
              className="text-[10px] text-primary underline underline-offset-2 hover:opacity-80 disabled:opacity-50"
            >
              {loadingContent ? "Generating AI summary…" : "Generate AI summary"}
            </button>
          )}
          {isXNewsStory && contentSource !== "web" && (
            <button
              onClick={handleLoadStoryPosts}
              disabled={loadingStoryPosts}
              title="Uses your X API credits, including author and media objects where billed. Saved posts are reused."
              className="text-[10px] text-primary underline underline-offset-2 hover:opacity-80 disabled:opacity-50"
            >
              {loadingStoryPosts ? "Loading posts…" : "Load posts behind this story"}
            </button>
          )}
        </div>
        <p className="text-sm text-article-meta mb-4">{timeAgo(article.publishedAt)}</p>
        {(() => {
          const sourceContext = { feedType: article.feedType, contentSource: article.contentSource };
          const label = getArticleSourceLabel(article.url, sourceContext);
          if (!label) return null;
          const isHttp = /^https?:\/\//.test(article.url || "");
          const isXNews = article.url.includes("x.com/i/news/");
          const displayUrl = isHttp
            ? (isXNews ? `x.com search: ${article.title}` : article.url)
            : label;
          const sourceContents = (
            <>
              {getSourceIcon(article.url, sourceContext)}
              <span className="truncate">{displayUrl}</span>
            </>
          );
          if (!isHttp) {
            return <p className="flex items-center gap-1.5 text-xs text-muted-foreground mb-4 truncate max-w-full">{sourceContents}</p>;
          }
          const linkUrl = isXNews
            ? `https://x.com/search?q=${encodeURIComponent(article.title)}`
            : article.url;
          return (
            <a
              href={linkUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-primary transition-colors mb-4 truncate max-w-full"
            >
              {sourceContents}
            </a>
          );
        })()}
        <div className="mb-6">
          <QuickTagger articleId={article.id} articleTags={article.tags} tags={tags} onTagsChanged={onTagsChanged} onTagCreated={onTagCreated} />
        </div>
        </div>


        {contentSource === "ai" && (
          <div className="mx-auto mb-4 flex w-full max-w-3xl items-center gap-2 rounded-lg border border-border bg-secondary/50 px-3 py-2 text-xs text-muted-foreground">
            <span>✨</span>
            <span>This content was summarized by AI. <a href={article.url.includes("x.com/i/news/") ? `https://x.com/search?q=${encodeURIComponent(article.title)}` : article.url} target="_blank" rel="noopener noreferrer" className="text-primary underline">View original</a></span>
          </div>
        )}

        {/* Direct YouTube episodes and safe video links found in ordinary article content. */}
        {articleVideoIds.length > 0 && (
          <div className="mx-auto mb-6 w-full max-w-6xl space-y-3">
            {articleVideoIds.map((ytId, index) => (
              <div key={ytId} className="rounded-lg overflow-hidden aspect-video bg-black">
              <iframe
                src={`https://www.youtube-nocookie.com/embed/${ytId}`}
                className="w-full h-full"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
                loading="lazy"
                referrerPolicy="strict-origin-when-cross-origin"
                title={articleVideoIds.length === 1 ? article.title : `${article.title} — video ${index + 1}`}
              />
              </div>
            ))}
          </div>
        )}

        {articleEmbeddedMedia.length > 0 && (
          <div className="mx-auto mb-6 w-full max-w-6xl space-y-3">
            {articleEmbeddedMedia.map((media, index) => (
              <figure key={media.key} className="overflow-hidden rounded-lg border border-border bg-black">
                <div className="aspect-video">
                  {media.kind === "iframe" ? (
                    <iframe
                      src={media.src}
                      className="h-full w-full"
                      allow="autoplay; fullscreen; picture-in-picture"
                      allowFullScreen
                      loading="lazy"
                      referrerPolicy="strict-origin-when-cross-origin"
                      title={articleEmbeddedMedia.length === 1 ? media.label : `${media.label} ${index + 1}`}
                    />
                  ) : (
                    <video
                      src={media.src}
                      className="h-full w-full bg-black object-contain"
                      controls
                      playsInline
                      preload="metadata"
                    >
                      Your browser cannot play this embedded video.
                    </video>
                  )}
                </div>
                <figcaption className="flex items-center justify-between gap-3 bg-background px-3 py-2 font-sans text-[11px] text-muted-foreground">
                  <span>{media.label}</span>
                  <a href={media.src} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
                    Open media
                  </a>
                </figcaption>
              </figure>
            ))}
          </div>
        )}

        {isPublication && (
          <PublicationIssueView
            articleId={localArticle.id}
            onSummaryReady={() => {
              http.get<ArticleRow>(`/api/articles/${localArticle.id}`).then((data) => {
                if (!data) return;
                setLocalArticle((current) => ({ ...current, aiSummary: data.ai_summary, excerpt: data.excerpt }));
                onArticleUpdated?.(localArticle.id, { aiSummary: data.ai_summary, excerpt: data.excerpt });
              }).catch(() => undefined);
            }}
          />
        )}

        {/* Followed podcast playback, BYOK transcription, recap, and durable transcript */}
        {isPodcast && (
          <div className="mx-auto mb-7 w-full max-w-4xl space-y-4">
            {podcastEpisode?.audio_url && (
              <div className="rounded-xl border border-border bg-secondary/30 p-4">
                <div className="flex items-center gap-2 mb-3">
                  <Headphones className="w-4 h-4 text-primary" />
                  <span className="text-sm font-medium">Listen to original episode</span>
                  {podcastEpisode.duration_seconds ? (
                    <span className="ml-auto text-xs text-muted-foreground">{podcastTimestamp(podcastEpisode.duration_seconds)}</span>
                  ) : null}
                </div>
                <audio controls preload="metadata" className="w-full h-10" src={podcastEpisode.audio_url}>
                  Your browser cannot play this podcast audio.
                </audio>
              </div>
            )}

            {podcastEpisode?.status === "failed" && (
              <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                {podcastEpisode.error || "Processing failed. Check your selected speech-to-text provider and recap model keys in AI Settings."}
              </div>
            )}

            {podcastSummary ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Sparkles className="w-4 h-4 text-primary" />
                  <span className="text-sm font-medium">AI Podcast Recap</span>
                  <div className="ml-auto flex items-center gap-3">
                    <button
                      onClick={() => handlePodcastProcess(true, false)}
                      disabled={podcastLoading}
                      className="text-[11px] text-muted-foreground hover:text-primary underline underline-offset-2 disabled:opacity-50"
                    >
                      {podcastLoading ? "Processing…" : "Regenerate recap"}
                    </button>
                    <button
                      onClick={() => setShowAiSummary(!showAiSummary)}
                      className="text-[11px] text-primary underline underline-offset-2"
                    >
                      {showAiSummary ? "Hide recap" : "Show recap"}
                    </button>
                  </div>
                </div>
                {showAiSummary && (
                  <div
                    className="px-4 py-4 border border-border rounded-lg bg-secondary/30 prose prose-sm prose-neutral max-w-none text-foreground
                      [&_h2]:text-base [&_h2]:font-semibold [&_h2]:mt-4 [&_h2]:mb-2 [&_h2]:text-foreground
                      [&_h3]:text-sm [&_h3]:font-semibold [&_h3]:mt-3 [&_h3]:mb-2 [&_h3]:text-foreground
                      [&_p]:text-sm [&_p]:leading-relaxed [&_p]:mb-2 [&_p]:text-muted-foreground
                      [&_ul]:text-sm [&_ul]:space-y-1 [&_ul]:list-disc [&_ul]:pl-4 [&_li]:text-muted-foreground
                      [&_strong]:text-foreground [&_em]:text-muted-foreground"
                    dangerouslySetInnerHTML={{ __html: sanitizeHtml(parseMarkdown(podcastSummary)) }}
                  />
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <button
                  onClick={() => handlePodcastProcess(false, false)}
                  disabled={podcastLoading || ["transcribing", "mapping", "summarizing"].includes(podcastEpisode?.status || "")}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-primary text-primary-foreground font-medium text-sm hover:opacity-90 disabled:opacity-50"
                >
                  {podcastLoading || ["transcribing", "mapping", "summarizing"].includes(podcastEpisode?.status || "") ? (
                    <><Loader2 className="w-4 h-4 animate-spin" />{podcastEpisode?.status === "transcribing" ? "Transcribing episode…" : podcastEpisode?.status === "mapping" ? "Identifying speakers…" : "Generating recap…"}</>
                  ) : (
                    <><Sparkles className="w-4 h-4" />Transcribe &amp; recap episode</>
                  )}
                </button>
                <p className="text-xs text-muted-foreground">Uses your selected speech-to-text key and your selected Gemini or OpenRouter recap model. The complete transcript is saved to your account.</p>
              </div>
            )}

            {!!podcastEpisode?.turn_count && (
              <div className="rounded-lg border border-border overflow-hidden">
                <div className="flex items-center gap-2 px-3 py-2.5 bg-secondary/30">
                  <FileText className="w-4 h-4 text-muted-foreground" />
                  <span className="text-sm font-medium">Full transcript</span>
                  <span className="text-xs text-muted-foreground">{podcastEpisode.word_count ? `${Number(podcastEpisode.word_count).toLocaleString()} words` : `${Number(podcastEpisode.turn_count || 0).toLocaleString()} speaker turns`}</span>
                  <button onClick={handleTranscriptExport} disabled={transcriptLoading} className="ml-auto inline-flex items-center gap-1 text-xs text-primary disabled:opacity-50" title="Export full transcript as text">
                    <Download className="w-3.5 h-3.5" />Export
                  </button>
                  <button onClick={handleTranscriptToggle} className="inline-flex items-center gap-1 text-xs text-primary">
                    {showTranscript ? "Hide" : "Show"}
                    {showTranscript ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </button>
                </div>
                {showTranscript && (
                  <div className="max-h-[60vh] overflow-y-auto px-3 py-3 space-y-3 border-t border-border">
                    {transcriptLoading ? (
                      <div className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="w-3.5 h-3.5 animate-spin" />Loading full transcript…</div>
                    ) : podcastTranscript?.length ? podcastTranscript.map((turn, index) => (
                      <div key={`${turn.start}-${index}`} className="grid grid-cols-[48px_1fr] gap-2 text-sm">
                        <span className="text-[11px] text-muted-foreground tabular-nums pt-0.5">{podcastTimestamp(turn.start)}</span>
                        <p className="leading-relaxed text-muted-foreground"><strong className="text-foreground">{turn.speaker_name}:</strong> {turn.text}</p>
                      </div>
                    )) : (
                      <p className="text-xs text-muted-foreground">No speaker turns were returned by this transcription model.</p>
                    )}
                  </div>
                )}
              </div>
            )}

            {!!podcastEpisode?.turn_count && (
              <button
                onClick={() => handlePodcastProcess(true, true)}
                disabled={podcastLoading}
                className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground hover:text-destructive disabled:opacity-50"
                title="Runs speech-to-text again and replaces the stored transcript"
              >
                <RefreshCw className="w-3 h-3" /> Retranscribe from audio
              </button>
            )}
          </div>
        )}

        {/* YouTube AI Summary section */}
        {isYouTube && (
          <div className="mx-auto mb-6 w-full max-w-4xl">
            {ytSummary ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-primary" />
                    <span className="text-sm font-medium">AI Episode Summary</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => handleYouTubeSummary(true)}
                      disabled={ytSummaryLoading}
                      className="text-[11px] text-muted-foreground hover:text-primary underline underline-offset-2 transition-colors disabled:opacity-50"
                    >
                      {ytSummaryLoading ? "Regenerating…" : "Regenerate"}
                    </button>
                    <button
                      onClick={() => setShowAiSummary(!showAiSummary)}
                      className="text-[11px] text-primary underline underline-offset-2 hover:opacity-80"
                    >
                      {showAiSummary ? "Hide summary" : "Show summary"}
                    </button>
                  </div>
                </div>
                {showAiSummary && (
                  <div
                    className="px-4 py-4 border border-border rounded-lg bg-secondary/30 prose prose-sm prose-neutral max-w-none text-foreground
                      [&_h2]:text-base [&_h2]:font-semibold [&_h2]:mt-4 [&_h2]:mb-2 [&_h2]:text-foreground [&_h2]:border-b [&_h2]:border-border/50 [&_h2]:pb-1
                      [&_h3]:text-sm [&_h3]:font-semibold [&_h3]:mt-3 [&_h3]:mb-2 [&_h3]:text-foreground
                      [&_p]:text-sm [&_p]:leading-relaxed [&_p]:mb-2 [&_p]:text-muted-foreground
                      [&_ul]:text-sm [&_ul]:space-y-1 [&_ul]:list-disc [&_ul]:pl-4 [&_li]:text-muted-foreground
                      [&_strong]:text-foreground [&_em]:text-muted-foreground"
                    dangerouslySetInnerHTML={{ __html: sanitizeHtml(parseMarkdown(ytSummary || "")) }}
                  />
                )}
              </div>
            ) : (
              <button
                onClick={() => handleYouTubeSummary()}
                disabled={ytSummaryLoading}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-primary text-primary-foreground font-medium text-sm hover:opacity-90 transition-opacity disabled:opacity-50"
              >
                {ytSummaryLoading ? (
                  <><Loader2 className="w-4 h-4 animate-spin" />Generating summary…</>
                ) : (
                  <><Sparkles className="w-4 h-4" />Summarize this episode</>
                )}
              </button>
            )}
          </div>
        )}

        {/* Light list row: full content is being fetched (handleSelectArticle) */}
        {!isPublication && contentPending && (
          <div className="mx-auto flex w-full max-w-3xl items-center gap-2 py-4 text-sm text-muted-foreground">
            <Loader2 className="w-4 h-4 animate-spin flex-shrink-0" />
            <span>Loading article…</span>
          </div>
        )}
        {/* X post — rich rendering (retweet / quote / thread / media) */}
        {!isPublication && isXPost && !contentPending && (
          <div className="mx-auto w-full max-w-3xl">
            <XPostView content={localArticle.content} username={localArticle.feedTitle?.replace(/^@/, "")} />
          </div>
        )}
        {!isPublication && (!isXPost && textOnly && hasContent(displayContent) ? (
          <div className="mx-auto w-full max-w-3xl"><TextOnlyContent html={displayContent} /></div>
        ) : !isXPost && (isNote || isAgentNews) ? (
          <div className="mx-auto w-full max-w-3xl"><MarkdownContent markdown={displayContent || ""} /></div>
        ) : !isXPost && isNewsletter ? (
          <div className="mx-auto w-full max-w-4xl"><NewsletterContent html={displayContent} /></div>
        ) : !isXPost && hasContent(displayContent) && !isContentShort(displayContent) ? (
          <div
            className="prose prose-neutral mx-auto w-full max-w-3xl font-serif text-base leading-[1.8] text-foreground
              overflow-x-hidden [&_*]:max-w-full [&_img]:h-auto
              [&_h2]:font-serif [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:mt-8 [&_h2]:mb-3
              [&_p]:mb-4 [&_p]:text-article-excerpt
              [&_strong]:text-foreground
              [&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2
              [&_blockquote]:border-l-2 [&_blockquote]:border-primary [&_blockquote]:pl-4 [&_blockquote]:italic
              [&_.ai-summary]:border-l-2 [&_.ai-summary]:border-primary/30 [&_.ai-summary]:pl-4"
            dangerouslySetInnerHTML={{ __html: sanitizeHtml(addTargetBlank(displayContent)) }}
          />
        ) : !isXPost ? (
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 py-4">
            {hasContent(article.content) && (
              <div
                className="prose prose-neutral max-w-none font-serif text-base leading-[1.8] text-foreground text-left w-full
                  overflow-x-hidden [&_*]:max-w-full [&_img]:h-auto
                  [&_h2]:font-serif [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:mt-8 [&_h2]:mb-3
                  [&_p]:mb-4 [&_p]:text-article-excerpt
                  [&_strong]:text-foreground
                  [&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2"
                dangerouslySetInnerHTML={{ __html: sanitizeHtml(addTargetBlank(article.content)) }}
              />
            )}
            {loadingContent && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground py-2">
                <Loader2 className="w-4 h-4 animate-spin flex-shrink-0" />
                <span>Loading full article…</span>
              </div>
            )}
          </div>
        ) : null)}

        {isNote && <div className="mx-auto w-full max-w-3xl"><NoteAttachmentPanel attachments={parseNoteAttachments(localArticle.content)} /></div>}

        <div className="mx-auto w-full max-w-3xl">
          <ArticleNotesPanel
            articleId={localArticle.id}
            targetMessageId={article.chatMatch?.messageId}
            targetAttachmentId={article.attachmentMatchId}
            article={{
              title: localArticle.title,
              url: localArticle.url,
              feedTitle: localArticle.feedTitle,
              publishedAt: localArticle.publishedAt,
              content: displayContent,
              excerpt: localArticle.excerpt,
              aiSummary: podcastSummary || ytSummary || localArticle.aiSummary,
              sourceKind: isPodcast ? "podcast" : isYouTube ? "youtube" : undefined,
            }}
          />
        </div>
      </div>

      {storyDialogOpen && (
        <AddToStoryDialog
          open={storyDialogOpen}
          onOpenChange={setStoryDialogOpen}
          articleId={localArticle.id}
          articleTitle={localArticle.title}
        />
      )}
      {editNoteOpen && notesFeedId && (
        <NoteEditor
          open={editNoteOpen}
          onOpenChange={setEditNoteOpen}
          notesFeedId={notesFeedId}
          existingNote={{ id: localArticle.id, title: localArticle.title, content: localArticle.content || "", noteFolder: localArticle.noteFolder }}
          onSaved={async () => {
            // Reload the updated article content (failure = keep showing the
            // stale copy, same as the old shim's { data: null } no-op)
            const data = await http
              .get<ArticleRow>(`/api/articles/${localArticle.id}`)
              .catch(() => null);
            if (data) {
              const updated = { ...localArticle, title: data.title, content: data.content, noteFolder: data.note_folder };
              setLocalArticle(updated);
              onArticleUpdated?.(localArticle.id, updated);
            }
          }}
        />
      )}
    </motion.div>
  );
}

// Custom scheme stored in DB: attachment://note-attachments/{storagePath}
const ATTACHMENT_RE = /attachment:\/\/([^/]+)\/(.+)/;
const SIGNED_URL_TTL = 60 * 60; // 1 hour — fresh on every note open

function MarkdownContent({ markdown }: { markdown: string }) {
  const [resolvedMarkdown, setResolvedMarkdown] = useState(markdown);

  useEffect(() => {
    if (!markdown) return;

    // Find all attachment:// references
    const refs: { full: string; bucket: string; path: string }[] = [];
    const re = /!?\[[^\]]*\]\((attachment:\/\/[^)]+)\)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(markdown)) !== null) {
      const match = ATTACHMENT_RE.exec(m[1]);
      if (match) refs.push({ full: m[1], bucket: match[1], path: match[2] });
    }

    if (refs.length === 0) {
      setResolvedMarkdown(markdown);
      return;
    }

    // Batch-create signed URLs (1 h TTL, ownership enforced server-side)
    Promise.all(
      refs.map(async (ref) => {
        const { data, error } = await createSignedUrl(ref.bucket, ref.path, SIGNED_URL_TTL);
        return { ref, url: error ? null : data?.signedUrl ?? null };
      })
    ).then((results) => {
      let resolved = markdown;
      for (const { ref, url } of results) {
        if (url) resolved = resolved.split(ref.full).join(url);
      }
      setResolvedMarkdown(resolved);
    });
  }, [markdown]);

  const html = useMemo(() => {
    if (!resolvedMarkdown) return "";
    return parseMarkdown(resolvedMarkdown);
  }, [resolvedMarkdown]);

  return (
    <div
      className="prose prose-neutral max-w-none font-sans text-base leading-[1.8] text-foreground
        overflow-x-hidden
        [&_*]:max-w-full
        [&_img]:h-auto [&_img]:rounded-lg [&_img]:my-4 [&_img]:shadow-sm
        [&_h1]:font-serif [&_h1]:text-2xl [&_h1]:font-bold [&_h1]:mt-8 [&_h1]:mb-3 [&_h1]:text-foreground
        [&_h2]:font-serif [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:mt-6 [&_h2]:mb-2 [&_h2]:text-foreground
        [&_h3]:font-semibold [&_h3]:text-lg [&_h3]:mt-5 [&_h3]:mb-2 [&_h3]:text-foreground
        [&_p]:mb-4 [&_p]:text-article-excerpt
        [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:mb-4 [&_li]:mb-1 [&_li]:text-article-excerpt
        [&_ol]:list-decimal [&_ol]:pl-5 [&_ol]:mb-4
        [&_blockquote]:border-l-4 [&_blockquote]:border-primary/40 [&_blockquote]:pl-4 [&_blockquote]:italic [&_blockquote]:text-muted-foreground [&_blockquote]:my-4
        [&_code]:bg-secondary [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:rounded [&_code]:text-sm [&_code]:font-mono
        [&_pre]:bg-secondary [&_pre]:p-4 [&_pre]:rounded-lg [&_pre]:overflow-x-auto [&_pre]:mb-4
        [&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2
        [&_hr]:border-border [&_hr]:my-6
        [&_strong]:text-foreground [&_em]:text-muted-foreground"
      dangerouslySetInnerHTML={{ __html: sanitizeHtml(addTargetBlank(html)) }}
    />
  );
}

function TextOnlyContent({ html }: { html: string }) {
  const text = html.replace(/<[^>]*>/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return (
    <div className="font-serif text-base leading-[1.8] text-foreground whitespace-pre-line">
      {text}
    </div>
  );
}

function NewsletterContent({ html }: NewsletterContentProps) {
  if (!html || html === "<p>Empty email</p>") {
    return <p className="text-sm text-muted-foreground text-center py-8">Newsletter content not available.</p>;
  }
  return (
    <div className="overflow-x-hidden">
      <iframe
        srcDoc={`<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;color:#333;max-width:100%;overflow-x:hidden;padding:0;margin:0}img{max-width:100%;height:auto}a{color:inherit}*{max-width:100%;box-sizing:border-box}table,td,th{width:auto!important;min-width:0!important;max-width:100%!important}td,th,p,li,div,span,a{overflow-wrap:break-word;word-break:break-word}</style></head><body>${html}</body></html>`}
        className="w-full border-0"
        style={{ minHeight: "60vh" }}
        onLoad={(e) => {
          const iframe = e.target as HTMLIFrameElement;
          if (iframe.contentDocument) {
            installNewsletterLinkBridge(iframe.contentDocument);
            iframe.style.height = iframe.contentDocument.body.scrollHeight + "px";
          }
        }}
        sandbox="allow-same-origin allow-popups"
        referrerPolicy="no-referrer"
        title="Newsletter content"
      />
    </div>
  );
}
