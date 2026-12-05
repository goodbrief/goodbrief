/** Public Yahoo chart data. Optional off-hours quotes never replace cash quotes. */
import { MARKET_SYMBOL, marketOffHoursError, type MarketOffHoursSettings } from "./marketSettings.js";
export type MarketTimeframe = "1d" | "1w" | "ytd" | "5y";
export interface OffHoursQuote {
  formattedPrice?: string; // Persisted recap presentation; live quotes use raw price.
  kind: "futures" | "pre" | "post";
  symbol: string;
  label: string;
  proxy?: boolean;
  proxyFor?: string;
  price: number;
  change: number;
  currency: string;
  asOf: number; // Provider timestamp, seconds.
  expiresAt: number; // Milliseconds; never leave an old secondary quote on screen.
}
export interface MarketQuote {
  instrumentType?: string;
  symbol: string;
  price: number;
  change: number | null;
  minChange: number | null;
  maxChange: number | null;
  currency: string;
  asOf: number | null;
  offHours?: OffHoursQuote;
  automaticOffHours?: string;
}
type Period = { start: number; end: number };
type Chart = {
  meta: {
    symbol?: string; instrumentType?: string; regularMarketPrice?: number;
    shortName?: string; longName?: string;
    regularMarketTime?: number; currency?: string; previousClose?: number;
    chartPreviousClose?: number; hasPrePostMarketData?: boolean;
    currentTradingPeriod?: { regular?: Period; pre?: Period; post?: Period };
  };
  timestamp?: number[];
  indicators?: { quote?: { close?: (number | null)[] }[] };
};
type ChartReader = (symbol: string, timeframe: MarketTimeframe, extended: boolean) => Promise<Chart>;
const FUTURES: Readonly<Record<string, { symbol: string; label: string; proxy?: boolean }>> = {
  "^GSPC": { symbol: "ES=F", label: "S&P 500 futures" },
  "^NDX": { symbol: "NQ=F", label: "Nasdaq-100 futures" },
  // NQ is NOT a Nasdaq Composite contract. Always expose that distinction.
  "^IXIC": { symbol: "NQ=F", label: "Nasdaq-100 futures", proxy: true },
  "^DJI": { symbol: "YM=F", label: "Dow futures" },
  "^RUT": { symbol: "RTY=F", label: "Russell 2000 futures" },
};
const FRESH_SECONDS = 45 * 60; // Tolerates delayed quotes; never carries a Friday quote into Sunday.
const CACHE_MS = 60_000;
const cache = new Map<string, { expires: number; value: Promise<Chart> }>();
const positive = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;
const percent = (price: number, base: unknown): number | null =>
  positive(base) ? (price / base - 1) * 100 : null;
