// The same civil calendar drives server-side slots and reader-side date filters.
const clocks = new Map<string, Intl.DateTimeFormat>();
const dayMs = 86400000;

/** UTC fields of the returned Date represent local fields, not an instant. */
export function civilClock(at: Date, timeZone: string): Date {
  let clock = clocks.get(timeZone);
  if (!clock) {
    clock = new Intl.DateTimeFormat("en-GB", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    });
    if (clocks.size >= 128) clocks.clear();
    clocks.set(timeZone, clock);
  }
  const parts = clock.formatToParts(at);
  const [year, month, day, hour, minute, second] = ["year", "month", "day", "hour", "minute", "second"]
    .map(key => Number(parts.find(p => p.type === key)!.value));
  return new Date(Date.UTC(year, month - 1, day, hour, minute, second));
}

/** Choose the earlier instant in a fold and move forward across a gap. */
export function civilInstant(wall: Date, timeZone: string): Date {
  const nominal = wall.getTime();
  const offsets = new Set([-dayMs, 0, dayMs].map(delta => {
    const probe = nominal + delta;
    return civilClock(new Date(probe), timeZone).getTime() - probe;
  }));
  const candidates = [...offsets].map(offset => new Date(nominal - offset)).sort((a, b) => +a - +b);
  const exact = candidates.find(at => +civilClock(at, timeZone) === nominal);
  if (exact) return exact;
  const after = candidates.map(at => ({ at, local: civilClock(at, timeZone) }))
    .filter(({ local }) => +local > nominal && local.toISOString().slice(0, 10) === wall.toISOString().slice(0, 10))
    .sort((a, b) => +a.local - +b.local);
  if (after.length) return after[0].at;
  throw new Error("Unable to resolve recap schedule");
}
