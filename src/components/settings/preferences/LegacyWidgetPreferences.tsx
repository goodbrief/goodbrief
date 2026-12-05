import { useState } from "react";
import { Sun, TrendingUp } from "lucide-react";
import { BUILT_IN_RECAPS, type RecapExtras, type StockTimeframe, type WeatherMetric } from "@/lib/preferencesApi";
import { Switch } from "@/components/ui/switch";
import PreferenceForm, { type EditorData } from "./PreferenceForm";
import SettingsLink from "../SettingsLink";

export default function LegacyWidgetPreferences({ prefs }: EditorData) {
  const [recapExtras, setRecapExtras] = useState(prefs.recap_extras ?? {});
  const weatherLocations = prefs.weather?.locations ?? [];
  const marketTickers = prefs.market_watchlist?.tickers ?? [];
  return <PreferenceForm draft={{ recap_extras: recapExtras }}>
    {BUILT_IN_RECAPS.filter(r => r.id === "morning" || r.id === "evening").map(recap => <section key={recap.id}>
      <h3 className="font-medium">{recap.label}</h3>
      {(recap.id === "morning" || recap.id === "evening") && (() => {
        const extras = recapExtras[recap.id as "morning" | "evening"] || {};
        const weatherCfg = extras.weather || { enabled: false, locations: "all" as const };
        const stocksCfg = extras.stocks || { enabled: false, tickers: "all" as const };
        const updateExtras = (patch: Partial<RecapExtras>) => {
          setRecapExtras((prev) => ({
            ...prev,
            [recap.id]: { ...extras, ...patch },
          }));
        };
        return (
          <div className="border-t border-border pt-3 space-y-3">
            <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Data Sections</label>
            <p className="text-xs text-muted-foreground">Append programmatic weather/stock data after the AI recap.</p>
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Sun className="w-3.5 h-3.5 text-amber-500" />
                  <span className="text-xs font-medium">Weather forecast</span>
                </div>
                <Switch checked={!!weatherCfg.enabled} onCheckedChange={(checked) => updateExtras({ weather: { ...weatherCfg, enabled: checked } })} />
              </div>
              {weatherCfg.enabled && (
                <div className="pl-6 space-y-2">
                  {weatherLocations.length === 0 ? (
                    <p className="text-xs text-muted-foreground italic">No weather locations configured. <SettingsLink panel="recaps" sub="sections" hash="#weather">Edit weather locations</SettingsLink></p>
                  ) : (
                    <>
                      <div className="flex items-center gap-3">
                        <label className="text-xs text-muted-foreground">Locations:</label>
                        <select className="text-xs bg-secondary rounded px-2 py-1 outline-none" value={weatherCfg.locations === "all" ? "all" : "custom"} onChange={(e) => updateExtras({ weather: { ...weatherCfg, locations: e.target.value === "all" ? "all" : [] } })}>
                          <option value="all">All ({weatherLocations.length})</option>
                          <option value="custom">Select…</option>
                        </select>
                      </div>
                      {weatherCfg.locations !== "all" && (
                        <div className="flex flex-wrap gap-1.5">
                          {weatherLocations.map((loc) => {
                            const selected = Array.isArray(weatherCfg.locations) && weatherCfg.locations.includes(loc.id);
                            return (
                              <button key={loc.id} onClick={() => {
                                const current = Array.isArray(weatherCfg.locations) ? weatherCfg.locations : [];
                                const next = selected ? current.filter((id) => id !== loc.id) : [...current, loc.id];
                                updateExtras({ weather: { ...weatherCfg, locations: next } });
                              }} className={`text-xs px-2 py-0.5 rounded-full border transition-colors ${selected ? "bg-primary/15 border-primary text-primary" : "border-border text-muted-foreground hover:border-foreground/30"}`}>
                                {loc.city}
                              </button>
                            );
                          })}
                        </div>
                      )}
                      <div className="flex items-center gap-3">
                        <label className="text-xs text-muted-foreground">Forecast days:</label>
                        <select className="text-xs bg-secondary rounded px-2 py-1 outline-none" value={weatherCfg.forecastDays ?? 3} onChange={(e) => updateExtras({ weather: { ...weatherCfg, forecastDays: parseInt(e.target.value) } })}>
                          {[1, 2, 3, 5, 7].map((d) => (<option key={d} value={d}>{d} day{d > 1 ? "s" : ""}</option>))}
                        </select>
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs text-muted-foreground">Extra metrics:</label>
                        <div className="flex flex-wrap gap-1.5">
                          {([
                            { key: "sunshine" as WeatherMetric, label: "☀️ Sunshine hours" },
                            { key: "precipitation" as WeatherMetric, label: "🌧️ Precipitation" },
                            { key: "wind" as WeatherMetric, label: "💨 Wind" },
                            { key: "uv" as WeatherMetric, label: "🔆 UV index" },
                            { key: "waterTemp" as WeatherMetric, label: "🌊 Water temp" },
                          ]).map(({ key, label }) => {
                            const metrics = weatherCfg.metrics || [];
                            const selected = metrics.includes(key);
                            return (
                              <button key={key} onClick={() => {
                                const next = selected ? metrics.filter((m) => m !== key) : [...metrics, key];
                                updateExtras({ weather: { ...weatherCfg, metrics: next } });
                              }} className={`text-xs px-2 py-0.5 rounded-full border transition-colors ${selected ? "bg-primary/15 border-primary text-primary" : "border-border text-muted-foreground hover:border-foreground/30"}`}>
                                {label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                      {(weatherCfg.metrics || []).includes("waterTemp") && (
                        <p className="text-[10px] text-muted-foreground/70">Water temp source is configured per location in the Weather widget settings (left sidebar).</p>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <TrendingUp className="w-3.5 h-3.5 text-emerald-500" />
                  <span className="text-xs font-medium">Market data</span>
                </div>
                <Switch checked={!!stocksCfg.enabled} onCheckedChange={(checked) => updateExtras({ stocks: { ...stocksCfg, enabled: checked } })} />
              </div>
              {stocksCfg.enabled && (
                <div className="pl-6 space-y-2">
                  {marketTickers.length === 0 ? (
                    <p className="text-xs text-muted-foreground italic">No tickers configured. Add them in Sections market widget.</p>
                  ) : (
                    <>
                      <div className="flex items-center gap-3">
                        <label className="text-xs text-muted-foreground">Tickers:</label>
                        <select className="text-xs bg-secondary rounded px-2 py-1 outline-none" value={stocksCfg.tickers === "all" ? "all" : "custom"} onChange={(e) => updateExtras({ stocks: { ...stocksCfg, tickers: e.target.value === "all" ? "all" : [] } })}>
                          <option value="all">All ({marketTickers.length})</option>
                          <option value="custom">Select…</option>
                        </select>
                      </div>
                      {stocksCfg.tickers !== "all" && (
                        <div className="flex flex-wrap gap-1.5">
                          {marketTickers.map((t) => {
                            const selected = Array.isArray(stocksCfg.tickers) && stocksCfg.tickers.includes(t.symbol);
                            return (
                              <button key={t.symbol} onClick={() => {
                                const current = Array.isArray(stocksCfg.tickers) ? stocksCfg.tickers : [];
                                const next = selected ? current.filter((s) => s !== t.symbol) : [...current, t.symbol];
                                updateExtras({ stocks: { ...stocksCfg, tickers: next } });
                              }} className={`text-xs px-2 py-0.5 rounded-full border transition-colors ${selected ? "bg-primary/15 border-primary text-primary" : "border-border text-muted-foreground hover:border-foreground/30"}`}>
                                {t.label || t.symbol}
                              </button>
                            );
                          })}
                        </div>
                      )}
                      <div className="flex items-center gap-3">
                        <label className="text-xs text-muted-foreground">Timeframe:</label>
                        <div className="flex gap-1">
                          {(["1d", "1w", "ytd", "5y"] as StockTimeframe[]).map((tf) => (
                            <button key={tf} onClick={() => updateExtras({ stocks: { ...stocksCfg, timeframe: tf } })} className={`text-xs px-2 py-0.5 rounded border transition-colors ${(stocksCfg.timeframe || "1d") === tf ? "bg-primary/15 border-primary text-primary" : "border-border text-muted-foreground hover:border-foreground/30"}`}>
                              {tf.toUpperCase()}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="flex items-center gap-3">
                        <label className="text-xs text-muted-foreground">2nd timeframe:</label>
                        <div className="flex gap-1">
                          <button onClick={() => updateExtras({ stocks: { ...stocksCfg, timeframe2: null } })} className={`text-xs px-2 py-0.5 rounded border transition-colors ${!stocksCfg.timeframe2 ? "bg-primary/15 border-primary text-primary" : "border-border text-muted-foreground hover:border-foreground/30"}`}>None</button>
                          {(["1d", "1w", "ytd", "5y"] as StockTimeframe[]).filter((tf) => tf !== (stocksCfg.timeframe || "1d")).map((tf) => (
                            <button key={tf} onClick={() => updateExtras({ stocks: { ...stocksCfg, timeframe2: tf } })} className={`text-xs px-2 py-0.5 rounded border transition-colors ${stocksCfg.timeframe2 === tf ? "bg-primary/15 border-primary text-primary" : "border-border text-muted-foreground hover:border-foreground/30"}`}>
                              {tf.toUpperCase()}
                            </button>
                          ))}
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        );
      })()}
    </section>)}
  </PreferenceForm>;
}
