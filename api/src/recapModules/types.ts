import type { RecapArticle } from "../lib/recapCandidates.js";
import type { WeatherLocation, WeatherMetric, StockTimeframe, TickerItem } from "../lib/weather-stocks.js";

export const kinds = ["prose", "images", "data_widget", "custom"] as const;
export const renderers = ["prose_sections", "prose_block", "list", "image_gallery", "image_thumbnails", "weather", "markets"] as const;
export const feedTypes = ["rss","newsletter","youtube","podcast","x","agent_news","publication","crawler","polymarket","story","bookmarks","notes"] as const;
export type Kind = typeof kinds[number];
export type Renderer = typeof renderers[number];
export type Placement = "body" | "after_body" | "end" | "header";
export type Scalar = string | number | boolean | null;
export type Operator = "eq"|"ne"|"in"|"contains"|"starts_with"|"ends_with"|"matches"|"gt"|"gte"|"lt"|"lte"|"exists";
export type Predicate = { all: Predicate[] } | { any: Predicate[] } | { not: Predicate } | { field: string; op: Operator; value?: Scalar | Scalar[] };
export interface InputBinding {
  sources: { feed_ids?: string[]; feed_types?: (typeof feedTypes[number])[]; placement?: "topics"|"research"; exclude_feed_ids?: string[] };
  record_types?: ("article"|"adapter_record"|"attachment")[];
  filter?: Predicate;
  include_bound_feed_types?: boolean;
  require_summary?: boolean;
  claim: "exclusive"|"shared";
}
export interface ImageSelector {
  from: ("content_images"|"article_image"|"og_image"|"attachments"|"record_field"|"supplied_photo_urls")[];
  record_field?: string; host_allow?: string[]; filter?: Predicate;
  max_per_item: number; max_total: number; dedupe: "url"|"none"; caption_template?: string; mode: "gallery"|"thumbnails";
}
export type WidgetConfig = { selection?: "shared" | "explicit" } & (
  { locations: WeatherLocation[]; forecastDays?: number; metrics?: WeatherMetric[] }
  | { tickers: TickerItem[]; timeframe?: StockTimeframe; timeframe2?: StockTimeframe|null });
export interface DeclarativeModule { filter?: Predicate; selector?: ImageSelector; template?: string; prompt_snippet?: string }
export interface EditionInput {
  key: string; label: string; enabled?: boolean; schedule?: {hour:number; days:number[]}|null;
  email_enabled?: boolean; period_mode?: "default"|"since_last_run"; deduplicate?: boolean; model?: string|null;
}
export interface RecapEdition extends Required<EditionInput> { id:string; version:number; created_at:string; updated_at:string }
export interface ModuleInput {
  key:string; title:string; emoji?:string|null; kind:Kind; renderer:Renderer; enabled?:boolean; position?:number;
  placement?:Placement; inputs?:InputBinding; prompt_snippet?:string|null; always_include?:boolean;
  image_selector?:ImageSelector|null; widget_config?:WidgetConfig|null;
  custom_ref?:{registry_id:string;version:number}|{declarative:DeclarativeModule}|null;
}
export interface RecapModule extends Required<ModuleInput> { id:string; edition_id:string; version:number; updated_at:string }
export interface EditionDraft { edition:EditionInput; modules:ModuleInput[] }
export type Actor = "ui"|"migration"|"rollback"|`mcp:${string}`;
export interface Revision { id:string; edition_id:string; module_id:string|null; action:string; before:unknown; after:unknown; actor:Actor; created_at:string }
export type RecapItem = RecapArticle & { record_type?: "article"|"attachment"|"adapter_record"; record?:Record<string,unknown> };
export interface LegacySeed {
  sectionSnippets?:Record<string,{title:string;emoji?:string;placement?:Placement;snippet:string;mode?:"gallery"|"thumbnails"}>;
  tickers?:TickerItem[]; editions?:Record<string,{label?:string;emoji?:string;schedule?:EditionInput["schedule"];defaultPrompt?:string}>;
}
export interface PreviewOptions { window?:{start:string;end:string}; draft?:EditionDraft }
export type RecapErrorCode = "validation"|"not_found"|"conflict"|"limit";
export class RecapModuleError extends Error {
  constructor(readonly code:RecapErrorCode, message:string) { super(message); }
}
export function invalid(message:string):never { throw new RecapModuleError("validation",message); }

export const ops = ["eq","ne","in","contains","starts_with","ends_with","matches","gt","gte","lt","lte","exists"] as const;
export const placements = ["body","after_body","end","header"] as const;
export const imageSources = ["content_images","article_image","og_image","attachments","record_field","supplied_photo_urls"] as const;
export const limits = { editions:30, modules:40, snippet:20000, feedIds:500, predicateDepth:6, predicateNodes:50, predicateSteps:100000 };
export const compatible: Record<Kind,Renderer[]> = {
  prose:["prose_sections","prose_block","list"], images:["image_gallery","image_thumbnails"],data_widget:["weather","markets"],
  custom:["prose_sections","prose_block","list","image_gallery","image_thumbnails"],
};
export type PoolItem = RecapItem;
export interface CustomRecapModule {
  id:string;owner:"public"|"operator-overlay";version:number;description:string;
  inputs:Record<string,unknown>;output:{type:"string"};
  permissions:{data:("article"|"attachment"|"adapter_record")[];network:false;secrets:false};
  limits:{timeMs:number;outputBytes:number;items:number};
  render(input:PoolItem[]):string;
}
