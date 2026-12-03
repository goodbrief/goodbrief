export const MAX_METRIC_DIMENSIONS = 8;

export function parseMetricDimensions(value: string): string[] {
  return [...new Set(value.split(",").map((dimension) => dimension.trim()).filter(Boolean))]
    .slice(0, MAX_METRIC_DIMENSIONS);
}
