/**
 * Weather and stock data helpers for digest generation.
 */

import { fetchMarketQuote, type MarketTimeframe, type OffHoursQuote } from "./marketQuotes.js";
import { escapeHtml } from "./html.js";
import type { MarketOffHoursSettings } from "./marketSettings.js";
import { formatMarketPrice } from "./marketPrice.js";

// ─── Weather ────────────────────────────────────────────────────────────────

const WEATHER_CODE_EMOJI: Record<number, string> = {
  0: "☀️", 1: "🌤️", 2: "⛅", 3: "☁️",
  45: "🌫️", 48: "🌫️",
  51: "🌦️", 53: "🌦️", 55: "🌧️",
  61: "🌧️", 63: "🌧️", 65: "🌧️",
  71: "🌨️", 73: "🌨️", 75: "🌨️", 77: "🌨️",
  80: "🌦️", 81: "🌧️", 82: "🌧️",
  85: "🌨️", 86: "🌨️",
  95: "⛈️", 96: "⛈️", 99: "⛈️",
};

function weatherEmoji(code: number): string {
  return WEATHER_CODE_EMOJI[code] || "🌡️";
}

export type WeatherMetric = "sunshine" | "precipitation" | "wind" | "uv" | "waterTemp";
type WaterTempSourceType = "marine" | "alplakes";

export interface WaterTempSource {
  type: WaterTempSourceType;
  lake?: string;
}

export interface WeatherLocation {
  id: string;
  city: string;
  lat: number;
  lon: number;
  waterTemp?: WaterTempSource;
}

interface WeatherDayData {
  label: string;
  code: number;
  emoji: string;
  min: number;
  max: number;
  sunshine?: number;
  precipMm?: number;
  precipProb?: number;
  windKmh?: number;
  uv?: number;
  waterTemp?: number;
}

export interface WeatherData {
  city: string;
  days: WeatherDayData[];
}

async function fetchMarineWaterTemp(lat: number, lon: number, forecastDays: number): Promise<Map<number, number>> {
  const result = new Map<number, number>();
  try {
    const res = await fetch(
      `https://marine-api.open-meteo.com/v1/marine?latitude=${lat}&longitude=${lon}` +
      `&hourly=sea_surface_temperature&forecast_days=${Math.min(forecastDays, 7)}&timezone=auto`
    );
    const json = (await res.json());
    const temps: (number | null)[] = json.hourly?.sea_surface_temperature || [];
    if (temps.length === 0) return result;
    const hoursPerDay = 24;
    for (let day = 0; day < forecastDays; day++) {
      const slice = temps.slice(day * hoursPerDay, (day + 1) * hoursPerDay).filter((v): v is number => v != null);
      if (slice.length > 0) {
        result.set(day, +(slice.reduce((a, b) => a + b, 0) / slice.length).toFixed(1));
      }
    }
  } catch (e) {
    console.error("Marine water temp fetch failed:", e);
  }
  return result;
}

async function fetchAlplakesWaterTemp(lake: string, lat: number, lon: number, forecastDays: number): Promise<Map<number, number>> {
  const result = new Map<number, number>();
  try {
    const now = new Date();
    const end = new Date(now);
    end.setDate(end.getDate() + forecastDays);
    const fmt = (d: Date) => d.toISOString().replace(/[-:T]/g, "").slice(0, 12);
    const url = `https://alplakes-api.eawag.ch/simulations/point/delft3d-flow/${lake}/${fmt(now)}/${fmt(end)}/0.05/${lat}/${lon}?variables=temperature`;
    const res = await fetch(url);
    if (!res.ok) return result;
    const json = (await res.json());
    const times: string[] = json.time || [];
    const temps: number[] = json.variables?.temperature?.data || [];
    if (times.length === 0) return result;
    const dayBuckets = new Map<string, number[]>();
    for (let i = 0; i < times.length; i++) {
      if (temps[i] == null) continue;
      const dateKey = times[i].slice(0, 10);
      if (!dayBuckets.has(dateKey)) dayBuckets.set(dateKey, []);
      dayBuckets.get(dateKey)!.push(temps[i]);
    }
    const todayKey = now.toISOString().slice(0, 10);
    const sortedKeys = [...dayBuckets.keys()].sort();
    for (const key of sortedKeys) {
      const offset = Math.round((new Date(key).getTime() - new Date(todayKey).getTime()) / 86400000);
      if (offset >= 0 && offset < forecastDays) {
        const vals = dayBuckets.get(key)!;
        result.set(offset, +(vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1));
      }
    }
  } catch (e) {
    console.error(`Alplakes water temp fetch failed for ${lake}:`, e);
  }
  return result;
}

