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
  "frequency", "hour", "day_of_week", "every_x_days", "reference_date", "monthly_type",
  "day_of_month", "week_ordinal", "monthly_day_of_week", "month_interval", "content_selector",
  "gallery_selector", "fetch_article_images", "image_fetch_via", "highlights_count",
  "min_hours_between_syncs", "url_include", "url_exclude", "caption_desc_selector",
  "caption_source_selector", "brightdata_country", "extraction_prompt", "news_query",
  "history_limit", "initial_issue_limit", "manual", "event_slug",
  "fetch_via", "hydrate_content", "hydration_policy_auto", "hydration_policy_mode",
  "hydration_policy_reason", "apple_show_id", "news_freshness", "max_results",
  "news_posts_per_story", "recap_section", "expected_interval_days",
];
export const mcpFeedSettingKeys = [...scalarSettings, "speaker_names", "x_polling", "remove_tags", "remove_selectors", "image_providers", "json_schema"];

function isRecord(value: unknown): value is Row {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Crawler schema documents are user-authored. Only expose their declarative
// shape; metadata extensions and example values can contain arbitrary payloads.
function crawlerSchema(value: unknown, depth=0): Row {
  if (!isRecord(value) || depth > 12) return {};
  const result: Row = {};
  for (const key of ["type","description","title","format"]) if (typeof value[key] === "string") result[key] = value[key];
  if (Array.isArray(value.required)) result.required = value.required.filter(v => typeof v === "string");
  if (Array.isArray(value.enum)) result.enum = value.enum.filter(v => v === null || ["string","boolean","number"].includes(typeof v));
  if (isRecord(value.items)) result.items = crawlerSchema(value.items,depth+1);
  if (isRecord(value.properties)) result.properties = Object.fromEntries(Object.entries(value.properties).map(([k,v]) => [k,crawlerSchema(v,depth+1)]));
  if (typeof value.additionalProperties === "boolean") result.additionalProperties = value.additionalProperties;
  return result;
}

export function mcpFeedSettings(value: unknown, kind?: unknown): Row {
  if (!isRecord(value)) return {};
  const settings: Row = {};
  for (const key of scalarSettings) {
    const field = value[key];
    if (field === null || ["string", "number", "boolean"].includes(typeof field)) settings[key] = field;
  }
  if (kind === "crawler" || kind === "polymarket") settings.frequency = settings.frequency || settings.schedule || "daily";
  for (const key of ["speaker_names","remove_tags","remove_selectors"]) {
    if (Array.isArray(value[key])) settings[key] = value[key].filter(v => typeof v === "string");
  }
  if (isRecord(value.json_schema)) settings.json_schema = crawlerSchema(value.json_schema);
  if (isRecord(value.image_providers)) {
    settings.image_providers = Object.fromEntries(["rokka","il"].flatMap(k => {
      const provider = (value.image_providers as Row)[k];
      return isRecord(provider) ? [[k,Object.fromEntries(Object.entries(provider).filter(([field,v]) =>
        ["pattern","append"].includes(field) && typeof v === "string"))]] : [];
    }));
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
    extraction_config: mcpFeedSettings(row.extraction_config,feed_type) };
}
