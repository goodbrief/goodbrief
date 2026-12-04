import { invalid } from "../limits.js";
import type { DateFields, Group, Params, Row } from "./types.js";

// Only accept calendar dates or ISO instants with an explicit offset. Never use
// the process time zone or the runtime's permissive parsing of ambiguous dates.
export function parseDate(value: unknown) {
  if (typeof value !== "string" || value.length > 32 ||
      !/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) return;
  const day = value.slice(0, 10);
  const midnight = new Date(day);
  if (!Number.isFinite(+midnight) || midnight.toISOString().slice(0, 10) !== day) return;
  const ms = Date.parse(value);
  if (Number.isFinite(ms)) return { ms, day: value.length === 10 ? day : undefined };
}

function rowDate(row: Row, p: DateFields) {
  return parseDate(row[p.dateField]) ?? (p.fallbackField ? parseDate(row[p.fallbackField]) : undefined);
}

export function dateValue(row: Row, p: DateFields) {
  return rowDate(row, p)?.ms;
}

const months = { last3Months: 3, last6Months: 6, last12Months: 12, last24Months: 24 };

export function inTimeWindow(p: Params["inTimeWindow"], row: Row, now: () => number) {
  if (p.window === "all") return true;
  const time = dateValue(row, p);
  if (time === undefined) return false;
  const end = now();
  const start = new Date(end);
  const day = start.getUTCDate();
  // Anchor to the last valid day if the target month is shorter.
  start.setUTCMonth(start.getUTCMonth() - months[p.window] + 1, 0);
  start.setUTCDate(Math.min(day, start.getUTCDate()));
  return time >= +start && time <= end;
}

export function periodGrouper(p: Params["groupByPeriod"], pointer: string) {
  let format: Intl.DateTimeFormat;
  try {
    if (!/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(p.zone)) throw new RangeError();
    format = new Intl.DateTimeFormat("en-CA", { timeZone: p.zone, calendar: "iso8601",
      year: "numeric", month: "2-digit", day: "2-digit", numberingSystem: "latn" });
  } catch { invalid(pointer + "/zone", "expected IANA time zone"); }

  function localDay(ms: number) {
    const parts = format.formatToParts(ms);
    const part = (name: string) => parts.find(entry => entry.type === name)!.value;
    return part("year").padStart(4, "0") + "-" + part("month") + "-" + part("day");
  }

  return (rows: Row[]): Group[] => {
    const groups = new Map<string, Row[]>();
    for (const row of rows) {
      const date = rowDate(row, p);
      if (!date) continue;
      let key = date.day ?? localDay(date.ms);
      if (p.period === "month") key = key.slice(0, 7);
      if (p.period === "week") {
        const monday = new Date(key);
        monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
        key = monday.toISOString().slice(0, 10);
      }
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(row);
    }
    return [...groups.keys()].sort().slice(p.dropFirst ? 1 : 0).map(key => ({
      key: p.format === "YY-MM" ? key.slice(2) : key, items: groups.get(key)!,
    }));
  };
}
