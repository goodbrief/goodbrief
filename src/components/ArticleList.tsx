import { useState, useRef, useEffect, lazy, Suspense } from "react";
import { Article, Tag } from "@/types/rss";
import type { Feed } from "@/types/rss";
import { timeAgo, cleanExcerpt } from "@/lib/feedUtils";
import { Star, Circle, RefreshCw, Loader2, Sunrise, Sunset, X, Youtube, Pencil, Trash2, NotebookPen, Folder, FolderInput, Headphones } from "lucide-react";
import ImageLightbox from "./ImageLightbox";
import { getSourceIcon, getSourceLabel } from "@/lib/sourceIcons";
import { http } from "@/lib/http";
// recharts-heavy views load on demand (they dominated the main bundle)
import { newsletterFor, legacyRecapFor } from "@/adapters/registry";
import NoteEditor from "./NoteEditor";
import { deleteNote, moveNote, getNoteFolders } from "@/lib/notesApi";
import { toast } from "sonner";
import { fetchUserPreferences, saveUserPreferences } from "@/lib/preferencesApi";
const CrawlerDataPanel = lazy(() => import("./CrawlerDataPanel"));
const PolymarketDataView = lazy(() => import("./PolymarketDataView"));

interface ArticleListProps {
  articles: Article[];
  emptyState?: { title: string; description: string };
  tags: Tag[];
  loading: boolean;
  selectedArticleId: string | null;
  onSelectArticle: (id: string) => void;
  onToggleStar: (id: string) => void;
  onViewBriefing?: () => void;
  hasMore?: boolean;
  onLoadMore?: () => void;
  loadingMore?: boolean;
  currentFeed?: Feed | null;
  onArticlesChanged?: () => void;
  crawlerRefreshKey?: number;
  /** Tag FILTER chips (tags are filters on the list, not a nav view).
   *  Row renders when showTagFilters (header icon toggle) OR while any
   *  filter is active — active filtering must never be invisible. */
  selectedTagIds?: string[];
  onToggleTag?: (id: string) => void;
  showTagFilters?: boolean;
}

