import { describe, it, expect } from "vitest";
import { shouldRunNow, shouldRunSince, zurichClock } from "../schedule.js";

// All instants below are summer (CEST = UTC+2): 06:00Z == 08:00 Zurich.
const Z8 = (day: string) => new Date(`${day}T06:00:00Z`); // 08:00 Zurich
const Z9 = (day: string) => new Date(`${day}T07:00:00Z`); // 09:00 Zurich

describe("zurichClock", () => {
  it("converts UTC instants to Zurich wall-clock", () => {
    const c = zurichClock(new Date("2026-06-12T06:00:00Z"));
    expect(c.hour).toBe(8);
    expect(c.dayOfWeek).toBe(5); // 2026-06-12 is a Friday
    expect(c.dayOfMonth).toBe(12);
    expect(c.month).toBe(5); // June (0-based)
  });
});

describe("shouldRunSince", () => {
  it("keeps a failed daily slot due on later hourly ticks", () => {
    const now = Z9("2026-06-12");
    expect(shouldRunSince({ frequency: "daily", hour: 8 }, now, "2026-06-11T06:05:00Z")).toBe(true);
    expect(shouldRunSince({ frequency: "daily", hour: 8 }, now, "2026-06-12T06:05:00Z")).toBe(false);
  });

  it("catches up the previous slot when no successful run exists", () => {
    const beforeEight = new Date("2026-06-12T05:00:00Z"); // 07:00 Zurich
    expect(shouldRunSince({ frequency: "daily", hour: 8 }, beforeEight, null)).toBe(true);
  });

  it("keeps a missed weekly slot due until one succeeds", () => {
    const tuesday = Z9("2026-06-16");
    expect(shouldRunSince({ frequency: "weekly", hour: 8, day_of_week: 1 }, tuesday, "2026-06-08T06:00:00Z")).toBe(true);
    expect(shouldRunSince({ frequency: "weekly", hour: 8, day_of_week: 1 }, tuesday, "2026-06-15T06:05:00Z")).toBe(false);
  });
});

describe("shouldRunNow", () => {
  it("hourly always runs", () => {
    expect(shouldRunNow({ frequency: "hourly" }, Z9("2026-06-12"))).toBe(true);
  });

  it("daily runs only at the target hour (default 8)", () => {
    expect(shouldRunNow({ frequency: "daily" }, Z8("2026-06-12"))).toBe(true);
    expect(shouldRunNow({ frequency: "daily" }, Z9("2026-06-12"))).toBe(false);
    expect(shouldRunNow({ frequency: "daily", hour: 9 }, Z9("2026-06-12"))).toBe(true);
  });

  it("weekly needs hour AND weekday", () => {
    // 2026-06-15 is a Monday (dow 1, the default)
    expect(shouldRunNow({ frequency: "weekly" }, Z8("2026-06-15"))).toBe(true);
    expect(shouldRunNow({ frequency: "weekly" }, Z8("2026-06-12"))).toBe(false); // Friday
    expect(shouldRunNow({ frequency: "weekly", day_of_week: 5 }, Z8("2026-06-12"))).toBe(true);
  });

  it("every_x_days anchors on reference_date", () => {
    const cfg = { frequency: "every_x_days", every_x_days: 3, reference_date: "2026-06-06" };
    expect(shouldRunNow(cfg, Z8("2026-06-12"))).toBe(true); // day 6 → 6 % 3 === 0
    expect(shouldRunNow(cfg, Z8("2026-06-11"))).toBe(false); // day 5
    expect(shouldRunNow(cfg, Z9("2026-06-12"))).toBe(false); // right day, wrong hour
  });

  it("monthly day_of_month", () => {
    const cfg = { frequency: "monthly", day_of_month: 12 };
    expect(shouldRunNow(cfg, Z8("2026-06-12"))).toBe(true);
    expect(shouldRunNow(cfg, Z8("2026-06-13"))).toBe(false);
  });

  it("monthly week_ordinal — 2nd Friday", () => {
    const cfg = { frequency: "monthly", monthly_type: "week_ordinal", week_ordinal: 2, monthly_day_of_week: 5 };
    expect(shouldRunNow(cfg, Z8("2026-06-12"))).toBe(true); // 2nd Friday of June 2026
    expect(shouldRunNow(cfg, Z8("2026-06-05"))).toBe(false); // 1st Friday
  });

  it("monthly week_ordinal -1 — last Saturday", () => {
    const cfg = { frequency: "monthly", monthly_type: "week_ordinal", week_ordinal: -1, monthly_day_of_week: 6 };
    expect(shouldRunNow(cfg, Z8("2026-06-27"))).toBe(true); // last Saturday of June 2026
    expect(shouldRunNow(cfg, Z8("2026-06-20"))).toBe(false); // a Saturday, not the last
  });

  it("unknown frequency runs (pre-split behavior)", () => {
    expect(shouldRunNow({ frequency: "fortnightly" }, Z9("2026-06-12"))).toBe(true);
  });
});
