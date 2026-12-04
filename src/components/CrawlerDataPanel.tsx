import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import { Modal } from "@/components/ui/modal";
import { useEffect, useState, useMemo } from "react";
import { http } from "@/lib/http";
import { BarChart2, TrendingUp, X, ChevronDown, ChevronUp } from "lucide-react";
import {
  LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid,
} from "recharts";
import type { Feed } from "@/types/rss";

interface DataPoint {
  id: string;
  extracted_at: string;
  data: Record<string, unknown>;
}

interface Props {
  feed: Feed;
  refreshKey?: number;
}

// ── helpers ───────────────────────────────────────────────────────────────────

/** Parse a value as a number, handling "$1,234" style strings. Returns undefined if not numeric. */
function parseNumeric(v: unknown): number | undefined {
  if (typeof v === "number" && !isNaN(v)) return v;
  if (typeof v === "string") {
    const cleaned = v.replace(/[$,€£¥\s]/g, "");
    const n = parseFloat(cleaned);
    if (!isNaN(n) && cleaned.length > 0) return n;
  }
  return undefined;
}

function isNum(v: unknown): boolean {
  return parseNumeric(v) !== undefined;
}

function isObjArray(v: unknown): v is Record<string, unknown>[] {
  return Array.isArray(v) && v.length > 0 && typeof v[0] === "object" && v[0] !== null;
}

/** Format a table cell for display. */
function fmtCell(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "number") return v.toLocaleString();
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map((x) => fmtCell(x)).join(", ");
  if (typeof v === "object") {
    return Object.entries(v as Record<string, unknown>)
      .map(([k, val]) => `${k}: ${fmtCell(val)}`)
      .join(" · ")
      .slice(0, 100);
  }
  return String(v);
}

/** Row identifier: first string-valued field or index */
function rowId(row: Record<string, unknown>, fallback: string): string {
  for (const v of Object.values(row)) {
    if (typeof v === "string" && v.length > 0) return v;
  }
  return fallback;
}

/**
 * Deep-search a data object for a numeric value by column name, regardless of nesting.
 * Used as a cross-schema fallback when the section key changed between snapshots.
 */
function deepFindNumericByKey(data: Record<string, unknown>, col: string): number | undefined {
  // Direct root
  const direct = parseNumeric(data[col]);
  if (direct !== undefined) return direct;
  // Search all nested objects/arrays
  for (const v of Object.values(data)) {
    if (typeof v === "object" && v !== null && !Array.isArray(v)) {
      const found = deepFindNumericByKey(v as Record<string, unknown>, col);
      if (found !== undefined) return found;
    } else if (Array.isArray(v)) {
      for (const item of v) {
        if (typeof item === "object" && item !== null) {
          const found = deepFindNumericByKey(item as Record<string, unknown>, col);
          if (found !== undefined) return found;
        }
      }
    }
  }
  return undefined;
}


/**
 * A "section" is either:
 *  - An array-of-objects key → multiple rows
 *  - A plain-object key → single row (key:value pairs as columns)
 *  Scalar root values are merged into a "Summary" single-row section.
 */
interface Section {
  key: string;
  label: string;
  rows: Record<string, unknown>[];
  columns: string[];
}

function extractSections(data: Record<string, unknown>): Section[] {
  const sections: Section[] = [];

  // Scalar root values → summary row
  const scalars: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    if (typeof v !== "object" && !Array.isArray(v)) scalars[k] = v;
  }
  if (Object.keys(scalars).length > 0) {
    sections.push({
      key: "__summary__",
      label: "Summary",
      rows: [scalars],
      columns: Object.keys(scalars),
    });
  }

  for (const [k, v] of Object.entries(data)) {
    if (isObjArray(v)) {
      // Array of objects → one row per item
      const allCols = new Set<string>();
      v.forEach((row) => Object.keys(row).forEach((c) => allCols.add(c)));
      sections.push({
        key: k,
        label: k.replace(/_/g, " "),
        rows: v,
        columns: Array.from(allCols).slice(0, 14),
      });
    } else if (typeof v === "object" && v !== null && !Array.isArray(v)) {
      // Nested object → flatten as single row
      const obj = v as Record<string, unknown>;
      sections.push({
        key: k,
        label: k.replace(/_/g, " "),
        rows: [obj],
        columns: Object.keys(obj).slice(0, 14),
      });
    }
  }

  if (sections.length === 0) {
    // Fallback: root as single row
    sections.push({
      key: "__root__",
      label: "Data",
      rows: [data],
      columns: Object.keys(data).slice(0, 14),
    });
  }

  return sections;
}

