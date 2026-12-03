import { describe, it, expect } from "vitest";
import { metricDatasets, metricDataset, validateDataset, validateDatasetCollection, cleanDataset } from "../metricDatasets.js";

const chart = { key: "china", title: "MIIT compute", unit: "EFLOPS", definition: "Reported intelligent compute", geography: "China", preferredSources: "MIIT", frequency: "monthly", valueType: "absolute", directionGoal: "neutral", dataSource: "grounded_search", dimensions: ["China"] };
describe("metric dataset isolation", () => {
  it("maps legacy configurations to main", () => {
    expect(metricDatasets({ unit: "GW" })).toEqual([{ unit: "GW", key: "main" }]);
  });
  it("keeps units and definitions isolated", () => {
    const cfg = { unit: "GW", datasets: [chart] };
    expect(metricDataset(cfg,"main").unit).toBe("GW");
    expect(metricDataset(cfg,"china").unit).toBe("EFLOPS");
    expect(metricDataset(cfg,"missing")).toBeUndefined();
    expect(metricDataset(cfg,"main").datasets).toBeUndefined();
  });
  it("does not accept duplicate or reserved keys", () => {
    expect(validateDatasetCollection({ datasets: [chart,chart] })).toBeTruthy();
    expect(validateDatasetCollection({ datasets: [{ ...chart,key: "main" }] })).toBeTruthy();
  });
  it("bounds chart count and rejects unregistered sources", () => {
    expect(validateDatasetCollection({ datasets: Array(8).fill(chart) })).toBeTruthy();
    expect(validateDataset({ ...chart,dataSource: "arbitrary" })).toBeTruthy();
    expect(validateDataset({ ...chart,dimensions: ["China","China"] })).toBeTruthy();
  });
  it("permits manual and explicit CSV sources", () => {
    expect(validateDataset(chart)).toBeNull();
    expect(validateDataset({ ...chart,dataSource: "manual" })).toBeNull();
    expect(validateDataset({ ...chart,dataSource: "epoch_ai_it_power" })).toBeNull();
  });
  it("strips nested configuration and caller supplied completion state", () => {
    const clean = cleanDataset({ ...chart,datasets: [chart],lastSync: { status: "ok" },user_id: "other" },"china");
    expect(clean.datasets).toBeUndefined(); expect(clean.lastSync).toBeUndefined(); expect(clean.user_id).toBeUndefined();
    expect(clean.key).toBe("china");
  });
});
