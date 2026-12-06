import { visibleStatistic, type ListingState, type StatisticBlock } from "../../../api/src/adapterEngine/listing/types";
import { formatStatisticNumber as number } from "../../../api/src/adapterEngine/listing/card";
import { containsPolicyUrl } from "../../../api/src/adapterEngine/urls";
import { Button } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { SeriesChart } from "@/components/ui/series-chart";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export function ListingStatistics({ block, blocks, filters, onSelect, onListings }: {
  block: StatisticBlock; blocks: StatisticBlock[]; filters?: ListingState["filters"];
  onSelect: (name: string, value: string) => void; onListings: () => void;
}) {
  const { kind, label } = block;
  if (!visibleStatistic(block)) return null;
  const headline = kind === "summary" && block.headline;
  let body;
  switch (kind) {
    case "summary": {
      const [main] = block.values;
      const series = blocks.find(b => b.kind === "timeSeries" && b.referenceHeadline === label && visibleStatistic(b));
      const points = series?.kind === "timeSeries" && series.points;
      const trend = points && Math.sign((points.at(-1)?.mean ?? 0) - (points[0]?.mean ?? 0));
      const low = block.values.find(v => v.metric === "min"), high = block.values.find(v => v.metric === "max");
      const count = block.values.find(v => v.metric === "count");
      body = headline ? <>
        <strong className="text-xl">{number(main.value, main.display)} {points && <span className="text-primary" aria-label={trend > 0 ? "Rising" : trend < 0 ? "Falling" : "Flat"}>{trend > 0 ? "↗" : trend < 0 ? "↘" : "→"}</span>}</strong>
        {low && high && <p className="text-xs text-muted-foreground">Range: {number(low.value, { format: low.display?.format })}–{number(high.value, { format: high.display?.format })}</p>}
        {count && <Button variant="link" className="block h-auto p-0 text-xs" onClick={onListings}>{number(count.value)} listings →</Button>}
      </> : <dl className="flex flex-wrap gap-4">{block.values.map((v, i) => <div key={i}>
        <dt className="text-sm text-muted-foreground">{v.label}</dt><dd>{number(v.value, v.display)}</dd></div>)}</dl>;
      break;
    }
    case "groupedTable": {
      const selected = block.selectFilter && filters?.[block.selectFilter];
      const chartDisplay = block.displays?.[block.chartMeasure];
      body = <>{selected && <Button size="chip" variant="outline" onClick={() => onSelect(block.selectFilter, "")}>Clear {String(selected)}</Button>}
        {block.chartMeasure !== undefined && block.rows.length >= 2 && <SeriesChart bars label={block.columns[block.chartMeasure]}
          data={block.rows.filter(r => !containsPolicyUrl(r.label)).map(r => ({ ...r, value: r.values[block.chartMeasure] }))}
          format={chartDisplay && chartDisplay !== "percent" ? n => number(n, chartDisplay) : undefined}
          onSelect={key => block.selectFilter && onSelect(block.selectFilter, key)} />}
        <Table aria-label={label} className="text-xs [&_th]:h-7 [&_th]:px-1 [&_td]:px-1 sm:[&_th]:px-2 sm:[&_td]:px-2"><TableHeader><TableRow><TableHead>{block.year ? "Year" : "Group"}</TableHead>
          {block.columns.map((c, i) => <TableHead key={i}>{c}</TableHead>)}</TableRow></TableHeader>
          <TableBody>{block.rows.map(row => <TableRow key={row.key}><TableHead scope="row">{containsPolicyUrl(row.label) ? "—" :
            block.selectFilter ? <Button variant="link" size="sm" onClick={() => onSelect(block.selectFilter, row.key)}>{row.label}</Button> : row.label}</TableHead>
            {row.values.map((v, i) => {
              const display = block.displays?.[i];
              return <TableCell key={i} className="py-1 tabular-nums sm:whitespace-nowrap">{display === "percent" && v != null ?
                <span className={v < 0 ? "text-destructive" : v > 0 ? "text-green-600 dark:text-green-400" : ""}>{v > 0 ? "+" : ""}{v.toFixed(1)}%</span>
                : number(v, display === "percent" ? undefined : display ?? undefined)}</TableCell>;
            })}</TableRow>)}</TableBody></Table></>;
      break;
    }
    case "trend":
      body = <p>{block.value && { up: "↑ ", down: "↓ ", flat: "→ " }[block.value]}{block.value ?? "—"}</p>;
      break;
    case "timeSeries": {
      const ref = blocks.find(b => b.kind === "summary" && b.label === block.referenceHeadline);
      const main = ref?.kind === "summary" ? ref.values[0] : undefined;
      body = <SeriesChart label={label} reference={main?.value} sampleLabel="listings"
        format={n => number(n, { ...main?.display, format: block.display?.format })}
        formatReference={n => number(n, main?.display)}
        data={block.points.map(p => ({ ...p, label: p.key }))} />;
      break;
    }
    case "histogram": {
      const compact = (n: number) => number(n, { compact: true, format: block.format }).replace(/\.0M$/, "M");
      body = <SeriesChart bars rotate={!!block.width} label="Count" data={block.buckets.map(({ bucket, count }) => ({
        label: !block.width ? String(bucket) : bucket === block.overflow ? compact(bucket) + "+" : compact(bucket) + "–" + compact(bucket + block.width),
        value: count,
      }))} />;
    }
  }
  return <Card role="region" aria-label={label} className={`min-w-0 space-y-1 p-2 sm:p-3 ${headline ? "" : "col-span-2"}`}>
    <CardTitle className="flex justify-between text-xs font-medium uppercase text-muted-foreground">{label}
      {kind === "timeSeries" && block.period && <small className="normal-case">by {block.period}</small>}</CardTitle>{body}
  </Card>;
}
