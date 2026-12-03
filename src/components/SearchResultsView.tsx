import { useState, useMemo, useRef, useEffect } from "react";
import { Article, Feed, Tag } from "@/types/rss";
import { timeAgo, cleanExcerpt } from "@/lib/feedUtils";
import { Circle, Star, ChevronDown, X, MessageSquare } from "lucide-react";
import { getSourceIcon, getSourceLabel } from "@/lib/sourceIcons";
import { subDays, subWeeks, subMonths, parseISO, isAfter } from "date-fns";

// Maps nav section keys to feed types / special identifiers
const NAV_KEY_TO_TYPE: Record<string, string> = {
  feeds: "rss",
  newsletters: "newsletter",
  youtube: "youtube",
  podcasts: "podcast",
  crawlers: "crawler",
  notes: "notes",
  bookmarks: "bookmarks",
  stories: "story",
};

const GROUP_LABELS: Record<string, string> = {
  rss: "Feeds",
  newsletter: "Newsletters",
  youtube: "YouTube",
  podcast: "Podcasts",
  crawler: "Crawlers",
  notes: "Notes",
  bookmarks: "Bookmarks",
  story: "Stories",
};

const TIMEFRAME_OPTIONS = [
  { label: "Any time", value: "any" },
  { label: "Today", value: "1d" },
  { label: "This week", value: "7d" },
  { label: "This month", value: "30d" },
  { label: "Last 3 months", value: "90d" },
];

const MATCH_LABELS = {
  title: "Title", summary: "AI summary", excerpt: "Excerpt",
  content: "Full text", article: "Article text", transcript: "Podcast transcript",
  chat: "Chat", attachment: "File",
};

interface SearchResultsViewProps {
  articles: Article[];
  feeds: Feed[];
  tags: Tag[];
  navOrder: string[];
  navHidden: string[];
  selectedArticleId: string | null;
  onSelectArticle: (id: string, chatMessageId?: string | null, attachmentId?: string) => void;
  onToggleStar: (id: string) => void;
  searching?: boolean;
  previewsPending?: boolean;
  error?: string | null;
  previewError?: boolean;
  onRetry?: () => void;
  awaitingSubmit?: boolean;
  onVisibleArticleIds?: (ids: string[]) => void;
  previewVersion?: number;
}

