import { useState } from "react";
import { ChevronDown, Circle, RefreshCw, TrendingUp } from "lucide-react";
import { timeAgo, cleanExcerpt } from "@/lib/feedUtils";
import { getSourceIcon, getSourceLabel } from "@/lib/sourceIcons";
import type { TopCluster } from "@/lib/api";
import type { Article } from "@/types/rss";

/** Relevance-sorted "Top stories" rendering of the last-24h All Articles
 *  window. Uses the SAME dense row anatomy as the default chronological list
 *  (no cards) — the only additions are an importance badge in the lead row's
 *  meta line and, for multi-source stories, a quiet expansion line BELOW the
 *  lead article. */
export default function TopStoriesView({
  clusters, loading, error, selectedArticleId, onSelectArticle,
}: {
  clusters: TopCluster[];
  loading: boolean;
  error?: string | null;
  selectedArticleId: string | null;
  onSelectArticle: (article: Article) => void;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  if (loading && clusters.length === 0) {
    return (
      <div className="flex items-center justify-center py-20">
        <RefreshCw className="w-5 h-5 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (clusters.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-20 px-6 text-center gap-2">
        <TrendingUp className="w-8 h-8 text-muted-foreground" />
        <p className="text-sm text-muted-foreground">
          {error
            ? `Ranking failed: ${error}`
            : "No ranked stories yet — they're computed after each feed sync. Try a manual sync."}
        </p>
      </div>
    );
  }

  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });

  const row = (a: Article, badge?: number) => {
    const sourceContext = { feedType: a.feedType, contentSource: a.contentSource };
    const sourceLabel = getSourceLabel(a.url, sourceContext);
    return (
    <div
      key={a.id}
      className={`group relative px-4 py-3.5 cursor-pointer active:bg-secondary transition-colors duration-150 touch-manipulation ${
        a.id === selectedArticleId ? "bg-secondary" : "hover:bg-surface-hover"
      } ${a.isRead ? "opacity-70" : ""}`}
      onClick={() => onSelectArticle(a)}
    >
      <div className="flex gap-3">
        <div className="flex-shrink-0 pt-2 w-2">
          {!a.isRead && <Circle className="w-2 h-2 fill-unread-dot text-unread-dot" />}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1">
            {badge !== undefined && (
              <span
                className={`flex-shrink-0 px-1.5 rounded text-[10px] font-bold ${
                  badge >= 7 ? "bg-primary text-primary-foreground"
                  : badge >= 4 ? "bg-secondary text-foreground"
                  : "bg-secondary/60 text-muted-foreground"
                }`}
                title="Importance (1–10)"
              >
                {badge}
              </span>
            )}
            <span className="text-xs font-medium text-article-meta truncate">{a.feedTitle}</span>
            <span className="text-xs text-article-meta flex-shrink-0">{timeAgo(a.publishedAt)}</span>
          </div>
          <h3 className="font-serif text-[15px] font-semibold leading-snug text-article-title line-clamp-2 mb-1">{a.title}</h3>
          <p className="text-[13px] leading-relaxed text-article-excerpt line-clamp-2">
            {cleanExcerpt(a.excerpt || "", a.feedType)}
          </p>
          {sourceLabel && (
            <p className="text-[11px] text-muted-foreground mt-1 truncate flex items-center gap-1">
              {getSourceIcon(a.url, sourceContext)}
              {sourceLabel}
            </p>
          )}
        </div>
        {a.imageUrl && (
          <div className="flex-shrink-0 w-28 h-20 rounded-md overflow-hidden bg-muted">
            <img src={a.imageUrl} alt="" className="w-full h-full object-cover" loading="lazy" referrerPolicy="no-referrer" />
          </div>
        )}
      </div>
    </div>
    );
  };

  // Stories scoring >5 render flat as independent top stories; everything at
  // or below 5 groups under thematic section headers (recap-style). Sections
  // ordered by their best story's importance.
  const top = clusters.filter((c) => c.importance > 5);
  const tail = clusters.filter((c) => c.importance <= 5);
  const sections: { category: string; clusters: TopCluster[] }[] = [];
  for (const cl of tail) {
    const cat = cl.category || "Other";
    const sec = sections.find((x) => x.category === cat);
    if (sec) sec.clusters.push(cl);
    else sections.push({ category: cat, clusters: [cl] });
  }

  const renderCluster = (cl: TopCluster) => {
    const lead = cl.articles[0];
    if (!lead) return null;
    const rest = cl.articles.slice(1);
    const isOpen = expanded.has(cl.id);
    const sources = [...new Set(cl.articles.map((a) => a.feedTitle))];
    return (
          /* Soft tint on the whole group while expanded — long sibling lists
             otherwise blur into the next story. */
          <div key={cl.id} className={isOpen ? "bg-secondary/60" : ""}>
            {row(lead, cl.importance)}
            {isOpen && rest.map((a) => row(a))}
            {rest.length > 0 ? (
              <button
                onClick={() => toggle(cl.id)}
                className="w-full flex items-center gap-1.5 px-4 pb-2 -mt-1 text-[10px] uppercase tracking-wider text-muted-foreground/70 hover:text-muted-foreground transition-colors"
              >
                <ChevronDown className={`w-3 h-3 transition-transform ${isOpen ? "rotate-180" : ""}`} />
                <span className="truncate">
                  {cl.title} · {isOpen ? "show less" : `+${rest.length} more from ${sources.slice(0, 3).join(", ")}`}
                </span>
              </button>
            ) : (
              /* Singletons keep the quiet caption too — the short gray label
                 doesn't compete with the headline and keeps the view scannable. */
              <div className="px-4 pb-2 -mt-1 pl-9 text-[10px] uppercase tracking-wider text-muted-foreground/70 truncate">
                {cl.title}
              </div>
            )}
      </div>
    );
  };

  return (
    <div className="divide-y divide-border">
      {top.map(renderCluster)}
      {sections.map((sec) => (
        <div key={sec.category}>
          <div className="px-4 pt-4 pb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground bg-background sticky top-0 z-10">
            {sec.category}
          </div>
          <div className="divide-y divide-border">
            {sec.clusters.map(renderCluster)}
          </div>
        </div>
      ))}
    </div>
  );
}
