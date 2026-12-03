export type MetricFrequency = "weekly" | "monthly" | "quarterly" | "annually" | "as_available";

export interface GroundedMetricSource {
  url: string;
  title?: string;
  supportText?: string;
}

export interface ExtractedMetricPoint {
  found: boolean;
  value: number;
  period: string;
  period_date: string;
  source_index: number;
  notes: string;
  confidence: "high" | "medium" | "low";
  observation_status?: 'final'|'preliminary'|'unknown';
}

export interface ValidMetricPoint {
  value: number;
  period: string;
  recordedAt: string;
  source: GroundedMetricSource;
  notes: string;
}

/** Normalize user-defined comparison series at the API boundary. */
export function normalizeMetricDimensions(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((dimension) => String(dimension).trim()).filter(Boolean))].slice(0, 8);
}

/** Validate the ungrounded extraction against facts the grounded search call
 * actually returned. In particular, the model cannot invent a source URL or
 * turn a page publication/access date into a fresh observation. */
export function validateMetricPoint(args: {
  parsed: unknown;
  sources: GroundedMetricSource[];
  latestDate: Date | null;
  frequency: MetricFrequency;
  valueType: string;
  now?: Date;
  manualSync?: boolean;
  finalOnly?: boolean;
}): { point?: ValidMetricPoint; reason?: string } {
  const { sources, latestDate, valueType } = args;
  const parsed = args.parsed as Partial<ExtractedMetricPoint> | null;
  if (!parsed || typeof parsed.found!=='boolean') return {reason:'invalid extraction response'};
  if (!parsed.found) return { reason: "no new data" };
  if (typeof parsed.value !== "number" || !Number.isFinite(parsed.value)) return { reason: "invalid value" };
  if (parsed.confidence !== "high" && parsed.confidence !== "medium") return { reason: "low confidence" };
  if (typeof parsed.period !== "string" || !parsed.period.trim()) return { reason: "missing observation period" };
  if (!Number.isInteger(parsed.source_index) || Number(parsed.source_index) < 1) return { reason: "missing grounded citation" };

  const source = sources[Number(parsed.source_index) - 1];
  if (!source?.url) return { reason: "missing grounded citation" };
  if(args.finalOnly&&(parsed.observation_status!=='final'||/\b(?:preliminary|provisional|forecast|projection|estimate)\b/i.test(`${source.url} ${source.title||''}`)))return {reason:'finalized observation not verified'};
  try { new URL(source.url); } catch { return { reason: "invalid grounded citation" }; }

  if (typeof parsed.period_date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(parsed.period_date)) {
    return { reason: "invalid observation date" };
  }
  const recorded = new Date(`${parsed.period_date}T00:00:00.000Z`);
  if (Number.isNaN(recorded.getTime())||recorded.toISOString().slice(0,10)!==parsed.period_date) return { reason: "invalid observation date" };

  const now = args.now || new Date();
  if (recorded.getTime() > now.getTime() + 24 * 60 * 60 * 1000) return { reason: "future observation date" };
  if (latestDate) {
    const elapsedDays = (recorded.getTime() - latestDate.getTime()) / (24 * 60 * 60 * 1000);
    if (elapsedDays <= 0) return { reason: "period already captured" };
    // Publication cadence is descriptive, not a minimum observation interval.
    // Both automatic and manual checks accept any genuinely newer cited period.
  }

  if (valueType === "percentage" && (parsed.value < 0 || parsed.value > 100)) {
    return { reason: "percentage outside 0–100" };
  }

  return {
    point: {
      value: parsed.value,
      period: parsed.period.trim(),
      recordedAt: recorded.toISOString(),
      source,
      notes: typeof parsed.notes === "string" ? parsed.notes.trim() : "",
    },
  };
}