export async function fetchWeatherData(
  locations: WeatherLocation[],
  forecastDays: number,
  metrics: WeatherMetric[] = [],
): Promise<WeatherData[]> {
  const dailyParams = ["weather_code", "temperature_2m_min", "temperature_2m_max"];
  if (metrics.includes("sunshine")) dailyParams.push("sunshine_duration");
  if (metrics.includes("precipitation")) dailyParams.push("precipitation_sum", "precipitation_probability_max");
  if (metrics.includes("wind")) dailyParams.push("wind_speed_10m_max", "wind_gusts_10m_max");
  if (metrics.includes("uv")) dailyParams.push("uv_index_max");

  const wantWaterTemp = metrics.includes("waterTemp");

  // Pre-fetch alplakes data per unique lake
  const alplakesCache = new Map<string, Map<number, number>>();
  if (wantWaterTemp) {
    for (const loc of locations) {
      if (loc.waterTemp?.type === "alplakes" && loc.waterTemp.lake && !alplakesCache.has(loc.waterTemp.lake)) {
        alplakesCache.set(loc.waterTemp.lake, await fetchAlplakesWaterTemp(loc.waterTemp.lake, loc.lat, loc.lon, forecastDays));
      }
    }
  }

  const results: WeatherData[] = [];
  for (const loc of locations) {
    try {
      const res = await fetch(
        `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}` +
        `&daily=${dailyParams.join(",")}` +
        `&forecast_days=${Math.min(forecastDays, 7)}&timezone=auto`
      );
      const json = (await res.json());
      const times = json.daily?.time || [];
      if (times.length === 0) continue;
      const d = json.daily;

      let waterTemps: Map<number, number> | null = null;
      if (wantWaterTemp && loc.waterTemp) {
        if (loc.waterTemp.type === "marine") {
          waterTemps = await fetchMarineWaterTemp(loc.lat, loc.lon, forecastDays);
        } else if (loc.waterTemp.type === "alplakes" && loc.waterTemp.lake) {
          waterTemps = alplakesCache.get(loc.waterTemp.lake) || null;
        }
      }

      const days: WeatherDayData[] = times.map((t: string, i: number) => {
        const code = d.weather_code[i] ?? 0;
        const dt = new Date(t);
        const day: WeatherDayData = {
          label: i === 0 ? "Today" : dt.toLocaleDateString("en", { weekday: "short" }),
          code,
          emoji: weatherEmoji(code),
          min: Math.round(d.temperature_2m_min[i] ?? 0),
          max: Math.round(d.temperature_2m_max[i] ?? 0),
        };
        if (metrics.includes("sunshine") && d.sunshine_duration) day.sunshine = +(d.sunshine_duration[i] / 3600).toFixed(1);
        if (metrics.includes("precipitation") && d.precipitation_sum) {
          day.precipMm = +(d.precipitation_sum[i]?.toFixed(1) ?? 0);
          day.precipProb = d.precipitation_probability_max?.[i] ?? 0;
        }
        if (metrics.includes("wind") && d.wind_speed_10m_max) day.windKmh = Math.round(d.wind_speed_10m_max[i]);
        if (metrics.includes("uv") && d.uv_index_max) day.uv = +(d.uv_index_max[i]?.toFixed(1) ?? 0);
        if (waterTemps?.has(i)) day.waterTemp = waterTemps.get(i)!;
        return day;
      });
      results.push({ city: loc.city, days });
    } catch (e) {
      console.error(`Weather fetch failed for ${loc.city}:`, e);
    }
  }
  return results;
}

