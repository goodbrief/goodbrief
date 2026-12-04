import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import { useEffect, useState } from "react";
import { http } from "@/lib/http";
import { BarChart2, Table2, ChevronDown, ChevronUp, TrendingUp } from "lucide-react";
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Legend } from "recharts";
import type { Feed } from "@/types/rss";

interface DataPoint {
  id: string;
  extracted_at: string;
  data: Record<string, unknown>;
}

interface Props {
  feed: Feed;
}

function isNumeric(val: unknown): val is number {
  return typeof val === "number" && !isNaN(val);
}

function flattenForChart(dataPoints: DataPoint[], timeZone?: string): { timestamp: string; [key: string]: unknown }[] {
  return dataPoints.map((dp) => {
    const flat: Record<string, unknown> = {
      timestamp: new Date(dp.extracted_at).toLocaleDateString("en-GB", { timeZone,
        day: "numeric", month: "short",
      }),
    };
    // Try to flatten top-level numeric values
    const walk = (obj: Record<string, unknown>, prefix = "") => {
      for (const [k, v] of Object.entries(obj)) {
        const key = prefix ? `${prefix}.${k}` : k;
        if (isNumeric(v)) {
          flat[key] = v;
        } else if (Array.isArray(v) && v.length > 0 && typeof v[0] === "object" && v[0] !== null) {
          // For arrays of objects, take the first item's numeric fields
          walk(v[0] as Record<string, unknown>, key + "[0]");
        } else if (typeof v === "object" && v !== null && !Array.isArray(v)) {
          walk(v as Record<string, unknown>, key);
        }
      }
    };
    walk(dp.data);
    return flat as { timestamp: string; [key: string]: unknown };
  });
}

function getNumericKeys(flatData: ReturnType<typeof flattenForChart>): string[] {
  if (!flatData.length) return [];
  const keys = new Set<string>();
  flatData.forEach((row) => {
    Object.entries(row).forEach(([k, v]) => {
      if (k !== "timestamp" && isNumeric(v)) keys.add(k);
    });
  });
  return Array.from(keys).slice(0, 6); // max 6 chart lines
}

const CHART_COLORS = [
  "hsl(var(--primary))",
  "hsl(var(--chart-2, 200 70% 55%))",
  "hsl(var(--chart-3, 280 65% 60%))",
  "hsl(var(--chart-4, 35 80% 55%))",
  "hsl(var(--chart-5, 160 60% 45%))",
  "hsl(var(--destructive))",
];

