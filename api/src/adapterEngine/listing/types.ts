import type { Bucket, ListingKeyPart, Params, Point, Ref, Trend } from "../helpers/types.js";
import type { Field, Network } from "../types.js";

export const listingIcons = ["list", "tag", "grid"] as const;
export const timeWindows = ["all", "last3Months", "last6Months", "last12Months", "last24Months"] as const;
export type TimeWindow = Params["inTimeWindow"]["window"];
export type Metric = "count" | "min" | "max" | "mean" | "median";
export type ListingMetric = Ref<Metric> | { helper: "percentile"; params: { field: string; fraction: number } };
export type NumberDisplay = { prefix?: string; suffix?: string; compact?: boolean };
export type StatisticNumberDisplay = NumberDisplay & { format?: "year" };
export type Measure = { display?: NumberDisplay; label: string; step: ListingMetric; positiveOnly?: boolean; decimals?: number };
// The reader supplies the time zone and the user's range bounds at evaluation.
export type PeriodStep = { helper: "groupByPeriod"; params: Omit<Params["groupByPeriod"], "zone"> };
type RangeStep = { helper: "plausibleRange"; params: { field: string } };
export type ListingFilter = { name: string; label: string } & (
  | { kind: "enum"; minimumOptions?: number; chips?: Ref<"mapLabel">; step: { helper: "groupByField"; params: { field: string } } }
  | { kind: "range"; step: RangeStep; includeMissing?: boolean }
  | { kind: "contains"; step: Ref<"normalizeText"> }
  | { kind: "timeWindow"; step: Ref<"inTimeWindow"> }
);

export type ListingBlock = { label: string; sampleField?: string } & (
  | { kind: "summary"; headline?: boolean; measures: Measure[] }
  | {
    kind: "groupedTable"; group: Ref<"groupByField">; minimum?: Ref<"minGroupSize">;
    labelMap?: Ref<"mapLabel">; measures: Measure[]; orderMeasure?: number; chartMeasure?: number; missingLabel?: string; filteredMinimum?: number; selectFilter?: string
  }
  | { kind: "timeSeries"; referenceHeadline?: string; hideWhenInsufficient?: boolean; group: PeriodStep; measure: Ref<Metric>; comparisonFilter?: string; minPoints?: number }
  | { kind: "trend"; group: PeriodStep; measure: Ref<Metric>; emptyValue?: "flat"; direction: Ref<"trendDirection"> }
  | { kind: "histogram"; clip?: Ref<"percentileClip">; bins: Ref<"histogram">; sizing?: { low: number; high: number; target: number; overflow: number; increment: number; minSample: number; minBins: number } }
  | { kind: "yearly"; hideWhenInsufficient?: boolean; dateField: string; fallbackField?: string; measures: Measure[]; minSample: number; minYears: number }
);

export interface StatisticsOptions {
  blocks: ListingBlock[];
  ratios?: { name: string; numerator: string; denominator: string; decimals?: number }[];
  eligibility?: { field: string; equals?: string; min?: number; max?: number; ignoreZero?: boolean }[];
}

export function listingBlocks(view: ListingDefinition) {
  return Array.isArray(view.statistics) ? view.statistics : view.statistics?.blocks ?? [];
}

export interface ListingDefinition {
  version: 1;
  label: string;
  icon?: typeof listingIcons[number];
  card: { title: string; subtitle?: string; price?: string; image?: string; link?: string; badges?: string[] };
  filters?: ListingFilter[];
  dedup?: { label: string; defaultEnabled?: boolean; fallbackKey?: ListingKeyPart[]; step: Ref<"dedupByFields"> };
  statistics?: ListingBlock[] | StatisticsOptions;
  searchFields?: string[];
  population?: "latestPerListing" | "observations";
  dedupBeforeFilters?: boolean;
}

export type FilterValue = string | { min?: number; max?: number };
export interface ListingState {
  filters?: Record<string, FilterValue>;
  dedup?: boolean;
  q?: string;
  sort?: { field: string; direction: "asc" | "desc" };
  page?: number;
  pageSize?: number;
}
export interface ListingDeps {
  fields?: readonly Field[];
  now: number;
  timeZone: string;
  // Normalized by the API when it validates the owning definition.
  network?: Pick<Network, "allowedOrigins" | "pathPrefixes">;
}

export type StatisticBlock = { label: string } & (
  | { kind: "summary"; headline?: boolean; values: { metric?: Metric | "percentile"; display?: StatisticNumberDisplay; label: string; value: number | null }[] }
  | { kind: "groupedTable"; year?: boolean; displays?: (StatisticNumberDisplay | "percent" | null)[]; columns: string[]; chartMeasure?: number; selectFilter?: string; rows: { key: string; label: string; values: (number | null)[] }[] }
  | { kind: "timeSeries"; period?: PeriodStep["params"]["period"]; referenceHeadline?: string; display?: StatisticNumberDisplay; points: (Point & { count?: number; mean?: number; comparison?: number | null })[] }
  | { kind: "trend"; value: Trend | null }
  | { kind: "histogram"; width?: number; overflow?: number; format?: "year"; buckets: Bucket[] }
);

export function visibleStatistic(block: StatisticBlock) {
  if (block.kind === "groupedTable") return block.rows.length > 0;
  if (block.kind === "timeSeries") return block.points.length > 0;
  if (block.kind === "histogram") return block.buckets.length > 0;
  return true;
}

export interface ListingPage {
  label: string; icon: typeof listingIcons[number]; page: number; pageSize: number; pages: number; total: number; rawTotal: number;
  filters: { name: string; label: string; kind: ListingFilter["kind"]; options: string[]; chips?: Record<string, string>; moreOptions?: boolean }[];
  appliedFilters: Record<string, FilterValue>; dedup: boolean; dedupLabel?: string;
  search: boolean; sortFields: string[]; hasStatistics: boolean;
  cards: { title: string; subtitle: string; price: string; image: string | null; link: string | null; badges: string[] }[];
}