// ��── Stocks ─────────────────────────────────────────────────────────────────

// ─── Widget weather cache ──────────────────────────────────────────────────

export interface WidgetDayForecast {
  date: string;
  shortLabel: string;
  sunshineMins: number;
  minTemp: number;
  maxTemp: number;
  weatherCode: number;
  waterTemp?: number;
}

export interface WidgetLocationCache {
  locationId: string;
  city: string;
  days: WidgetDayForecast[];
  updatedAt: string;
}

/**
 * Fetch 14-day forecast + water temp for widget cache.
 * Called during sync-all, results stored in user_preferences.
 */
export async function fetchWidgetWeatherCache(
  locations: WeatherLocation[],
): Promise<WidgetLocationCache[]> {
  const FORECAST_DAYS = 14;
  const results: WidgetLocationCache[] = [];

  // Pre-fetch alplakes data per unique lake
  const alplakesCache = new Map<string, Map<number, number>>();
  for (const loc of locations) {
    if (loc.waterTemp?.type === "alplakes" && loc.waterTemp.lake && !alplakesCache.has(loc.waterTemp.lake)) {
      alplakesCache.set(loc.waterTemp.lake, await fetchAlplakesWaterTemp(loc.waterTemp.lake, loc.lat, loc.lon, FORECAST_DAYS));
    }
  }

  for (const loc of locations) {
    try {
      const res = await fetch(
        `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}` +
        `&daily=sunshine_duration,temperature_2m_min,temperature_2m_max,weather_code` +
        `&forecast_days=${FORECAST_DAYS}&timezone=auto`
      );
      const json = (await res.json());
      const times = json.daily?.time || [];
      if (times.length === 0) continue;
      const d = json.daily;

      let waterTemps: Map<number, number> | null = null;
      if (loc.waterTemp) {
        if (loc.waterTemp.type === "marine") {
          waterTemps = await fetchMarineWaterTemp(loc.lat, loc.lon, Math.min(FORECAST_DAYS, 7));
        } else if (loc.waterTemp.type === "alplakes" && loc.waterTemp.lake) {
          waterTemps = alplakesCache.get(loc.waterTemp.lake) || null;
        }
      }

      const days: WidgetDayForecast[] = times.map((t: string, i: number) => {
        const dt = new Date(t);
        const day: WidgetDayForecast = {
          date: t,
          shortLabel: dt.toLocaleDateString("en", { weekday: "short" }),
          sunshineMins: Math.round((d.sunshine_duration[i] || 0) / 60),
          minTemp: Math.round(d.temperature_2m_min[i] ?? 0),
          maxTemp: Math.round(d.temperature_2m_max[i] ?? 0),
          weatherCode: d.weather_code[i] ?? 0,
        };
        if (waterTemps?.has(i)) day.waterTemp = waterTemps.get(i)!;
        return day;
      });

      results.push({
        locationId: loc.id,
        city: loc.city,
        days,
        updatedAt: new Date().toISOString(),
      });
    } catch (e) {
      console.error(`Widget weather fetch failed for ${loc.city}:`, e);
    }
  }
  return results;
}

export type StockTimeframe = MarketTimeframe;
const TF_LABELS: Record<StockTimeframe, string> = { "1d": "1D", "1w": "1W", ytd: "YTD", "5y": "5Y" };
export interface TickerItem extends MarketOffHoursSettings { symbol: string; label: string }

async function fetchQuoteChange(ticker: TickerItem, tf: StockTimeframe) {
  try { return await fetchMarketQuote(ticker.symbol, tf, { offHoursMode: ticker.offHoursMode, futuresSymbol: ticker.futuresSymbol }); }
  catch { return null; }
}

export interface StockData {
  label: string;
  price: string;
  currency: string;
  change1: number | null;
  change2: number | null;
  timeframe: string;
  timeframe2?: string;
  offHours?: OffHoursQuote;
}

