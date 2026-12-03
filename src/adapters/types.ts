import type { AIFeatureConfig } from "@/lib/preferencesApi";
import type { ComponentType, ReactNode } from "react";
import type { Article, Tag } from "@/types/rss";
import type { DeepHandlerDef } from "@/lib/feedCustomizations";

export interface FeedViewProps {
  feedId: string;
  articles: Article[];
  tags: Tag[];
  loading: boolean;
  selectedArticleId: string | null;
  onSelectArticle: (id: string) => void;
  onToggleStar: (id: string) => void;
  hasMore?: boolean;
  onLoadMore?: () => void;
  loadingMore?: boolean;
}

export interface NewsletterView {
  subtype: string;
  nav: { key: string; label: string; emoji: string };
  Icon: ComponentType<{ className?: string }>;
  emptyText: string;
  View: ComponentType<FeedViewProps>;
  Add: ComponentType<{ onClose(): void; onFeedAdded(): void }>;
  catalog: DeepHandlerDef;
  prompt: { id: string; label: string; description: string; fallback: string; help: ReactNode };
}

export interface UiAdapter {
  newsletter?: NewsletterView;
  tickers?: Array<{ symbol: string; label: string; type: string }>;
  legacyRecap?: {
    id: string; title: string; fallbackTitle: string; label: string;
    days: number[]; Icon: ComponentType<{ className?: string }>;
    feature(defaultModel: string): AIFeatureConfig;
  };
}
