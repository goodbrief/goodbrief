import { expect, it } from "vitest";
import { scheduleTimeZone } from "../cloudResources.js";
import { userTimeZone } from "../scheduleTimeZone.js";
import { getLatestScheduledFire, getPeriodBounds, getZurichTime } from "../../routes/digests.js";
import { shouldRunNow } from "../../feeds/schedule.js";
import { metricDatasetDue } from "../metricSchedule.js";
import { storySchedule, storySlot } from "../storyPolicy.js";
import { spokenIntro } from "../tts.js";

const daily = { frequency: "daily", hour: 7, days: [] };
const legacyMetric = { frequency: "daily", hour: 7 };
const morningOnly = { evening: { enabled: false } };
const at = new Date("2026-03-08T04:30:00Z");

it("keeps installation recap decisions, windows, story slots, metric checks and spoken dates for missing or cleared preferences", () => {
  for (const prefs of [{}, { time_zone: null }, { time_zone: "" }]) {
    const zone = userTimeZone(prefs, scheduleTimeZone);
    expect(zone).toBe(scheduleTimeZone);
    expect(getZurichTime(at, zone)).toEqual(getZurichTime(at));
    expect(getLatestScheduledFire(at, daily, zone)).toEqual(getLatestScheduledFire(at, daily));
    for (const type of ["morning", "evening", "weekly"]) {
      expect(getPeriodBounds("2026-03-08", 7, type, {}, zone)).toEqual(getPeriodBounds("2026-03-08", 7, type, {}));
    }
    expect(storySlot(storySchedule(legacyMetric, zone)!, at)).toBe(storySlot(storySchedule(legacyMetric)!, at));
    expect(metricDatasetDue({}, legacyMetric, at, at, zone)).toBe(metricDatasetDue({}, legacyMetric, at, at));
    expect(spokenIntro("morning", at, zone)).toBe("Here is your morning briefing for Sunday, March 8.");
  }
});

it.each([
  ["America/New_York", "2026-03-07", "2026-03-07T12:00:00Z", "Saturday, March 7"],
  ["Asia/Tokyo", "2026-03-08", "2026-03-07T22:00:00Z", "Sunday, March 8"],
])("uses the owner's %s zone for delivery, windows, metrics and audio", (pref, day, end, spoken) => {
  const zone = userTimeZone({ time_zone: pref }, scheduleTimeZone);
  const fire = new Date(end);
  expect(getLatestScheduledFire(at, daily, zone)).toMatchObject({ date: day, fire });
  const bounds = getPeriodBounds(day, 7, "morning", morningOnly, zone);
  expect(bounds.periodEnd).toEqual(fire);
  expect(bounds.periodStart.getTime()).toBe(fire.getTime() - 86400000);
  const story = storySchedule(legacyMetric, zone)!;
  expect(storySlot(story, at)).toBe(`${zone}:${day}T7`);
  expect(metricDatasetDue({}, legacyMetric, at, new Date(+fire - 1), zone)).toBe(true);
  expect(metricDatasetDue({}, legacyMetric, at, fire, zone)).toBe(false);
  expect(storySchedule({ ...legacyMetric, timezone: "UTC" }, zone)?.timezone).toBe("UTC");
  expect(spokenIntro("morning", at, zone)).toBe(`Here is your morning briefing for ${spoken}.`);
});

it.each([
  ["America/New_York", "2026-03-08", 2, "2026-03-08T07:00:00Z", 23],
  ["America/New_York", "2026-11-01", 1, "2026-11-01T05:00:00Z", 25],
  ["Europe/Zurich", "2026-03-29", 2, "2026-03-29T01:00:00Z", 23],
  ["Europe/Zurich", "2026-10-25", 2, "2026-10-25T00:00:00Z", 25],
] as const)("resolves one daily fire and the correct cutoff in %s on %s", (zone, day, hour, instant, hours) => {
  const first = new Date(instant);
  const schedule = { hour, days: [] };
  expect(getLatestScheduledFire(new Date(+first - 1), schedule, zone)?.date).not.toBe(day);
  for (const minutes of [0, 30, 60, 90]) {
    const tick = new Date(+first + minutes * 60000);
    expect(getLatestScheduledFire(tick, schedule, zone)).toMatchObject({ date: day, fire: first });
    expect(storySlot(storySchedule({ frequency: "daily", hour }, zone)!, tick)).toBe(`${zone}:${day}T${hour}`);
  }
  const bounds = getPeriodBounds(day, 7, "morning", morningOnly, zone);
  expect((+bounds.periodEnd - +bounds.periodStart) / 3600000).toBe(hours);
  expect(bounds.lookbackHours).toBe(hours);
});

it.each([
  ["America/New_York", "2026-03-09T04:10Z", "2026-03-07T12:00Z", "2026-03-08T11:00Z"],
  ["Europe/Zurich", "2026-03-29T22:10Z", "2026-03-28T06:00Z", "2026-03-29T05:00Z"],
])("catches up yesterday's personal metric slot at local midnight after a DST gap in %s", (zone, now, old, latest) => {
  expect(metricDatasetDue({}, legacyMetric, new Date(now), old, zone)).toBe(true);
  expect(metricDatasetDue({}, legacyMetric, new Date(now), latest, zone)).toBe(false);
});

it("keeps the feed polling clock at the installation zone while an owner's checks shift", () => {
  const tick = new Date("2026-01-04T06:00:00Z");
  expect(shouldRunNow(legacyMetric, tick)).toBe(true);
  for (const zone of ["America/New_York", "Asia/Tokyo"]) {
    expect(getZurichTime(tick, userTimeZone({ time_zone: zone }, scheduleTimeZone)).zurichHour).not.toBe(7);
    expect(shouldRunNow(legacyMetric, tick)).toBe(true);
  }
});