export async function fetchStockData(
  tickers: TickerItem[],
  timeframe: StockTimeframe,
  timeframe2?: StockTimeframe | null,
): Promise<StockData[]> {
  const results: StockData[] = [];
  for (const t of tickers) {
    const q1 = await fetchQuoteChange(t, timeframe);
    let daily = timeframe === "1d" ? q1 : null;
    let change2: number | null = null;
    if (timeframe2) {
      const q2 = await fetchQuoteChange(t, timeframe2);
      if (timeframe2 === "1d") daily = q2;
      if (q2) change2 = q2.change;
    }
    // Include an independent 1D off-hours snapshot even when both selected
    // recap columns are longer ranges. Saved recaps never refresh this later.
    if (t.offHoursMode !== "off" && timeframe !== "1d" && timeframe2 !== "1d") daily = await fetchQuoteChange(t, "1d");
    const rawOffHours = t.offHoursMode === "off" ? undefined : daily?.offHours;
    const offHours = rawOffHours ? { ...rawOffHours,
      formattedPrice: formatMarketPrice(rawOffHours.price, rawOffHours.currency, rawOffHours.symbol) } : undefined;
    if (!q1) {
      results.push({ label: t.label, price: "—", currency: "", change1: null, change2: null, timeframe: TF_LABELS[timeframe], timeframe2: timeframe2 ? TF_LABELS[timeframe2] : undefined, ...(offHours ? { offHours } : {}) });
      continue;
    }
    results.push({
      label: t.label,
      price: formatMarketPrice(q1.price, q1.currency, t.symbol, q1.instrumentType),
      currency: q1.currency,
      change1: q1.change,
      change2,
      ...(offHours ? { offHours } : {}),
      timeframe: TF_LABELS[timeframe],
      timeframe2: timeframe2 ? TF_LABELS[timeframe2] : undefined,
    });
  }
  return results;
}

// ─── Email HTML helpers ─────────────────────────────────────────────────────

export function weatherEmailHtml(weatherData: WeatherData[]): string {
  if (!weatherData || weatherData.length === 0) return "";
  const hasExtraMetrics = weatherData.some(w => w.days.some(d => d.sunshine != null || d.precipMm != null || d.windKmh != null || d.uv != null || d.waterTemp != null));
  return `<hr style="border:none;border-top:1px solid #eee;margin:20px 0 12px">
<p style="font-size:14px;font-weight:700;margin:0 0 8px">☀️ Weather</p>
<table style="width:100%;border-collapse:collapse;font-size:13px;margin:0 0 4px">
<tr style="border-bottom:1px solid #eee"><th style="text-align:left;padding:4px 8px 4px 0"></th>${weatherData[0].days.map(d => `<th style="text-align:center;padding:4px 6px;font-weight:600;font-size:12px">${escapeHtml(d.label)}</th>`).join("")}</tr>
${weatherData.map(w => {
    let rows = `<tr style="border-bottom:${hasExtraMetrics ? "none" : "1px solid #f5f5f5"}"><td style="padding:4px 8px 4px 0;font-weight:600;white-space:nowrap">${escapeHtml(w.city)}</td>${w.days.map(d => `<td style="text-align:center;padding:4px 6px;font-size:12px">${escapeHtml(d.emoji)} ${escapeHtml(d.min)}°/${escapeHtml(d.max)}°</td>`).join("")}</tr>`;
    if (hasExtraMetrics) {
      rows += `<tr style="border-bottom:1px solid #f5f5f5"><td></td>${w.days.map(d => {
        const parts = [
          d.sunshine != null ? `☀️${d.sunshine}h` : "",
          d.precipMm != null ? `🌧️${d.precipMm}mm` : "",
          d.windKmh != null ? `💨${d.windKmh}` : "",
          d.uv != null ? `UV${d.uv}` : "",
          d.waterTemp != null ? `🌊${d.waterTemp}°` : "",
        ].filter(Boolean).join(" ");
        return `<td style="text-align:center;padding:1px 6px 4px;font-size:10px;color:#666">${escapeHtml(parts)}</td>`;
      }).join("")}</tr>`;
    }
    return rows;
  }).join("\n")}
