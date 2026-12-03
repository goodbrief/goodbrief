import { describe, it, expect } from "vitest";
import { metricSchedule, metricDatasetDue, metricAutomaticResult } from "../metricSchedule.js";

const schedule = { frequency: "monthly", day_of_month: 5, hour: 7 };
const slot = new Date("2026-10-05T05:05:00Z");
const chart = { dataSource: "grounded_search" };
const success = "2026-09-08T13:00:00Z";
describe("per-chart scheduled metric updates", () => {
  it("runs the next monthly slot in Zurich and supports legacy state", () => {
    expect(metricDatasetDue(chart, schedule, new Date("2026-10-05T04:05:00Z"), success)).toBe(false);
    expect(metricDatasetDue(chart, schedule, slot, success)).toBe(true);
    expect(metricSchedule(JSON.stringify(schedule))).toEqual(schedule);
    expect(metricSchedule("daily")).toEqual({ frequency: "daily", hour: 7 });
  });
  it("does not rerun four successful charts when a fifth fails", () => {
    const datasets = Array.from({length: 5}, (_, i) => ({...chart, automaticSync: metricAutomaticResult(undefined, i === 4 ? "incomplete" : "unchanged", schedule, slot, slot)}));
    expect(datasets.map(d => metricDatasetDue(d, schedule, new Date("2026-10-05T06:05:00Z")))).toEqual([false,false,false,false,true]);
    expect(datasets.some(d => metricDatasetDue(d, schedule, new Date("2026-10-05T05:59:00Z")))).toBe(false);
  });
  it("backs off failures and caps at daily retries without abandoning them", () => {
    let previous: ReturnType<typeof metricAutomaticResult> | undefined;
    let now = slot;
    for (const hours of [1,2,4,8,16,24,24]) {
      const state = metricAutomaticResult(previous, "error", schedule, now, now);
      expect((Date.parse(state.nextRetryAt!) - now.getTime()) / 3600000).toBe(hours);
      expect(metricDatasetDue({...chart,automaticSync:state},schedule,new Date(Date.parse(state.nextRetryAt!)-1))).toBe(false);
      now = new Date(state.nextRetryAt!);
      expect(metricDatasetDue({...chart,automaticSync:state},schedule,now)).toBe(true);
      previous = state;
    }
  });
  it("resets retry count on success and starts all charts at the next slot", () => {
    const failed = metricAutomaticResult(undefined,"incomplete",schedule,slot,slot);
    const recovered = metricAutomaticResult(failed,"updated",schedule,new Date("2026-10-05T06:05:00Z"),new Date("2026-10-05T06:06:00Z"));
    expect(recovered.attempt).toBe(0);
    expect(recovered.nextRetryAt).toBeUndefined();
    expect(metricDatasetDue({...chart,automaticSync:recovered},schedule,new Date("2026-10-06T06:05:00Z"))).toBe(false);
    // Winter time: 07:00 Zurich = 06:00 UTC.
    expect(metricDatasetDue({...chart,automaticSync:recovered},schedule,new Date("2026-11-05T06:05:00Z"))).toBe(true);
    expect(metricAutomaticResult(failed,"error",schedule,new Date("2026-11-05T06:05:00Z"),new Date("2026-11-05T06:06:00Z")).attempt).toBe(1);
  });
  it("never automatically researches manual charts", () => {
    expect(metricDatasetDue({dataSource:"manual"},schedule,slot)).toBe(false);
  });
  it("a manual probe does not consume a scheduled run", () => {
    expect(metricDatasetDue({...chart,lastSync:{status:"unchanged",checkedAt:slot.toISOString()}},schedule,slot,success)).toBe(true);
  });
  it("waits from completion and records the starting schedule slot", () => {
    const completed = new Date("2026-10-05T05:15:00Z");
    const state = metricAutomaticResult(undefined,"error",schedule,slot,completed);
    expect(state.checkedAt).toBe(slot.toISOString());
    expect(state.nextRetryAt).toBe("2026-10-05T06:15:00.000Z");
  });
});
