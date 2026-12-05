import { SRF_BILDER_FEED_URL } from "./srfBilder.js";
import { YC_LAUNCHES_URL } from "./ycLaunches.js";
import { normalizeYouTubeUrl } from "./youtubeSource.js";

type Row = Record<string, unknown>;

export function mcpFeedUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (value === "notes://local" || value === YC_LAUNCHES_URL || value === SRF_BILDER_FEED_URL
    || /^x:\/\/@[a-z0-9_]{1,15}$/i.test(value)) return value;
  if (value.startsWith("youtube://@") || value.startsWith("youtube://UC")) {
    try {
      if (normalizeYouTubeUrl(value) === value) return value;
    } catch { /* Unrecognized channel identifier. */ }
  }
  if (!/^https?:\/\/[^/\\?#\s]/i.test(value) || /[\\\p{Cc}]/u.test(value)) return null;
  const url = URL.parse(value);
  return url && (url.protocol === "https:" || url.protocol === "http:") ? url.origin : null;
}

// OPML fallback titles can keep an earlier subscription address after a URL edit.
// Keep the SQL ordering key and the JavaScript display label in step.
export const feedTitleSql = `CASE WHEN strpos(f.title,'://') > 0 OR strpos(f.title,nullif(f.url,'')) > 0
  THEN 'Source' ELSE f.title END`;

export function mcpFeedDisplay(feed: Row) {
  const addressInTitle = typeof feed.title === "string" && (feed.title.includes("://")
    || (typeof feed.url === "string" && feed.url.length > 0 && feed.title.includes(feed.url)));
  return { title: addressInTitle ? "Source" : feed.title, url: mcpFeedUrl(feed.url) };
}

const scalarSettings = [
  "auto_transcribe", "auto_process", "ai_summary_enabled", "custom_prompt", "language",
  "publication_adapter", "publication_prompt", "publication_model", "paused", "schedule",
  "fetch_via", "hydrate_content", "hydration_policy_auto", "hydration_policy_mode",
  "hydration_policy_reason", "apple_show_id", "news_freshness", "max_results",
  "news_posts_per_story", "recap_section", "expected_interval_days",
];
export const mcpFeedSettingKeys = [...scalarSettings, "speaker_names", "x_polling"];

function isRecord(value: unknown): value is Row {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function mcpFeedSettings(value: unknown): Row {
  if (!isRecord(value)) return {};
  const settings: Row = {};
  for (const key of scalarSettings) {
    const field = value[key];
    if (field === null || ["string", "number", "boolean"].includes(typeof field)) settings[key] = field;
  }
  if (Array.isArray(value.speaker_names)) {
    settings.speaker_names = value.speaker_names.filter(name => typeof name === "string");
  }
  if (isRecord(value.x_polling)) {
    const { frequency, hours } = value.x_polling;
    const polling: Row = {};
    if (typeof frequency === "string") polling.frequency = frequency;
    if (Array.isArray(hours)) polling.hours = hours.filter(hour => Number.isInteger(hour) && hour >= 0 && hour <= 23);
    settings.x_polling = polling;
  }
  return settings;
}

export function mcpWrittenFeed(row: Row) {
  const { id, category, icon, feed_type, feed_subtype, exclude_from_all, include_in_recaps,
    recap_signal_only, recap_prompt, recap_priority, recap_placement, created_at } = row;
  return { id, ...mcpFeedDisplay(row), category, icon, feed_type, feed_subtype, exclude_from_all,
    include_in_recaps, recap_signal_only, recap_prompt, recap_priority, recap_placement, created_at,
    extraction_config: mcpFeedSettings(row.extraction_config) };
}
