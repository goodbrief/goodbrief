/** Persisted per-ticker policy. Missing fields preserve the automatic default. */
export interface MarketOffHoursSettings {
  offHoursMode?: "auto" | "off" | "custom";
  futuresSymbol?: string;
}
export const MARKET_SYMBOL = /^[a-zA-Z0-9^=.-]{1,40}$/;

export function marketOffHoursError(value: MarketOffHoursSettings, symbol: string): string | null {
  if (value.offHoursMode !== undefined && !["auto", "off", "custom"].includes(value.offHoursMode)) {
    return "Choose Automatic, Off or Custom futures for off-hours data.";
  }
  if (value.futuresSymbol !== undefined && (typeof value.futuresSymbol !== "string" ||
      !MARKET_SYMBOL.test(value.futuresSymbol))) return "Enter a valid Yahoo Finance futures symbol.";
  if (value.offHoursMode === "custom" && (!value.futuresSymbol ||
      value.futuresSymbol.toUpperCase() === symbol.toUpperCase())) {
    return "Choose a separate futures symbol for the custom proxy.";
  }
  return null;
}

export function marketWatchlistError(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "Invalid market watchlist.";
  const watchlist = value as Record<string, unknown>;
  if (!Array.isArray(watchlist.tickers) || watchlist.tickers.length > 50) return "A watchlist supports at most 50 symbols.";
  const seen = new Set<string>();
  for (const ticker of watchlist.tickers) {
    if (!ticker || typeof ticker.symbol !== "string" || !MARKET_SYMBOL.test(ticker.symbol) ||
        typeof ticker.label !== "string" || ticker.label.length > 120) return "Invalid market ticker.";
    const symbol = ticker.symbol.toUpperCase();
    if (seen.has(symbol)) return "A symbol can only appear once in the watchlist.";
    seen.add(symbol);
    const error = marketOffHoursError(ticker, symbol);
    if (error) return error;
  }
  return null;
}
