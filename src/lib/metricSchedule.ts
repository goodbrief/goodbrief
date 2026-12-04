import { scheduleTimeZone } from "@/lib/scheduleTimeZone";
import type { MetricConfig } from "@/types/stories";

export interface MetricEnrichSchedule {
  frequency: "weekly" | "monthly";
  hour: number;
  day_of_week?: number;
  monthly_type?: "day_of_month";
  day_of_month?: number;
  month_interval?: number;
}

/** Convert the metric's publication cadence into its actual search schedule.
 * Searches run shortly after a period begins, when the previous period's data
 * is likely to have been published. "As available" is checked weekly to keep
 * an inherently unknown cadence from becoming a costly daily poll. */
export function metricEnrichSchedule(frequency: MetricConfig["frequency"]): MetricEnrichSchedule {
  if (frequency === "weekly" || frequency === "as_available") {
    return { frequency: "weekly", day_of_week: 1, hour: 5 };
  }
  const month_interval = frequency === "quarterly" ? 3 : frequency === "annually" ? 12 : 1;
  return {
    frequency: "monthly",
    monthly_type: "day_of_month",
    day_of_month: 5,
    month_interval,
    hour: 5,
  };
}

export function metricEnrichScheduleLabel(frequency: MetricConfig["frequency"]): string {
  switch (frequency) {
    case "weekly": return `weekly on Monday at 05:00 (${scheduleTimeZone})`;
    case "monthly": return `monthly on the 5th at 05:00 (${scheduleTimeZone})`;
    case "quarterly": return `quarterly on the 5th at 05:00 (${scheduleTimeZone})`;
    case "annually": return `annually on January 5 at 05:00 (${scheduleTimeZone})`;
    case "as_available": return `weekly on Monday at 05:00 (${scheduleTimeZone}) (new values as available)`;
  }
}
