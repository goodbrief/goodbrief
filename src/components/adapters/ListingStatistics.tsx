import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { StatisticBlock } from "../../../api/src/adapterEngine/listing/types";
import { containsPolicyUrl } from "../../../api/src/adapterEngine/urls";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export function ListingStatistics({ block }: { block: StatisticBlock }) {
  const { kind, label } = block;
  let body;
  switch (kind) {
    case "summary":
      body = <dl className="flex flex-wrap gap-6">{block.values.map((v, i) =>
        <div key={i}><dt className="text-sm text-muted-foreground">{v.label}</dt><dd>{v.value ?? "—"}</dd></div>)}</dl>;
      break;
    case "groupedTable":
      body = <Table aria-label={label}><TableHeader><TableRow><TableHead>Group</TableHead>
        {block.columns.map((column, i) => <TableHead key={i}>{column}</TableHead>)}
      </TableRow></TableHeader><TableBody>{block.rows.map(row => <TableRow key={row.key}>
        <TableHead scope="row">{containsPolicyUrl(row.label) ? "—" : row.label}</TableHead>
        {row.values.map((value, i) => <TableCell key={i}>{value ?? "—"}</TableCell>)}
      </TableRow>)}</TableBody></Table>;
      break;
    case "trend":
      body = <p>{block.value ?? "—"}</p>;
      break;
    case "timeSeries":
    case "histogram": {
      const axes = <><CartesianGrid strokeDasharray="3 3" /><XAxis dataKey={kind === "timeSeries" ? "key" : "bucket"} />
        <YAxis /><Tooltip /></>;
      body = !(kind === "timeSeries" ? block.points : block.buckets).length ? <p>No data</p> :
        <ResponsiveContainer width="100%" height={200}>{kind === "timeSeries" ?
          <LineChart data={block.points} accessibilityLayer>{axes}
            <Line dataKey="value" stroke="currentColor" isAnimationActive={false} />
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
