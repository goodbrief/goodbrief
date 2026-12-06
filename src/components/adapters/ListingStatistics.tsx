import { Bar, BarChart, CartesianGrid, Line, LineChart, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { StatisticBlock } from "../../../api/src/adapterEngine/listing/types";
import { formatListingNumber } from "../../../api/src/adapterEngine/listing/card";
import { containsPolicyUrl } from "../../../api/src/adapterEngine/urls";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export function ListingStatistics({ block, onSelect }: { block: StatisticBlock; onSelect?: (name: string, value: string) => void }) {
  const { kind, label } = block;
  let body;
  switch (kind) {
    case "summary":
      body = <dl className="flex flex-wrap gap-6">{block.values.map((v, i) =>
        <div key={i}><dt className="text-sm text-muted-foreground">{v.label}</dt><dd className="tabular-nums">{v.value == null ? "—" : formatListingNumber(v.value)}</dd></div>)}</dl>;
      break;
    case "groupedTable":
      body = <>{block.chartMeasure !== undefined && block.rows.length >= 2 && <ResponsiveContainer width="100%" height={240}>
        <BarChart data={block.rows.filter(row => !containsPolicyUrl(row.label)).map(row => ({ key: row.key, label: row.label, value: row.values[block.chartMeasure] }))}>
          <XAxis dataKey="label" tick={{ fontSize: 12 }} /><YAxis tick={{ fontSize: 12 }} /><Tooltip />
          <Bar name={block.columns[block.chartMeasure]} dataKey="value" fill="currentColor" isAnimationActive={false}
            onClick={entry => { if (block.selectFilter && typeof entry.payload?.key === "string") onSelect?.(block.selectFilter, entry.payload.key); }} />
        </BarChart></ResponsiveContainer>}
        <Table aria-label={label}><TableHeader><TableRow><TableHead>Group</TableHead>
          {block.columns.map((column, i) => <TableHead key={i}>{column}</TableHead>)}
        </TableRow></TableHeader><TableBody>{block.rows.map(row => <TableRow key={row.key}>
          <TableHead scope="row">{containsPolicyUrl(row.label) ? "—" : block.selectFilter && onSelect
            ? <button className="underline" onClick={() => onSelect(block.selectFilter, row.key)}>{row.label}</button> : row.label}</TableHead>
          {row.values.map((value, i) => <TableCell key={i} className="whitespace-nowrap tabular-nums">{value == null ? "—" : formatListingNumber(value)}</TableCell>)}
        </TableRow>)}</TableBody></Table></>;
      break;
    case "trend":
      body = <p>{block.value && <span aria-hidden="true">{{ up: "↑", down: "↓", flat: "→" }[block.value]} </span>}{block.value ?? "—"}</p>;
      break;
    case "timeSeries":
    case "histogram": {
      const axes = <><CartesianGrid strokeDasharray="3 3" /><XAxis tick={{ fontSize: 12 }} minTickGap={12} dataKey={kind === "timeSeries" ? "key" : "bucket"} />
        <YAxis tick={{ fontSize: 12 }} /><Tooltip /></>;
      body = !(kind === "timeSeries" ? block.points : block.buckets).length ? <p>No data</p> :
        <ResponsiveContainer width="100%" height={200}>{kind === "timeSeries" ?
          <LineChart data={block.points} accessibilityLayer>{axes}
            {block.points.some(p => p.comparison !== undefined) && <Legend />}
            {block.points.some(p => p.comparison !== undefined) && <Line name="All groups" dataKey="comparison" strokeDasharray="4 3" stroke="currentColor" isAnimationActive={false} />}
            <Line name={label} dataKey="value" stroke="currentColor" isAnimationActive={false} />
          </LineChart> :
          <BarChart data={block.buckets} accessibilityLayer>{axes}
            <Bar dataKey="count" fill="currentColor" isAnimationActive={false} />
          </BarChart>}</ResponsiveContainer>;
      break;
    }
  }
  return <section aria-label={label} className="min-w-0 space-y-2">
    <h3 className="font-medium">{label}</h3>{body}
  </section>;
}
