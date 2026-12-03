import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchMarketQuote, validateMarketFuture } from "../marketQuotes.js";

const epoch = (value: string) => Date.parse(value) / 1000;
const now = epoch("2026-11-10T13:00:00Z");
const regular = { start: epoch("2026-11-10T14:30:00Z"), end: epoch("2026-11-10T21:00:00Z") };
function cash(symbol = "AAPL", instrumentType = "EQUITY") {
  return { meta: { symbol, instrumentType, regularMarketPrice: 100, previousClose: 90,
    chartPreviousClose: 90, currency: "USD", regularMarketTime: epoch("2026-11-09T21:00:00Z"),
    hasPrePostMarketData: true, currentTradingPeriod: {
      regular, pre: { start: epoch("2026-11-10T09:00:00Z"), end: regular.start },
      post: { start: regular.end, end: epoch("2026-11-11T01:00:00Z") } } },
    timestamp: [now - 600, now - 300], indicators: { quote: [{ close: [95, 100] }] } };
}
function future(symbol = "ES=F") {
  return { meta: { ...cash(symbol, "FUTURE").meta, regularMarketPrice: 6100, previousClose: 6000,
    chartPreviousClose: 6000, regularMarketTime: now - 600,
    currentTradingPeriod: { regular: { start: now - 3600, end: now + 8 * 3600 } } } };
}
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
describe("regular vs off-hours market data", () => {
  it("keeps the original cash quote and uses the futures contract's OWN previous close", async () => {
    const read = vi.fn(async symbol => symbol === "^GSPC" ? cash(symbol, "INDEX") : future());
    const q = await fetchMarketQuote("^GSPC", "1d", { read, now });
    expect(q).toMatchObject({ symbol: "^GSPC", price: 100, currency: "USD",
      offHours: { kind: "futures", symbol: "ES=F", price: 6100, asOf: now - 600 } });
    expect(q.change).toBeCloseTo(100 / 90 * 100 - 100);
    expect(q.offHours?.change).toBeCloseTo(6100 / 6000 * 100 - 100);
    expect(q.offHours?.expiresAt).toBe((now - 600 + 45 * 60) * 1000);
    expect(read).toHaveBeenLastCalledWith("ES=F", "1d", false);
  });
  it("labels Nasdaq-100 as a proxy for the Composite, not an exact contract", async () => {
    const read = vi.fn(async symbol => symbol === "^IXIC" ? cash(symbol, "INDEX") : future("NQ=F"));
    const q = await fetchMarketQuote("^IXIC", "1d", { read, now });
    expect(q.symbol).toBe("^IXIC");
    expect(q.offHours).toMatchObject({ symbol: "NQ=F", label: "Nasdaq-100 futures", proxy: true });
  });
  it.each(["EQUITY", "ETF"])("uses fresh %s pre-market points vs the last regular close", async type => {
    const base = cash("SPY", type);
    const extended = { ...base, timestamp: [now - 600, now - 300, now],
      indicators: { quote: [{ close: [101, null, 102] }] } };
    const read = vi.fn(async (_symbol, _tf, include) => include ? extended : base);
    const q = await fetchMarketQuote("SPY", "1d", { read, now });
    expect(q.price).toBe(100);
    expect(q.offHours).toMatchObject({ kind: "pre", price: 102, asOf: now, expiresAt: (now + 45 * 60) * 1000 });
    expect(q.offHours?.change).toBeCloseTo(2);
    expect(read).toHaveBeenLastCalledWith("SPY", "1d", true);
  });
  it("supports after-hours and respects provider early-close sessions", async () => {
    const base = cash();
    base.meta.currentTradingPeriod.regular = { start: now - 3600, end: now - 900 };
    base.meta.currentTradingPeriod.pre.end = now - 3600;
    base.meta.currentTradingPeriod.post = { start: now - 900, end: now + 3600 };
    base.meta.regularMarketTime = now - 900;
    const extended = { ...base, timestamp: [now - 300], indicators: { quote: [{ close: [103] }] } };
    const read = vi.fn(async (_s, _tf, include) => include ? extended : base);
    const q = await fetchMarketQuote("AAPL", "1d", { read, now });
    expect(q.offHours).toMatchObject({ kind: "post", price: 103 });
    expect(q.offHours?.change).toBeCloseTo(3);
  });
  it("does not show off-hours while the provider says the cash market is open (DST-safe)", async () => {
    const base = cash("^GSPC", "INDEX");
    base.meta.currentTradingPeriod.regular = { start: now - 60, end: now + 3600 };
    const read = vi.fn(async () => base);
    expect((await fetchMarketQuote("^GSPC", "1d", { read, now })).offHours).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(1);
  });
  it.each(["^SSMI", "EURUSD=X", "BTC-USD", "ES=F"])("does not invent a futures mapping for %s", async symbol => {
    const base = cash(symbol, symbol.startsWith("^") ? "INDEX" : "OTHER");
    const read = vi.fn(async () => base);
    expect((await fetchMarketQuote(symbol, "1d", { read, now })).offHours).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(1);
  });
  it.each(["1w", "ytd", "5y"] as const)("keeps %s unchanged and never reads off-hours data", async tf => {
    const read = vi.fn(async () => cash("^GSPC", "INDEX"));
    const q = await fetchMarketQuote("^GSPC", tf, { read, now });
    expect(q.offHours).toBeUndefined(); expect(read).toHaveBeenCalledTimes(1);
    expect(q.change).toBeCloseTo(100 / 95 * 100 - 100);
  });
  it("lets recap consumers explicitly retain regular-session 1D data", async () => {
    const read = vi.fn(async () => cash());
    expect((await fetchMarketQuote("AAPL", "1d", { read, now, offHours: false })).offHours).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(1);
  });
  it.each(["stale", "future timestamp", "closed", "not newer", "wrong instrument", "bad baseline"])(
    "rejects a %s futures candidate without losing cash data", async mode => {
      const candidate = future();
      if (mode === "stale") candidate.meta.regularMarketTime = now - 46 * 60;
      if (mode === "future timestamp") candidate.meta.regularMarketTime = now + 1;
      if (mode === "closed") candidate.meta.currentTradingPeriod.regular.end = now - 1;
      if (mode === "not newer") candidate.meta.regularMarketTime = epoch("2026-11-09T20:00:00Z");
      if (mode === "wrong instrument") candidate.meta.instrumentType = "ETF";
      if (mode === "bad baseline") candidate.meta.previousClose = 0;
      const read = vi.fn(async symbol => symbol === "^GSPC" ? cash(symbol, "INDEX") : candidate);
      const q = await fetchMarketQuote("^GSPC", "1d", { read, now });
      expect(q.price).toBe(100); expect(q.offHours).toBeUndefined();
    });
  it("ignores missing, stale, invalid and regular-session points in extended data", async () => {
    const base = cash();
    const extended = { ...base, timestamp: [now - 4000, regular.start, now, now + 1],
      indicators: { quote: [{ close: [102, 103, null, 105] }] } };
    const read = vi.fn(async (_s, _tf, include) => include ? extended : base);
    expect((await fetchMarketQuote("AAPL", "1d", { read, now })).offHours).toBeUndefined();
  });
  it("requires session metadata and does not turn unknown timing into off-hours", async () => {
    const base = cash(); delete base.meta.currentTradingPeriod;
    const read = vi.fn(async () => base);
    expect((await fetchMarketQuote("AAPL", "1d", { read, now })).offHours).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(1);
  });
  it("falls back cleanly on optional provider failure", async () => {
    const read = vi.fn(async (_s, _tf, include) => { if (include) throw new Error("Provider down"); return cash(); });
    const q = await fetchMarketQuote("AAPL", "1d", { read, now });
    expect(q.price).toBe(100); expect(q.offHours).toBeUndefined();
  });
  it("never returns NaN/Infinity when the cash baseline is missing or zero", async () => {
    const base = cash(); base.meta.chartPreviousClose = 0;
    const q = await fetchMarketQuote("AAPL", "1d", { read: async () => base, offHours: false, now });
    expect(q.change).toBeNull(); expect(q.minChange).toBeNull(); expect(q.maxChange).toBeNull();
  });
  it("rejects URL-like or malformed symbols before any network read", async () => {
    const read = vi.fn();
    await expect(fetchMarketQuote("https://internal/", "1d", { read })).rejects.toThrow("Invalid market symbol");
    await expect(fetchMarketQuote("BAD\\symbol", "1d", { read })).rejects.toThrow("Invalid market symbol");
    expect(read).not.toHaveBeenCalled();
  });
  it("coalesces provider requests and refreshes the bounded cache after one minute", async () => {
    vi.useFakeTimers(); vi.setSystemTime(now * 1000);
    const fetch = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) =>
      ({ ok: true, json: async () => ({ chart: { result: [cash("CACHE1")] } }) }));
    vi.stubGlobal("fetch", fetch);
    await Promise.all([fetchMarketQuote("CACHE1", "5y"), fetchMarketQuote("CACHE1", "5y")]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toContain("includePrePost=false");
    await vi.advanceTimersByTimeAsync(60_001);
    await fetchMarketQuote("CACHE1", "5y"); expect(fetch).toHaveBeenCalledTimes(2);
  });
  it.each(["^GSPC", "AAPL"])("Off avoids optional provider reads for %s", async symbol => {
    const read = vi.fn(async () => cash(symbol, symbol[0] === "^" ? "INDEX" : "EQUITY"));
    const q = await fetchMarketQuote(symbol, "1d", { read, now, offHoursMode: "off" });
    expect(q.price).toBe(100); expect(q.offHours).toBeUndefined(); expect(read).toHaveBeenCalledTimes(1);
  });
  it("offers automatic mapping information even during regular trading or on longer timeframes", async () => {
    const base = cash("^IXIC", "INDEX"); base.meta.currentTradingPeriod.regular = { start: now - 100, end: now + 100 };
    const q = await fetchMarketQuote("^IXIC", "ytd", { read: async () => base, now });
    expect(q.automaticOffHours).toBe("Nasdaq-100 futures (NQ=F) · proxy");
    expect(q.offHours).toBeUndefined();
  });
  it("uses a custom future for an unmapped index without claiming an exact pairing", async () => {
    const read = vi.fn(async symbol => symbol === "^TEST" ? cash(symbol, "INDEX") : future("TEST=F"));
    const q = await fetchMarketQuote("^TEST", "1d", { read, now, offHoursMode: "custom", futuresSymbol: "test=f" });
    expect(q.offHours).toMatchObject({ kind: "futures", symbol: "TEST=F", proxy: true, proxyFor: "^TEST" });
    expect(q.automaticOffHours).toBe("No automatic off-hours source available");
    expect(q.offHours?.change).toBeCloseTo(6100 / 6000 * 100 - 100);
  });
  it.each(["ETF", "wrong symbol", "stale", "closed", "unavailable"])("retains cash when a custom candidate is %s", async mode => {
    const read = vi.fn(async symbol => {
      if (symbol === "^TEST") return cash(symbol, "INDEX");
      if (mode === "unavailable") throw new Error("provider unavailable");
      const candidate = future("TEST=F");
      if (mode === "ETF") candidate.meta.instrumentType = "ETF";
      if (mode === "wrong symbol") candidate.meta.symbol = "OTHER=F";
      if (mode === "stale") candidate.meta.regularMarketTime = now - 3600;
      if (mode === "closed") candidate.meta.currentTradingPeriod.regular.end = now - 1;
      return candidate;
    });
    const q = await fetchMarketQuote("^TEST", "1d", { read, now, offHoursMode: "custom", futuresSymbol: "TEST=F" });
    expect(q.price).toBe(100); expect(q.offHours).toBeUndefined();
  });
  it("checks instrument identity/type even outside live trading hours", async () => {
    const candidate = future("TEST=F"); candidate.meta.currentTradingPeriod.regular.end = now - 1;
    expect(await validateMarketFuture("test=f", async () => candidate)).toEqual({ symbol: "TEST=F", label: "TEST=F" });
    expect(await validateMarketFuture("AAPL", async () => cash())).toBeNull();
    expect(await validateMarketFuture("ES=F", async () => future("OTHER=F"))).toBeNull();
    const read = vi.fn();
    expect(await validateMarketFuture("https://internal/", read)).toBeNull(); expect(read).not.toHaveBeenCalled();
  });
});
