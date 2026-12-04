import type { Bucket, Params, Point, Ref, Trend } from "../helpers/types.js";
import type { Network } from "../types.js";

export const listingIcons = ["list", "tag", "grid"] as const;
export const timeWindows = ["all", "last3Months", "last6Months", "last12Months", "last24Months"] as const;
export type TimeWindow = Params["inTimeWindow"]["window"];
export type Metric = "count" | "min" | "max" | "mean" | "median";
type Measure = { label: string; step: Ref<Metric> };
// The reader supplies the time zone and the user's range bounds at evaluation.
export type PeriodStep = { helper: "groupByPeriod"; params: Omit<Params["groupByPeriod"], "zone"> };
type RangeStep = { helper: "plausibleRange"; params: { field: string } };
export type ListingFilter = { name: string; label: string } & (
  | { kind: "enum"; step: { helper: "groupByField"; params: { field: string } } }
  | { kind: "range"; step: RangeStep }
  | { kind: "contains"; step: Ref<"normalizeText"> }
  | { kind: "timeWindow"; step: Ref<"inTimeWindow"> }
);

export type ListingBlock = { label: string } & (
  | { kind: "summary"; measures: Measure[] }
  | { kind: "groupedTable"; group: Ref<"groupByField">; minimum?: Ref<"minGroupSize">;
      labelMap?: Ref<"mapLabel">; measures: Measure[] }
  | { kind: "timeSeries"; group: PeriodStep; measure: Ref<Metric> }
  | { kind: "trend"; group: PeriodStep; measure: Ref<Metric>; direction: Ref<"trendDirection"> }
  | { kind: "histogram"; clip?: Ref<"percentileClip">; bins: Ref<"histogram"> }
);

export interface ListingDefinition {
  version: 1;
  label: string;
  icon?: typeof listingIcons[number];
  card: { title: string; subtitle?: string; price?: string; image?: string; link?: string; badges?: string[] };
  filters?: ListingFilter[];
  dedup?: { label: string; defaultEnabled?: boolean; step: Ref<"dedupByFields"> };
  statistics?: ListingBlock[];
}

export type FilterValue = string | { min?: number; max?: number };
export interface ListingState {
  filters?: Record<string, FilterValue>;
  dedup?: boolean;
  page?: number;
  pageSize?: number;
}
export interface ListingDeps {
  now: number;
  timeZone: string;
  // Normalized by the API when it validates the owning definition.
  network?: Pick<Network, "allowedOrigins" | "pathPrefixes">;
}

export type StatisticBlock = { label: string } & (
  | { kind: "summary"; values: { label: string; value: number | null }[] }
  | { kind: "groupedTable"; columns: string[]; rows: { key: string; label: string; values: (number | null)[] }[] }
  | { kind: "timeSeries"; points: Point[] }
  | { kind: "trend"; value: Trend | null }
  | { kind: "histogram"; buckets: Bucket[] }
);
