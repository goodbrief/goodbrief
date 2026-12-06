import { zoneLabel } from "@/lib/scheduleTimeZone";
import type { RecapSchedule } from "@/lib/preferencesApi";

export const DAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function formatSchedule(schedule: RecapSchedule, zone: string): string {
  const h = schedule.hour;
  const hStr = `${h.toString().padStart(2, "0")}:00 (${zoneLabel(zone)})`;
  if (!schedule.days || schedule.days.length === 0) return `Daily at ${hStr}`;
  if (schedule.days.length === 7) return `Daily at ${hStr}`;
  const dayNames = [...schedule.days].sort((a, b) => a - b).map(d => DAYS_SHORT[d]);
  return `${dayNames.join(", ")} at ${hStr}`;
}
