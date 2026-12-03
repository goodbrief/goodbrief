import type { Article, Feed } from "./rss";

/** API responses use database column names before the UI mapping step. */
export interface FeedRow {
  id: string;
  title: string;
  url: string;
  category: string;
  icon: string;
  feed_type: Feed["feedType"];
  feed_subtype?: string;
  newsletter_address?: string;
  extraction_config?: Feed["extractionConfig"];
  exclude_from_all?: boolean;
  include_in_recaps?: boolean;
  recap_signal_only?: boolean;
  recap_prompt?: string;
  recap_priority?: Feed["recapPriority"];
  recap_placement?: Feed["recapPlacement"];
  sync_status?: Feed["syncStatus"];
}

export interface ArticleRow {
  id: string;
  feed_id: string;
  feed_title?: string;
  title: string;
  excerpt: string;
  content: string;
  url: string;
  published_at: string;
  is_read: boolean;
  is_starred: boolean;
  tag_ids?: string[];
  image_url?: string;
  content_source?: string;
  feed_type?: Feed["feedType"];
  ai_summary?: string;
  chat_match?: Article["chatMatch"];
  search_matches?: Article["searchMatches"];
  note_folder?: string | null;
}
