import { format, parseISO, subDays, subMonths, subWeeks } from "date-fns";
import { civilClock, civilInstant } from "../../api/src/lib/civilTime";

export function searchTimeCutoff(timeframe: string, now: Date, timeZone?: string): Date | null {
  if (!["1d", "7d", "30d", "90d"].includes(timeframe)) return null;
  // Preserve the browser-local calendar used by existing readers.
  if (!timeZone) {
    if (timeframe === "1d") return subDays(now, 1);
    if (timeframe === "7d") return subWeeks(now, 1);
    return subMonths(now, timeframe === "30d" ? 1 : 3);
  }
  const wall = civilClock(now, timeZone);
  if (timeframe === "1d" || timeframe === "7d") {
    wall.setUTCDate(wall.getUTCDate() - (timeframe === "1d" ? 1 : 7));
  } else {
    const day = wall.getUTCDate();
    wall.setUTCDate(1);
    wall.setUTCMonth(wall.getUTCMonth() - (timeframe === "30d" ? 1 : 3));
    const end = new Date(Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth() + 1, 0));
    wall.setUTCDate(Math.min(day, end.getUTCDate()));
  }
  return new Date(civilInstant(wall, timeZone).getTime() + now.getUTCMilliseconds());
}

export function metricCheckTime(iso: string, timeZone?: string): string {
  const at = parseISO(iso);
  if (!timeZone) return format(at, "d MMM yyyy, HH:mm");
  return new Intl.DateTimeFormat("en-GB", {
    timeZone, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
  }).format(at);
}
