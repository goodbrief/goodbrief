import { describe, expect, it, vi } from "vitest";
import type { UserPreferences } from "../lib/userPreferences.js";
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
      { key: "weather", enabled: false, widget_config: { locations: [] } },
      { key: "markets", enabled: false, widget_config: { tickers: [expected] } },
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
      { key: "weather", enabled: true, widget_config: { locations: all ? [place, { ...place, id: "second" }] : [place], forecastDays: 2 } },
      { key: "markets", enabled: true, widget_config: { tickers: all ? [saved, watched] : [watched], timeframe: "1w", timeframe2: "ytd" } },
    ]);
  });

  it.each([[], ["stale"], undefined].map(selection => ({ selection })))("keeps unmatched selections disabled", ({ selection }) => {
    expect(widgets({
      recap_extras: { morning: {
        stocks: { enabled: true, tickers: selection }, weather: { enabled: true, locations: selection },
      } },
      market_watchlist: { tickers: [watched] }, weather: { locations: [place] },
    })).toMatchObject([
      { key: "weather", enabled: false }, { key: "markets", enabled: false },
    ]);
  });

  it("keeps widgets inactive outside daily recaps even when selections match", () => {
    expect(widgets({
      recaps: { weekly: {} }, recap_extras: { weekly: extras },
      market_watchlist: { tickers: [watched] }, weather: { locations: [place] },
    }, {}, "weekly")).toMatchObject([
      { key: "weather", enabled: false }, { key: "markets", enabled: false },
    ]);
  });
});
