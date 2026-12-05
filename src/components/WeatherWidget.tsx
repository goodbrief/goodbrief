import { geocode } from "./settings/recap/widgetInputs";
import type { DayForecast } from "@/lib/preferencesApi";
import { useState, useEffect } from "react";
import { Sun, Cloud, CloudRain, Settings, MapPin, Loader2, ChevronDown, Plus, X, ChevronLeft, ChevronRight } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { fetchUserPreferences, saveUserPreferences, type WeatherLocation, type WaterTempSource, type WaterTempSourceType } from "@/lib/preferencesApi";
import WeatherDetailModal from "@/components/WeatherDetailModal";

function getWeatherIcon(code: number, sunMins: number): "sun" | "partly" | "cloud" | "rain" {
  if (code === 0 || code === 1) return "sun";
  if (code <= 3) return sunMins > 200 ? "partly" : "cloud";
  if ((code >= 51 && code <= 99) || (code >= 20 && code <= 29)) return "rain";
  return sunMins > 240 ? "sun" : "cloud";
}

function SunBar({ minutes, max = 720 }: { minutes: number; max?: number }) {
  const pct = Math.min(100, Math.round((minutes / max) * 100));
  const colorClass =
    pct >= 70
      ? "bg-[hsl(var(--weather-sun))]"
      : pct >= 40
      ? "bg-[hsl(var(--weather-sun)/0.6)]"
      : "bg-muted-foreground/20";
  return (
    <div className="w-full h-0.5 rounded-full bg-muted mt-0.5 overflow-hidden">
      <div className={`h-full rounded-full transition-all ${colorClass}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

function WeatherIcon({ type }: { type: "sun" | "partly" | "cloud" | "rain" }) {
  if (type === "sun" || type === "partly")
    return <Sun className="w-3.5 h-3.5 text-[hsl(var(--weather-sun))]" />;
  if (type === "rain") return <CloudRain className="w-3.5 h-3.5 text-[hsl(var(--weather-rain))]" />;
  return <Cloud className="w-3.5 h-3.5 text-muted-foreground" />;
}

async function fetchWeatherNow(lat: number, lon: number): Promise<DayForecast[]> {
  const res = await fetch(
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
      `&daily=sunshine_duration,temperature_2m_min,temperature_2m_max,weather_code` +
      `&forecast_days=14&timezone=auto`
  );
  const json = await res.json();
  return (json.daily?.time || []).map((date: string, i: number) => {
    const dt = new Date(date);
    return {
      date,
      shortLabel: dt.toLocaleDateString("en", { weekday: "short" }),
      sunshineMins: Math.round((json.daily.sunshine_duration[i] || 0) / 60),
      minTemp: Math.round(json.daily.temperature_2m_min[i] ?? 0),
      maxTemp: Math.round(json.daily.temperature_2m_max[i] ?? 0),
      weatherCode: json.daily.weather_code[i] ?? 0,
    };
  });
}

interface WeatherWidgetProps {
  editor?: boolean;
  onOpenSettings?: () => void;
  expanded: boolean;
  onToggle: () => void;
}

export default function WeatherWidget({ expanded, onToggle, editor = false, onOpenSettings }: WeatherWidgetProps) {
  const [locations, setLocations] = useState<WeatherLocation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [forecasts, setForecasts] = useState<Record<string, DayForecast[]>>({});
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showDetail, setShowDetail] = useState(false);
  const [cityInput, setCityInput] = useState("");
  const [geocoding, setGeocoding] = useState(false);
  const [geoError, setGeoError] = useState("");

  // Load locations + cached forecasts from preferences
  useEffect(() => {
    fetchUserPreferences()
      .then((p) => {
        const wp = p.weather;
        if (!wp) { setLoading(false); return; }

        let locs: WeatherLocation[] = wp.locations || [];
        // Migrate legacy single location
        if (!wp.locations && wp.lat != null && wp.lon != null && wp.city) {
          locs = [{ id: "legacy", city: wp.city, lat: wp.lat, lon: wp.lon }];
        }
        if (locs.length === 0) { setLoading(false); return; }

        setLocations(locs);
        const aid = wp.activeLocationId || locs[0].id;
        setActiveId(aid);

        // Load cached forecasts, fall back to live fetch for uncached locations
        if (editor) return;
        const cache = wp.cache || [];
        const fc: Record<string, DayForecast[]> = {};
        for (const c of cache) {
          fc[c.locationId] = c.days;
        }
        setForecasts(fc);

        // If cache is missing or stale (>2h), trigger backend refresh
        const cacheAge = cache.length > 0 && cache[0].updatedAt
          ? Date.now() - new Date(cache[0].updatedAt).getTime()
          : Infinity;
        const needsRefresh = cache.length === 0 || locs.some(l => !fc[l.id]) || cacheAge > 2 * 60 * 60 * 1000;
        if (needsRefresh) {
          // Live-fetch uncached locations immediately (no water temp)
          const uncached = locs.filter(l => !fc[l.id]);
          for (const loc of uncached) {
            fetchWeatherNow(loc.lat, loc.lon)
              .then(days => setForecasts(prev => ({ ...prev, [loc.id]: days })))
              .catch(() => {});
          }
          // Trigger backend refresh (includes water temp), then reload cache
          (async () => {
            const { getIdToken } = await import("@/lib/firebase-auth");
            const token = await getIdToken();
            if (!token) return;
            const apiUrl = import.meta.env.VITE_API_URL || "";
            return fetch(`${apiUrl}/api/feeds/refresh-weather`, {
              method: "POST",
              headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            });
          })()
            .then(() => fetchUserPreferences())
            .then((p2) => {
              const refreshed = p2.weather?.cache || [];
              if (refreshed.length > 0) {
                const fc2: Record<string, DayForecast[]> = {};
                for (const c of refreshed) fc2[c.locationId] = c.days;
                setForecasts(fc2);
              }
            })
            .catch(() => {});
        }
      })
      .catch(() => setLoadFailed(true))
      .finally(() => setLoading(false));
  }, [editor]);

  const savePrefs = async (locs: WeatherLocation[], aid: string | null) => {
    await saveUserPreferences({
      weather: { locations: locs, activeLocationId: aid ?? undefined },
    });
    if (editor) window.dispatchEvent(new Event("goodbrief:weather-changed"));
  };

  const handleAddCity = async () => {
    if (!cityInput.trim()) return;
    setGeocoding(true);
    setGeoError("");
    try {
      const result = await geocode(cityInput.trim());
      if (!result) {
        setGeoError("City not found. Try a different name.");
        return;
      }
      const newLoc: WeatherLocation = {
        id: `loc_${Date.now()}`,
        city: result.name,
        lat: result.lat,
        lon: result.lon,
      };
      const newLocs = [...locations, newLoc];
      setLocations(newLocs);
      setActiveId(newLoc.id);
      await savePrefs(newLocs, newLoc.id);
      setCityInput("");
      setGeoError("");
      // Fetch forecast immediately so user doesn't wait for next sync
      fetchWeatherNow(newLoc.lat, newLoc.lon)
        .then(days => setForecasts(prev => ({ ...prev, [newLoc.id]: days })))
        .catch(() => {});
    } catch {
      setGeoError("Failed to look up city.");
    } finally {
      setGeocoding(false);
    }
  };

  const handleRemoveLocation = async (id: string) => {
    const newLocs = locations.filter((l) => l.id !== id);
    setLocations(newLocs);
    setForecasts((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    const newActive = activeId === id ? (newLocs[0]?.id ?? null) : activeId;
    setActiveId(newActive);
    await savePrefs(newLocs, newActive);
  };

  const activeIdx = locations.findIndex((l) => l.id === activeId);
  const activeLocation = locations[activeIdx] ?? null;
  const forecast = activeId ? forecasts[activeId] ?? null : null;

  const goNext = () => {
    if (activeIdx < locations.length - 1) {
      const next = locations[activeIdx + 1];
      setActiveId(next.id);
      savePrefs(locations, next.id);
    }
  };
  const goPrev = () => {
    if (activeIdx > 0) {
      const prev = locations[activeIdx - 1];
      setActiveId(prev.id);
      savePrefs(locations, prev.id);
    }
  };

  const hasLocations = locations.length > 0;

  const fields = (
        <div className="space-y-4 pt-1">
          {/* Existing locations */}
          {locations.length > 0 && (
            <div className="space-y-1">
              {locations.map((loc) => (
                <div key={loc.id} className="rounded-lg bg-secondary/50">
                  <div className="flex items-center justify-between px-3 py-1.5 text-sm">
                    <div className="flex items-center gap-2">
                      <MapPin className="w-3 h-3 text-muted-foreground shrink-0" />
                      <span className="text-foreground">{loc.city}</span>
                    </div>
                    <button
                      onClick={() => handleRemoveLocation(loc.id)}
                      className="p-0.5 rounded hover:bg-destructive/20 hover:text-destructive transition-colors text-muted-foreground"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  {/* Water temp source config */}
                  <div className="px-3 pb-2 pt-0.5">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[10px] text-muted-foreground">🌊 Water temp:</span>
                      {([
                        { type: "none" as const, label: "Off" },
                        { type: "marine" as WaterTempSourceType, label: "Sea" },
                        { type: "alplakes" as WaterTempSourceType, label: "Lake" },
                      ]).map(({ type, label }) => {
                        const current = loc.waterTemp?.type || "none";
                        const selected = (type === "none" && !loc.waterTemp) || current === type;
                        return (
                          <button
                            key={type}
                            onClick={() => {
                              const updated = locations.map(l => {
                                if (l.id !== loc.id) return l;
                                if (type === "none") {
                                  const { waterTemp: _, ...rest } = l;
                                  return rest as WeatherLocation;
                                }
                                const src: WaterTempSource = { type: type as WaterTempSourceType };
                                if (type === "alplakes") src.lake = l.waterTemp?.lake || "zurich";
                                return { ...l, waterTemp: src };
                              });
                              setLocations(updated);
                              savePrefs(updated, activeId);
                            }}
                            className={`text-[10px] px-1.5 py-0.5 rounded-full border transition-colors ${selected ? "bg-primary/15 border-primary text-primary" : "border-border text-muted-foreground hover:border-foreground/30"}`}
                          >
                            {label}
                          </button>
                        );
                      })}
                      {loc.waterTemp?.type === "alplakes" && (
                        <select
                          className="text-[10px] border rounded px-1 py-0.5 bg-background"
                          value={loc.waterTemp.lake || "zurich"}
                          onChange={(e) => {
                            const updated = locations.map(l =>
                              l.id === loc.id ? { ...l, waterTemp: { type: "alplakes" as const, lake: e.target.value } } : l
                            );
                            setLocations(updated);
                            savePrefs(updated, activeId);
                          }}
                        >
                          {[
                            { id: "zurich", label: "Zurich" },
                            { id: "geneva", label: "Geneva" },
                            { id: "biel", label: "Biel" },
                            { id: "murten", label: "Murten" },
                            { id: "lugano", label: "Lugano" },
                            { id: "hallwil", label: "Hallwil" },
                            { id: "greifensee", label: "Greifensee" },
                            { id: "ageri", label: "Aegeri" },
                            { id: "joux", label: "Joux" },
                            { id: "stmoritz", label: "St. Moritz" },
                            { id: "garda", label: "Garda" },
                            { id: "caldonazzo", label: "Caldonazzo" },
                          ].map((l) => (
                            <option key={l.id} value={l.id}>{l.label}</option>
                          ))}
                        </select>
                      )}
                    </div>
                    <p className="text-[9px] text-muted-foreground/60 mt-1">Data updates hourly with feed sync.</p>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Add new location */}
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground">
              Add a location — powered by{" "}
              <a href="https://open-meteo.com" target="_blank" rel="noreferrer" className="underline">
                Open-Meteo
              </a>
            </p>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <MapPin className="absolute left-2.5 top-2.5 w-3.5 h-3.5 text-muted-foreground" />
                <Input
                  className="pl-8"
                  placeholder="e.g. Zurich, Berlin, New York"
                  value={cityInput}
                  onChange={(e) => setCityInput(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleAddCity()}
                />
              </div>
              <Button aria-label="Add location" onClick={handleAddCity} disabled={geocoding || !cityInput.trim()} size="sm">
                {geocoding ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
              </Button>
            </div>
            {geoError && <p className="text-xs text-destructive">{geoError}</p>}
          </div>
        </div>
  );
  if (editor) return <section id="weather" className="min-h-0 flex-1 overflow-y-auto p-4"><h3 className="font-semibold">Weather locations</h3>{loading ? <p>Loading locations…</p> : loadFailed ? <p role="alert">Could not load weather locations.</p> : fields}</section>;
  const settingsDialog = (
    <Dialog open={showSettings} onOpenChange={setShowSettings}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sun className="w-4 h-4 text-[hsl(var(--weather-sun))]" /> Weather Locations
          </DialogTitle>
        </DialogHeader>
        {fields}
      </DialogContent>
    </Dialog>
  );

  if (!hasLocations) {
    return (
      <>
        <div className="pt-2">
          <button
            onClick={onOpenSettings ?? (() => setShowSettings(true))}
            className="w-full flex items-center gap-2 px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground transition-colors"
          >
            <Sun className="w-3 h-3" /> Weather
            <span className="ml-auto text-[10px] font-normal normal-case text-muted-foreground/50">
              Set location →
            </span>
          </button>
        </div>
        {settingsDialog}
      </>
    );
  }

  return (
    <>
      <div className="pt-2">
        {/* Section header */}
        <div className="flex items-center">
          <button
            onClick={onToggle}
            className="flex-1 flex items-center gap-2 px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground transition-colors min-w-0"
          >
            <Sun className="w-3 h-3 shrink-0" />
            {/* Location name + prev/next if multiple */}
            {locations.length > 1 ? (
              <div className="flex items-center gap-0.5 min-w-0 flex-1">
                <button
                  onClick={(e) => { e.stopPropagation(); goPrev(); }}
                  disabled={activeIdx === 0}
                  className="p-0.5 rounded hover:bg-secondary transition-colors disabled:opacity-30 normal-case"
                >
                  <ChevronLeft className="w-3 h-3" />
                </button>
                <span className="truncate text-[10px]">
                  {activeLocation?.city.split(",")[0] ?? "Weather"}
                </span>
                <button
                  onClick={(e) => { e.stopPropagation(); goNext(); }}
                  disabled={activeIdx === locations.length - 1}
                  className="p-0.5 rounded hover:bg-secondary transition-colors disabled:opacity-30 normal-case"
                >
                  <ChevronRight className="w-3 h-3" />
                </button>
                {/* dot indicators */}
                <div className="flex gap-0.5 ml-0.5">
                  {locations.map((l) => (
                    <span
                      key={l.id}
                      className={`w-1 h-1 rounded-full transition-colors ${l.id === activeId ? "bg-foreground/60" : "bg-muted-foreground/25"}`}
                    />
                  ))}
                </div>
              </div>
            ) : (
              <span className="truncate">{activeLocation?.city.split(",")[0] ?? "Weather"}</span>
            )}
            <ChevronDown
              className={`w-3 h-3 ml-auto shrink-0 transition-transform ${expanded ? "" : "-rotate-90"}`}
            />
          </button>
          <button
            onClick={onOpenSettings ?? (() => setShowSettings(true))}
            className="p-1 mr-2 rounded hover:bg-secondary transition-colors shrink-0"
            title="Weather settings"
          >
            <Settings className="w-3.5 h-3.5 text-muted-foreground" />
          </button>
        </div>

        {expanded && (
          <button
            onClick={() => activeLocation && setShowDetail(true)}
            className="mx-3 mt-1 mb-1 rounded-xl border border-border bg-card/50 overflow-hidden w-[calc(100%-1.5rem)] text-left hover:bg-card/80 transition-colors cursor-pointer group"
            title="Click for full forecast details"
          >
            {loading || !forecast ? (
              <div className="flex items-center justify-center py-4">
                {loading ? (
                  <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
                ) : (
                  <p className="text-[10px] text-muted-foreground">Forecast loading on next sync…</p>
                )}
              </div>
            ) : (
              <div className="overflow-x-auto w-full" style={{ scrollbarWidth: "none" }}>
                <div
                  className="w-full"
                  style={{
                    display: "grid",
                    gridAutoFlow: "column",
                    gridAutoColumns: "calc(100% / 3)",
                  }}
                >
                  {forecast.map((day, i) => {
                    const icon = getWeatherIcon(day.weatherCode, day.sunshineMins);
                    const hrs = Math.floor(day.sunshineMins / 60);
                    const mins = day.sunshineMins % 60;
                    const sunLabel = hrs > 0 ? `${hrs}h${mins > 0 ? `${mins}m` : ""}` : `${mins}m`;
                    return (
                      <div
                        key={day.date}
                        className={`flex flex-col items-center px-1.5 py-1.5 gap-0.5 ${i > 0 ? "border-l border-border" : ""}`}
                      >
                        <div className="flex items-center justify-between w-full gap-1">
                           <span className="text-[9px] font-medium text-muted-foreground tracking-wide truncate">
                             {day.shortLabel}
                           </span>
                           <span className="text-[9px] font-semibold text-foreground tabular-nums whitespace-nowrap">
                             <span className="text-muted-foreground font-normal">{day.minTemp}–</span>{day.maxTemp}°
                           </span>
                         </div>
                        <WeatherIcon type={icon} />
                        <div className="w-full">
                          <div className="flex items-center justify-between">
                            <Sun className="w-2 h-2 text-[hsl(var(--weather-sun)/0.7)] shrink-0" />
                            <span className="text-[8px] text-muted-foreground tabular-nums">{sunLabel}</span>
                          </div>
                          <SunBar minutes={day.sunshineMins} />
                        </div>
                        {day.waterTemp != null && (
                          <div className="flex items-center gap-0.5 w-full">
                            <span className="text-[8px]">🌊</span>
                            <span className="text-[8px] text-blue-500 dark:text-blue-400 tabular-nums font-medium">{day.waterTemp}°</span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </button>
        )}
      </div>

      {settingsDialog}
      {activeLocation && (
        <WeatherDetailModal
          open={showDetail}
          onClose={() => setShowDetail(false)}
          location={activeLocation}
        />
      )}
    </>
  );
}