export default function SearchResultsView({
  articles,
  feeds,
  tags,
  navOrder,
  navHidden,
  selectedArticleId,
  onSelectArticle,
  onToggleStar,
  searching = false, previewsPending = false, error, previewError = false, onRetry,
  awaitingSubmit = false, onVisibleArticleIds, previewVersion = 0,
}: SearchResultsViewProps) {
  const [activeTypes, setActiveTypes] = useState<string[]>([]);
  const [activeTagIds, setActiveTagIds] = useState<string[]>([]);
  const [timeframe, setTimeframe] = useState("any");
  const [showTagDropdown, setShowTagDropdown] = useState(false);
  const rowNodes = useRef(new Map<string, HTMLDivElement>());

  // Build a feedId → type map
  const feedTypeMap: Record<string, string> = {};
  for (const f of feeds) {
    if (f.url?.startsWith("bookmarks://")) {
      feedTypeMap[f.id] = "bookmarks";
    } else {
      feedTypeMap[f.id] = f.feedType || "rss";
    }
  }

  const getArticleType = (a: Article): string => feedTypeMap[a.feedId] || a.feedType || "rss";

  // Build ordered list of types from navOrder
  const orderedTypes: string[] = [];
  for (const key of navOrder) {
    if (navHidden.includes(key)) continue;
    const type = NAV_KEY_TO_TYPE[key];
    if (type) orderedTypes.push(type);
  }
  const allTypes = new Set(articles.map(getArticleType));
  for (const t of allTypes) {
    if (!orderedTypes.includes(t)) orderedTypes.push(t);
  }

  // Available types in results (for filter chips)
  const availableTypes = orderedTypes.filter(t => articles.some(a => getArticleType(a) === t));

  // Tags that appear in results
  const usedTagIds = useMemo(() => {
    const ids = new Set<string>();
    for (const a of articles) a.tags.forEach(tid => ids.add(tid));
    return ids;
  }, [articles]);
  const availableTags = tags.filter(t => usedTagIds.has(t.id));

  // Timeframe cut-off
  const timeframeCutoff = useMemo(() => {
    if (timeframe === "any") return null;
    const now = new Date();
    if (timeframe === "1d") return subDays(now, 1);
    if (timeframe === "7d") return subWeeks(now, 1);
    if (timeframe === "30d") return subMonths(now, 1);
    if (timeframe === "90d") return subMonths(now, 3);
    return null;
  }, [timeframe]);

  // Apply filters
  const filteredArticles = useMemo(() => {
    return articles.filter(a => {
      if (activeTypes.length > 0 && !activeTypes.includes(getArticleType(a))) return false;
      if (activeTagIds.length > 0 && !activeTagIds.some(tid => a.tags.includes(tid))) return false;
      if (timeframeCutoff) {
        try {
          if (!isAfter(parseISO(a.publishedAt), timeframeCutoff)) return false;
        } catch { return false; }
      }
      return true;
    }).sort((a, b) => {
      const date = (value: string) => Date.parse(value) || 0;
      return date(b.publishedAt) - date(a.publishedAt) || b.id.localeCompare(a.id);
    });
  }, [articles, activeTypes, activeTagIds, timeframeCutoff]);

  // Evidence changes must not recreate the observer and enqueue the same work.
  const visibleRowKey = JSON.stringify(filteredArticles.map(article => article.id));
  useEffect(() => {
    if (!onVisibleArticleIds) return;
    const ids: string[] = JSON.parse(visibleRowKey);
    if (typeof IntersectionObserver === "undefined") {
      onVisibleArticleIds(ids); // Compatibility: still uses the bounded queue.
      return;
    }
    const visible = new Set<string>();
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.searchArticleId;
        if (id) { if (entry.isIntersecting) visible.add(id); else visible.delete(id); }
      }
      onVisibleArticleIds(ids.filter(id => visible.has(id)));
    }, { rootMargin: "120px 0px", threshold: 0 });
    for (const id of ids) {
      const node = rowNodes.current.get(id);
      if (node) observer.observe(node);
    }
    return () => observer.disconnect();
  }, [visibleRowKey, onVisibleArticleIds, previewVersion]);

  const toggleType = (t: string) =>
    setActiveTypes(prev => prev.includes(t) ? prev.filter(x => x !== t) : [...prev, t]);

  const toggleTag = (id: string) =>
    setActiveTagIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);

  const hasActiveFilters = activeTypes.length > 0 || activeTagIds.length > 0 || timeframe !== "any";

  const clearFilters = () => {
    setActiveTypes([]);
    setActiveTagIds([]);
    setTimeframe("any");
  };

  return (
    <div className="pb-4">
      {/* Filter bar */}
      <div className="sticky top-0 z-20 bg-background/95 backdrop-blur-sm border-b border-border px-3 py-2 flex flex-wrap gap-2 items-center">
        {/* Source type chips */}
        {availableTypes.map(type => (
          <button
            key={type}
            onClick={() => toggleType(type)}
            className={`text-xs px-2.5 py-1 rounded-full border transition-colors ${
              activeTypes.includes(type)
                ? "bg-primary text-primary-foreground border-primary"
                : "bg-secondary text-muted-foreground border-border hover:border-primary/50 hover:text-foreground"
            }`}
          >
            {GROUP_LABELS[type] || type}
          </button>
        ))}

        {/* Tag dropdown */}
        {availableTags.length > 0 && (
          <div className="relative">
            <button
              onClick={() => setShowTagDropdown(v => !v)}
              className={`flex items-center gap-1 text-xs px-2.5 py-1 rounded-full border transition-colors ${
                activeTagIds.length > 0
                  ? "bg-primary text-primary-foreground border-primary"
                  : "bg-secondary text-muted-foreground border-border hover:border-primary/50 hover:text-foreground"
              }`}
            >
              {activeTagIds.length > 0 ? `Tags (${activeTagIds.length})` : "Tags"}
              <ChevronDown className="w-3 h-3" />
            </button>
            {showTagDropdown && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setShowTagDropdown(false)} />
                <div className="absolute left-0 top-full mt-1 z-40 bg-popover border border-border rounded-xl shadow-lg p-2 min-w-[160px] max-h-52 overflow-y-auto">
                  {availableTags.map(tag => (
                    <button
                      key={tag.id}
                      onClick={() => { toggleTag(tag.id); }}
                      className={`w-full flex items-center gap-2 text-left text-sm px-2.5 py-1.5 rounded-lg transition-colors ${
                        activeTagIds.includes(tag.id)
                          ? "bg-primary/10 text-primary font-medium"
                          : "hover:bg-secondary text-foreground"
                      }`}
                    >
                      <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: tag.color }} />
                      {tag.name}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {/* Timeframe select */}
        <select
          value={timeframe}
          onChange={e => setTimeframe(e.target.value)}
          className={`text-xs px-2.5 py-1 rounded-full border bg-secondary transition-colors outline-none cursor-pointer ${
            timeframe !== "any"
              ? "border-primary text-primary font-medium"
              : "border-border text-muted-foreground hover:border-primary/50 hover:text-foreground"
          }`}
        >
          {TIMEFRAME_OPTIONS.map(o => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>

        {/* Clear all filters */}
        {hasActiveFilters && (
          <button
            onClick={clearFilters}
            className="flex items-center gap-1 text-xs px-2 py-1 rounded-full text-muted-foreground hover:text-foreground transition-colors"
          >
            <X className="w-3 h-3" /> Clear
          </button>
        )}

        {/* Result count */}
        <span className="text-xs text-muted-foreground/60 ml-auto">
          {awaitingSubmit ? "Press Enter to search" : searching ? "Searching…" : `${filteredArticles.length} result${filteredArticles.length !== 1 ? "s" : ""} · Newest first`}
        </span>
      </div>

      {(previewsPending || previewError || error) && (
        <div role={error ? "alert" : "status"} className="px-4 py-2 text-xs text-muted-foreground border-b border-border flex flex-wrap items-center gap-2">
          <span>{error || (previewError ? "Some match previews could not be loaded." : "Loading match previews…")}</span>
          {(error || previewError) && onRetry && <button onClick={onRetry} className="text-primary hover:underline focus-visible:underline">Retry search</button>}
        </div>
      )}
      {awaitingSubmit ? <p role="status" className="px-4 py-3 text-sm text-muted-foreground">Press Enter to search for one character.</p> : searching ? <p role="status" className="px-4 py-6 text-sm text-muted-foreground">Searching your library…</p> : error ? null : filteredArticles.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-20 px-6 text-center">
          <p className="text-lg font-serif text-muted-foreground">No results found</p>
          <p className="text-sm text-article-meta mt-1">
            {hasActiveFilters ? "Try adjusting your filters" : "Try a different search term"}
          </p>
          {hasActiveFilters && (
            <button onClick={clearFilters} className="mt-3 text-sm text-primary hover:underline">Clear filters</button>
          )}
        </div>
      ) : (
            <div className="divide-y divide-border">
              {filteredArticles.map((article) => {
                const articleTags = tags.filter(t => article.tags.includes(t.id));
                const sourceContext = { feedType: article.feedType, contentSource: article.contentSource };
                const sourceLabel = getSourceLabel(article.url, sourceContext);
                return (
                  <div
                    key={article.id}
                    data-search-article-id={article.id}
                    ref={node => { if (node) rowNodes.current.set(article.id, node); else rowNodes.current.delete(article.id); }}
                    className={`group relative px-4 py-3.5 cursor-pointer active:bg-secondary transition-colors duration-150 ${
                      article.id === selectedArticleId ? "bg-secondary" : "hover:bg-surface-hover"
                    } ${article.isRead ? "opacity-70" : ""}`}
                    onClick={() => onSelectArticle(article.id, null)}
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
                        {!article.searchMatches?.length && <p className="text-[13px] leading-relaxed text-article-excerpt line-clamp-2">
                          {cleanExcerpt(article.excerpt || "", article.feedType)}
                        </p>}
                        {article.searchMatches?.map(match => (
                          <button
                            key={`${match.kind}:${match.attachmentId || ""}`}
                            onClick={e => {
                              e.stopPropagation();
                              if (match.kind === "attachment") onSelectArticle(article.id, null, match.attachmentId);
                              else onSelectArticle(article.id, match.kind === "chat" ? match.messageId : null);
                            }}
                            aria-label={match.kind === "chat" ? `Open matching chat message in ${article.title}` : `Open ${MATCH_LABELS[match.kind]} match in ${article.title}`}
                            className="mt-2 block w-full text-left border-l-2 border-primary/40 pl-3 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                          >
                            <span className="flex items-center gap-1 text-xs font-medium text-primary">
                              {match.kind === "chat" && <MessageSquare className="h-3 w-3" />}
                              Matched in {MATCH_LABELS[match.kind]}{match.kind === "chat" ? ` · ${match.role === "user" ? "You" : "AI reply"}` : ""}
                              {match.kind === "attachment" && ` · ${match.attachmentName}`}
                            </span>
                            <span className="block text-[13px] leading-relaxed text-muted-foreground mt-1">
                              {match.parts.map((part, i) => part.match
                                ? <mark key={i} className="bg-primary/10 text-foreground font-semibold rounded-sm">{part.text}</mark>
                                : <span key={i}>{part.text}</span>)}
                            </span>
                          </button>
                        ))}
                        {!article.searchMatches?.length && article.chatMatch && <button
                          onClick={e => { e.stopPropagation(); onSelectArticle(article.id); }}
                          className="mt-2 block w-full text-left border-l-2 border-primary/40 pl-3 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                          aria-label={`Open matching chat message in ${article.title}`}
                        >
                          <span className="flex items-center gap-1 text-xs font-medium text-primary"><MessageSquare className="h-3 w-3" />Chat match · {article.chatMatch.role === "user" ? "You" : "AI reply"}</span>
                          <span className="block text-[13px] leading-relaxed text-muted-foreground line-clamp-2 mt-1">{article.chatMatch.snippet}</span>
                        </button>}
                        {sourceLabel && (
                          <p className="text-[11px] text-muted-foreground mt-1 truncate flex items-center gap-1">
                            {getSourceIcon(article.url, sourceContext)}
                            {sourceLabel}
                          </p>
                        )}
                        {articleTags.length > 0 && (
                          <div className="flex gap-1.5 mt-2 flex-wrap">
                            {articleTags.map(tag => (
                              <span key={tag.id} className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-tag text-tag-foreground">{tag.name}</span>
                            ))}
                          </div>
                        )}
                      </div>
                      {article.imageUrl && (
                        <div className="flex-shrink-0 w-20 h-16 rounded-md overflow-hidden bg-muted">
                          <img
                            src={article.imageUrl}
                            alt=""
                            className="w-full h-full object-cover"
                            loading="lazy"
                            onError={(e) => { (e.target as HTMLImageElement).parentElement!.style.display = "none"; }}
                          />
                        </div>
                      )}
                      <div className="hidden md:flex flex-shrink-0 flex-col gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                        <button
                          onClick={(e) => { e.stopPropagation(); onToggleStar(article.id); }}
                          className="p-1"
                        >
                          <Star className={`w-4 h-4 ${article.isStarred ? "fill-primary text-primary opacity-100" : "text-muted-foreground"}`} />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
      )}
    </div>
  );
}
