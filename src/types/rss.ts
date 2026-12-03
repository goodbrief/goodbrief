/** Per-feed sync state from the feed_sync_status table, joined into
 *  GET /api/feeds as a nested object. Null until the first sync attempt. */
export interface SyncStatus {
  last_success_at: string | null;
  last_attempt_at: string | null;
  last_error_at: string | null;
  last_error_msg: string | null;
  consecutive_errors: number;
  health_state?: 'healthy'|'retrying'|'suspended';
  health_reason?: string;
  next_retry_at?: string|null;
}

export interface FeedExtractionConfig extends Record<string, unknown> {
  image_providers?: Partial<Record<"rokka" | "il", { pattern?: string; append?: string }>>;
  speaker_names?: string[];
  custom_prompt?: string;
  artwork_url?: string;
  author?: string;
  news_query?: string;
  publication_model?: string;
  min_hours_between_syncs?: number;
}

export interface Feed {
  id: string;
  title: string;
  url: string;
  category: string;
  icon: string;
  feedType?: "rss" | "newsletter" | "youtube" | "podcast" | "publication" | "crawler" | "notes" | "x" | "polymarket" | "web" | "agent_news" | "story";
  feedSubtype?: string; // Optional registered newsletter subtype
  newsletterAddress?: string;
  extractionConfig?: FeedExtractionConfig;
  excludeFromAll?: boolean; // hide articles from "all articles" view
  includeInRecaps?: boolean; // independent participation in scheduled/custom recaps
  recapSignalOnly?: boolean; // recap model scans this source but keeps only material, non-routine developments
  recapPrompt?: string; // optional per-feed definition of relevance and recap priorities
  recapPriority?: "normal" | "high";
  recapPlacement?: "topics" | "research";
  syncStatus?: SyncStatus | null;
}

export interface Article {
  attachmentMatchId?: string;
  chatMatch?: { messageId: string; role: "user" | "assistant"; snippet: string };
  searchMatches?: {
    kind: "title" | "summary" | "excerpt" | "content" | "article" | "transcript" | "chat" | "attachment";
    attachmentId?: string;
    attachmentName?: string;
    previewUrl?:string;
    messageId?: string;
    role?: "user" | "assistant";
    parts: { text: string; match: boolean }[];
  }[];
  id: string;
  feedId: string;
  feedTitle: string;
  title: string;
  excerpt: string;
  content: string;
  url: string;
  publishedAt: string;
  isRead: boolean;
  isStarred: boolean;
  tags: string[];
  imageUrl?: string;
  contentSource?: string;
  /** Source category joined from feeds; drives source-specific UI and filters. */
  feedType?: Feed["feedType"];
  aiSummary?: string;
  noteFolder?: string | null;
  /** false = light list row (content/aiSummary not fetched yet — the reader
   *  fetches the full row on open); undefined/true = content present. */
  contentLoaded?: boolean;
}

export interface Tag {
  id: string;
  name: string;
  color: string;
}

export type ViewMode = "all" | "unread" | "starred" | "tag" | "story" | "whatsnew";
export type AppView = "list" | "article";
