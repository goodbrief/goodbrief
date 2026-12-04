import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import { useEffect, useMemo, useState } from "react";
import { http } from "@/lib/http";
import {
  LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Legend,
} from "recharts";
import { ChevronDown, ChevronUp, BarChart3, ExternalLink, Search, RotateCcw } from "lucide-react";
import type { Feed } from "@/types/rss";
import { polymarketChartDomain, rankPolymarketMarkets } from "@/lib/polymarketChart";

interface Props {
  feed: Feed;
  refreshKey?: number;
}

interface MarketSnap {
  market_id: string;
  question: string;
  group_title: string | null;
  yes_price: number | null;
  volume_total: number;
  volume_24hr: number;
  closed: boolean;
}

interface EventSnap {
  event_id: string;
  event_slug: string;
  event_title: string;
  event_image: string | null;
  event_end_date: string | null;
  event_closed: boolean;
  event_volume_total: number;
  event_volume_24hr: number;
  markets: MarketSnap[];
}

interface DataPoint {
  id: string;
  extracted_at: string;
  data: EventSnap;
}

// Distinct colors for each market line. Borrowed from recharts defaults + adjusted.
const COLORS = [
  "hsl(var(--primary))",
  "hsl(200 70% 55%)",
  "hsl(280 65% 60%)",
  "hsl(35 80% 55%)",
  "hsl(160 60% 45%)",
  "hsl(0 70% 60%)",
  "hsl(185 70% 42%)",
  "hsl(325 65% 55%)",
  "hsl(85 60% 40%)",
  "hsl(235 65% 58%)",
];

const DEFAULT_CHART_MARKETS = 8;
const MAX_CHART_MARKETS = 10;

function fmtUSD(n: number): string {
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `$${(n / 1000).toFixed(1)}k`;
  return `$${Math.round(n).toLocaleString("en-US")}`;
}

function shortLabel(m: MarketSnap, maxLen = 26): string {
  const s = m.group_title || m.question || m.market_id;
  return s.length > maxLen ? s.slice(0, maxLen - 1).trimEnd() + "…" : s;
}

