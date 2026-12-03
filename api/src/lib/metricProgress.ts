/** Private, bounded progress within one owner/configuration; never model input.
 * Only verified complete series are reused. Incomplete/uncited checks retry.
 */
export interface MetricSeriesResult {
  storyId?: string;
  datasetKey?: string;
  name?: string;
  storyType?: string;
  added?: number;
  updated?: number;
  status?: string;
  reason?: string;
  dimension?: string | null;
  valueAdded?: number;
  period?: string;
}
export interface MetricStory extends Record<string, unknown> {
  id?: string;
  user_id?: string;
  name?: string;
  metric_config?: import("./metricDatasets.js").MetricDataset;
  dataset_key?: string;
  target_dataset_key?: string;
  config_version?: number;
  run_id?: string;
  lease_token?: string;
  last_enriched_at?: string | Date;
  execution_mode?: "automatic" | "interactive";
  signal?: AbortSignal;
  metric_progress?: MetricProgress;
  before_metric_series?: () => void;
  on_metric_call?: (grounded: boolean) => void;
  save_metric_progress?: () => Promise<void>;
}

export interface MetricProgress {
  as_of: string;
  completed: Record<string, MetricSeriesResult>;
}
export class MetricWorkPendingError extends Error {
  constructor(){super('Tracker work checkpoint reached');this.name='MetricWorkPendingError';}
}
export class MetricIncompleteError extends Error {
  constructor(){super('Some chart series could not be verified; completed observations are retained.');this.name='MetricIncompleteError';}
}
export function metricProgress(value: Partial<MetricProgress>, now = Date.now()): MetricProgress {
  const age = now - Date.parse(value?.as_of);
  if (!Number.isFinite(age) || age < 0 || age >= 86400000 || !value?.completed ||
      typeof value.completed !== 'object' || Array.isArray(value.completed) ||
      Object.keys(value.completed).length > 64) return { as_of: new Date(now).toISOString(), completed: {} };
  return { as_of: value.as_of, completed: { ...value.completed } };
}
export async function checkedMetricSeries(story: MetricStory, dimension: string | null, work: () => Promise<MetricSeriesResult>) {
  const key = JSON.stringify([story.dataset_key || 'main', dimension]);
  const progress: MetricProgress | undefined = story.metric_progress;
  if (progress && Object.hasOwn(progress.completed, key)) return progress.completed[key];
  story.signal?.throwIfAborted();
  story.before_metric_series?.();
  const result = await work();
  if (progress && (result.added > 0 || result.updated > 0 || ['no new data', 'period already captured'].includes(result.reason))) {
    progress.completed[key] = result;
    await story.save_metric_progress();
  }
  return result;
}
