import { scheduleTimeZone } from "../lib/cloudResources.js";
import { scheduleWallClock } from "../lib/recapCalendar.js";

/**
 * Frequency scheduling for cron-dispatched feeds (crawler + polymarket).
 * Consolidates the two near-duplicate blocks that lived inline in the
 * /sync-all dispatcher. All times are in the install scheduling zone.
 *
 * Supported extraction_config fields:
 *   frequency: "hourly" | "daily" | "weekly" | "every_x_days" | "monthly"
 *              (legacy alias: cfg.schedule; unknown/missing frequency → run)
 *   hour: 0-23 target hour (default 8)
 *   day_of_week: 0-6 for weekly (default 1 = Monday)
 *   every_x_days + reference_date: interval anchor (default 3 days, today)
 *   monthly_type: "day_of_month" (default) | "week_ordinal"
 *   day_of_month: 1-31 (default 1)
 *   month_interval: months between runs (default 1)
 *   week_ordinal: 1-5, or -1 = last <weekday> of the month
 *   monthly_day_of_week: 0-6 for week_ordinal mode (default 6 = Saturday)
 */

export interface ZurichClock {
  hour: number;
  dayOfWeek: number;
  dayOfMonth: number;
  month: number;
  date: Date;
}

function clockFields(date: Date): ZurichClock {
  return {
    hour: date.getUTCHours(),
    dayOfWeek: date.getUTCDay(),
    dayOfMonth: date.getUTCDate(),
    month: date.getUTCMonth(),
    date,
  };
}

function scheduleClock(now: Date, timeZone = scheduleTimeZone): ZurichClock {
  return clockFields(scheduleWallClock(now, timeZone));
}

// This exported helper historically exposed the wall time through local Date
// getters. Scheduling itself uses UTC fields so the host zone cannot shift a slot.
export function zurichClock(now: Date): ZurichClock {
  const clock = scheduleClock(now);
  return { ...clock, date: new Date(clock.date.toISOString().slice(0, -1)) };
}

export function shouldRunNow(cfg: Record<string, unknown>, now: Date, timeZone = scheduleTimeZone): boolean {
  const clock = scheduleClock(now,timeZone);
  const frequency = cfg.frequency || cfg.schedule || "daily";
  const targetHour: number = typeof cfg.hour === "number" ? cfg.hour : 8;

  if (frequency === "hourly") return true;

  if (frequency === "daily") return clock.hour === targetHour;

  if (frequency === "weekly") {
    const targetDow: number = typeof cfg.day_of_week === "number" ? cfg.day_of_week : 1;
    return clock.hour === targetHour && clock.dayOfWeek === targetDow;
  }

  if (frequency === "every_x_days") {
    if (clock.hour !== targetHour) return false;
    const xDays: number = typeof cfg.every_x_days === "number" ? cfg.every_x_days : 3;
    const refDate = new Date((cfg.reference_date || now.toISOString().split("T")[0]) + "T00:00:00Z");
    const daysSinceRef = Math.floor((now.getTime() - refDate.getTime()) / (1000 * 60 * 60 * 24));
    return daysSinceRef >= 0 && daysSinceRef % xDays === 0;
  }

  if (frequency === "monthly") {
    if (clock.hour !== targetHour) return false;
    const monthInterval: number = typeof cfg.month_interval === "number" ? cfg.month_interval : 1;
    if (clock.month % monthInterval !== 0) return false;
    const monthlyType = cfg.monthly_type || "day_of_month";
    if (monthlyType === "day_of_month") {
      return clock.dayOfMonth === (typeof cfg.day_of_month === "number" ? cfg.day_of_month : 1);
    }
    const weekOrdinal: number = typeof cfg.week_ordinal === "number" ? cfg.week_ordinal : 1;
    const targetWeekDow: number = typeof cfg.monthly_day_of_week === "number" ? cfg.monthly_day_of_week : 6;
    if (clock.dayOfWeek !== targetWeekDow) return false;
    if (weekOrdinal === -1) {
      // Last <weekday> of the month: same weekday seven days later lands in
      // the next month.
      const nextWeek = new Date(clock.date);
      nextWeek.setUTCDate(clock.dayOfMonth + 7);
      return nextWeek.getUTCMonth() !== clock.date.getUTCMonth();
    }
    return Math.ceil(clock.dayOfMonth / 7) === weekOrdinal;
  }

  // Unknown frequency — run it (pre-split behavior).
  return true;
}