export default function ArticleList({ articles, emptyState, tags, loading, selectedArticleId, onSelectArticle, onToggleStar, onViewBriefing, hasMore, onLoadMore, loadingMore, currentFeed, onArticlesChanged, crawlerRefreshKey, selectedTagIds, onToggleTag, showTagFilters }: ArticleListProps) {
  
  const [lightbox, setLightbox] = useState<{ previewImage: string; articleId: string; articleUrl: string; cachedContent?: string; contentSource?: string } | null>(null);
  const [editNote, setEditNote] = useState<{ id: string; title: string; content: string; noteFolder?: string | null } | null>(null);
  const [showNewNote, setShowNewNote] = useState(false);
  const [latestDigest, setLatestDigest] = useState<{ id: string; digestType: string; createdAt: string } | null>(null);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [movingNote, setMovingNote] = useState<string | null>(null); // article id being moved
  const [noteFolders, setNoteFolders] = useState<string[]>([]);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const isNotes = currentFeed?.feedType === "notes";
  const isCrawler = currentFeed?.feedType === "crawler";
  const isPolymarket = currentFeed?.feedType === "polymarket";

  // Load folders for move-to menu
  useEffect(() => {
    if (isNotes && currentFeed) {
      getNoteFolders(currentFeed.id).then(setNoteFolders).catch(console.error);
    }
  }, [isNotes, currentFeed]);

  // Check for recent unread briefing (created in the last 12 hours)
  // Dismissal is stored in user profile so it syncs across devices
  useEffect(() => {
    const checkDigest = async () => {
      const cutoff = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();
      // GET /api/digests returns rows newest-first; `since` = created_at >= cutoff.
      // Errors fall back to "no banner" — same as the old shim's { data: null }.
      const [digests, prefs] = await Promise.all([
        http
          .get<{ id: string; digest_type: string; created_at: string }[]>("/api/digests", {
            query: { since: cutoff, limit: 1 },
          })
          .catch(() => []),
        fetchUserPreferences().catch(() => ({} as ReturnType<typeof fetchUserPreferences> extends Promise<infer T> ? T : never)),
      ]);
      if (digests && digests.length > 0) {
        const digestId = digests[0].id;
        const dismissed = prefs?.dismissed_digests ?? {};
        if (dismissed[digestId]) {
          setBannerDismissed(true);
        }
        setLatestDigest({ id: digestId, digestType: digests[0].digest_type, createdAt: digests[0].created_at });
      }
    };
    checkDigest();
  }, []);

  useEffect(() => {
    if (!hasMore || !onLoadMore) return;
    const el = sentinelRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => { if (entries[0].isIntersecting) onLoadMore(); },
      { rootMargin: "200px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMore, onLoadMore]);

  const FeedView = newsletterFor(currentFeed?.feedSubtype)?.View;
  if (FeedView && currentFeed) {
    return (
      <Suspense fallback={<div className="flex items-center justify-center py-16 text-sm text-muted-foreground">Loading…</div>}>
      <FeedView
        feedId={currentFeed.id}
        articles={articles}
        tags={tags}
        loading={loading}
        selectedArticleId={selectedArticleId}
        onSelectArticle={onSelectArticle}
        onToggleStar={onToggleStar}
        hasMore={hasMore}
        onLoadMore={onLoadMore}
        loadingMore={loadingMore}
      />
      </Suspense>
    );
  }

  if (loading && articles.length === 0) {
    return (
      <div className="flex items-center justify-center py-20">
        <RefreshCw className="w-5 h-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (articles.length === 0) {
    return (
      <>
        {isNotes ? (
          <div className="flex flex-col items-center justify-center h-full py-20 px-6 text-center gap-4">
            <NotebookPen className="w-10 h-10 text-muted-foreground/40" />
            <p className="text-lg font-serif text-muted-foreground">No notes yet</p>
            <p className="text-sm text-article-meta">Click + in the sidebar or the button below to create your first note</p>
            <button
              onClick={() => setShowNewNote(true)}
              className="px-4 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 transition-colors"
            >
              New Note
            </button>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center h-full py-20 px-6 text-center">
            <p className="text-lg font-serif text-muted-foreground">{emptyState?.title || "No articles yet"}</p>
            <p className="text-sm text-article-meta mt-1">{emptyState?.description || "Import feeds and hit sync to fetch articles"}</p>
          </div>
        )}
        {showNewNote && currentFeed && (
          <NoteEditor
            open={showNewNote}
            onOpenChange={setShowNewNote}
            notesFeedId={currentFeed.id}
            onSaved={() => onArticlesChanged?.()}
          />
        )}
      </>
    );
  }

  const digestType = latestDigest?.digestType;
  const isYoutube = digestType === "youtube_episode";
  const isPodcast = digestType === "podcast_episode";
  const legacy = legacyRecapFor(digestType);
  const isMorning = digestType === "morning";

  const bannerLabel = isYoutube
    ? "New YouTube Episode Brief"
    : isPodcast
    ? "New Podcast Episode Brief"
    : legacy
    ? legacy.title
    : isMorning
    ? "Morning Briefing"
    : "Evening Recap";

  const BannerIcon = isYoutube ? Youtube : isPodcast ? Headphones : legacy ? legacy.Icon : isMorning ? Sunrise : Sunset;

  // Only show banner in "All Articles" (no specific feed selected)
  const showBanner = latestDigest && !bannerDismissed && !currentFeed;

  return (
    <>
      {/* Tag filter chips — visible wherever the article list renders (the
          Custom feed view returns earlier and doesn't get them). Active
          filters persist across view switches; chips are the visible state. */}
      {(showTagFilters || (selectedTagIds?.length ?? 0) > 0) && tags.length > 0 && onToggleTag && (
        <div className="flex gap-1.5 overflow-x-auto px-4 pt-3 pb-1" style={{ scrollbarWidth: "none" }}>
          {tags.map((t) => {
            const active = selectedTagIds?.includes(t.id);
            return (
              <button
                key={t.id}
                onClick={() => onToggleTag(t.id)}
                className={`shrink-0 px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors ${
                  active
                    ? "bg-primary text-primary-foreground border-primary"
                    : "bg-secondary/60 text-muted-foreground border-border hover:text-foreground"
                }`}
              >
                #{t.name}
              </button>
            );
          })}
        </div>
      )}
      {showBanner && (
        <div
          className="mx-4 mt-3 mb-1 flex items-center gap-3 px-4 py-3 rounded-xl bg-primary/10 border border-primary/20 cursor-pointer hover:bg-primary/15 transition-colors"
          onClick={() => {
            onViewBriefing?.();
            setBannerDismissed(true);
            if (latestDigest) {
              saveUserPreferences({
                dismissed_digests: { [latestDigest.id]: true }
              }).catch(console.error);
            }
          }}
        >
          <BannerIcon className="w-5 h-5 text-primary flex-shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-foreground">
              {bannerLabel} available
            </p>
            <p className="text-xs text-muted-foreground">
              {timeAgo(latestDigest.createdAt)}
            </p>
          </div>
          <button
            onClick={(e) => {
              e.stopPropagation();
              setBannerDismissed(true);
              if (latestDigest) {
                saveUserPreferences({
                  dismissed_digests: { [latestDigest.id]: true }
                }).catch(console.error);
              }
            }}
            className="p-1 rounded-lg hover:bg-secondary transition-colors flex-shrink-0"
          >
            <X className="w-4 h-4 text-muted-foreground" />
          </button>
        </div>
      )}

      {/* Notes header bar */}
      {isNotes && (
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-border">
          <span className="text-xs text-muted-foreground">{articles.length} note{articles.length !== 1 ? "s" : ""}</span>
          <button
            onClick={() => setShowNewNote(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 transition-colors"
          >
            <NotebookPen className="w-3.5 h-3.5" /> New Note
          </button>
        </div>
      )}

      {/* Structured data panel shown above articles.
          - Crawler feeds: CrawlerDataPanel (auto-flattens any numeric fields).
          - Polymarket feeds: dedicated PolymarketDataView — one line per sub-market
            on the price chart, full per-market table (Yes %, Δ vs last, 24h vol,
            total vol). The crawler flattener only handles the first array item,
            which misses the second/third sub-market on multi-binary events. */}
      {isCrawler && currentFeed && (
        <div className="px-3 pt-3">
          <Suspense fallback={null}><CrawlerDataPanel feed={currentFeed} refreshKey={crawlerRefreshKey} /></Suspense>
        </div>
      )}
      {isPolymarket && currentFeed && (
        <div className="px-3 pt-3">
          <Suspense fallback={null}><PolymarketDataView feed={currentFeed} refreshKey={crawlerRefreshKey} /></Suspense>
        </div>
      )}

      <div className="divide-y divide-border">
        {articles.map((article) => {
          const articleTags = tags.filter((t) => article.tags.includes(t.id));
          const sourceContext = { feedType: article.feedType, contentSource: article.contentSource };
          const sourceLabel = getSourceLabel(article.url, sourceContext);
          return (
            <div
              key={article.id}
              className={`group relative px-4 py-3.5 cursor-pointer active:bg-secondary transition-colors duration-150 touch-manipulation ${
                article.id === selectedArticleId ? "bg-secondary" : "hover:bg-surface-hover"
              } ${article.isRead ? "opacity-70" : ""}`}
              onClick={() => onSelectArticle(article.id)}
            >
              <div className="flex gap-3">
                <div className="flex-shrink-0 pt-2 w-2">
                  {!article.isRead && <Circle className="w-2 h-2 fill-unread-dot text-unread-dot" />}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-xs font-medium text-article-meta truncate">{article.feedTitle}</span>
                    <span className="text-xs text-article-meta flex-shrink-0">{timeAgo(article.publishedAt)}</span>
                  </div>
                  <h3 className="font-serif text-[15px] font-semibold leading-snug text-article-title line-clamp-2 mb-1">{article.title}</h3>
                  <p className="text-[13px] leading-relaxed text-article-excerpt line-clamp-2">
                    {cleanExcerpt(article.excerpt || "", article.feedType)}
                  </p>
                  {sourceLabel && (
                    <p className="text-[11px] text-muted-foreground mt-1 truncate flex items-center gap-1">
                      {getSourceIcon(article.url, sourceContext)}
                      {sourceLabel}
                    </p>
                  )}
                  {/* Folder badge for notes */}
                  {isNotes && article.noteFolder && (
                    <p className="text-[11px] text-muted-foreground mt-1 flex items-center gap-1">
                      <Folder className="w-3 h-3 flex-shrink-0" />
                      <span className="truncate">{article.noteFolder}</span>
                    </p>
                  )}
                  {articleTags.length > 0 && (
                    <div className="flex gap-1.5 mt-2 flex-wrap">
                      {articleTags.map((tag) => (
                        <span key={tag.id} className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-tag text-tag-foreground">{tag.name}</span>
                      ))}
                    </div>
                  )}
                </div>
                {article.imageUrl && (
                  <div
                    className="flex-shrink-0 w-28 h-20 rounded-md overflow-hidden bg-muted cursor-zoom-in"
                    onClick={(e) => {
                      e.stopPropagation();
                      setLightbox({ previewImage: article.imageUrl!, articleId: article.id, articleUrl: article.url, cachedContent: article.content || undefined, contentSource: article.contentSource });
                    }}
                  >
                    <img
                      src={article.imageUrl}
                      alt=""
                      className="w-full h-full object-cover hover:scale-105 transition-transform duration-200"
                      loading="lazy"
                      onError={(e) => { (e.target as HTMLImageElement).parentElement!.style.display = "none"; }}
                    />
                  </div>
                )}
                <div className="hidden md:flex flex-shrink-0 flex-col gap-1 opacity-0 group-hover:opacity-100 transition-opacity relative">
                  {isNotes ? (
                    <>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditNote({ id: article.id, title: article.title, content: article.content || "", noteFolder: article.noteFolder });
                        }}
                        className="p-1" title="Edit note"
                      >
                        <Pencil className="w-4 h-4 text-muted-foreground hover:text-primary transition-colors" />
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setMovingNote(movingNote === article.id ? null : article.id);
                        }}
                        className="p-1" title="Move to folder"
                      >
                        <FolderInput className="w-4 h-4 text-muted-foreground hover:text-primary transition-colors" />
                      </button>
                      <button
                        onClick={async (e) => {
                          e.stopPropagation();
                          if (!confirm("Delete this note?")) return;
                          await deleteNote(article.id).catch(() => toast.error("Failed to delete"));
                          onArticlesChanged?.();
                        }}
                        className="p-1" title="Delete note"
                      >
                        <Trash2 className="w-4 h-4 text-muted-foreground hover:text-destructive transition-colors" />
                      </button>
                      {/* Move-to-folder popover */}
                      {movingNote === article.id && (
                        <div
                          className="absolute right-full top-0 mr-1 z-50 w-44 rounded-lg border border-border bg-background shadow-lg overflow-hidden"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <p className="px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground border-b border-border">Move to folder</p>
                          {article.noteFolder && (
                            <button
                              className="w-full flex items-center gap-2 px-3 py-2 text-xs hover:bg-secondary transition-colors text-left text-muted-foreground"
                              onClick={async () => {
                                await moveNote(article.id, null).catch(() => toast.error("Failed to move"));
                                setMovingNote(null);
                                onArticlesChanged?.();
                              }}
                            >
                              <Folder className="w-3.5 h-3.5" /> No folder
                            </button>
                          )}
                          {noteFolders.filter(f => f !== article.noteFolder).map(f => (
                            <button
                              key={f}
                              className="w-full flex items-center gap-2 px-3 py-2 text-xs hover:bg-secondary transition-colors text-left"
                              onClick={async () => {
                                await moveNote(article.id, f).catch(() => toast.error("Failed to move"));
                                setMovingNote(null);
                                onArticlesChanged?.();
                              }}
                            >
                              <Folder className="w-3.5 h-3.5 text-muted-foreground" /> {f}
                            </button>
                          ))}
                          {noteFolders.length === 0 && !article.noteFolder && (
                            <p className="px-3 py-2 text-xs text-muted-foreground">No folders yet</p>
                          )}
                        </div>
                      )}
                    </>
                  ) : (
                    <button
                      onClick={(e) => { e.stopPropagation(); onToggleStar(article.id); }}
                      className="p-1"
                    >
                      <Star className={`w-4 h-4 ${article.isStarred ? "fill-primary text-primary opacity-100" : "text-muted-foreground"}`} />
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      {hasMore && (
        <div ref={sentinelRef} className="flex items-center justify-center py-6">
          {loadingMore && <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />}
        </div>
      )}
      {showNewNote && currentFeed && (
        <NoteEditor
          open={showNewNote}
          onOpenChange={setShowNewNote}
          notesFeedId={currentFeed.id}
          onSaved={() => onArticlesChanged?.()}
        />
      )}
      {editNote && currentFeed && (
        <NoteEditor
          open={!!editNote}
          onOpenChange={(o) => { if (!o) setEditNote(null); }}
          notesFeedId={currentFeed.id}
          existingNote={editNote}
          onSaved={() => { onArticlesChanged?.(); setEditNote(null); }}
        />
      )}
      {lightbox && (
        <ImageLightbox
          previewImage={lightbox.previewImage}
          articleId={lightbox.articleId}
          articleUrl={lightbox.articleUrl}
          cachedContent={lightbox.cachedContent}
          contentSource={lightbox.contentSource}
          onClose={() => setLightbox(null)}
        />
      )}
    </>
  );
}
