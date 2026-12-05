import type { Derive, Predicate, Ref, Selection, Statistic, ViewStep } from "./helpers/types.js";
import type { ListingDefinition } from "./listing/types.js";

export type Locale = "de-CH" | "de-DE" | "en-US" | "fr-CH";
export interface Field {
  name: string;
  type: "text" | "number" | "integer" | "date" | "money" | "url" | "enum" | "month" | "boolean" | "urlList" | "textList";
  filterable?: boolean;
  display?: boolean;
  required?: boolean;
  maxLength?: number;
  locale?: Locale;
  currency?: string;
  values?: string[];
  format?: "slug" | "literal";
  fromInput?: "subject" | "receivedAt";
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

export interface HtmlColumn {
  field: string;
  selector?: string;
  attribute?: string;
  preserveBreaks?: boolean;
  scope?: "item" | "document" | "anchor";
  all?: { selector: string; attribute?: string; limit: number };
}
export interface Layout {
  name: string;
  items?: string;
  start?: string;
  ancestorLevels?: number;
  includeFollowingUntil?: string;
  maxFollowing?: number;
  requiredAnchor?: { tag: "a"; attribute?: { name: string; value: string } | { title: string }; textEquals?: string };
  columns: HtmlColumn[];
}
export interface Extract {
  expectedCount?: { source: "subject"; grammar: "leadingInteger"; whenPresent: true; compare: "recognizedCards"; onMismatch: "warn"; zeroIsFailure?: "whenExpected" | "whenLinksPresent" };
  validate?: Ref<Predicate>[];
  select?: Ref<Selection>[];
  html?: { items?: string; columns?: HtmlColumn[]; layouts?: Layout[] };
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
  identity?: { fields: string[]; source?: never; scope?: never } | { source: string; scope: ["owner", "source"]; fields?: never };
  observationKey?: ["source", "messageId", "cardIndex"];
  diff?: Projection;
  publish?: { titleField?: string; mode?: "issue" | "items" };
  notApplicable?: { subject?: string[]; body?: string[] };
  emptyResult?: { when: "noItems" } | { when: "marker"; marker: string };
  library?: Projection;
  view?: { searchFields?: string[]; listing?: ListingDefinition; fields?: string[]; statistics?: { name: string; population?: "observations" | "latestPerListing"; pipeline: Ref<ViewStep>[] }[] };
  prompts?: { instruction: string };
  network?: Network;
  resolveLinks?: Ref<"resolveRedirects">;
}

export type PreviewInput =
  | { kind: "newsletter"; sender: string; subject: string; receivedAt?: string; body?: string; baseUrl?: string }
  | { kind: "crawler"; url: string; body: string };

export interface PreviewDeps {
  includeCardIndices?: boolean;
  clock?: { now(): number };
  fetcher?: { get(url: string): Promise<string> };
  model?: { complete(prompt: string): Promise<string> };
}

export interface Money { amount: number | null; currency: string; qualifier?: string }
export type Value = string | number | boolean | Money | string[];
export interface PreviewResult {
  items: Record<string, Value>[];
  rejected: { index: number; reason: string }[];
  identityKeys: (string | null)[];
  cardIndices?: number[];
  warnings: string[];
  outcome?: "matched" | "notApplicable" | "matchedEmpty" | "unrecognizedTemplate" | "missingHtml" | "unexpectedZero";
  statistics?: Record<string, Statistic>;
}
