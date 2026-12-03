import { useState, useEffect } from "react";
import { Sun, Cloud, CloudRain, Wind, Droplets, Loader2, MapPin, Sunrise, Sunset } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { ScrollArea } from "@/components/ui/scroll-area";

interface WeatherLocation {
  id: string;
  city: string;
  lat: number;
  lon: number;
}

interface DetailForecast {
  date: string;
  weekday: string;
  shortLabel: string;
  sunshineMins: number;
  minTemp: number;
  maxTemp: number;
  weatherCode: number;
  precipMm: number;
  precipHours: number;
  precipProbMax: number;
  windMax: number;
  windGusts: number;
  uvMax: number;
  sunrise: string;
  sunset: string;
}

const WMO_DESCRIPTIONS: Record<number, string> = {
  0: "Clear sky",
  1: "Mainly clear",
  2: "Partly cloudy",
  3: "Overcast",
  45: "Fog",
  48: "Icy fog",
  51: "Light drizzle",
  53: "Moderate drizzle",
  55: "Dense drizzle",
  61: "Slight rain",
  63: "Moderate rain",
  65: "Heavy rain",
  71: "Slight snow",
  73: "Moderate snow",
  75: "Heavy snow",
  77: "Snow grains",
  80: "Slight showers",
  81: "Moderate showers",
  82: "Violent showers",
  85: "Slight snow showers",
  86: "Heavy snow showers",
  95: "Thunderstorm",
  96: "Thunderstorm w/ hail",
  99: "Thunderstorm w/ heavy hail",
};

function getWeatherDesc(code: number) {
  return WMO_DESCRIPTIONS[code] ?? "Unknown";
}

function getWeatherIcon(code: number, sunMins: number): "sun" | "partly" | "cloud" | "rain" {
  if (code === 0 || code === 1) return "sun";
  if (code <= 3) return sunMins > 200 ? "partly" : "cloud";
  if ((code >= 51 && code <= 99) || (code >= 20 && code <= 29)) return "rain";
  return sunMins > 240 ? "sun" : "cloud";
}

function WeatherIcon({ type, size = "md" }: { type: "sun" | "partly" | "cloud" | "rain"; size?: "sm" | "md" | "lg" }) {
  const cls = size === "lg" ? "w-6 h-6" : size === "sm" ? "w-3.5 h-3.5" : "w-4 h-4";
  if (type === "sun" || type === "partly") return <Sun className={`${cls} text-[hsl(var(--weather-sun))]`} />;
  if (type === "rain") return <CloudRain className={`${cls} text-[hsl(var(--weather-rain))]`} />;
  return <Cloud className={`${cls} text-muted-foreground`} />;
}

function formatTime(iso: string) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit", hour12: false });
  } catch {
    return iso;
  }
}

