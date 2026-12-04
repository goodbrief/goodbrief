import type { Derive, Predicate, Ref, Selection, Statistic, ViewStep } from "./helpers/types.js";
import type { ListingDefinition } from "./listing/types.js";

export type Locale = "de-CH" | "de-DE" | "en-US" | "fr-CH";
export interface Field {
  name: string;
  type: "text" | "number" | "integer" | "date" | "money" | "url" | "enum";
  required?: boolean;
  maxLength?: number;
  locale?: Locale;
  currency?: string;
  values?: string[];
  format?: "slug";
  derive?: Ref<Derive>;
}

export interface Match {
  senderDomain?: string;
  senderAddress?: string;
  subjectContains?: string;
  bodyContains?: string;
  origin?: string;
  pathPrefix?: string;
  pathGlob?: string;
}

export interface Network {
  allowedOrigins: string[];
  pathPrefixes: string[];
  maxBytes?: number;
  maxRedirects?: number;
  timeoutMs?: number;
  maxRequestsPerRun?: number;
}

export interface Extract {
  validate?: Ref<Predicate>[];
  select?: Ref<Selection>[];
  html?: { items: string; columns: { field: string; selector?: string; attribute?: string }[] };
  json?: { items: string; columns: { field: string; path: string }[] };
  lines?: { delimiter: string; maxBytes?: number; columns: { field: string; index: number; prefix?: string }[] };
}

interface Projection { fields: string[] }
export interface Definition {
  schemaVersion: 1;
  name: string;
  kind: "newsletter" | "crawler" | "editorialDefaults";
  match?: Match;
  fields?: Field[];
  extract?: Extract;
  identity?: Projection;
  diff?: Projection;
  publish?: { titleField: string };
  library?: Projection;
  view?: { listing?: ListingDefinition; fields?: string[]; statistics?: { name: string; pipeline: Ref<ViewStep>[] }[] };
  prompts?: { instruction: string };
  network?: Network;
  resolveLinks?: Ref<"resolveRedirects">;
}

export type PreviewInput =
  | { kind: "newsletter"; sender: string; subject: string; body: string; baseUrl?: string }
  | { kind: "crawler"; url: string; body: string };

export interface PreviewDeps {
  clock?: { now(): number };
  fetcher?: { get(url: string): Promise<string> };
  model?: { complete(prompt: string): Promise<string> };
}

export type Value = string | number | { amount: number; currency: string };
export interface PreviewResult {
  items: Record<string, Value>[];
  rejected: { index: number; reason: string }[];
  identityKeys: string[];
  warnings: string[];
  statistics?: Record<string, Statistic>;
}