export default function CrawlerDataView({ feed }: Props) {
  const { displayZone: timeZone } = useReaderTimeZone();
  const [dataPoints, setDataPoints] = useState<DataPoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<"chart" | "table">("chart");
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (!expanded) return;
    setLoading(true);
    // Rows come back {id, extracted_at, data} ordered extracted_at ASC.
    // The old shim never threw (errors → data null → []); the catch keeps
    // that user-visible behavior with the throwing http client.
    http
      .get<DataPoint[]>(`/api/feeds/${feed.id}/data-points`, { query: { limit: 50 } })
      .then((rows) => {
        setDataPoints(rows || []);
        setLoading(false);
      })
      .catch(() => {
        setDataPoints([]);
        setLoading(false);
      });
  }, [feed.id, expanded]);

  const schema = feed.extractionConfig?.json_schema as Record<string, unknown> | null | undefined;
  if (!schema) return null;

  const flatData = flattenForChart(dataPoints, timeZone);
  const numericKeys = getNumericKeys(flatData);
  const hasChartData = numericKeys.length > 0 && dataPoints.length > 1;

  // Build table columns from latest data point
  const latestData = dataPoints[dataPoints.length - 1]?.data;
  const tableRows = latestData
    ? (Array.isArray(latestData)
        ? latestData
        : Array.isArray(latestData.items) ? latestData.items
        : Array.isArray(latestData.rates) ? latestData.rates
        : Array.isArray(latestData.entries) ? latestData.entries
        : [latestData])
    : [];
  const tableColumns = tableRows.length > 0 && typeof tableRows[0] === "object"
    ? Object.keys(tableRows[0] as object)
    : [];

  return (
    <div className="border-t border-border/50 mt-2 pt-2">
      <button
        onClick={() => setExpanded(!expanded)}
        className="w-full flex items-center gap-2 py-1 text-left hover:opacity-80 transition-opacity"
      >
        <BarChart2 className="w-3.5 h-3.5 text-primary" />
        <span className="text-xs font-medium text-foreground">Structured Data History</span>
        {expanded ? (
          <ChevronUp className="w-3 h-3 text-muted-foreground ml-auto" />
        ) : (
          <ChevronDown className="w-3 h-3 text-muted-foreground ml-auto" />
        )}
      </button>

      {expanded && (
        <div className="mt-2 space-y-2">
          {loading ? (
            <div className="text-xs text-muted-foreground text-center py-4">Loading data…</div>
          ) : dataPoints.length === 0 ? (
            <div className="text-xs text-muted-foreground text-center py-4">
              No data points yet — run the crawler to start collecting.
            </div>
          ) : (
            <>
              {/* View toggle */}
              {(hasChartData || tableColumns.length > 0) && (
                <div className="flex gap-1 bg-secondary/50 rounded-lg p-0.5 w-fit">
                  {hasChartData && (
                    <button
                      onClick={() => setView("chart")}
                      className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs transition-colors ${view === "chart" ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"}`}
                    >
                      <TrendingUp className="w-3 h-3" />
                      Chart
                    </button>
                  )}
                  {tableColumns.length > 0 && (
                    <button
                      onClick={() => setView("table")}
                      className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs transition-colors ${view === "table" ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"}`}
                    >
                      <Table2 className="w-3 h-3" />
                      Table
                    </button>
                  )}
                </div>
              )}

              {/* Chart view */}
              {view === "chart" && hasChartData && (
                <div className="w-full" style={{ height: 180 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={flatData} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                      <XAxis
                        dataKey="timestamp"
                        tick={{ fontSize: 9, fill: "hsl(var(--muted-foreground))" }}
                        tickLine={false}
                      />
                      <YAxis
                        tick={{ fontSize: 9, fill: "hsl(var(--muted-foreground))" }}
                        tickLine={false}
                        axisLine={false}
                      />
                      <Tooltip
                        contentStyle={{
                          background: "hsl(var(--background))",
                          border: "1px solid hsl(var(--border))",
                          borderRadius: 8,
                          fontSize: 11,
                        }}
                      />
                      {numericKeys.length > 1 && <Legend wrapperStyle={{ fontSize: 10 }} />}
                      {numericKeys.map((key, i) => (
                        <Line
                          key={key}
                          type="monotone"
                          dataKey={key}
                          stroke={CHART_COLORS[i % CHART_COLORS.length]}
                          strokeWidth={2}
                          dot={{ r: 3 }}
                          activeDot={{ r: 5 }}
                        />
                      ))}
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              )}

              {/* Table view — latest data */}
              {view === "table" && tableColumns.length > 0 && (
                <div className="overflow-x-auto rounded-lg border border-border/50 text-xs">
                  <table className="w-full">
                    <thead>
                      <tr className="bg-secondary/50">
                        {tableColumns.map((col) => (
                          <th key={col} className="px-2.5 py-1.5 text-left font-medium text-muted-foreground capitalize whitespace-nowrap">
                            {col.replace(/_/g, " ")}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {tableRows.slice(0, 20).map((row: Record<string, unknown>, i: number) => (
                        <tr key={i} className="border-t border-border/30 hover:bg-secondary/20">
                          {tableColumns.map((col) => (
                            <td key={col} className="px-2.5 py-1.5 text-foreground/80 whitespace-nowrap">
                              {String(row[col] ?? "—")}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="px-2.5 py-1.5 bg-secondary/30 text-muted-foreground text-[10px]">
                    Latest extraction · {new Date(dataPoints[dataPoints.length - 1].extracted_at).toLocaleString(undefined, { timeZone })}
                  </div>
                </div>
              )}

              {/* Fallback: raw JSON for non-tabular data */}
              {view === "chart" && !hasChartData && tableColumns.length === 0 && latestData && (
                <pre className="text-[10px] bg-secondary/50 rounded-lg p-2.5 overflow-x-auto max-h-32 text-muted-foreground">
                  {JSON.stringify(latestData, null, 2)}
                </pre>
              )}

              <p className="text-[10px] text-muted-foreground">
                {dataPoints.length} data point{dataPoints.length !== 1 ? "s" : ""} collected
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
