import type { Context, Next } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ quote: vi.fn(), future: vi.fn() }));
vi.mock("../../lib/marketQuotes.js", () => ({ fetchMarketQuote: mocks.quote, validateMarketFuture: mocks.future }));
vi.mock("../../lib/db.js", () => ({ queryRows: vi.fn(), query: vi.fn(), queryOne: vi.fn(), getPool: vi.fn() }));
vi.mock("../../middleware/auth.js", () => ({
  requireAuth: async (c: Context, next: Next) => c.req.header("Authorization") === "Bearer fixture" ? next() : c.json({ error: "Unauthorized" }, 401),
  requireAdmin: vi.fn(), requireCron: vi.fn(), requireScheduler: vi.fn(),
}));
import { adminRoutes } from "../admin.js";
const request = (body: unknown, auth = true) => adminRoutes.request("/market-data", {
  method: "POST", headers: { "Content-Type": "application/json", ...(auth ? { Authorization: "Bearer fixture" } : {}) },
  body: JSON.stringify(body),
});
beforeEach(() => {
  vi.resetAllMocks();
  mocks.quote.mockImplementation(async symbol => ({ symbol, price: 100, change: 1 }));
});
describe("authenticated market widget boundary", () => {
  it("requires authentication before fetching public provider data", async () => {
    expect((await request({}, false)).status).toBe(401);
    expect(mocks.quote).not.toHaveBeenCalled();
  });
  it("keeps watchlist identity, order and private response semantics", async () => {
    const symbols = [{ symbol: "^GSPC", label: "My index", type: "stock" }, { symbol: "AAPL", label: "Apple", type: "stock" }];
    const response = await request({ symbols, timeframe: "1d" });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect((await response.json()).quotes.map(q => q.symbol)).toEqual(["^GSPC", "AAPL"]);
    expect(mocks.quote).toHaveBeenCalledWith("^GSPC", "1d", { offHoursMode: undefined, futuresSymbol: undefined });
  });
  it.each([{ symbols: "AAPL" }, { symbols: [null] }, { symbols: Array(51).fill({ symbol: "AAPL", label: "", type: "" }) },
    { symbols: [{ symbol: "https://internal", label: "", type: "" }] },
    { symbols: [{ symbol: "BAD\\symbol", label: "", type: "" }] }])("rejects invalid input without provider reads", async body => {
    expect((await request(body)).status).toBe(400); expect(mocks.quote).not.toHaveBeenCalled();
  });
  it("preserves successful quotes if another instrument is unavailable", async () => {
    mocks.quote.mockRejectedValueOnce(new Error("private upstream details"));
    const response = await request({ symbols: [{ symbol: "^SSMI", label: "SMI", type: "index" }, { symbol: "AAPL", label: "Apple", type: "stock" }] });
    const body = await response.json();
    expect(body.quotes[0]).toMatchObject({ symbol: "^SSMI", error: true, price: null });
    expect(body.quotes[1].price).toBe(100);
    expect(JSON.stringify(body)).not.toContain("private upstream");
  });
  it("passes per-ticker choices through the same shared reader", async () => {
    await request({ symbols: [{ symbol: "^SSMI", label: "SMI", type: "index", offHoursMode: "custom", futuresSymbol: "TEST=F" },
      { symbol: "AAPL", label: "Apple", type: "stock", offHoursMode: "off" }], timeframe: "1d" });
    expect(mocks.quote).toHaveBeenCalledWith("^SSMI", "1d", { offHoursMode: "custom", futuresSymbol: "TEST=F" });
    expect(mocks.quote).toHaveBeenCalledWith("AAPL", "1d", { offHoursMode: "off", futuresSymbol: undefined });
  });
  it.each([{ offHoursMode: "unknown" }, { offHoursMode: "custom" },
    { offHoursMode: "custom", futuresSymbol: "https://internal/" }, { offHoursMode: "custom", futuresSymbol: "AAPL" }])(
    "rejects malformed off-hours choices before fetching", async settings => {
      expect((await request({ symbols: [{ symbol: "AAPL", label: "Apple", type: "stock", ...settings }] })).status).toBe(400);
      expect(mocks.quote).not.toHaveBeenCalled();
    });
});

describe("authenticated custom futures validation", () => {
  const validate = (symbol: unknown, auth = true) => adminRoutes.request("/market-data/validate-future", {
    method: "POST", headers: { "Content-Type": "application/json", ...(auth ? { Authorization: "Bearer fixture" } : {}) },
    body: JSON.stringify({ symbol }),
  });
  it("requires auth and rejects arbitrary URLs without reading them", async () => {
    expect((await validate("ES=F", false)).status).toBe(401);
    for (const symbol of [null, "", "https://internal/", "BAD\\path", "A".repeat(41)]) expect((await validate(symbol)).status).toBe(400);
    expect(mocks.future).not.toHaveBeenCalled();
  });
  it("returns verified public instrument metadata privately", async () => {
    mocks.future.mockResolvedValue({ symbol: "ES=F", label: "S&P 500 futures" });
    const response = await validate("ES=F");
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ symbol: "ES=F", label: "S&P 500 futures" });
    mocks.future.mockResolvedValue(null);
    expect((await validate("AAPL")).status).toBe(400);
  });
  it("sanitizes provider failures instead of validating unavailable symbols", async () => {
    mocks.future.mockRejectedValue(new Error("private provider details"));
    const response = await validate("ES=F");
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("private provider");
  });
});
