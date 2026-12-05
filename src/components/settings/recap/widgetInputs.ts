export async function geocode(query: string): Promise<{ lat: number; lon: number; name: string } | null> {
  const res = await fetch(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=1&language=en&format=json`
  );
  if (!res.ok) throw new Error("Location search failed");
  const json = await res.json();
  if (!json.results?.[0]) return null;
  const r = json.results[0];
  return {
    lat: r.latitude,
    lon: r.longitude,
    name: `${r.name}${r.admin1 ? ", " + r.admin1 : ""}`,
  };
}

export function tickerError(symbol: string, list: { symbol: string }[]) {
  if (!symbol) return "Symbol is required";
  if (!/^[A-Z0-9^=.-]{1,40}$/.test(symbol)) return "Enter a valid Yahoo Finance symbol";
  if (list.length >= 50) return "A watchlist supports at most 50 symbols";
  if (list.some(item => item.symbol.toUpperCase() === symbol)) return "Already in list";
  return "";
}
