import { Area, Bar, CartesianGrid, ComposedChart, Line, ReferenceLine, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "./chart";

interface Datum { label: string; value: number | null; comparison?: number | null; count?: number; key?: string }

export function SeriesChart({ data, bars, label, format = String, reference, formatReference = format, onSelect, rotate, sampleLabel }: {
  data: Datum[]; bars?: boolean; label: string; format?: (value: number) => string; reference?: number;
  formatReference?: (value: number) => string;
  onSelect?: (key: string) => void; rotate?: boolean; sampleLabel?: string;
}) {
  if (!data.length) return <p>No data</p>;
  return <ChartContainer config={{ value: { label } }} className="h-48 w-full">
    <ComposedChart data={data} accessibilityLayer>
      <CartesianGrid vertical={false} /><XAxis dataKey="label" tickLine={false} axisLine={false}
        angle={rotate ? -38 : 0} textAnchor={rotate ? "end" : "middle"} height={rotate ? 54 : 24} />
      <YAxis tickLine={false} axisLine={false} domain={bars ? [0, "auto"] : ["auto", "auto"]} />
      <ChartTooltip content={<ChartTooltipContent formatter={(v, name, entry) =>
        <span>{name === "comparison" ? "All groups" : label} · {format(Number(v))}
          {sampleLabel && entry.payload.count !== undefined && ` · ${entry.payload.count} ${sampleLabel}`}</span>} />} />
      {reference != null && <ReferenceLine y={reference} className="stroke-muted-foreground" strokeDasharray="4 3"
        label={{ value: formatReference(reference), position: "insideTopRight", className: "fill-muted-foreground text-xs font-normal" }} />}
      {data.some(p => p.comparison !== undefined) && <Line dataKey="comparison" className="text-muted-foreground"
        stroke="currentColor" strokeDasharray="4 3" dot={false} isAnimationActive={false} />}
      {bars ? <Bar dataKey="value" className="text-primary" fill="currentColor" isAnimationActive={false}
        onClick={entry => onSelect?.(entry.payload.key)} /> :
        <Area dataKey="value" className="text-primary" stroke="currentColor" fill="currentColor" fillOpacity={0.08}
          dot={{ r: 2, fill: "currentColor" }} isAnimationActive={false} />}
    </ComposedChart>
  </ChartContainer>;
}
