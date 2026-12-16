import type {
  AudioFormat,
  AudioHost,
  EditionAudio,
  Pronunciation,
  PronunciationCategory,
} from "../../api/src/recapAudio/config";
import { http } from "./http";
import type { RecapSchedule, StockTimeframe, TickerItem, WeatherLocation, WeatherMetric } from "./preferencesApi";

export const feedTypes = ["rss", "newsletter", "youtube", "podcast", "x", "agent_news", "publication", "crawler", "polymarket", "story", "bookmarks", "notes"] as const;
export const recordTypes = ["article", "adapter_record", "attachment"] as const;
export const placements = ["body", "after_body", "end", "header"] as const;
export const imageSources = ["content_images", "article_image", "og_image", "attachments", "record_field", "supplied_photo_urls"] as const;
export const operators = ["eq", "ne", "in", "contains", "starts_with", "ends_with", "matches", "gt", "gte", "lt", "lte", "exists"] as const;

export type PredicateScalar = string | number | boolean | null;
export type Predicate = { all: Predicate[] } | { any: Predicate[] } | { not: Predicate } | {
  field: string; op: typeof operators[number]; value?: PredicateScalar | PredicateScalar[];
};
export interface InputBinding {
  sources: { feed_ids?: string[]; exclude_feed_ids?: string[]; feed_types?: typeof feedTypes[number][]; placement?: "topics" | "research" };
  record_types?: typeof recordTypes[number][];
  filter?: Predicate;
  include_bound_feed_types?: boolean;
  require_summary?: boolean;
  claim: "exclusive" | "shared";
}
export interface ImageSelector {
  from: typeof imageSources[number][];
  record_field?: string;
  host_allow?: string[];
  filter?: Predicate;
  max_per_item: number;
  max_total: number;
  dedupe: "url" | "none";
  caption_template?: string;
  mode: "gallery" | "thumbnails";
}
export interface WidgetConfig {
  locations?: WeatherLocation[];
  forecastDays?: number;
  metrics?: WeatherMetric[];
  tickers?: TickerItem[];
  timeframe?: StockTimeframe;
  timeframe2?: StockTimeframe | null;
}
export type CustomRef = { registry_id: string; version: number } | { declarative: { template?: string; prompt_snippet?: string; filter?: Predicate; selector?: ImageSelector } };
export interface ModuleInput {
  key: string;
  title: string;
  emoji?: string | null;
  kind: "prose" | "images" | "data_widget" | "custom";
  renderer: "prose_sections" | "prose_block" | "list" | "image_gallery" | "image_thumbnails" | "weather" | "markets";
  enabled: boolean;
  placement: typeof placements[number];
  inputs: InputBinding;
  prompt_snippet: string | null;
  always_include: boolean;
  image_selector?: ImageSelector | null;
  widget_config?: WidgetConfig | null;
  custom_ref?: CustomRef | null;
}
export interface RecapModule extends ModuleInput {
  id: string; edition_id: string; position: number; version: number; updated_at: string;
}
export type {
  AudioFormat,
  AudioHost,
  EditionAudio,
  Pronunciation,
  PronunciationCategory,
} from "../../api/src/recapAudio/config";
export const PRONUNCIATION_CATEGORIES: readonly PronunciationCategory[] = [
  "currency",
  "unit",
  "term",
  "handle",
];
export const MIN_DISCUSSION_HOSTS = 2;
export const MAX_DISCUSSION_HOSTS = 6;
export type Dictionary = { entries: Pronunciation[]; version: number };
export interface EditionInput {
  audio?: EditionAudio;
  key: string; label: string; enabled: boolean; schedule: RecapSchedule | null; email_enabled: boolean;
  period_mode: "default" | "since_last_run"; deduplicate: boolean; model?: string | null;
}
export interface Edition extends EditionInput { id: string; version: number }
export interface CustomCodeInfo {
  id: string; owner: "public" | "operator-overlay"; version: number; description: string;
  permissions: { data: readonly string[]; network: false; secrets: false };
  limits: { timeMs: number; outputBytes: number; items: number };
}
export interface ModuleTypeInfo {
  kind: ModuleInput["kind"]; renderers: ModuleInput["renderer"][]; registry?: CustomCodeInfo[];
}
export interface Revision {
  id: string; action: string; created_at: string; module_id: string | null; before?: unknown; after?: unknown;
}
export interface EditionPreview {
  system_prompt: string; user_message_preview: string; prompt_diff_vs_saved: string;
  modules: { key: string; matched_count: number; sample_titles: string[] }[];
  rendered_widgets: { key: string; renderer: "weather" | "markets"; placement: ModuleInput["placement"]; config: WidgetConfig }[];
}
export interface EditionDraft { edition: EditionInput; modules: (ModuleInput & { position: number })[] }

const root = "/api/recap-modules";
const editionUrl = (id: string) => root + "/editions/" + encodeURIComponent(id);
const moduleUrl = (id: string) => root + "/modules/" + encodeURIComponent(id);

export const recapApi = {
  dictionary: () => http.get<Dictionary>(root + "/dictionary"),
  updateDictionary: (entries:Pronunciation[],expected_version:number) =>
    http.patch<Dictionary>(root + "/dictionary",{entries,expected_version}),
  editions: () => http.get<Edition[]>(root + "/editions"),
  types: () => http.get<ModuleTypeInfo[]>(root + "/types"),
  modules: (id: string) => http.get<RecapModule[]>(editionUrl(id) + "/modules"),
  createEdition: (input: EditionInput) => http.post<Edition>(root + "/editions", input),
  updateEdition: (edition: Edition, patch: Partial<EditionInput>) =>
    http.patch(editionUrl(edition.id), { ...patch, expected_version: edition.version }),
  createModule: (editionId: string, input: ModuleInput) => http.post(editionUrl(editionId) + "/modules", input),
  updateModule: (module: RecapModule, patch: Partial<ModuleInput>) =>
    http.patch(moduleUrl(module.id), { ...patch, expected_version: module.version }),
  reorder: (editionId: string, orderedIds: string[]) => http.post(editionUrl(editionId) + "/reorder", { ordered_ids: orderedIds }),
  revisions: (editionId: string | undefined, cursor?: string) =>
    http.get<{ revisions: Revision[]; next_cursor?: string | null }>(root + "/revisions", { query: { edition_id: editionId, cursor, dictionary:editionId ? undefined : "true" } }),
  rollback: (revisionId: string) => http.post(root + "/revisions/" + encodeURIComponent(revisionId) + "/rollback", {}),
  preview: (editionId: string, draft?: EditionDraft) =>
    http.post<EditionPreview>(editionUrl(editionId) + "/preview", draft ? { draft } : {}),
};
