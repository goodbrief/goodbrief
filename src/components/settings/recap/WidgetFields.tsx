import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { WidgetConfig } from "@/lib/recapModulesApi";
import { Choice, MultiChoice, TextField } from "./Fields";
import { geocode, tickerError } from "./widgetInputs";

const timeframes = ["1d", "1w", "ytd", "5y"] as const;
type Props = { value: WidgetConfig; onChange: (v: WidgetConfig) => void };

export function WeatherFields({ value, onChange, searching, onSearchingChange }: Props & {
  searching: boolean; onSearchingChange: (busy: boolean) => void;
}) {
  const [city, setCity] = useState("");
  const [error, setError] = useState("");
  const locations = value.locations ?? [];
  async function search() {
    onSearchingChange(true);
    setError("");
    try {
      const found = await geocode(city.trim());
      if (!found) { setError("City not found."); return; }
      if (locations.some(l => l.lat === found.lat && l.lon === found.lon)) { setError("Location already added."); return; }
      onChange({ ...value, locations: [...locations, { id: crypto.randomUUID(), city: found.name, lat: found.lat, lon: found.lon }] });
      setCity("");
    } catch { setError("Location search failed. Try again."); }
    finally { onSearchingChange(false); }
  }
  return <fieldset disabled={searching} className="grid gap-3"><legend className="mb-2 font-medium">Weather</legend>
    <TextField label="Forecast days" type="number" min={1} max={7} required value={value.forecastDays ?? 3} onChange={e => onChange({ ...value, forecastDays: Number(e.target.value) })} />
    <MultiChoice label="Metrics" options={["sunshine", "precipitation", "wind", "uv", "waterTemp"] as const} selected={value.metrics} onChange={metrics => onChange({ ...value, metrics })} />
    <ul>{locations.map(l => <li key={l.id} className="flex items-center justify-between gap-2 border-b py-1 text-sm">{l.city}
      <Button type="button" variant="ghost" size="sm" aria-label={'Remove ' + l.city} onClick={() => onChange({ ...value, locations: locations.filter(item => item.id !== l.id) })}>Remove</Button></li>)}</ul>
    <TextField label="Find a location" value={city} onChange={e => setCity(e.target.value)} />
    <Button type="button" variant="outline" className="justify-self-start" disabled={!city.trim() || searching} onClick={search}>{searching ? "Searching…" : "Add location"}</Button>
    {error && <p role="alert">{error}</p>}
  </fieldset>;
}

export function MarketFields({ value, onChange }: Props) {
  const [symbol, setSymbol] = useState("");
  const [label, setLabel] = useState("");
  const [error, setError] = useState("");
  const tickers = value.tickers ?? [];
  function add() {
    const normalized = symbol.trim().toUpperCase();
    const problem = tickerError(normalized, tickers);
    setError(problem);
    if (problem) return;
    onChange({ ...value, tickers: [...tickers, { symbol: normalized, label: label.trim() || normalized, type: "stock" }] });
    setSymbol("");
    setLabel("");
  }
  return <fieldset className="grid min-w-0 gap-3"><legend className="mb-2 font-medium">Market watchlist</legend>
    <div className="grid gap-3 sm:grid-cols-2">
      <Choice label="Timeframe" options={timeframes} value={value.timeframe ?? "1d"} onChange={timeframe => onChange({ ...value, timeframe })} />
      <Choice label="Second timeframe" options={["none", ...timeframes] as const} value={value.timeframe2 ?? "none"} onChange={v => onChange({ ...value, timeframe2: v === "none" ? null : v })} />
    </div>
    <ul>{tickers.map(t => <li key={t.symbol} className="flex items-center justify-between gap-2 border-b py-1 text-sm">{t.label} ({t.symbol})
      <Button type="button" variant="ghost" size="sm" aria-label={'Remove ' + t.symbol} onClick={() => onChange({ ...value, tickers: tickers.filter(item => item.symbol !== t.symbol) })}>Remove</Button></li>)}</ul>
    <div className="grid gap-3 sm:grid-cols-2">
      <TextField label="Ticker symbol" value={symbol} onChange={e => setSymbol(e.target.value)} />
      <TextField label="Display name (optional)" value={label} onChange={e => setLabel(e.target.value)} />
    </div>
    <Button type="button" variant="outline" className="justify-self-start" disabled={!symbol.trim()} onClick={add}>Add symbol</Button>
    {error && <p role="alert">{error}</p>}
  </fieldset>;
}