function validPeriod(period: Period | undefined): period is Period {
  return !!period && positive(period.start) && positive(period.end) && period.start < period.end;
}
function inPeriod(time: number, period: Period | undefined): boolean {
  return validPeriod(period) && time >= period.start && time < period.end;
}
function fresh(time: unknown, now: number): time is number {
  return positive(time) && time <= now && now - time <= FRESH_SECONDS;
}
function rangeParams(tf: MarketTimeframe): string {
  return { "1d": "range=1d&interval=5m", "1w": "range=5d&interval=1d",
    ytd: "range=ytd&interval=1d", "5y": "range=5y&interval=1wk" }[tf];
}
async function readChart(symbol: string, tf: MarketTimeframe, extended: boolean): Promise<Chart> {
  const key = `${symbol}:${tf}:${extended}`;
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;
  // Bounded process-local cache also coalesces simultaneous requests across users.
  cache.delete(key);
  while (cache.size >= 256) cache.delete(cache.keys().next().value!);
  const value = (async () => {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?${rangeParams(tf)}&includePrePost=${extended}`;
    const response = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(8_000), redirect: "error" });
    if (!response.ok) throw new Error("Market quote unavailable");
    const json = await response.json();
    const chart = json?.chart?.result?.[0] as Chart | undefined;
    if (!chart?.meta || chart.meta.symbol?.toUpperCase() !== symbol.toUpperCase()) {
      throw new Error("Market quote unavailable");
    }
    return chart;
  })();
  const entry = { expires: Date.now() + CACHE_MS, value };
  cache.set(key, entry);
  try { return await value; }
  catch {
    if (cache.get(key) === entry) cache.delete(key);
    throw new Error("Market quote unavailable");
  }
}

export async function fetchMarketQuote(
  symbol: string, tf: MarketTimeframe,
  options: MarketOffHoursSettings & { offHours?: boolean; read?: ChartReader; now?: number } = {},
): Promise<MarketQuote> {
  if (!MARKET_SYMBOL.test(symbol)) throw new Error("Invalid market symbol");
  const settingsError = marketOffHoursError(options, symbol);
  if (settingsError) throw new Error(settingsError);
  const read = options.read ?? readChart;
  const chart = await read(symbol, tf, false);
  const meta = chart.meta;
  const price = positive(meta.regularMarketPrice) ? meta.regularMarketPrice : meta.previousClose;
  if (!positive(price)) throw new Error("Market quote unavailable");
  const closes = (chart.indicators?.quote?.[0]?.close ?? []).filter(positive);
  const base = tf === "1d" ? (meta.chartPreviousClose ?? meta.previousClose)
    : (closes[0] ?? meta.chartPreviousClose ?? price);
  const changes = closes.map(close => percent(close, base)).filter((v): v is number => v !== null);
  const quote: MarketQuote = { symbol, instrumentType: meta.instrumentType, price, change: percent(price, base),
    minChange: changes.length >= (tf === "1d" ? 1 : 2) ? Math.min(...changes) : null,
    maxChange: changes.length >= (tf === "1d" ? 1 : 2) ? Math.max(...changes) : null,
    currency: meta.currency ?? "USD", asOf: positive(meta.regularMarketTime) ? meta.regularMarketTime : null };
  const automaticFuture = meta.instrumentType === "INDEX" ? FUTURES[symbol.toUpperCase()] : undefined;
  quote.automaticOffHours = automaticFuture
    ? `${automaticFuture.label} (${automaticFuture.symbol})${automaticFuture.proxy ? " · proxy" : ""}`
    : ["EQUITY", "ETF"].includes(meta.instrumentType ?? "") && meta.hasPrePostMarketData
      ? "Same ticker pre-market / after-hours" : "No automatic off-hours source available";
  if (tf !== "1d" || options.offHours === false || options.offHoursMode === "off") return quote;
  let now = options.now ?? Date.now() / 1000;
  const regular = meta.currentTradingPeriod?.regular;
  // Provider sessions, not hard-coded US clocks: handles DST and early closes.
  // Missing session metadata is not permission to assume the market is closed.
  if (!validPeriod(regular) || inPeriod(now, regular)) return quote;
  try {
    const custom = options.offHoursMode === "custom";
    const future = custom && ["INDEX", "EQUITY", "ETF"].includes(meta.instrumentType ?? "")
      ? { symbol: options.futuresSymbol!.toUpperCase(), label: "Custom futures", proxy: true }
      : !custom && meta.instrumentType === "INDEX" ? FUTURES[symbol.toUpperCase()] : undefined;
    if (future) {
      const data = await read(future.symbol, "1d", false);
      now = options.now ?? Date.now() / 1000;
      if (inPeriod(now, regular)) return quote;
      const fm = data.meta;
      const period = fm.currentTradingPeriod?.regular;
      const change = positive(fm.regularMarketPrice)
        ? percent(fm.regularMarketPrice, fm.previousClose ?? fm.chartPreviousClose) : null;
      if (fm.symbol?.toUpperCase() === future.symbol && fm.instrumentType === "FUTURE" && inPeriod(now, period) &&
          fresh(fm.regularMarketTime, now) && fm.regularMarketTime > (quote.asOf ?? Infinity) && change !== null) {
        quote.offHours = { ...future, ...(custom ? {
          label: (fm.shortName || fm.longName || future.symbol).slice(0, 120), proxyFor: symbol,
        } : {}), kind: "futures", price: fm.regularMarketPrice!,
          change, currency: fm.currency ?? "USD", asOf: fm.regularMarketTime,
          expiresAt: Math.min(period!.end, fm.regularMarketTime + FRESH_SECONDS,
            regular.start > now ? regular.start : Infinity) * 1000 };
      }
    } else if (!custom && ["EQUITY", "ETF"].includes(meta.instrumentType ?? "") && meta.hasPrePostMarketData === true && positive(meta.regularMarketPrice)) {
      const kind = now < regular.start && inPeriod(now, meta.currentTradingPeriod?.pre) ? "pre"
        : now >= regular.end && inPeriod(now, meta.currentTradingPeriod?.post) ? "post" : null;
      if (!kind || !quote.asOf) return quote;
      const period = meta.currentTradingPeriod![kind]!;
      const extended = await read(symbol, "1d", true);
      now = options.now ?? Date.now() / 1000;
      if (!inPeriod(now, period)) return quote;
      let latest: { time: number; price: number } | undefined;
      const prices = extended.indicators?.quote?.[0]?.close ?? [];
      for (const [i, time] of (extended.timestamp ?? []).entries()) {
        if (positive(prices[i]) && fresh(time, now) && inPeriod(time, period) &&
            time > quote.asOf && (!latest || time > latest.time)) latest = { time, price: prices[i]! };
      }
      if (latest) quote.offHours = { kind, symbol, label: kind === "pre" ? "Pre-market" : "After-hours",
        price: latest.price, change: percent(latest.price, price)!, currency: quote.currency,
        asOf: latest.time, expiresAt: Math.min(period.end, latest.time + FRESH_SECONDS) * 1000 };
    }
  } catch { /* Optional off-hours source failure must not discard the regular quote. */ }
  return quote;
}

/** Explicit editor check: accepts only a real Yahoo FUTURE, even when markets are closed. */
export async function validateMarketFuture(symbol: string, read: ChartReader = readChart) {
  if (!MARKET_SYMBOL.test(symbol)) return null;
  const normalized = symbol.toUpperCase();
  const { meta } = await read(normalized, "1d", false);
  if (meta.symbol?.toUpperCase() !== normalized || meta.instrumentType !== "FUTURE") return null;
  return { symbol: normalized, label: (meta.shortName || meta.longName || normalized).slice(0, 120) };
}

/** The widget stores a display type; legacy clients only supplied symbol and label. */
export async function marketInstrumentType(symbol: string) {
  if (!MARKET_SYMBOL.test(symbol)) throw new Error("Invalid market symbol");
  const { meta } = await readChart(symbol, "1d", false);
  if (!meta.instrumentType) throw new Error("Market instrument type unavailable");
  return meta.instrumentType === "EQUITY" ? "stock" : meta.instrumentType.toLowerCase();
}
