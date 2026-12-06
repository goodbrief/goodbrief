import type { Dispatch, ReactNode, SetStateAction } from "react";
import type { ListingPage } from "../../../api/src/adapterEngine/listing/types";
import type { StatisticBlock } from "../../../api/src/adapterEngine/listing/types";
import { Grid2X2, List, Tag } from "lucide-react";
import { containsPolicyUrl } from "../../../api/src/adapterEngine/urls";
import type { FilterValue, ListingState, TimeWindow } from "../../../api/src/adapterEngine/listing/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ListingStatistics } from "./ListingStatistics";

const icons = { grid: Grid2X2, list: List, tag: Tag };
const windows: Record<TimeWindow, string> = {
  all: "All dates", last3Months: "Last 3 months", last6Months: "Last 6 months",
  last12Months: "Last 12 months", last24Months: "Last 24 months",
};

export type ListingTab = "dashboard" | "listings";

export function ListingPanel({ model, state, setState, tab, setTab, statistics, status, busy, onEmails, emailCount }: {
  model: ListingPage; state: ListingState; setState: Dispatch<SetStateAction<ListingState>>;
  tab: ListingTab; setTab: (tab: ListingTab) => void; statistics?: StatisticBlock[]; status?: ReactNode; busy?: boolean;
  onEmails?: () => void; emailCount?: number;
}) {
  const Icon = icons[model.icon];
  function change(name: string, value: FilterValue) {
    setState(prev => ({ ...prev, page: 1, filters: { ...prev.filters, [name]: value } }));
  }
  const listings = <div className="space-y-5">
    <div className="flex flex-wrap items-end gap-3">
      {model.search && <label>Search listings<Input type="search" maxLength={256} value={state.q ?? ""}
        onChange={e => { const q = e.target.value; setState(prev => ({ ...prev, q, page: 1 })); }} /></label>}
      {model.sortFields.length > 0 && <label>Sort by
        <select className="block rounded border bg-background p-2" value={state.sort ? state.sort.field + "/" + state.sort.direction : ""}
          onChange={e => {
            const [field, direction] = e.target.value.split("/");
            setState(prev => ({ ...prev, page: 1, sort: field ? { field, direction: direction === "asc" ? "asc" : "desc" } : undefined }));
          }}>
          <option value="">Newest first</option>
          {model.sortFields.flatMap(field => ["asc", "desc"].map(dir =>
            <option key={field + dir} value={field + "/" + dir}>{field} {dir === "asc" ? "↑" : "↓"}</option>))}
        </select></label>}
      {model.filters.map(({ kind, name, label, options, moreOptions }) => {
        const raw = state.filters?.[name];
        if (kind === "range") {
          const range = typeof raw === "object" ? raw : {};
          return <fieldset key={name}><legend>{label}</legend><div className="flex gap-2">
            {(["min", "max"] as const).map(side => <label key={side} className="w-24 text-sm">
              {side === "min" ? "Minimum" : "Maximum"}
              <Input type="number" step="any" value={range[side] ?? ""} onChange={e =>
                change(name, { ...range, [side]: e.target.value === "" ? undefined : e.target.valueAsNumber })} />
            </label>)}</div></fieldset>;
        }
        if (kind === "contains") return <label key={name}>{label}
          <Input maxLength={128} value={typeof raw === "string" ? raw : ""} onChange={e => change(name, e.target.value)} />
        </label>;
        if (moreOptions) return <label key={name}>{label}
          <Input list={"listing-" + name} value={typeof raw === "string" ? raw : ""} maxLength={256} onChange={e => change(name, e.target.value)} />
          <datalist id={"listing-" + name}>{options.filter(v => !containsPolicyUrl(v)).map(v => <option key={v} value={v} />)}</datalist>
        </label>;
        const time = kind === "timeWindow";
        const value = Object.prototype.hasOwnProperty.call(model.appliedFilters, name)
          ? String(model.appliedFilters[name]) : time ? "all" : "";
        // Prefix every real option so the empty choice cannot collide with listing text.
        return <div key={name}><span>{label}</span><Select value={"v" + value} onValueChange={v => change(name, v.slice(1))}>
          <SelectTrigger aria-label={label}><SelectValue /></SelectTrigger>
          <SelectContent>{(time ? options : ["", ...options.filter(option => !containsPolicyUrl(option))]).map(option =>
            <SelectItem key={option} value={"v" + option}>{time ? windows[option] : option || "All"}</SelectItem>)}</SelectContent>
        </Select></div>;
      })}
      {model.dedupLabel && <label className="flex items-center gap-2">
        <input type="checkbox" checked={state.dedup ?? model.dedup} onChange={e => {
          const dedup = e.target.checked;
          setState(prev => ({ ...prev, page: 1, dedup }));
        }} />{model.dedupLabel}
      </label>}
    </div>
    <p role="status">{model.total} {model.total === 1 ? "listing" : "listings"}</p>
    <ul aria-busy={!!busy} aria-label="Listings" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{model.cards.map((card, i) =>
      <li key={i} className="min-w-0"><Card><CardContent className="space-y-2 break-words p-4">
        {card.image && <img key={card.image} src={card.image} alt="" loading="lazy" referrerPolicy="no-referrer"
          onError={event => { event.currentTarget.hidden = true; }}
          className="h-32 w-full rounded object-cover" />}
        <h3 className="font-medium">{card.link ?
          <a href={card.link} target="_blank" rel="noopener noreferrer" className="underline">{card.title || "View listing"}</a>
          : card.title}</h3>
        {card.subtitle && <p className="text-sm text-muted-foreground">{card.subtitle}</p>}
        {card.price && <p>{card.price}</p>}
        {card.badges.length > 0 && <div className="flex flex-wrap gap-1">{card.badges.map((b, j) =>
          <Badge key={j} variant="secondary" className="[overflow-wrap:anywhere]">{b}</Badge>)}</div>}
      </CardContent></Card></li>)}</ul>
    {model.pages > 1 && <nav aria-label="Listing pages" className="flex items-center gap-2">
      <Button variant="outline" disabled={busy || model.page === 1} onClick={() => setState(prev => ({ ...prev, page: model.page - 1 }))}>Previous</Button>
      <span>{model.page} / {model.pages}</span>
      <Button variant="outline" disabled={busy || model.page === model.pages} onClick={() => setState(prev => ({ ...prev, page: model.page + 1 }))}>Next</Button>
    </nav>}
  </div>;
  return <section aria-label={model.label} className="min-w-0 space-y-4">
    <h2 className="flex items-center gap-2 text-lg font-semibold"><Icon aria-hidden size={18} />{model.label}</h2>
    {model.hasStatistics || onEmails ? <Tabs value={model.hasStatistics ? tab : "listings"} onValueChange={value => {
      if (value === "emails") onEmails?.();
      else if (value === "dashboard" || value === "listings") setTab(value);
    }}>
      <TabsList aria-label={model.label}>
        {model.hasStatistics && <TabsTrigger value="dashboard">Dashboard</TabsTrigger>}
        <TabsTrigger value="listings">Listings{onEmails && ` (${model.total})`}</TabsTrigger>
        {onEmails && <TabsTrigger value="emails">Emails{emailCount !== undefined && ` (${emailCount})`}</TabsTrigger>}
      </TabsList>
      <TabsContent value="dashboard" className="space-y-6">
        {status ?? statistics?.map((block, i) => <ListingStatistics key={i} block={block} onSelect={(name, value) => {
          change(name, value);
          setTab("listings");
        }} />)}
      </TabsContent>
      <TabsContent value="listings">{listings}</TabsContent>
    </Tabs> : listings}
  </section>;
}
