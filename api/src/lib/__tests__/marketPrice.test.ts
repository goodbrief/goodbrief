import { describe, expect, it } from "vitest";
import { formatMarketPrice } from "../marketPrice.js";

describe("recap price units and precision", () => {
  it.each([
    [25253.14, "USD", "^IXIC", undefined, "25,253.14"],
    [25253.14, "USD", "INDEX", "INDEX", "25,253.14"],
    [0.9202, "CHF", "EURCHF=X", undefined, "0.9202"],
    [1.2188, "USD", "CHFUSD=X", undefined, "1.2188"],
    [28010.25, "USD", "NQ=F", "FUTURE", "$28,010.25"],
    [74244.49, "USD", "BTC-USD", undefined, "$74,244.49"],
    [7.3, "USD", "SMALL", undefined, "$7.30"],
    [156.35, "EUR", "ETF", undefined, "€156.35"],
    [123.4, "GBp", "UK.L", undefined, "123.40 GBp"],
  ])("formats %s %s %s without confusing points, rates and money", (price, currency, symbol, instrumentType, expected) => {
    expect(formatMarketPrice(price as number, currency as string, symbol as string, instrumentType as string | undefined)).toBe(expected);
  });
  it("does not invent a price for non-finite data", () => expect(formatMarketPrice(NaN, "USD", "AAPL")).toBe("—"));
});