</table>`;
}

function offHoursDescription(quote: OffHoursQuote): string {
  const baseline = quote.kind === "futures" ? "own previous close" : "regular close";
  const proxy = quote.proxyFor ? ` (custom proxy for ${quote.proxyFor})` : "";
  return `${quote.label}${proxy} (${quote.symbol}) · vs ${baseline}`;
}
function offHoursTime(quote: OffHoursQuote): string {
  return new Date(quote.asOf * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}
function offHoursPrice(quote: OffHoursQuote): string {
  return formatMarketPrice(quote.price, quote.currency, quote.symbol);
}
export function stocksPlainText(stockData: StockData[]): string {
  const pct = (v: number | null) => v == null ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
  return ["Markets (snapshot at recap generation; quotes may be delayed)", ...stockData.flatMap(s => [
    `${s.label}: ${s.price}; ${s.timeframe} ${pct(s.change1)}${s.timeframe2 ? `; ${s.timeframe2} ${pct(s.change2)}` : ""}`,
    ...(s.offHours ? [`${offHoursDescription(s.offHours)}: ${offHoursPrice(s.offHours)}, ${pct(s.offHours.change)}; as of ${offHoursTime(s.offHours)}`] : []),
  ])].join("\n");
}
export function stocksEmailHtml(stockData: StockData[]): string {
  if (!stockData || stockData.length === 0) return "";
  const fmtChange = (v: number | null) => {
    if (v == null) return "—";
    return `<span style="color:${v >= 0 ? "#15803d" : "#b91c1c"};font-weight:600">${v >= 0 ? "+" : ""}${v.toFixed(2)}%</span>`;
  };
  const hasTf2 = stockData[0].timeframe2;
  const rows = stockData.map(s => {
    const normal = `<tr style="border-bottom:1px solid #f5f5f5"><th scope="row" style="text-align:left;padding:4px 8px 4px 0;font-weight:600">${escapeHtml(s.label)}</th><td style="text-align:right;padding:4px 8px;white-space:nowrap">${escapeHtml(s.price)}</td><td style="text-align:right;padding:4px 8px">${fmtChange(s.change1)}</td>${hasTf2 ? `<td style="text-align:right;padding:4px 8px">${fmtChange(s.change2)}</td>` : ""}</tr>`;
    const q = s.offHours;
    if (!q) return normal;
    const cell = (value: string) => `<td style="text-align:right;padding:0 8px 7px;white-space:nowrap">${value}</td>`;
    const changeCells = s.timeframe === "1D" ? cell(fmtChange(q.change)) + (hasTf2 ? cell("") : "")
      : hasTf2 && s.timeframe2 === "1D" ? cell("") + cell(fmtChange(q.change))
      : `<td colspan="${hasTf2 ? 2 : 1}" style="text-align:right;padding:0 8px 7px">Off-hours ${fmtChange(q.change)}</td>`;
    return normal + `<tr style="color:#595959;font-size:11px"><th scope="row" style="text-align:left;padding:0 8px 7px 0;font-weight:400">${escapeHtml(offHoursDescription(q))}<br>As of ${escapeHtml(offHoursTime(q))}</th>${cell(escapeHtml(offHoursPrice(q)))}${changeCells}</tr>`;
  }).join("\n");
  return `<div lang="en" dir="ltr"><hr style="border:none;border-top:1px solid #eee;margin:20px 0 12px">
<h2 style="font-size:14px;font-weight:700;margin:0 0 8px">📈 Markets</h2>
<table aria-label="Market snapshot at recap generation" style="width:100%;border-collapse:collapse;font-size:13px;margin:0 0 4px">
<tr style="border-bottom:1px solid #eee"><th scope="col" style="text-align:left;padding:4px 8px 4px 0">Market</th><th scope="col" style="text-align:right;padding:4px 8px;font-weight:600">Price</th><th scope="col" style="text-align:right;padding:4px 8px;font-weight:600">${escapeHtml(stockData[0].timeframe)}</th>${hasTf2 ? `<th scope="col" style="text-align:right;padding:4px 8px;font-weight:600">${escapeHtml(hasTf2)}</th>` : ""}</tr>
${rows}
</table><p style="font-size:11px;color:#595959;margin:4px 0">Snapshot at recap generation; quotes may be delayed.</p></div>`;
}
