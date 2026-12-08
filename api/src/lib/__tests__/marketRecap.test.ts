import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ quote: vi.fn() }));
vi.mock("../marketQuotes.js", () => ({ fetchMarketQuote: mocks.quote }));
import { fetchStockData, stocksEmailHtml, stocksPlainText, weatherEmailHtml } from "../weather-stocks.js";
const offHours = { kind: "futures" as const, symbol: "NQ=F", label: "Nasdaq-100 futures", proxy: true,
  price: 28010.25, change: -0.3, currency: "USD", asOf: Date.parse("2026-11-10T09:30:00Z") / 1000,
  expiresAt: Date.parse("2026-11-10T10:00:00Z") };
const tickers = [{ symbol: "^IXIC", label: "Nasdaq" }];
beforeEach(() => {
  vi.resetAllMocks();
  mocks.quote.mockImplementation(async (symbol, tf) => ({ symbol, price: 25000, change: tf === "ytd" ? 50 : 1,
    currency: "USD", ...(tf === "1d" ? { offHours } : {}) }));
});
describe("saved recap market snapshots", () => {
  it("includes off-hours captured from 1D even when selected columns are YTD and 1W", async () => {
    const [stock] = await fetchStockData(tickers, "ytd", "1w");
    expect(stock).toMatchObject({ timeframe: "YTD", change1: 50, timeframe2: "1W", change2: 1, offHours });
    expect(mocks.quote.mock.calls.map(call => call[1])).toEqual(["ytd", "1w", "1d"]);
  });
  it("reuses a selected 1D snapshot instead of requesting it twice", async () => {
    await fetchStockData(tickers, "1d");
    expect(mocks.quote).toHaveBeenCalledTimes(1);
    mocks.quote.mockClear();
    await fetchStockData(tickers, "ytd", "1d");
    expect(mocks.quote.mock.calls.map(call => call[1])).toEqual(["ytd", "1d"]);
  });
  it("keeps snapshots in both email and plain text, with instrument/baseline/time explicit", async () => {
    const stocks = await fetchStockData(tickers, "ytd");
    const html = stocksEmailHtml(stocks);
    const text = stocksPlainText(stocks);
    for (const content of [html, text]) {
      expect(content).toContain("Nasdaq-100 futures (NQ=F)");
      expect(content).not.toContain("NQ proxy, not Nasdaq Composite");
      expect(content).toContain("own previous close");
      expect(content).toContain("2026-11-10 09:30 UTC");
      expect(content).toContain("$28,010.25");
      expect(content).not.toContain("28,010.25 USD");
      expect(content).toContain("-0.30%");
    }
    expect(html).toContain('scope="col"'); expect(html).toContain('scope="row"');
    expect(html).toContain('colspan="1"');
  });
  it("saves one consistent regular/off-hours price presentation for app and email", async () => {
    const [stock] = await fetchStockData(tickers, "1d", "ytd");
    expect(stock.price).toBe("25,000.00");
    expect(stock.offHours?.formattedPrice).toBe("$28,010.25");
    const html = stocksEmailHtml([stock]);
    const secondaryRow = html.split('<tr style="color:')[1].split("</tr>")[0];
    expect(secondaryRow).toMatch(/-0\.30%<\/span><\/td><td[^>]*><\/td>$/);
    const swapped = stocksEmailHtml([{...stock,timeframe:"YTD",timeframe2:"1D"}]);
    expect(swapped.split('<tr style="color:')[1].split("</tr>")[0]).toMatch(/<td[^>]*><\/td><td[^>]*><span[^>]*>-0\.30%<\/span><\/td>$/);
    expect(stocksEmailHtml([{...stock,timeframe:"YTD",timeframe2:"1W"}])).toContain("Off-hours <span");
  });
  it("escapes caller/provider labels and keeps regular-only legacy rows working", async () => {
    const [stock] = await fetchStockData(tickers, "1d");
    const html = stocksEmailHtml([{ ...stock, label: '<img src=x onerror="bad">', offHours: { ...offHours, label: "<script>bad</script>" } }]);
    expect(html).not.toContain("<img"); expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;img"); expect(html).toContain("&lt;script&gt;");
    const { offHours: _, ...legacy } = stock;
    expect(stocksEmailHtml([legacy])).not.toContain("NQ proxy");
    expect(stocksEmailHtml([])).toBe("");
  });
  it("uses the watchlist's custom policy in every selected recap timeframe", async () => {
    await fetchStockData([{ ...tickers[0], offHoursMode: "custom", futuresSymbol: "TEST=F" }], "ytd", "1w");
    for (const call of mocks.quote.mock.calls) expect(call[2]).toEqual({ offHoursMode: "custom", futuresSymbol: "TEST=F" });
  });
  it("Off avoids the independent daily read and does not save off-hours data", async () => {
    const [stock] = await fetchStockData([{ ...tickers[0], offHoursMode: "off" }], "ytd", "1w");
    expect(mocks.quote.mock.calls.map(call => call[1])).toEqual(["ytd", "1w"]);
    expect(stock.offHours).toBeUndefined();
    mocks.quote.mockClear();
    const [daily] = await fetchStockData([{ ...tickers[0], offHoursMode: "off" }], "1d");
    expect(daily.offHours).toBeUndefined();
  });
  it("describes arbitrary custom proxies without falsely calling them Nasdaq proxies", async () => {
    const [stock] = await fetchStockData(tickers, "1d");
    const custom = [{ ...stock, offHours: { ...offHours, symbol: "TEST=F", label: "Test future", proxyFor: "^TEST" } }];
    for (const content of [stocksEmailHtml(custom), stocksPlainText(custom)]) {
      expect(content).toContain("custom proxy for ^TEST"); expect(content).not.toContain("Nasdaq Composite");
    }
  });
  it("escapes weather city, day label, and emoji inside weatherEmailHtml", () => {
    const html = weatherEmailHtml([{
      city: 'Zurich & <img src=x onerror="bad">',
      days: [{ label: "<b>Mon</b>", code: 0, emoji: '<svg onload="bad">', min: 4, max: 12 }],
    }]);
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>Mon</b>");
    expect(html).not.toContain("<svg");
    expect(html).toContain("Zurich &amp; &lt;img src=x onerror=&quot;bad&quot;&gt;");
    expect(html).toContain("&lt;b&gt;Mon&lt;/b&gt;");
    expect(html).toContain("&lt;svg onload=&quot;bad&quot;&gt;");
  });
});
