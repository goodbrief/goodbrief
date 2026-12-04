import type { Value } from "../types.js";

export type Row = Record<string, Value>;
type Rounding = "round" | "ceil" | "floor";
type Field = { field: string };
export interface DateFields { dateField: string; fallbackField?: string }
export interface RedirectChainParams {
  allowedHosts: string[];
  forbiddenPathPatterns: string[];
  method?: "HEAD" | "GET";
  maxHops?: number;
  canonical?: { origin: string; path: string };
  acceptFinalLocationAtLimit?: boolean;
}
export interface RedirectKeyParams {
  source: { origin: string; path: string };
  maxRedirects: 1;
  target: { origin: string; path: string };
  key: { queryParam: string; format: "digits" | "alnum"; cardinality: "one" };
  canonicalQuery: string[];
  method?: "HEAD" | "GET";
}
export type ResolveRedirectsParams = RedirectChainParams | RedirectKeyParams;
export interface Params {
  resolveRedirects: ResolveRedirectsParams;
  ratio: { numerator: string; denominator: string; rounding: Rounding };
  normalizeText: Field;
  mapLabel: Field & { table: { from: string; to: string }[] };
  dedupByFields: DateFields & { fields: string[]; keep: "earliest" | "latest"; order: "input" | "dateAsc" | "dateDesc" };
  plausibleRange: Field & { min: number; max: number; inclusive: boolean };
  inTimeWindow: DateFields & { window: "all" | "last3Months" | "last6Months" | "last12Months" | "last24Months" };
  minGroupSize: { size: number };
  median: Field & { variant: "lower" | "upper" | "mean" };
  mean: Field & { rounding?: Rounding };
  min: Field;
  max: Field;
  count: Record<string, never>;
  percentileClip: Field & { pLow: number; pHigh: number };
  histogram: Field & ({ bucketSize: number; niceSteps?: never } | { niceSteps: number[]; bucketSize?: never });
  groupByPeriod: DateFields & { period: "day" | "week" | "month"; zone: string; dropFirst?: boolean; format?: "YYYY-MM" | "YY-MM" };
  groupByField: Field & { minGroupSize?: number };
  trendDirection: Record<string, never>;
}

export type HelperName = keyof Params;
export type Ref<K extends HelperName = HelperName> = { [N in K]: { helper: N; params: Params[N] } }[K];
export type Derive = "ratio" | "normalizeText" | "mapLabel";
export type Predicate = "plausibleRange" | "inTimeWindow";
export type Selection = Predicate | "dedupByFields" | "percentileClip";
export type ViewStep = Exclude<HelperName, Derive | "resolveRedirects">;

export interface Group { key: string; items: Row[] }
export interface Point { key: string; value: number | null }
export interface Bucket { bucket: number; count: number }
export type Trend = "up" | "down" | "flat";
export type Statistic = Row[] | Group[] | Point[] | Bucket[] | number | Trend | null;
export type Now = () => number;