function Bar({ value, max, colorClass }: { value: number; max: number; colorClass: string }) {
  const pct = Math.min(100, Math.round((value / Math.max(max, 1)) * 100));
  return (
    <div className="w-full h-1.5 rounded-full bg-muted overflow-hidden">
      <div className={`h-full rounded-full ${colorClass}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

async function fetchDetailWeather(lat: number, lon: number): Promise<DetailForecast[]> {
  const res = await fetch(
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
      `&daily=sunshine_duration,temperature_2m_min,temperature_2m_max,weather_code,` +
      `precipitation_sum,precipitation_hours,precipitation_probability_max,` +
      `wind_speed_10m_max,wind_gusts_10m_max,uv_index_max,sunrise,sunset` +
      `&forecast_days=14&timezone=auto`
  );
  const json = await res.json();
  const d = json.daily;
  const today = new Date(new Date().toDateString());
  return (d.time || []).map((date: string, i: number) => {
    const dt = new Date(date);
    const diffDays = Math.round((dt.getTime() - today.getTime()) / 86400000);
    const weekday = dt.toLocaleDateString("en", { weekday: "short" });
    const dayNum = dt.toLocaleDateString("en", { day: "numeric" });
    const month = dt.toLocaleDateString("en", { month: "short" });
    return {
      date,
      weekday,
      shortLabel: diffDays === 0 ? "Today" : diffDays === 1 ? "Tomorrow" : `${weekday}, ${dayNum} ${month}`,
      sunshineMins: Math.round((d.sunshine_duration[i] || 0) / 60),
      minTemp: Math.round(d.temperature_2m_min[i] ?? 0),
      maxTemp: Math.round(d.temperature_2m_max[i] ?? 0),
      weatherCode: d.weather_code[i] ?? 0,
      precipMm: Math.round((d.precipitation_sum[i] ?? 0) * 10) / 10,
      precipHours: d.precipitation_hours[i] ?? 0,
      precipProbMax: d.precipitation_probability_max[i] ?? 0,
      windMax: Math.round(d.wind_speed_10m_max[i] ?? 0),
      windGusts: Math.round(d.wind_gusts_10m_max[i] ?? 0),
      uvMax: Math.round((d.uv_index_max[i] ?? 0) * 10) / 10,
      sunrise: d.sunrise[i] ?? "",
      sunset: d.sunset[i] ?? "",
    };
  });
}

function uvLabel(uv: number) {
  if (uv < 3) return { label: "Low", cls: "text-[hsl(var(--weather-sun))]" };
  if (uv < 6) return { label: "Moderate", cls: "text-[hsl(var(--weather-sun)/0.8)]" };
  if (uv < 8) return { label: "High", cls: "text-destructive/80" };
  return { label: "Very High", cls: "text-destructive" };
}

interface Props {
  open: boolean;
  onClose: () => void;
  location: WeatherLocation;
}

export default function WeatherDetailModal({ open, onClose, location }: Props) {
  const [days, setDays] = useState<DetailForecast[]>([]);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState("overview");

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    fetchDetailWeather(location.lat, location.lon)
      .then(setDays)
      .catch(console.error)
      .finally(() => setLoading(false));
  }, [open, location]);

  const maxPrecip = Math.max(...days.map((d) => d.precipMm), 1);
  const maxWind = Math.max(...days.map((d) => d.windGusts), 1);
  const maxSun = 720;

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-2xl w-full flex flex-col p-0 gap-0 overflow-hidden" style={{ maxHeight: "90vh" }}>
        <DialogHeader className="px-5 pt-5 pb-3 border-b border-border shrink-0">
          <DialogTitle className="flex items-center gap-2 text-base">
            <Sun className="w-4 h-4 text-[hsl(var(--weather-sun))]" />
            {location.city}
            <span className="text-xs font-normal text-muted-foreground ml-1 flex items-center gap-1">
              <MapPin className="w-3 h-3" />
              {location.lat.toFixed(2)}, {location.lon.toFixed(2)}
            </span>
          </DialogTitle>
        </DialogHeader>

        {loading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <Tabs value={tab} onValueChange={setTab} className="flex flex-col flex-1 min-h-0">
            <TabsList className="mx-5 mt-3 mb-0 shrink-0 h-8 w-fit">
              <TabsTrigger value="overview" className="text-xs px-3 h-6">Overview</TabsTrigger>
              <TabsTrigger value="temperature" className="text-xs px-3 h-6">Temperature</TabsTrigger>
              <TabsTrigger value="sun" className="text-xs px-3 h-6">Sun & UV</TabsTrigger>
              <TabsTrigger value="rain" className="text-xs px-3 h-6">Rain & Wind</TabsTrigger>
            </TabsList>

            {/* OVERVIEW */}
            <TabsContent value="overview" className="mt-0 pt-3">
              <ScrollArea className="h-[calc(90vh-140px)] px-5 pb-5">
                <div className="space-y-1.5">
                  {days.map((day, i) => {
                    const icon = getWeatherIcon(day.weatherCode, day.sunshineMins);
                    const hrs = Math.floor(day.sunshineMins / 60);
                    const mins = day.sunshineMins % 60;
                    const sunLabel = hrs > 0 ? `${hrs}h${mins > 0 ? `${mins}m` : ""}` : `${mins}m`;
                    return (
                      <div
                        key={day.date}
                        className={`grid grid-cols-[120px_1fr_auto] items-center gap-3 px-3 py-2.5 rounded-lg ${i === 0 ? "bg-secondary/60" : "bg-secondary/20"}`}
                      >
                        {/* Day + icon */}
                        <div className="flex items-center gap-2 min-w-0">
                          <WeatherIcon type={icon} size="sm" />
                          <div className="min-w-0">
                            <div className={`text-xs font-medium truncate ${i === 0 ? "text-foreground" : "text-foreground/80"}`}>
                              {day.shortLabel}
                            </div>
                            <div className="text-[10px] text-muted-foreground truncate">{getWeatherDesc(day.weatherCode)}</div>
                          </div>
                        </div>

                        {/* Stats row */}
                        <div className="flex items-center gap-3 text-[10px] text-muted-foreground flex-wrap">
                          <span className="flex items-center gap-0.5">
                            <Sun className="w-2.5 h-2.5 text-[hsl(var(--weather-sun)/0.7)]" />
                            {sunLabel}
                          </span>
                          {day.precipMm > 0 && (
                            <span className="flex items-center gap-0.5">
                              <Droplets className="w-2.5 h-2.5 text-[hsl(var(--weather-rain)/0.8)]" />
                              {day.precipMm}mm
                            </span>
                          )}
                          {day.precipProbMax > 10 && (
                            <span className="flex items-center gap-0.5 text-[hsl(var(--weather-rain)/0.8)]">
                              {day.precipProbMax}%
                            </span>
                          )}
                          <span className="flex items-center gap-0.5">
                            <Wind className="w-2.5 h-2.5" />
                            {day.windMax} km/h
                          </span>
                          <span className="flex items-center gap-0.5">
                            <Sunrise className="w-2.5 h-2.5 text-[hsl(var(--weather-sun)/0.6)]" />
                            {formatTime(day.sunrise)}
                          </span>
                          <span className="flex items-center gap-0.5">
                            <Sunset className="w-2.5 h-2.5 text-[hsl(var(--weather-sun)/0.4)]" />
                            {formatTime(day.sunset)}
                          </span>
                        </div>

                        {/* Temp */}
                        <div className="text-xs font-semibold tabular-nums whitespace-nowrap text-right">
                          <span className="text-muted-foreground font-normal">{day.minTemp}–</span>
                          {day.maxTemp}°
                        </div>
                      </div>
                    );
                  })}
                </div>
              </ScrollArea>
            </TabsContent>

            {/* TEMPERATURE */}
            <TabsContent value="temperature" className="mt-0 pt-3">
              <ScrollArea className="h-[calc(90vh-140px)] px-5 pb-5">
                <div className="space-y-1.5">
                  {days.map((day, i) => {
                    const range = day.maxTemp - day.minTemp;
                    const globalMin = Math.min(...days.map((d) => d.minTemp));
                    const globalMax = Math.max(...days.map((d) => d.maxTemp));
                    const span = globalMax - globalMin || 1;
                    const leftPct = ((day.minTemp - globalMin) / span) * 100;
                    const widthPct = (range / span) * 100;
                    return (
                      <div key={day.date} className={`px-3 py-2.5 rounded-lg ${i === 0 ? "bg-secondary/60" : "bg-secondary/20"}`}>
                        <div className="flex items-center gap-3 mb-1.5">
                          <span className="w-24 text-xs text-foreground/80 shrink-0">{day.shortLabel}</span>
                          <span className="text-[10px] text-muted-foreground tabular-nums w-8 text-right">{day.minTemp}°</span>
                          <div className="flex-1 h-2 rounded-full bg-muted relative overflow-hidden">
                            <div
                              className="absolute h-full rounded-full bg-gradient-to-r from-[hsl(var(--weather-rain)/0.6)] to-[hsl(var(--weather-sun)/0.8)]"
                              style={{ left: `${leftPct}%`, width: `${Math.max(widthPct, 4)}%` }}
                            />
                          </div>
                          <span className="text-[10px] font-semibold text-foreground tabular-nums w-8">{day.maxTemp}°</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <p className="text-[10px] text-muted-foreground/50 text-center mt-3">Bar width shows relative daily range across the 14-day period</p>
              </ScrollArea>
            </TabsContent>

            {/* SUN & UV */}
            <TabsContent value="sun" className="mt-0 pt-3">
              <ScrollArea className="h-[calc(90vh-140px)] px-5 pb-5">
                <div className="space-y-1.5">
                  {days.map((day, i) => {
                    const hrs = Math.floor(day.sunshineMins / 60);
                    const mins = day.sunshineMins % 60;
                    const sunLabel = hrs > 0 ? `${hrs}h ${mins > 0 ? `${mins}m` : ""}`.trim() : `${mins}m`;
                    const sunPct = Math.min(100, Math.round((day.sunshineMins / maxSun) * 100));
                    const uv = uvLabel(day.uvMax);
                    return (
                      <div key={day.date} className={`px-3 py-2.5 rounded-lg ${i === 0 ? "bg-secondary/60" : "bg-secondary/20"}`}>
                        <div className="flex items-center gap-3 mb-1">
                          <span className="w-24 text-xs text-foreground/80 shrink-0">{day.shortLabel}</span>
                          <div className="flex-1 space-y-1">
                            <div className="flex justify-between text-[10px] text-muted-foreground">
                              <span className="flex items-center gap-1">
                                <Sun className="w-2.5 h-2.5 text-[hsl(var(--weather-sun)/0.8)]" /> {sunLabel}
                              </span>
                              <span className="flex items-center gap-1">
                                <Sunrise className="w-2.5 h-2.5 text-[hsl(var(--weather-sun)/0.6)]" />
                                {formatTime(day.sunrise)}
                                <Sunset className="w-2.5 h-2.5 text-[hsl(var(--weather-sun)/0.4)] ml-1" />
                                {formatTime(day.sunset)}
                              </span>
                            </div>
                            <Bar
                              value={day.sunshineMins}
                              max={maxSun}
                              colorClass={
                                sunPct >= 70
                                  ? "bg-[hsl(var(--weather-sun))]"
                                  : sunPct >= 40
                                  ? "bg-[hsl(var(--weather-sun)/0.6)]"
                                  : "bg-muted-foreground/30"
                              }
                            />
                          </div>
                          <div className={`text-[10px] font-medium w-16 text-right ${uv.cls}`}>
                            UV {day.uvMax} <span className="font-normal text-muted-foreground">({uv.label})</span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </ScrollArea>
            </TabsContent>

            {/* RAIN & WIND */}
            <TabsContent value="rain" className="mt-0 pt-3">
              <ScrollArea className="h-[calc(90vh-140px)] px-5 pb-5">
                <div className="space-y-1.5">
                  {days.map((day, i) => (
                    <div key={day.date} className={`px-3 py-2.5 rounded-lg ${i === 0 ? "bg-secondary/60" : "bg-secondary/20"}`}>
                      <div className="flex items-center gap-3 mb-1.5">
                        <span className="w-24 text-xs text-foreground/80 shrink-0">{day.shortLabel}</span>
                        <div className="flex-1 space-y-1.5">
                          {/* Precipitation */}
                          <div className="flex items-center gap-2">
                            <Droplets className="w-2.5 h-2.5 text-[hsl(var(--weather-rain)/0.8)] shrink-0" />
                            <div className="flex-1">
                              <Bar value={day.precipMm} max={maxPrecip} colorClass="bg-[hsl(var(--weather-rain)/0.6)]" />
                            </div>
                            <span className="text-[10px] text-muted-foreground tabular-nums w-12 text-right">
                              {day.precipMm > 0 ? `${day.precipMm}mm` : "—"}
                              {day.precipProbMax > 0 && (
                                <span className="text-[hsl(var(--weather-rain)/0.8)]"> {day.precipProbMax}%</span>
                              )}
                            </span>
                          </div>
                          {/* Wind */}
                          <div className="flex items-center gap-2">
                            <Wind className="w-2.5 h-2.5 text-muted-foreground shrink-0" />
                            <div className="flex-1">
                              <Bar value={day.windGusts} max={maxWind} colorClass="bg-muted-foreground/50" />
                            </div>
                            <span className="text-[10px] text-muted-foreground tabular-nums w-12 text-right">
                              {day.windMax}
                              <span className="text-muted-foreground/50"> / {day.windGusts}</span> km/h
                            </span>
                          </div>
                        </div>
                      </div>
                      {day.precipHours > 0 && (
                        <div className="text-[10px] text-muted-foreground/60 ml-[102px]">
                          Precip for {day.precipHours}h
                        </div>
                      )}
                    </div>
                  ))}
                </div>
                <p className="text-[10px] text-muted-foreground/50 text-center mt-3">Wind: avg max / gusts · Precip probability shown in %</p>
              </ScrollArea>
            </TabsContent>
          </Tabs>
        )}
      </DialogContent>
    </Dialog>
  );
}
