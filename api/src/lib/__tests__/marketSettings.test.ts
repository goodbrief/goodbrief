import { describe, expect, it } from "vitest";
import { marketWatchlistError } from "../marketSettings.js";
const ticker = { symbol: "^GSPC", label: "S&P 500", type: "index" };
describe("persisted market policy validation", () => {
  it.each([{}, { offHoursMode: "auto" }, { offHoursMode: "off" }, { offHoursMode: "custom", futuresSymbol: "ES=F" }])(
    "accepts legacy and explicit settings without a preference migration", settings => {
      expect(marketWatchlistError({ tickers: [{ ...ticker, ...settings }], timeframe: "1d", showMinMax: false })).toBeNull();
    });
  it.each([null, [], { tickers: null }, { tickers: Array(51).fill(ticker) }, { tickers: [ticker, ticker] },
    { tickers: [{ ...ticker, offHoursMode: "custom" }] }, { tickers: [{ ...ticker, offHoursMode: "custom", futuresSymbol: "^gspc" }] },
    { tickers: [{ ...ticker, offHoursMode: true }] }, { tickers: [{ ...ticker, offHoursMode: "custom", futuresSymbol: "https://internal/" }] }])(
    "rejects malformed preference payloads", value => expect(marketWatchlistError(value)).toBeTruthy());
});