export default function PolymarketDataView({ feed, refreshKey }: Props) {
  const { displayZone: timeZone } = useReaderTimeZone();
  const [points, setPoints] = useState<DataPoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const [selectedMarketIds, setSelectedMarketIds] = useState<string[] | null>(null);
  const [marketPickerOpen, setMarketPickerOpen] = useState(false);
  const [marketSearch, setMarketSearch] = useState("");

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    // Rows come back {id, extracted_at, data} ordered extracted_at ASC.
    http
      .get<DataPoint[]>(`/api/feeds/${feed.id}/data-points`, { query: { limit: 180 } })
      .then((data) => {
        if (cancelled) return;
        if (Array.isArray(data)) {
          setPoints(data);
        }
        setLoading(false);
      })
      .catch(() => {
        // Old shim path swallowed errors (kept previous points, just stopped loading).
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [feed.id, refreshKey]);

  useEffect(() => {
    setSelectedMarketIds(null);
    setMarketPickerOpen(false);
    setMarketSearch("");
  }, [feed.id]);

  const latest = points[points.length - 1]?.data;
  const previous = points.length >= 2 ? points[points.length - 2]?.data : null;

  const rankedMarkets = useMemo(
    () => rankPolymarketMarkets(latest?.markets || []),
    [latest],
  );
  const defaultMarketIds = useMemo(
    () => rankedMarkets.slice(0, DEFAULT_CHART_MARKETS).map((market) => market.market_id),
    [rankedMarkets],
  );
  const visibleMarketIds = selectedMarketIds ?? defaultMarketIds;
  const visibleMarkets = visibleMarketIds
    .map((id) => latest?.markets.find((market) => market.market_id === id))
    .filter((market): market is MarketSnap => !!market);

  // Reshape points into one chart row per snapshot keyed by stable market ID.
  const chartData = useMemo(() => {
    return points.map((p) => {
      const row: Record<string, unknown> = {
        ts: new Date(p.extracted_at).getTime(),
        timestamp: new Date(p.extracted_at).toLocaleDateString("en-GB", { timeZone,
          day: "numeric", month: "short",
        }),
      };
      for (const m of p.data?.markets || []) {
        if (m.yes_price != null) row[m.market_id] = Math.round(m.yes_price * 1000) / 10; // pct
      }
      return row;
    });
  }, [points, timeZone]);
  const chartDomain = useMemo(
    () => polymarketChartDomain(chartData, visibleMarketIds),
    [chartData, visibleMarketIds],
  );
  const filteredPickerMarkets = useMemo(() => {
    const search = marketSearch.trim().toLowerCase();
    if (!search) return rankedMarkets;
    return rankedMarkets.filter((market) =>
      `${market.group_title || ""} ${market.question}`.toLowerCase().includes(search),
    );
  }, [marketSearch, rankedMarkets]);

  const toggleMarket = (marketId: string) => {
    const current = selectedMarketIds ?? defaultMarketIds;
    if (current.includes(marketId)) {
      if (current.length === 1) return;
      setSelectedMarketIds(current.filter((id) => id !== marketId));
      return;
    }
    if (current.length < MAX_CHART_MARKETS) setSelectedMarketIds([...current, marketId]);
  };

  if (loading) {
    return (
      <div className="rounded-xl border border-border bg-secondary/30 px-3 py-2 text-xs text-muted-foreground">
        Loading prediction data…
      </div>
    );
  }
  if (points.length === 0 || !latest) {
    return (
      <div className="rounded-xl border border-border bg-secondary/30 px-3 py-2 text-xs text-muted-foreground">
        No snapshots yet. The next check-in will collect the first data point.
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-border bg-secondary/20">
      <button
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-secondary/40 rounded-t-xl transition-colors"
      >
        <BarChart3 className="w-4 h-4 text-primary" />
        <div className="flex-1 min-w-0">
          <div className="text-xs font-semibold text-foreground truncate">{latest.event_title}</div>
          <div className="text-[11px] text-muted-foreground">
            {latest.markets.length} market{latest.markets.length === 1 ? "" : "s"}
            {" · "}
            {points.length} snapshot{points.length === 1 ? "" : "s"}
            {" · 24h "}{fmtUSD(latest.event_volume_24hr)}
            {" · total "}{fmtUSD(latest.event_volume_total)}
            {latest.event_end_date && (
              <span> · resolves {latest.event_end_date.slice(0, 10)}</span>
            )}
          </div>
        </div>
        {expanded ? <ChevronUp className="w-4 h-4 text-muted-foreground" /> : <ChevronDown className="w-4 h-4 text-muted-foreground" />}
      </button>

      {expanded && (
        <div className="border-t border-border p-3 space-y-3">
          {/* Chart */}
          {chartData.length >= 2 ? (
            <div className="bg-background rounded-lg border border-border p-3">
              <div className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider mb-2">
                Yes % over time
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <p className="text-xs text-muted-foreground">
                  Showing {visibleMarkets.length} of {latest.markets.length} markets
                  {selectedMarketIds === null ? " · top current probabilities" : " · custom selection"}
                </p>
                <div className="flex items-center gap-1.5">
                  {selectedMarketIds !== null && (
                    <button onClick={() => setSelectedMarketIds(null)} className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] hover:bg-secondary">
                      <RotateCcw className="w-3 h-3" /> Top {Math.min(DEFAULT_CHART_MARKETS, latest.markets.length)}
                    </button>
                  )}
                  <button onClick={() => setMarketPickerOpen((open) => !open)} className="rounded-md border border-border px-2 py-1 text-[11px] hover:bg-secondary">
                    Choose markets
                  </button>
                </div>
              </div>
              {marketPickerOpen && (
                <div className="mb-3 rounded-lg border border-border bg-secondary/20 p-2">
                  <div className="relative mb-2">
                    <Search className="absolute left-2.5 top-2 w-3.5 h-3.5 text-muted-foreground" />
                    <input
                      value={marketSearch}
                      onChange={(event) => setMarketSearch(event.target.value)}
                      placeholder="Search all markets…"
                      className="w-full rounded-md border border-border bg-background py-1.5 pl-8 pr-2 text-xs outline-none focus:ring-1 focus:ring-primary"
                    />
                  </div>
                  <div className="max-h-48 overflow-y-auto grid sm:grid-cols-2 gap-1">
                    {filteredPickerMarkets.map((market) => {
                      const checked = visibleMarketIds.includes(market.market_id);
                      const atLimit = !checked && visibleMarketIds.length >= MAX_CHART_MARKETS;
                      return (
                        <label key={market.market_id} className={`flex items-center gap-2 rounded px-2 py-1.5 text-xs ${atLimit ? "opacity-45" : "hover:bg-secondary cursor-pointer"}`}>
                          <input type="checkbox" checked={checked} disabled={atLimit} onChange={() => toggleMarket(market.market_id)} />
                          <span className="truncate flex-1">{market.group_title || market.question}</span>
                          <span className="font-mono text-muted-foreground">{market.yes_price == null ? "—" : `${(market.yes_price * 100).toFixed(1)}%`}</span>
                        </label>
                      );
                    })}
                  </div>
                  <p className="mt-2 text-[10px] text-muted-foreground">Select 1–{MAX_CHART_MARKETS} markets to keep the chart readable.</p>
                </div>
              )}
              <ResponsiveContainer width="100%" height={220}>
                <LineChart data={chartData} margin={{ top: 4, right: 16, left: -8, bottom: 4 }}>
                  <CartesianGrid stroke="hsl(var(--border))" strokeDasharray="3 3" />
                  <XAxis dataKey="timestamp" tick={{ fontSize: 11 }} />
                  <YAxis
                    domain={chartDomain}
                    tick={{ fontSize: 11 }}
                    tickFormatter={(v) => `${v}%`}
                    width={42}
                  />
                  <Tooltip
                    formatter={(value: number, name: string) => [`${value.toFixed(1)}%`, name]}
                    contentStyle={{
                      background: "hsl(var(--background))",
                      border: "1px solid hsl(var(--border))",
                      borderRadius: 8,
                      fontSize: 12,
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  {visibleMarkets.map((market, i) => (
                    <Line
                      key={market.market_id}
                      type="monotone"
                      dataKey={market.market_id}
                      name={shortLabel(market, 28)}
                      stroke={COLORS[i % COLORS.length]}
                      strokeWidth={2}
                      dot={false}
                      activeDot={{ r: 4 }}
                      connectNulls
                      isAnimationActive={false}
                    />
                  ))}
                </LineChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="bg-background rounded-lg border border-border p-3 text-xs text-muted-foreground">
              Only one snapshot so far — chart appears after the next check-in.
            </div>
          )}

          {/* Current snapshot table */}
          <div className="bg-background rounded-lg border border-border overflow-auto max-h-[560px]">
            <div className="sticky top-0 z-20 bg-background px-3 py-2 text-[11px] font-semibold text-muted-foreground uppercase tracking-wider border-b border-border">
              Current snapshot
              <span className="font-normal normal-case ml-2 text-muted-foreground/70">
                {new Date(points[points.length - 1].extracted_at).toLocaleString("en-GB", { timeZone })}
              </span>
            </div>
            <table className="w-full text-xs">
              <thead className="sticky top-[33px] z-10 bg-background text-[10px] uppercase text-muted-foreground tracking-wider">
                <tr>
                  <th className="text-left px-3 py-1.5 font-medium">Market</th>
                  <th className="text-right px-3 py-1.5 font-medium">Yes %</th>
                  <th className="text-right px-3 py-1.5 font-medium">Δ vs last</th>
                  <th className="text-right px-3 py-1.5 font-medium">24h vol</th>
                  <th className="text-right px-3 py-1.5 font-medium">Total vol</th>
                </tr>
              </thead>
              <tbody>
                {rankedMarkets.map((m) => {
                  const prevM = previous?.markets?.find((p) => p.market_id === m.market_id);
                  const delta = (prevM && m.yes_price != null && prevM.yes_price != null)
                    ? (m.yes_price - prevM.yes_price)
                    : null;
                  const selectedIndex = visibleMarketIds.indexOf(m.market_id);
                  const color = selectedIndex >= 0 ? COLORS[selectedIndex % COLORS.length] : "hsl(var(--muted-foreground) / 0.35)";
                  return (
                    <tr key={m.market_id} className="border-t border-border/60">
                      <td className="px-3 py-1.5 truncate max-w-[260px]">
                        <span
                          className="inline-block w-2 h-2 rounded-full mr-2 align-middle"
                          style={{ background: color }}
                        />
                        {m.group_title || m.question}
                        {m.closed && (
                          <span className="ml-2 text-[10px] bg-blue-100 text-blue-900 dark:bg-blue-950 dark:text-blue-200 px-1.5 py-0.5 rounded-full">
                            resolved
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                        {m.yes_price != null ? `${(m.yes_price * 100).toFixed(1)}%` : "—"}
                      </td>
                      <td className="px-3 py-1.5 text-right font-mono tabular-nums" style={{
                        color: delta == null ? "var(--muted-foreground)" : delta >= 0 ? "#059669" : "#dc2626",
                      }}>
                        {delta == null
                          ? "—"
                          : `${delta >= 0 ? "+" : ""}${(delta * 100).toFixed(1)}pts`}
                      </td>
                      <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                        {fmtUSD(m.volume_24hr)}
                      </td>
                      <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                        {fmtUSD(m.volume_total)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="text-[11px] text-muted-foreground">
            <a
              href={`https://polymarket.com/event/${latest.event_slug}`}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-primary inline-flex items-center gap-1"
            >
              View on Polymarket <ExternalLink className="w-3 h-3" />
            </a>
          </div>
        </div>
      )}
    </div>
  );
}
