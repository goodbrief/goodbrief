export const DEFAULT_SCHEDULE_TIME_ZONE = "Europe/Zurich";

function isNamedTimeZone(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    // Intl normalizes signed offsets (including the Unicode minus sign).
    const zone = new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions().timeZone;
    return !/^[+-]/.test(zone);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return false;
  }
}

export function resolveScheduleTimeZone(name: string, value: string | undefined): string {
  if (!value) return DEFAULT_SCHEDULE_TIME_ZONE;
  if (isNamedTimeZone(value)) return value;
  throw new Error(`Invalid deployment setting ${name}: expected an IANA time zone`);
}

export function storedTimeZone(value: unknown): string | null {
  if (value == null || value === "") return null;
  if (isNamedTimeZone(value)) return value;
  throw new Error("Invalid time_zone: expected an IANA time zone or null");
}

export function userTimeZone(preferences: { time_zone?: unknown } | undefined, installation: string): string {
  return storedTimeZone(preferences?.time_zone) ?? installation;
}
