import { syncCrawler } from "./adapters/crawler.js";
import { syncPodcast } from "./adapters/podcast.js";
import { syncPolymarket } from "./adapters/polymarket.js";
import { syncPublication } from "./adapters/publication.js";
import { syncRss } from "./adapters/rss.js";
import { syncXAccount, syncXNews } from "./adapters/x.js";
import { syncYoutube } from "./adapters/youtube.js";
import type { FeedRow, SyncContext, SyncResult } from "./types.js";
import { automaticWorkAllowed } from "../lib/sourceHealth.js";

export type FeedAdapterId = "rss" | "youtube" | "podcast" | "publication" | "crawler" | "polymarket" | "x_account" | "x_news";

export interface FeedAdapterDescriptor {
  id: FeedAdapterId;
  label: string;
  feedType: string;
  feedSubtype?: string;
  excludesFeedSubtypes?: readonly string[];
  description: string;
  automaticSync: boolean;
}

export interface FeedAdapterDefinition extends FeedAdapterDescriptor {
  matches(feed: Pick<FeedRow, "feed_type" | "feed_subtype" | "url">): boolean;
  sync(feed: FeedRow, ctx: SyncContext): Promise<SyncResult>;
}

const FEED_ADAPTERS: readonly FeedAdapterDefinition[] = [
  { id: "youtube", label: "YouTube channel", feedType: "youtube", description: "Discovers channel videos and stores episode metadata.", automaticSync: true, matches: (f) => f.feed_type === "youtube", sync: syncYoutube },
  { id: "podcast", label: "Podcast RSS", feedType: "podcast", description: "Discovers podcast episodes from the show's RSS feed.", automaticSync: true, matches: (f) => f.feed_type === "podcast", sync: syncPodcast },
  { id: "publication", label: "PDF publication", feedType: "publication", description: "Delegates issue discovery to the publication adapter stored on the source.", automaticSync: true, matches: (f) => f.feed_type === "publication", sync: syncPublication },
  { id: "crawler", label: "Crawler", feedType: "crawler", description: "Captures scheduled structured or prompt-directed website changes.", automaticSync: true, matches: (f) => f.feed_type === "crawler", sync: syncCrawler },
  { id: "polymarket", label: "Polymarket tracker", feedType: "polymarket", description: "Stores market snapshots and material probability changes.", automaticSync: true, matches: (f) => f.feed_type === "polymarket", sync: syncPolymarket },
  { id: "x_news", label: "X News search", feedType: "x", feedSubtype: "news", description: "Runs an X News query with the feed owner's key.", automaticSync: true, matches: (f) => f.feed_type === "x" && f.feed_subtype === "news", sync: syncXNews },
  { id: "x_account", label: "X account", feedType: "x", excludesFeedSubtypes: ["news"], description: "Reads posts from one followed X account with the feed owner's key.", automaticSync: true, matches: (f) => f.feed_type === "x" && f.feed_subtype !== "news", sync: syncXAccount },
  // Keep RSS last: old rows can have an empty/null feed_type, but only an HTTP
  // URL may use the compatibility fallback. Non-HTTP internal rows stay inert.
  { id: "rss", label: "RSS/Atom", feedType: "rss", description: "Parses RSS/Atom and hydrates full article text when supported.", automaticSync: true, matches: (f) => !["newsletter", "notes", "web", "agent_news", "story"].includes(f.feed_type) && !f.url.startsWith("bookmarks://") && (f.feed_type === "rss" || f.url.startsWith("http")), sync: syncRss },
] as const;

export function listFeedAdapters(): FeedAdapterDescriptor[] {
  return FEED_ADAPTERS.map(({ matches: _matches, sync: _sync, ...descriptor }) => ({ ...descriptor }));
}

export function resolveFeedAdapter(feed: Pick<FeedRow, "feed_type" | "feed_subtype" | "url">): FeedAdapterDefinition | null {
  const adapter=FEED_ADAPTERS.find((adapter) => adapter.matches(feed));
  if(!adapter)return null;
  return {...adapter,sync:async(f,ctx)=>{
    if(ctx.isCron&&f.extraction_config?.paused===true)return {status:'skipped',reason:'Following stopped; history retained.'};
    if(ctx.isCron && !await automaticWorkAllowed(f.user_id,`sync:${f.id}`))return {status:'skipped',reason:'Automatic work suspended or waiting for a bounded retry. Review Source Health.'};
    return adapter.sync(f,ctx);
  }};
}
