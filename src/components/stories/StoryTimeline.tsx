import { errorMessage } from "@/lib/errorMessage";
import { useState, useEffect, useCallback, lazy, Suspense } from "react";
import StoryMonitoring from './StoryMonitoring';
import StoryActivity from './StoryActivity';
import { useRouteField } from "@/hooks/useAppRoute";
import { RefreshCw, Pencil, Circle, Zap, Clock, Loader2, ChevronDown, Sparkles, ChevronRight } from "lucide-react";
import { http } from "@/lib/http";
import { updateArticle } from "@/lib/api";
import { getSourceIcon, getSourceLabel } from "@/lib/sourceIcons";
import { updateStory, fetchSummaryHistory } from "@/lib/storiesApi";
import { timeAgo, cleanExcerpt } from "@/lib/feedUtils";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { useToast } from "@/hooks/use-toast";
import ArticleView from "@/components/ArticleView";
import StoryAIChat from "@/components/stories/StoryAIChat";
// recharts-heavy — the last eager chain keeping recharts in the main bundle
const MetricStoryView = lazy(() => import("@/components/stories/MetricStoryView"));
import type { Story, StoryArticle, StorySummaryHistory } from "@/types/stories";
import type { Article, Tag } from "@/types/rss";

import { parseMarkdown, sanitizeHtml } from "@/lib/markdownUtils";

/** Simple markdown → HTML renderer for summaries */
function renderMarkdown(md: string): string {
  return parseMarkdown(md, { breaks: true, gfm: true });
}



interface ArticleInfo {
  id: string; title: string; url: string; excerpt: string | null;
  published_at: string; is_read: boolean; is_starred: boolean;
  image_url: string | null; content: string | null; ai_summary: string | null;
  feed_id: string; content_source: string; created_at: string;
  feed_type: string | null;
  feeds: { title: string; icon: string | null } | null;
}

interface StoryArticleRow {
  id: string;
  story_id: string;
  article_id: string;
  notes?: string;
  created_at: string;
  article?: Omit<ArticleInfo, "feeds"> & { feed_title?: string; feed_icon?: string };
}

interface Props {
  story: Story;
  tags: Tag[];
  onStoryUpdated: () => void;
}