function localSlotKey(date: Date,timeZone:string): string {
  return scheduleWallClock(date,timeZone).toISOString().slice(0, 13);
}

/**
 * Durable schedule gate for hourly dispatchers. `shouldRunNow` answers whether
 * this exact tick is the configured slot; this answers whether the latest slot
 * has completed successfully. A failed quota-limited run therefore remains
 * due on later ticks, while a success in the slot suppresses duplicates.
 */
export function shouldRunSince(cfg: Record<string, unknown>, now: Date, lastSuccess?: Date | string | null, personalZone?: string): boolean {
  const timeZone = personalZone ?? scheduleTimeZone;
  const frequency = cfg.frequency || cfg.schedule || "daily";
  const successKey = lastSuccess ? localSlotKey(lastSuccess instanceof Date ? lastSuccess : new Date(lastSuccess),timeZone) : "";
  const current = scheduleClock(now,timeZone);
  if (frequency === "hourly") return successKey < localSlotKey(now,timeZone);
  const targetHour: number = typeof cfg.hour === "number" ? cfg.hour : 8;

  for (let back = 0; back <= 400; back++) {
    // Preserve the historical feed scan. For a personal metric calendar,
    // walk civil dates so the DST offset cannot move a probe past midnight.
    const clock = personalZone === undefined
      ? scheduleClock(new Date(now.getTime() - back * 86400000), timeZone)
      : clockFields(new Date(current.date.getTime() - back * 86400000));
    if (back === 0 && current.hour < targetHour) continue;
    let matches = false;
    if (frequency === "daily") matches = true;
    else if (frequency === "weekly") matches = clock.dayOfWeek === (typeof cfg.day_of_week === "number" ? cfg.day_of_week : 1);
    else if (frequency === "every_x_days") {
      const xDays = typeof cfg.every_x_days === "number" ? cfg.every_x_days : 3;
      const ref = new Date(`${cfg.reference_date || current.date.toISOString().slice(0, 10)}T00:00:00Z`);
      const day = new Date(`${clock.date.toISOString().slice(0, 10)}T00:00:00Z`);
      const daysSinceRef = Math.floor((day.getTime() - ref.getTime()) / 86400000);
      matches = daysSinceRef >= 0 && daysSinceRef % xDays === 0;
    } else if (frequency === "monthly") {
      const monthInterval = typeof cfg.month_interval === "number" ? cfg.month_interval : 1;
      if (clock.month % monthInterval === 0) {
        if ((cfg.monthly_type || "day_of_month") === "day_of_month") {
          matches = clock.dayOfMonth === (typeof cfg.day_of_month === "number" ? cfg.day_of_month : 1);
        } else {
          const targetDow = typeof cfg.monthly_day_of_week === "number" ? cfg.monthly_day_of_week : 6;
          const ordinal = typeof cfg.week_ordinal === "number" ? cfg.week_ordinal : 1;
          if (clock.dayOfWeek === targetDow) {
            if (ordinal === -1) {
              const nextWeek = new Date(clock.date);
              nextWeek.setUTCDate(clock.dayOfMonth + 7);
              matches = nextWeek.getUTCMonth() !== clock.month;
            } else matches = Math.ceil(clock.dayOfMonth / 7) === ordinal;
          }
        }
      }
    } else return shouldRunNow(cfg, now,timeZone);
    if (!matches) continue;
    const day = clock.date.toISOString().slice(0, 10);
    return successKey < `${day}T${String(targetHour).padStart(2, "0")}`;
  }
  return false;
}
