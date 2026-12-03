import { describe, expect, it } from "vitest";
import { metricEnrichSchedule } from "./metricSchedule";

describe("metricEnrichSchedule", () => {
  it("does not turn a quarterly metric into a daily search", () => {
    expect(metricEnrichSchedule("quarterly")).toEqual({
      frequency: "monthly",
      monthly_type: "day_of_month",
      day_of_month: 5,
      month_interval: 3,
      hour: 5,
    });
  });

  it("checks unknown publication cadences weekly, not daily", () => {
    expect(metricEnrichSchedule("as_available")).toEqual({ frequency: "weekly", day_of_week: 1, hour: 5 });
  });

  it("represents annual checks as a real annual schedule", () => {
    expect(metricEnrichSchedule("annually").month_interval).toBe(12);
  });
});
