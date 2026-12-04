import type { MetricDataset } from "./metricDatasets.js";
import { shouldRunSince } from "../feeds/schedule.js";
import {storySchedule,storySlot} from "./storyPolicy.js";

function dueSlot(schedule:Record<string,unknown>,now:Date,last:Date|string|null|undefined, timeZone?:string) {
  if(!schedule.timezone && !schedule.days && schedule.day===undefined && schedule.frequency!=="once")return shouldRunSince(schedule,now,last,timeZone);
  const normalized=storySchedule(schedule,timeZone);
  if(!normalized)return false;
  const slot=storySlot(normalized,now);
  return !!slot && (!last || storySlot(normalized,new Date(last))!==slot);
}

export interface MetricAutomaticSync {
  checkedAt: string;
  status: string;
  attempt: number;
  nextRetryAt?: string;
}

export function metricSchedule(raw: unknown): Record<string, unknown> {
  let cfg: unknown;
  try { cfg = typeof raw === "string" ? JSON.parse(raw) : raw; } catch { /* legacy */ }
  return cfg && typeof cfg === "object" && "frequency" in cfg && cfg.frequency ? cfg : { frequency: "daily", hour: 7 };
}

const succeeded = (status?: string) => status === "updated" || status === "unchanged";

/** The story schedule controls checks; a chart's publication frequency does not.
 * Manual probes never alter this state or get trapped behind retry backoff. */
export function metricDatasetDue(dataset: MetricDataset, schedule: Record<string, unknown>, now: Date, legacySuccess?: Date | string | null, timeZone?: string): boolean {
  if (dataset.dataSource === "manual") return false;
  const state: MetricAutomaticSync | undefined = dataset.automaticSync;
  if (!state) return dueSlot(schedule, now, legacySuccess, timeZone);
  // A new scheduled slot always gets a fresh attempt, even if the prior cycle failed.
  if (dueSlot(schedule, now, state.checkedAt, timeZone)) return true;
  if (succeeded(state.status)) return false;
  const retryAt = Date.parse(state.nextRetryAt || "");
  return !Number.isFinite(retryAt) || now.getTime() >= retryAt;
}

export function metricAutomaticResult(previous: MetricAutomaticSync | undefined, status: string, schedule: Record<string, unknown>, startedAt: Date, completedAt: Date, timeZone?: string): MetricAutomaticSync {
  const sameSlot = previous && !dueSlot(schedule, startedAt, previous.checkedAt,timeZone);
  const attempt = succeeded(status) ? 0 : (sameSlot ? previous.attempt || 0 : 0) + 1;
  // Hourly scheduler: retry after 1, 2, 4, 8, 16 hours, then daily. No dead end.
  const delayHours = Math.min(24, 2 ** Math.min(5, Math.max(0, attempt - 1)));
  return { checkedAt: startedAt.toISOString(), status, attempt,
    ...(!succeeded(status) ? { nextRetryAt: new Date(completedAt.getTime() + delayHours * 3600000).toISOString() } : {}) };
}
