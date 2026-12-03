import { describe, expect, it } from "vitest";
import { polymarketChartDomain, rankPolymarketMarkets } from "./polymarketChart";

describe("rankPolymarketMarkets", () => {
  it("puts open markets first, then ranks by probability and volume", () => {
    const ranked = rankPolymarketMarkets([
      { market_id: "closed", yes_price: 1, volume_total: 100, closed: true },
      { market_id: "low", yes_price: 0.1, volume_total: 100, closed: false },
      { market_id: "high", yes_price: 0.2, volume_total: 50, closed: false },
      { market_id: "high-volume", yes_price: 0.2, volume_total: 500, closed: false },
    ]);
    expect(ranked.map((market) => market.market_id)).toEqual(["high-volume", "high", "low", "closed"]);
  });
});

describe("polymarketChartDomain", () => {
  it("zooms low-probability charts while retaining headroom", () => {
    expect(polymarketChartDomain([{ a: 12, b: 7 }, { a: 14, b: 6 }], ["a", "b"]))
      .toEqual([0, 20]);
  });

  it("keeps the domain within probability bounds", () => {
    expect(polymarketChartDomain([{ a: 0 }], ["a"])).toEqual([0, 5]);
    expect(polymarketChartDomain([{ a: 99 }], ["a"])).toEqual([0, 100]);
  });
});
