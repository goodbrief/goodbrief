export interface MetricDataset extends Record<string, unknown> {
  key?: string;
  title?: string;
  unit?: string;
  definition?: string;
  geography?: string;
  preferredSources?: string;
  dimensions?: string[];
  datasets?: MetricDataset[];
  frequency?: string;
  valueType?: string;
  directionGoal?: string;
  dataSource?: string;
  observationPolicy?: string;
  automaticSync?: import("./metricSchedule.js").MetricAutomaticSync;
}

/** Dataset keys partition observations, not regions. Each dataset has one unit
 * and definition; its dimensions are comparable series within that measure. */
export function metricDatasets(config: MetricDataset): MetricDataset[] {
  const { datasets, ...primary } = config || {};
  return [{ ...primary, key: "main" }, ...(Array.isArray(datasets) ? datasets.slice(0, 7).filter(d => d && typeof d.key === "string" && d.key !== "main") : [])];
}

export function validateDatasetCollection(config: MetricDataset): string | null {
  if (config?.datasets === undefined) return null;
  if (!Array.isArray(config.datasets) || config.datasets.length > 7) return "Maximum eight charts per story";
  const seen = new Set(["main"]);
  for (const d of config.datasets) {
    if (!d || typeof d.key !== "string" || !/^[a-z][a-z0-9_-]{0,63}$/.test(d.key) || seen.has(d.key)) return "Dataset keys must be unique";
    seen.add(d.key);
    const error = validateDataset(d);
    if (error) return error;
  }
  return null;
}

export function metricDataset(config: MetricDataset, key = "main"): MetricDataset | undefined {
  return metricDatasets(config).find(d => d.key === key);
}

export function validateDataset(input: MetricDataset): string | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return "Dataset must be an object";
  if (typeof input.title !== "string" || !input.title.trim() || input.title.length > 160) return "Chart title is required (max 160 characters)";
  if (typeof input.unit !== "string" || !input.unit.trim() || input.unit.length > 40) return "Unit is required";
  if (typeof input.definition !== "string" || !input.definition.trim() || input.definition.length > 10000) return "Definition is required (max 10000 characters)";
  if (!["grounded_search", "epoch_ai_it_power", "manual"].includes(input.dataSource)) return "Invalid source type";
  if (!["weekly", "monthly", "quarterly", "annually", "as_available"].includes(input.frequency)) return "Invalid frequency";
  if (!["absolute", "percentage", "index", "ratio"].includes(input.valueType)) return "Invalid value type";
  if (!["up", "down", "neutral"].includes(input.directionGoal)) return "Invalid direction goal";
  if(input.observationPolicy!==undefined&&!['reported','final_only'].includes(input.observationPolicy))return 'Invalid observation policy';
  if (typeof input.geography !== "string" || typeof input.preferredSources !== "string" || input.preferredSources.length > 10000) return "Invalid geography or sources";
  if (input.dimensions !== undefined && (!Array.isArray(input.dimensions) || input.dimensions.length > 8 || input.dimensions.some((d) => typeof d !== "string" || !d.trim() || d.length > 100) || new Set(input.dimensions).size !== input.dimensions.length)) return "Use at most eight distinct dimensions";
  return null;
}

export function cleanDataset(input: MetricDataset, key: string) {
  return Object.fromEntries(["title", "unit", "definition", "geography", "preferredSources", "frequency", "valueType", "directionGoal", "dimensions", "dataSource","observationPolicy"].filter(k => input[k] !== undefined).map(k => [k, input[k]]).concat([["key", key]]));
}
