export const DEFAULT_SCHEDULE_TIME_ZONE = "Europe/Zurich";

export function resolveScheduleTimeZone(name: string, value: string | undefined): string {
  if (!value) return DEFAULT_SCHEDULE_TIME_ZONE;
  try {
    // Intl also accepts numeric offsets. Schedules need a named civil time zone.
    const zone = new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions().timeZone;
    if (!/^[+-]/.test(zone)) return value;
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
  throw new Error(`Invalid deployment setting ${name}: expected an IANA time zone`);
}
