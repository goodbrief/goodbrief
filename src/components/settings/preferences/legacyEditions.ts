import { zoneLabel } from "@/lib/scheduleTimeZone";
import { BUILT_IN_RECAPS, type RecapsPreferences, type RecapSchedule } from "@/lib/preferencesApi";
import type { EditorData } from "./PreferenceForm";

export const DEFAULT_SCHEDULES: Record<string, RecapSchedule> = {
  morning: { hour: 7, days: [] },       // every day at 7:00
  evening: { hour: 17, days: [] },      // every day at 17:00
};

export const DAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function formatSchedule(schedule: RecapSchedule, zone: string): string {
  const h = schedule.hour;
  const hStr = `${h.toString().padStart(2, "0")}:00 (${zoneLabel(zone)})`;
  if (!schedule.days || schedule.days.length === 0) return `Daily at ${hStr}`;
  if (schedule.days.length === 7) return `Daily at ${hStr}`;
  const dayNames = [...schedule.days].sort((a, b) => a - b).map(d => DAYS_SHORT[d]);
  return `${dayNames.join(", ")} at ${hStr}`;
}

export function legacyEditions(prefs: EditorData["prefs"]): RecapsPreferences {
  const merged = { ...prefs.recaps };
  for (const r of BUILT_IN_RECAPS) {
    const saved = merged[r.id];
    merged[r.id] = {
      ...saved, enabled: saved?.enabled ?? r.defaultEnabled,
      customPrompt: saved?.customPrompt ?? "", schedule: saved?.schedule ?? DEFAULT_SCHEDULES[r.id],
      emailEnabled: saved?.emailEnabled ?? r.defaultEnabled
    };
  }
  return merged;
}
