import {describe, expect, it} from "vitest";
import type {UserPreferences} from "../lib/userPreferences.js";
import {DEFAULT_PROMPTS} from "../lib/prompts.js";
import {planLegacy, legacyPrompt} from "./legacyImport.js";
import {composeRecapPrompt} from "./compose.js";

describe("unseeded import matches effective legacy generation settings", () => {
  const defaults = {enabled: true, email_enabled: false, period_mode: "default", deduplicate: false};
  const cases: [string, UserPreferences, object, object][] = [
    ["empty", {}, {}, {}],
    ["partial", {recaps: {morning: {schedule: {hour: 9, days: [1, 3]}}}}, {schedule: {hour: 9, days: [1, 3]}}, {}],
    ["disabled", {recaps: {morning: {enabled: false}, evening: {enabled: false}}}, {enabled: false}, {enabled: false}],
    ["independent delivery", {recaps: {morning: {emailEnabled: true}, evening: {emailEnabled: false}}}, {email_enabled: true}, {}],
    ["partial window", {recaps: {evening: {periodMode: "since_last_run", deduplicate: true}}}, {}, {period_mode: "since_last_run", deduplicate: true}],
    ["unrecognized and reserved keys", {recaps: {unknown: {enabled: true, schedule: {hour: 9, days: []}}, custom: {isCustom: true}}}, {}, {}],
  ];
  it.each(cases)("%s", (_label, prefs, morning, evening) => {
    expect(planLegacy(prefs, []).map(p => p.edition)).toMatchObject([
      {key: "morning", ...defaults, schedule: {hour: 7, days: []}, ...morning},
      {key: "evening", ...defaults, schedule: {hour: 17, days: []}, ...evening},
    ]);
  });

  it.each([undefined, "  Saved editorial instructions.  "])("preserves complete default and overridden prompts", customPrompt => {
    const prefs = {recaps: {morning: {customPrompt}}};
    const [plan] = planLegacy(prefs, []);
    expect(plan.modules.find(m => m.key === "main")?.prompt_snippet).toBe(customPrompt?.trim() || DEFAULT_PROMPTS.morning);
    for (const pool of [[{feed_type: "rss"}], [{feed_type: "youtube", ai_summary: "Complete"}]]) {
      expect(composeRecapPrompt(plan.edition, plan.modules, pool).system).toBe(legacyPrompt("morning", prefs, pool));
    }
  });

  it.each([undefined, {hour: 11, days: [2]}])("keeps the custom schedule optional", schedule => {
    const plan = planLegacy({recaps: {weekly: {isCustom: true, label: "Weekly", schedule, customPrompt: "Weekly focus"}}}, [])[2];
    expect(plan.edition).toMatchObject({key: "weekly", label: "Weekly", enabled: true, schedule: schedule ?? null, email_enabled: false});
    expect(plan.modules.find(m => m.key === "main").prompt_snippet).toBe("Weekly focus");
  });

  it("keeps a saved one-off prompt and model available without scheduling it", () => {
    const plan = planLegacy({recaps: {custom: {customPrompt: "Sample focus", emailEnabled: true}},
      model_preferences: {custom: "sample-model"}}, []).find(p => p.edition.key === "custom");
    expect(plan.edition).toMatchObject({enabled: false, schedule: null, email_enabled: false, model: "sample-model"});
    expect(composeRecapPrompt(plan.edition, plan.modules, [{feed_type: "rss"}]).system).toContain("Sample focus");
    expect(composeRecapPrompt(plan.edition, plan.modules, [{feed_type: "rss"}], {focusPrompt: "Explicit focus"}).system).toContain("Explicit focus");
  });

  it("includes no empty-slot output for a default unseeded edition", () => {
    const [plan] = planLegacy({}, []);
    expect(composeRecapPrompt(plan.edition, plan.modules, []).modulesUsed).toEqual([]);
  });

  it.each([false, true])("uses sidebar lists only for enabled daily extras (%s)", enabled => {
    const prefs: UserPreferences = {
      weather: {locations: [{id: "sample", city: "Sample", lat: 0, lon: 0}]},
      market_watchlist: {tickers: [{symbol: "SAMPLE", label: "Sample"}]},
      recap_extras: enabled ? {morning: {weather: {enabled, locations: "all"}, stocks: {enabled, tickers: "all"}}} : {},
    };
    const [morning, evening] = planLegacy(prefs, []);
    const widgets = morning.modules.filter(m => m.kind === "data_widget" && m.enabled);
    expect(widgets.map(m => m.renderer)).toEqual(enabled ? ["weather", "markets"] : []);
    expect(evening.modules.some(m => m.kind === "data_widget")).toBe(false);
  });
});