export default function StoryTimeline({ story, tags, onStoryUpdated }: Props) {
  const { toast } = useToast();
  const [links, setLinks] = useState<StoryArticle[]>([]);
  const [articles, setArticles] = useState<Map<string, ArticleInfo>>(new Map());
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState(story.name);
  const [editDesc, setEditDesc] = useState(story.description);
  
  const [updatingSummary, setUpdatingSummary] = useState(false);
  const [selectedArticleId, setSelectedArticleId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useRouteField("storyTab");
  const [history, setHistory] = useState<StorySummaryHistory[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      // One call: link rows + nested article (with feed_title/feed_icon) from the typed endpoint.
      const rows = await http.get<StoryArticleRow[]>(`/api/stories/${story.id}/articles`);
      const dLinks: StoryArticle[] = (rows || []).map((r) => ({
        id: r.id, storyId: r.story_id, articleId: r.article_id,
        notes: r.notes || "", createdAt: r.created_at,
      }));
      setLinks(dLinks);
      if (dLinks.length > 0) {
        const map = new Map<string, ArticleInfo>();
        (rows || []).forEach((r) => {
          const a = r.article;
          if (!a) return;
          map.set(a.id, { ...a, feeds: { title: a.feed_title || "", icon: a.feed_icon ?? null } });
        });
        setArticles(map);
      }
    } catch (err) {
      console.error("Failed to load story articles", err);
    } finally { setLoading(false); }
  }, [story.id]);

  const loadHistory = useCallback(async () => {
    try {
      const h = await fetchSummaryHistory(story.id);
      setHistory(h);
    } catch (err) { console.error("Failed to load summary history", err); }
  }, [story.id]);

  useEffect(() => { load(); loadHistory(); }, [load, loadHistory]);

  useEffect(() => {
    setEditName(story.name); setEditDesc(story.description);
    setEditing(false); setSelectedArticleId(null); setHistoryOpen(false);
  }, [story.id]);

  // Opening a story never starts paid research; checks are explicit or scheduled.

  const updateSummary = async () => {
    setUpdatingSummary(true);
    try {
      const data = await http.post<{ status: string; summary?: string }>("/api/stories/update-summary", { storyId: story.id });
      if (data?.status==="queued") { toast({title:"Story check queued",description:"Follow progress in Activity."}); setActiveTab("activity"); onStoryUpdated(); }
      else if (data?.summary) { onStoryUpdated(); loadHistory(); }
    } catch (err) { console.error("Failed to update summary:", err); }
    finally { setUpdatingSummary(false); }
  };

  const handleSaveEdit = async () => {
    try {
      await updateStory(story.id, { name: editName, description: editDesc });
      setEditing(false); onStoryUpdated();
      toast({ title: "Updated" });
    } catch (err: unknown) { toast({ title: "Error", description: errorMessage(err), variant: "destructive" }); }
  };


  const sortedLinks = [...links].sort((a, b) => {
    const artA = articles.get(a.articleId);
    const artB = articles.get(b.articleId);
    return new Date(artB?.published_at || b.createdAt).getTime() - new Date(artA?.published_at || a.createdAt).getTime();
  });

  const handleSelectArticle = async (id: string) => {
    setSelectedArticleId(id);
    const art = articles.get(id);
    if (art && !art.is_read) {
      await updateArticle(id, { is_read: true }).catch(console.error);
      setArticles(prev => { const next = new Map(prev); const a = next.get(id); if (a) next.set(id, { ...a, is_read: true }); return next; });
    }
  };

  const handleToggleStar = async (id: string) => {
    const art = articles.get(id);
    if (!art) return;
    const newVal = !art.is_starred;
    setArticles(prev => { const next = new Map(prev); next.set(id, { ...art, is_starred: newVal }); return next; });
    await updateArticle(id, { is_starred: newVal }).catch(console.error);
  };

  const handleNextArticle = () => {
    if (!selectedArticleId) return;
    const idx = sortedLinks.findIndex(l => l.articleId === selectedArticleId);
    if (idx >= 0 && idx < sortedLinks.length - 1) {
      const nextArt = articles.get(sortedLinks[idx + 1].articleId);
      if (nextArt) handleSelectArticle(nextArt.id);
    }
  };

  const selectedArt = selectedArticleId ? articles.get(selectedArticleId) : null;
  const selectedArticle: Article | null = selectedArt ? {
    id: selectedArt.id, feedId: selectedArt.feed_id, title: selectedArt.title,
    url: selectedArt.url, excerpt: selectedArt.excerpt || "", content: selectedArt.content || "",
    contentSource: selectedArt.content_source, publishedAt: selectedArt.published_at,
    feedType: (selectedArt.feed_type || "rss") as Article["feedType"],
    isRead: selectedArt.is_read, isStarred: selectedArt.is_starred,
    imageUrl: selectedArt.image_url || undefined, aiSummary: selectedArt.ai_summary || undefined,
    feedTitle: selectedArt.feeds?.title || "", tags: [],
  } : null;

  if (selectedArticle) {
    return (
      <ArticleView
        article={selectedArticle} tags={tags}
        onBack={() => setSelectedArticleId(null)} onNext={handleNextArticle}
        onToggleStar={() => handleToggleStar(selectedArticle.id)}
        onTagsChanged={load} onTagCreated={onStoryUpdated}
        onArticleUpdated={(id, updates) => {
          setArticles(prev => { const next = new Map(prev); const a = next.get(id); if (a) next.set(id, { ...a, ...updates }); return next; });
        }}
      />
    );
  }

  // ── Data metric story: delegate to MetricStoryView ──

  if (loading && links.length === 0) {
    return (<div className="flex items-center justify-center py-20"><RefreshCw className="w-5 h-5 animate-spin text-muted-foreground" /></div>);
  }

  return (
    <div className="max-w-5xl mx-auto w-full px-5 py-6">
      <StoryMonitoring key={story.id+':'+story.configVersion} story={story} onChanged={onStoryUpdated}/>

      <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
        <TabsList className="w-full flex flex-wrap h-auto justify-start">
          <TabsTrigger value="updates">Updates</TabsTrigger>
          <TabsTrigger value="activity">Activity</TabsTrigger>
          <TabsTrigger value="ai" className="flex items-center gap-1.5"><Sparkles className="w-3.5 h-3.5" />AI Chat</TabsTrigger>
          <TabsTrigger value="articles">Sources ({sortedLinks.length})</TabsTrigger>
          <TabsTrigger value="summary">Summary</TabsTrigger>
          <TabsTrigger value="metrics">Charts</TabsTrigger>
        </TabsList>
        <TabsContent value="updates"><StoryActivity storyId={story.id} updatesOnly/></TabsContent>
        <TabsContent value="activity"><StoryActivity storyId={story.id}/></TabsContent>
        <TabsContent value="metrics"><Suspense fallback={null}><MetricStoryView story={story} onStoryUpdated={onStoryUpdated}/></Suspense></TabsContent>
        <TabsContent value="ai" className="mt-4">
          <StoryAIChat
            onStoryUpdated={onStoryUpdated}
            story={story}
            articles={sortedLinks.map(link => {
              const art = articles.get(link.articleId);
              if (!art) return null;
              return {
                content_source: art.content_source || null,
                feed_type: art.feed_type || null,
              };
            }).filter(Boolean)}
          />
        </TabsContent>
        <TabsContent value="articles" className="mt-4">
          {sortedLinks.length === 0 ? (
            <div className="text-center py-12 text-muted-foreground text-sm"><p>No articles in this story yet. Use the ✨ button on articles to add them.</p></div>
          ) : (
            <div className="divide-y divide-border">
              {sortedLinks.map(link => {
                const art = articles.get(link.articleId);
                if (!art) return null;
                const excerpt = cleanExcerpt(art.excerpt || "", art.feed_type);
                const sourceContext = { feedType: art.feed_type, contentSource: art.content_source };
                const sourceLabel = getSourceLabel(art.url, sourceContext);
                return (
                  <div key={link.id} className="group relative px-4 py-3.5 cursor-pointer active:bg-secondary transition-colors duration-150 touch-manipulation hover:bg-surface-hover" onClick={() => handleSelectArticle(art.id)}>
                    <div className="flex gap-3">
                      <div className="flex-shrink-0 pt-2 w-2">{!art.is_read && <Circle className="w-2 h-2 fill-unread-dot text-unread-dot" />}</div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 mb-1">
                          <span className="text-xs font-medium text-article-meta truncate">{art.feeds?.title || ""}</span>
                          <span className="text-xs text-article-meta flex-shrink-0">{timeAgo(art.published_at)}</span>
                        </div>
                        <h3 className="font-serif text-[15px] font-semibold leading-snug text-article-title line-clamp-2 mb-1 group-hover:text-primary transition-colors">{art.title}</h3>
                        {excerpt && <p className="text-[13px] leading-relaxed text-article-excerpt line-clamp-2">{excerpt}</p>}
                        {sourceLabel && (
                          <p className="text-[11px] text-muted-foreground mt-1 truncate flex items-center gap-1">
                            {getSourceIcon(art.url, sourceContext)}
                            {sourceLabel}
                          </p>
                        )}
                        {link.notes && <p className="text-[11px] text-muted-foreground mt-1 italic">{link.notes}</p>}
                      </div>
                      {art.image_url && (
                        <div className="flex-shrink-0 w-20 h-16 rounded-md overflow-hidden bg-muted">
                          <img src={art.image_url} alt="" className="w-full h-full object-cover" loading="lazy" referrerPolicy="no-referrer" onError={(e) => { (e.target as HTMLImageElement).style.display = "none"; }} />
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </TabsContent>
        <TabsContent value="summary" className="mt-4">
          {/* Summary header with refresh + timestamp */}
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2 text-muted-foreground">
              <Clock className="w-3.5 h-3.5" />
              <span className="text-xs">
                {story.summaryUpdatedAt ? `Updated ${timeAgo(story.summaryUpdatedAt)}` : "Not yet generated"}
              </span>
            </div>
            <Button variant="ghost" size="sm" onClick={updateSummary} disabled={updatingSummary} title="Regenerate summary">
              {updatingSummary ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
              <span className="ml-1.5 text-xs">Regenerate</span>
            </Button>
          </div>

          {(story.summary || updatingSummary) ? (
            <div className="rounded-lg border border-border bg-secondary/20 p-5">
              {updatingSummary && !story.summary ? (
                <div className="flex items-center gap-2 py-2"><Loader2 className="w-4 h-4 animate-spin text-muted-foreground" /><span className="text-sm text-muted-foreground">Generating summary…</span></div>
              ) : (
                <div
                  className="text-sm text-foreground leading-relaxed prose prose-sm max-w-none
                    [&_h1]:text-lg [&_h1]:font-serif [&_h1]:font-bold [&_h1]:mt-4 [&_h1]:mb-2
                    [&_h2]:text-base [&_h2]:font-serif [&_h2]:font-semibold [&_h2]:mt-4 [&_h2]:mb-2
                    [&_h3]:text-sm [&_h3]:font-semibold [&_h3]:mt-3 [&_h3]:mb-1
                    [&_h4]:text-sm [&_h4]:font-semibold [&_h4]:mt-2 [&_h4]:mb-1
                    [&_p]:mb-3 [&_p]:leading-relaxed
                    [&_ul]:mb-3 [&_ul]:pl-5 [&_ul]:list-disc
                    [&_ol]:mb-3 [&_ol]:pl-5 [&_ol]:list-decimal
                    [&_li]:mb-1.5 [&_li]:leading-relaxed
                    [&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2 [&_a:hover]:opacity-80
                    [&_strong]:text-foreground [&_strong]:font-semibold
                    [&_blockquote]:border-l-2 [&_blockquote]:border-primary [&_blockquote]:pl-4 [&_blockquote]:italic [&_blockquote]:text-muted-foreground [&_blockquote]:my-3"
                  dangerouslySetInnerHTML={{ __html: sanitizeHtml(renderMarkdown(story.summary || ""), { mode: "ai_markdown" }) }}
                />
              )}
            </div>
          ) : (
            <div className="text-center py-12 text-muted-foreground text-sm"><p>No summary yet. Add articles and click Regenerate to create one.</p></div>
          )}

          {/* Summary history */}
          {history.length > 0 && (
            <Collapsible open={historyOpen} onOpenChange={setHistoryOpen} className="mt-4">
              <CollapsibleTrigger className="flex items-center gap-2 text-xs text-muted-foreground hover:text-foreground transition-colors w-full py-2">
                <ChevronDown className={`w-3.5 h-3.5 transition-transform ${historyOpen ? "rotate-180" : ""}`} />
                <span>Update history ({history.length})</span>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <div className="mt-2 space-y-2">
                  {history.map((entry) => (
                    <div key={entry.id} className="flex items-start gap-3 py-2 px-3 rounded-md bg-secondary/30 border border-border/50">
                      <div className="flex-shrink-0 mt-0.5">
                        <div className="w-1.5 h-1.5 rounded-full bg-primary/60" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <span className="text-[11px] text-muted-foreground">{timeAgo(entry.createdAt)}</span>
                        {entry.changeDescription && (
                          <p className="text-xs text-foreground mt-0.5">{entry.changeDescription}</p>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </CollapsibleContent>
            </Collapsible>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
