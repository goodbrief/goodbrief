import { describe, expect, it, vi } from "vitest";
import type { UserPreferences } from "../lib/userPreferences.js";
import { resolveWidgetSelection, widgetSelectionForEdit } from "./widgetSelection.js";
import { planLegacy } from "./legacyImport.js";
import type { LegacySeed } from "./types.js";

vi.mock("../adapters/registry.js", async importOriginal => ({
  ...await importOriginal<typeof import("../adapters/registry.js")>(),
  defaultTickers: [{ symbol: "ADP", label: "Adapter" }],
}));

const saved = { symbol: "SAV", label: "Saved" };
const seeded = { symbol: "SED", label: "Seed" };
const watched = { symbol: "SMP", label: "Sample", offHoursMode: "off" } as const;
const place = { id: "sample", city: "Sample", lat: 0, lon: 0 };
const extras = {
  stocks: { enabled: true, tickers: "all" },
  weather: { enabled: true, locations: "all" },
} as const;

function widgets(prefs: UserPreferences, seed?: LegacySeed, edition = "morning") {
  const plan = planLegacy({ recap_extras: { morning: extras }, ...prefs }, [], seed)
    .find(plan => plan.edition.key === edition)!;
  return plan.modules.filter(module => module.kind === "data_widget");
}

describe("legacy widget import", () => {
  it.each([
    { prefs: { market_tickers: [saved] }, seed: { tickers: [seeded] }, expected: saved },
    { prefs: { market_watchlist: { tickers: [] }, market_tickers: [] }, seed: { tickers: [seeded] }, expected: seeded },
    { prefs: {}, seed: {}, expected: { symbol: "ADP", label: "Adapter" } },
  ])("prefills markets without enabling a new recap block", ({ prefs, seed, expected }) => {
    expect(widgets(prefs, seed)).toMatchObject([
      { key: "weather", placement: "after_body", enabled: false, widget_config: { locations: [] } },
      { key: "markets", placement: "after_body", enabled: false, widget_config: { tickers: [expected] } },
    ]);
  });

  it.each([{ selection: "all" as const }, { selection: ["SMP", "sample"] }])("enables selected daily widgets and keeps their settings", ({ selection }) => {
    const recap_extras = { evening: {
      stocks: { enabled: true, tickers: selection, timeframe: "1w", timeframe2: "ytd" },
      weather: { enabled: true, locations: selection, forecastDays: 2 },
    } };
    const all = selection === "all";
    expect(widgets({
      recap_extras, market_watchlist: { tickers: [saved, watched] }, market_tickers: [seeded],
      weather: { locations: [place, { ...place, id: "second" }] },
    }, {}, "evening")).toMatchObject([
      { key: "weather", placement: "after_body", enabled: true, widget_config: { selection: all ? "shared" : "explicit", locations: all ? [place, { ...place, id: "second" }] : [place], forecastDays: 2 } },
      { key: "markets", placement: "after_body", enabled: true, widget_config: { selection: all ? "shared" : "explicit", tickers: all ? [saved, watched] : [watched], timeframe: "1w", timeframe2: "ytd" } },
    ]);
  });

  it.each([[], ["stale"], undefined].map(selection => ({ selection })))("keeps unmatched selections disabled", ({ selection }) => {
    expect(widgets({
      recap_extras: { morning: {
        stocks: { enabled: true, tickers: selection }, weather: { enabled: true, locations: selection },
      } },
      market_watchlist: { tickers: [watched] }, weather: { locations: [place] },
    })).toMatchObject([
      { key: "weather", placement: "after_body", enabled: false }, { key: "markets", placement: "after_body", enabled: false },
    ]);
  });

  it("keeps widgets inactive outside daily recaps even when selections match", () => {
    expect(widgets({
      recaps: { weekly: {isCustom: true} }, recap_extras: { weekly: extras },
      market_watchlist: { tickers: [watched] }, weather: { locations: [place] },
    }, {}, "weekly")).toMatchObject([
      { key: "weather", placement: "after_body", enabled: false }, { key: "markets", placement: "after_body", enabled: false },
    ]);
  });
});

describe("edition widget selection", () => {
  it("preserves an explicit list even when it matched every entry at import", () => {
    const [weather, markets] = widgets({
      recap_extras: { morning: {
        weather: { enabled: true, locations: [place.id] },
        stocks: { enabled: true, tickers: [watched.symbol] },
      } },
      weather: { locations: [place] }, market_watchlist: { tickers: [watched] },
    });
    expect(resolveWidgetSelection("weather", weather.widget_config, {})).toMatchObject({ selection: "explicit", locations: [place] });
    expect(resolveWidgetSelection("markets", markets.widget_config, {})).toMatchObject({ selection: "explicit", tickers: [watched] });
  });

  it("lets an editor clear an edition list or return it to shared", () => {
    const [weather] = widgets({ weather: { locations: [place] } });
    const cleared = widgetSelectionForEdit({ ...weather, widget_config: { ...weather.widget_config, locations: [] } }, weather);
    const prefs = { weather: { locations: [place] } };
    expect(resolveWidgetSelection("weather", cleared.widget_config, prefs)).toMatchObject({ selection: "explicit", locations: [] });
    const shared = widgetSelectionForEdit({ ...cleared, widget_config: { ...cleared.widget_config, selection: "shared" } }, cleared);
    expect(resolveWidgetSelection("weather", shared.widget_config, prefs)).toMatchObject({ selection: "shared", locations: [place] });
  });
});
