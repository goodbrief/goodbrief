import { expect, it, vi } from "vitest";
import { format, subDays, subMonths, subWeeks } from "date-fns";
import { metricCheckTime, searchTimeCutoff } from "./readerCalendar";
import { scheduleTimeZone, zoneLabel } from "./scheduleTimeZone";
import { formatStorySchedule } from "./storySchedule";
import { metricEnrichScheduleLabel } from "./metricSchedule";
import { formatSchedule } from "@/components/settings/preferences/formatSchedule";

vi.mock("@/lib/firebase-auth", () => ({ getIdToken: vi.fn(), getCurrentUser: vi.fn() }));

it("preserves existing reader timestamps, search windows and schedule labels without a preference", () => {
  const now = new Date("2026-11-01T06:30:00Z");
  expect(metricCheckTime(now.toISOString())).toBe(format(now, "d MMM yyyy, HH:mm"));
  for (const [frame, before] of [["1d", subDays(now, 1)], ["7d", subWeeks(now, 1)], ["30d", subMonths(now, 1)], ["90d", subMonths(now, 3)]] as const) {
    expect(searchTimeCutoff(frame, now)).toEqual(before);
  }
  const story = { frequency: "daily", hour: 7 };
  expect(formatStorySchedule(story)).toBe(formatStorySchedule(story, scheduleTimeZone));
  expect(metricEnrichScheduleLabel("weekly")).toBe(metricEnrichScheduleLabel("weekly", scheduleTimeZone));
  expect(formatSchedule({hour:7,days:[]}, scheduleTimeZone)).toBe(`Daily at 07:00 (${zoneLabel(scheduleTimeZone)})`);
});

it("shows the selected calendar in reader timestamps, cutoffs and schedule labels", () => {
  const now = new Date("2026-03-09T05:30:00.125Z");
  for (const [zone, before, text] of [
    ["America/New_York", "2026-03-08T06:30:00.125Z", "9 Mar 2026, 01:30"],
    ["Asia/Tokyo", "2026-03-08T05:30:00.125Z", "9 Mar 2026, 14:30"],
  ]) {
    expect(metricCheckTime(now.toISOString(), zone)).toBe(text);
    expect(searchTimeCutoff("1d", now, zone)?.toISOString()).toBe(before);
    expect(formatSchedule({hour:7,days:[]}, zone)).toBe(`Daily at 07:00 (${zone})`);
    expect(metricEnrichScheduleLabel("weekly", zone)).toBe(`weekly on Monday at 05:00 (${zone})`);
    expect(formatStorySchedule({frequency:"daily"}, zone)).toBe(`Daily at 05:00 · ${zone}`);
    expect(formatStorySchedule({frequency:"daily",timezone:"UTC"}, zone)).toBe("Daily at 05:00 · UTC");
  }
});
