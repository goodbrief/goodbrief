import { lazy } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import type { Feed } from "@/types/rss";
import { sourceKinds, settingsDestination } from "@/lib/settingsNavigation";

const Feeds = lazy(() => import("../FeedManager"));
const Newsletters = lazy(() => import("../NewsletterManager"));
const Youtube = lazy(() => import("../YouTubeManager"));
const Podcasts = lazy(() => import("../PodcastManager"));
const Publications = lazy(() => import("../PublicationManager"));
const AgentNews = lazy(() => import("../AgentNewsManager"));
const X = lazy(() => import("../XManager"));
const Crawlers = lazy(() => import("../CrawlerManager"));
const Predictions = lazy(() => import("../PolymarketManager"));
const Bookmarks = lazy(() => import("../BookmarksManager"));
const Notes = lazy(() => import("../NotesManager"));

export default function SourceManagers({ feeds, onChange, onArticlesChanged, onClose }: { feeds: Feed[]; onChange: () => void; onArticlesChanged: () => void; onClose: () => void }) {
  const location = useLocation(), navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const selected = feeds.find(f => f.id === params.get("feed"));
  const byType: Partial<Record<NonNullable<Feed["feedType"]>, keyof typeof sourceKinds>> = {
    rss: "feeds", newsletter: "newsletters", youtube: "youtube", podcast: "podcasts", publication: "publications",
    agent_news: "agent-news", crawler: "crawlers", polymarket: "predictions", x: "x", web: "bookmarks", notes: "notes",
  };
  const sub = params.get("sub") || "manage";
  const hashKind = sub === "processing" ? location.hash.slice(1) : "";
  const kind = (hashKind === "crawler" ? "crawlers" : hashKind) || params.get("kind") || (selected?.feedType && byType[selected.feedType]) || "feeds";
  const rows = selected ? [selected, ...feeds.filter(f => f !== selected)] : feeds;
  const refreshSource = () => { onChange(); onArticlesChanged(); };
  const props = { open: true, onOpenChange: (open: boolean) => { if (!open) onClose(); }, feeds: rows, onFeedsChanged: refreshSource, onArticlesChanged };
  // Each resource stays in its original manager. Task pages point to that editor.
  if (sub !== "manage") {
    const matching = rows.filter(f => f.feedType !== "story" && (sub === "processing" ? byType[f.feedType ?? "rss"] === kind
      : sub === "extraction" ? !f.feedType || ["rss", "crawler", "newsletter", "publication"].includes(f.feedType)
        : sub === "schedules" ? ["crawler", "x", "rss"].includes(f.feedType ?? "rss") : true));
    return <div className="min-h-0 flex-1 overflow-y-auto p-4">
      {!matching.length && <p className="text-sm text-muted-foreground">No matching sources.</p>}
      {matching.map(feed => {
        const destination = settingsDestination(location.search, "sources", "manage", "", byType[feed.feedType ?? "rss"] ?? "feeds");
        const query = new URLSearchParams(destination.search);
        query.set("feed", feed.id);
        return <Link key={feed.id} className="block border-b py-3 text-sm text-primary underline" to={{ search: "?" + query }}>
          {feed.title}</Link>;
      })}
    </div>;
  }
  function manager() {
    switch (kind) {
      case "newsletters": return <Newsletters {...props} feeds={rows.filter(f => f.feedType === "newsletter")} />;
      case "youtube": return <Youtube {...props} feeds={rows.filter(f => f.feedType === "youtube")} />;
      case "podcasts": return <Podcasts {...props} feeds={rows.filter(f => f.feedType === "podcast")} />;
      case "publications": return <Publications {...props} onChanged={refreshSource} />;
      case "agent-news": return <AgentNews {...props} />;
      case "x": return <X {...props} feeds={rows.filter(f => f.feedType === "x")} />;
      case "crawlers": return <Crawlers {...props} />;
      case "predictions": return <Predictions {...props} onFeedsChanged={onChange} />;
      case "bookmarks": return <Bookmarks {...props} onFeedsChanged={onChange} />;
      case "notes": return <Notes {...props} onFeedsChanged={onChange} />;
      default: return <Feeds {...props} />;
    }
  }
  return <><label className="flex items-center gap-3 border-b px-4 py-2 text-sm">Source kind
    <select className="rounded border bg-background p-2" value={kind} onChange={e => navigate(settingsDestination(location.search, "sources", sub, "", e.target.value))}>
      {Object.entries(sourceKinds).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select></label>{manager()}</>;
}
