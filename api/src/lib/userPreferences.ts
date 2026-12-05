import type { TickerItem, WeatherLocation, WeatherMetric } from "./weather-stocks.js";

export interface RecapSettings {
  enabled?: boolean;
  emailEnabled?: boolean;
  customPrompt?: string;
  isCustom?: boolean;
  label?: string;
  periodMode?: string;
  deduplicate?: boolean;
  schedule?: { hour: number; days: number[] };
}

export interface RecapSourceFilters extends Record<string, unknown> {
  include_x?: "all" | "none" | "custom";
  x_recap_feed_ids?: string[];
  include_bookmarks?: boolean;
  include_notes?: boolean;
  include_rss?: boolean;
  include_newsletters?: boolean;
  include_publications?: boolean;
  include_agent_news?: boolean;
  include_crawlers?: boolean;
  include_polymarket?: boolean;
  include_stories?: boolean;
  include_podcasts?: boolean;
  include_youtube?: boolean;
  include_unprocessed_podcasts?: boolean;
  include_unprocessed_youtube?: boolean;
}

/** Stored settings are sparse, including on accounts created before a feature shipped. */
export interface UserPreferences extends Record<string, unknown> {
  api_keys?: {
    gemini?: string; gemini_grounding?: string; gemini_free_tier?: boolean;
    gemini_grounding_capable?: boolean; openrouter?: string; xai?: string;
    x_bearer?: string; youtube?: string; firecrawl?: string;
    brightdata?: string; brightdata_zone?: string;
  };
  ai_fallback?: { gemini_paid_on_429?: boolean; openrouter_on_429?: boolean; openrouter_model?: string };
  custom_prompts?: Record<string, string>;
  model_preferences?: Record<string, string>;
  newsletter_config?: { resend_api_key?: string };
  podcast_stt?: { provider?: string; model?: string };
  podcast_episode_recap?: RecapSettings;
  youtube_episode_recap?: RecapSettings;
  recaps?: Record<string, RecapSettings>;
  time_zone?: string | null;
  recap_output_language?: string;
  recap_source_filters?: RecapSourceFilters;
  recap_extras?: Record<string, {
    weather?: { enabled?: boolean; locations?: "all" | string[]; forecastDays?: number; metrics?: WeatherMetric[] };
    stocks?: { enabled?: boolean; tickers?: "all" | string[]; timeframe?: string; timeframe2?: string };
  }>;
  weather?: { locations?: WeatherLocation[] };
  market_watchlist?: { tickers?: TickerItem[] };
  market_tickers?: TickerItem[];
  tts?: { provider?: string; voice?: string; model?: string; style?: string };
}
