import { civilClock, civilInstant } from "./civilTime.js";
import { scheduleTimeZone } from "./cloudResources.js";
const DAY_MS=86400000;
export function scheduleWallClock(at: Date, timeZone = scheduleTimeZone): Date {
  return civilClock(at, timeZone);
}
export function scheduleCalendarDate(at: Date, timeZone = scheduleTimeZone): string {
  return civilClock(at, timeZone).toISOString().slice(0, 10);
}
/** Calendar arithmetic, not subtraction of 24-hour durations from UTC instants. */
export function shiftCalendarDate(date:string,days:number):string {
  return new Date(Date.parse(date+'T12:00:00Z')+days*DAY_MS).toISOString().slice(0,10);
}
export function calendarWeekday(date:string):number {
  return new Date(date+'T12:00:00Z').getUTCDay();
}
/** Stable local wall-clock slot resolved using the target date's IANA offset.
 * Fold: use the FIRST occurrence, so the repeated hour cannot create a new slot.
 * Gap: move forward to the first matching post-gap hour (02:00 becomes 03:00).
 * No offset from the caller's current date may enter this calculation. */
export function scheduledInstant(date:string,hour:number,timeZone=scheduleTimeZone):Date {
  if(!Number.isInteger(hour)||hour<0||hour>23)throw new Error('Invalid recap schedule hour');
  const nominal=Date.parse(date+`T${String(hour).padStart(2,'0')}:00:00Z`);
  if(!Number.isFinite(nominal))throw new Error('Invalid recap schedule date');
  return civilInstant(new Date(nominal), timeZone);
}

// Preserve the calendar helpers imported by existing callers.
export { scheduleCalendarDate as zurichCalendarDate, scheduledInstant as zurichScheduledInstant };
