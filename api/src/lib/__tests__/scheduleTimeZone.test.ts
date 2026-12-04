import { afterEach, beforeEach, expect, it, vi } from "vitest";

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllEnvs());

it.each([undefined, ""])("preserves Zurich feed decisions, recap boundaries and story slots with SCHEDULE_TIME_ZONE=%s", async value => {
  vi.stubEnv("SCHEDULE_TIME_ZONE", value);
  const { shouldRunNow, shouldRunSince } = await import("../../feeds/schedule.js");
  const { getZurichTime, getLatestScheduledFire } = await import("../../routes/digests.js");
  const { storySchedule, storySlot } = await import("../storyPolicy.js");
  const feed = { frequency: "daily", hour: 7 };
  const schedule = storySchedule(feed)!;
  expect(schedule.timezone).toBe("Europe/Zurich");

  for (const [instant, expectedHour, expectedFire, due] of [
    ["2026-03-28T06:00:00Z", 7, "2026-03-28T06:00:00Z", true],
    ["2026-03-29T04:59:00Z", 6, "2026-03-28T06:00:00Z", false],
    ["2026-03-29T05:00:00Z", 7, "2026-03-29T05:00:00Z", true],
    ["2026-10-25T06:00:00Z", 7, "2026-10-25T06:00:00Z", true],
  ] as const) {
    const now = new Date(instant);
    const lastFire = new Date(expectedFire);
    expect(getZurichTime(now).zurichHour).toBe(expectedHour);
    expect(shouldRunNow(feed, now)).toBe(due);
    expect(shouldRunSince(feed, now, lastFire)).toBe(false);
    expect(getLatestScheduledFire(now, { hour: 7, days: [] })?.fire).toEqual(lastFire);
    expect(storySlot(schedule, now)).toBe("Europe/Zurich:" + expectedFire.slice(0, 10) + "T7");
  }
});

it("uses New York civil dates across the spring gap and counts the autumn fold once", async () => {
  vi.stubEnv("SCHEDULE_TIME_ZONE", "America/New_York");
  const { getZurichTime, getLatestScheduledFire, getPeriodBounds } = await import("../../routes/digests.js");
  const { shouldRunSince } = await import("../../feeds/schedule.js");
  const { storySchedule, storySlot } = await import("../storyPolicy.js");

  expect(getZurichTime(new Date("2026-03-08T04:30:00Z"))).toEqual({
    zurichHour: 23, zurichOffsetStr: "-05:00", zurichDate: "2026-03-07", zurichDayIndex: 6,
  });
  const spring = new Date("2026-03-08T07:00:00Z");
  expect(getLatestScheduledFire(spring, { hour: 2, days: [] })?.fire).toEqual(spring);
  const bounds = getPeriodBounds("2026-03-08", 7, "morning", { evening: { enabled: false } });
  expect(bounds).toEqual({
    periodStart: new Date("2026-03-07T12:00:00Z"), periodEnd: new Date("2026-03-08T11:00:00Z"), lookbackHours: 23,
  });

  const first = new Date("2026-11-01T05:00:00Z");
  const second = new Date("2026-11-01T06:00:00Z");
  expect(getLatestScheduledFire(second, { hour: 1, days: [] })?.fire).toEqual(first);
  expect(shouldRunSince({ frequency: "hourly" }, first, new Date("2026-11-01T04:00:00Z"))).toBe(true);
  expect(shouldRunSince({ frequency: "hourly" }, second, first)).toBe(false);
  const hourly = storySchedule({ frequency: "hourly" })!;
  expect(storySlot(hourly, first)).toBe("America/New_York:2026-11-1T1");
  expect(storySlot(hourly, second)).toBe(storySlot(hourly, first));
  const saved = storySchedule({ frequency: "hourly", timezone: "Europe/Zurich" })!;
  expect(storySlot(saved, second)).toBe("Europe/Zurich:2026-11-1T7");
});

it.each(["Invalid/Zone", "+05:30", " "])("rejects invalid SCHEDULE_TIME_ZONE=%s before scheduling", async value => {
  vi.stubEnv("SCHEDULE_TIME_ZONE", value);
  await expect(import("../../feeds/schedule.js")).rejects.toThrow("Invalid deployment setting SCHEDULE_TIME_ZONE: expected an IANA time zone");
});