/**
 * Build the full timeline for a given series key.
 * Series key format: "{sectionKey}|{rowId}|{column}"
 */
function buildSeriesTimeline(
  dps: DataPoint[],
  seriesKey: string,
  timeZone?: string,
): { timestamp: string; value: number }[] {
  const [secKey, rId, col] = seriesKey.split("|");
  return dps
    .map((dp) => {
      let value: number | undefined;

      if (secKey === "__summary__") {
        const v = dp.data[col];
        value = parseNumeric(v);
        // Fallback: search deep if section key changed in a newer schema
        if (value === undefined) value = deepFindNumericByKey(dp.data, col);
      } else {
        const section = dp.data[secKey];
        if (isObjArray(section)) {
          const matchRow = (section as Record<string, unknown>[]).find(
            (r, i) => rowId(r, String(i)) === rId
          );
          if (matchRow) {
            value = parseNumeric(matchRow[col]);
          }
        } else if (typeof section === "object" && section !== null) {
          value = parseNumeric((section as Record<string, unknown>)[col]);
        }
        // Cross-schema fallback: section key may have been renamed — search entire data tree by col name
        if (value === undefined) value = deepFindNumericByKey(dp.data, col);
      }

      if (value === undefined) return null;
      return {
        timestamp: new Date(dp.extracted_at).toLocaleDateString("en-GB", { timeZone,
          day: "numeric",
          month: "short",
        }),
        value,
      };
    })
    .filter((x): x is { timestamp: string; value: number } => x !== null);
}

/** Does a series key have more than one distinct value across snapshots? */
function hasHistory(dps: DataPoint[], seriesKey: string): boolean {
  const pts = buildSeriesTimeline(dps, seriesKey);
  return pts.length >= 2;
}

const COLORS = [
  "hsl(var(--primary))",
  "hsl(200, 70%, 55%)",
  "hsl(280, 65%, 60%)",
  "hsl(35, 80%, 55%)",
  "hsl(160, 60%, 45%)",
  "hsl(var(--destructive))",
];

// ── SeriesGraphModal ──────────────────────────────────────────────────────────

function SeriesGraphModal({
  seriesKey,
  dps,
  onClose,
}: {
  seriesKey: string;
  dps: DataPoint[];
  onClose: () => void;
}) {
  const { displayZone: timeZone } = useReaderTimeZone();
  const [, rId, col] = seriesKey.split("|");
  // If rId is a plain numeric index fallback, omit it — just show the column name
  const isNumericId = /^\d+$/.test(rId);
  const label = isNumericId ? col.replace(/_/g, " ") : `${rId} · ${col.replace(/_/g, " ")}`;
  const data = buildSeriesTimeline(dps, seriesKey, timeZone);


  return (
    <Modal label={label} onClose={onClose}><div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-foreground/40 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        className="bg-background rounded-2xl shadow-xl w-full max-w-xl p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-primary" />
            <h3 className="font-serif text-base font-semibold">{label}</h3>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-secondary transition-colors">
            <X className="w-4 h-4 text-muted-foreground" />
          </button>
        </div>
        <div style={{ height: 240 }}>
          {data.length < 2 ? (
            <div className="flex items-center justify-center h-full text-sm text-muted-foreground text-center px-4">
              Only 1 snapshot so far — run the crawler again to start seeing trends.
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={data} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                <XAxis
                  dataKey="timestamp"
                  tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }}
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
                  formatter={(v: number) => [v.toLocaleString(), col.replace(/_/g, " ")]}
                />
                <Line
                  type="monotone"
                  dataKey="value"
                  stroke="hsl(var(--primary))"
                  strokeWidth={2.5}
                  dot={{ r: 4 }}
                  activeDot={{ r: 6 }}
                />
              </LineChart>
            </ResponsiveContainer>
          )}
        </div>
        <p className="text-[11px] text-muted-foreground text-right">
          {data.length} snapshot{data.length !== 1 ? "s" : ""}
        </p>
      </div>
    </div></Modal>
  );
}

// ── SectionTable ──────────────────────────────────────────────────────────────

function SectionTable({
  section,
  dps,
  onOpenGraph,
}: {
  section: Section;
  dps: DataPoint[];
  onOpenGraph: (key: string) => void;
}) {
  return (
    <div className="space-y-1">
      <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide capitalize">
        {section.label}
      </p>
      <div className="overflow-x-auto rounded-lg border border-border/50 text-xs">
        <table className="w-full">
          <thead>
            <tr className="bg-secondary/40">
              {section.columns.map((col) => (
                <th key={col} className="px-3 py-2 text-left font-semibold text-muted-foreground capitalize whitespace-nowrap">
                  {col.replace(/_/g, " ")}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {section.rows.slice(0, 30).map((row, i) => {
              const rid = rowId(row, String(i));
              return (
                <tr key={i} className="border-t border-border/30 hover:bg-secondary/20 transition-colors">
                  {section.columns.map((col) => {
                    const v = row[col];
                    const seriesKey = `${section.key}|${rid}|${col}`;
                    return (
                      <td key={col} className="px-3 py-2 whitespace-nowrap">
                        {isNum(v) ? (
                          <button
                            onClick={() => onOpenGraph(seriesKey)}
                            className="flex items-center gap-1 text-foreground/80 hover:text-primary transition-colors"
                            title="View trend"
                          >
                            <span>{fmtCell(v)}</span>
                            <TrendingUp className="w-3 h-3 text-primary/60 flex-shrink-0" />
                          </button>
                        ) : (
                          <span className="text-foreground/80">{fmtCell(v)}</span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
        {section.rows.length > 30 && (
          <div className="px-3 py-1.5 bg-secondary/30 text-[10px] text-muted-foreground border-t border-border/30">
            Showing 30 of {section.rows.length} rows
          </div>
        )}
      </div>
    </div>
  );
}

// ── main component ────────────────────────────────────────────────────────────

export default function CrawlerDataPanel({ feed, refreshKey }: Props) {
  const { displayZone: timeZone } = useReaderTimeZone();
  const [dataPoints, setDataPoints] = useState<DataPoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [collapsed, setCollapsed] = useState(false);
  const [graphKey, setGraphKey] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    // Rows come back {id, extracted_at, data} ordered extracted_at ASC.
    // The old shim never threw (errors → data null → []); the catch keeps
    // that user-visible behavior with the throwing http client.
    http
      .get<DataPoint[]>(`/api/feeds/${feed.id}/data-points`, { query: { limit: 100 } })
      .then((rows) => {
        setDataPoints(rows || []);
        setLoading(false);
      })
      .catch(() => {
        setDataPoints([]);
        setLoading(false);
      });
  }, [feed.id, refreshKey]);

  const schema = feed.extractionConfig?.json_schema as Record<string, unknown> | null | undefined;

  const latestSections = useMemo(() => {
    if (!dataPoints.length) return [];
    return extractSections(dataPoints[dataPoints.length - 1].data);
  }, [dataPoints]);

  if (!schema) return null;

  const latestTs = dataPoints.length
    ? new Date(dataPoints[dataPoints.length - 1].extracted_at).toLocaleString(undefined, { timeZone })
    : null;

  return (
    <div className="border border-border/60 rounded-xl overflow-hidden mb-1">
      <button
        onClick={() => setCollapsed((c) => !c)}
        className="w-full flex items-center gap-2.5 px-4 py-3 bg-secondary/40 hover:bg-secondary/60 transition-colors text-left"
      >
        <BarChart2 className="w-4 h-4 text-primary flex-shrink-0" />
        <span className="text-sm font-medium flex-1">Structured Data</span>
        <span className="text-xs text-muted-foreground">
          {dataPoints.length} snapshot{dataPoints.length !== 1 ? "s" : ""}
        </span>
        {collapsed ? (
          <ChevronDown className="w-4 h-4 text-muted-foreground" />
        ) : (
          <ChevronUp className="w-4 h-4 text-muted-foreground" />
        )}
      </button>

      {!collapsed && (
        <div className="px-4 py-3 space-y-4 bg-background">
          {loading ? (
            <p className="text-xs text-muted-foreground text-center py-4 animate-pulse">Loading…</p>
          ) : dataPoints.length === 0 ? (
            <p className="text-xs text-muted-foreground text-center py-4">
              No data yet — run the crawler to start collecting.
            </p>
          ) : (
            <>
              {latestTs && (
                <p className="text-[11px] text-muted-foreground">
                  Latest extraction · {latestTs}
                  {dataPoints.length >= 2 && (
                    <span className="ml-2 text-primary">
                      · Numeric values are clickable to view trends
                    </span>
                  )}
                </p>
              )}
              {latestSections.map((section) => (
                <SectionTable
                  key={section.key}
                  section={section}
                  dps={dataPoints}
                  onOpenGraph={setGraphKey}
                />
              ))}
            </>
          )}
        </div>
      )}

      {graphKey && (
        <SeriesGraphModal
          seriesKey={graphKey}
          dps={dataPoints}
          onClose={() => setGraphKey(null)}
        />
      )}
    </div>
  );
}
