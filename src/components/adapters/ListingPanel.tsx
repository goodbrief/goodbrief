import type { Dispatch, ReactNode, SetStateAction } from "react";
import { House, SlidersHorizontal } from "lucide-react";
import { containsPolicyUrl } from "../../../api/src/adapterEngine/urls";
import { listingCountLabel } from "../../../api/src/adapterEngine/listing/card";
import type { FilterValue, ListingPage, ListingState, StatisticBlock } from "../../../api/src/adapterEngine/listing/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ChipGroup } from "@/components/ui/chip-group";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { OptionSelect } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ListingStatistics } from "./ListingStatistics";

const periods = { all: "All time", last3Months: "3M", last6Months: "6M", last12Months: "1Y", last24Months: "2Y" };
export type ListingTab = "dashboard" | "listings" | "emails";

export function ListingPanel({ model, state, setState, tab, setTab, statistics, status, busy, emails, emailCount }: {
  model: ListingPage; state: ListingState; setState: Dispatch<SetStateAction<ListingState>>;
  tab: ListingTab; setTab: (tab: ListingTab) => void; statistics?: StatisticBlock[]; status?: ReactNode; busy?: boolean;
  emails?: ReactNode; emailCount?: number;
}) {
  const update = (patch: Partial<ListingState>) => setState(prev => ({ ...prev, page: 1, ...patch }));
  const change = (name: string, value: FilterValue) => setState(prev => ({ ...prev, page: 1, filters: { ...prev.filters, [name]: value } }));
  const primary: ReactNode[] = [], chips: ReactNode[] = [], advanced: ReactNode[] = [];
  for (const { name, label, kind, options, chips: labels, moreOptions } of model.filters) {
    const raw = state.filters?.[name] ?? model.appliedFilters?.[name];
    const value = typeof raw === "string" ? raw : "";
    const safe = options.filter(key => !containsPolicyUrl(key));
    if (kind === "timeWindow" || (labels && !moreOptions)) {
      const time = kind === "timeWindow", active = value || (time ? "all" : "");
      const Group = time ? "div" : ChipGroup;
      (time ? primary : chips).push(<Group role="group" aria-label={label} key={name} className={time ? "flex flex-wrap gap-1" : undefined}>
        {(time ? safe : ["", ...new Set([...safe, ...(value ? [value] : [])])]).map(key => <Button key={key} size="chip"
          variant={active === key ? "default" : "outline"} aria-pressed={active === key}
          onClick={() => change(name, !time && key === active ? "" : key)}>
          {time ? periods[key] : !key ? "All" : containsPolicyUrl(labels[key] ?? key) ? "—" : labels[key] ?? key}
        </Button>)}</Group>);
    } else if (kind === "range") {
      const range = typeof raw === "object" ? raw : {};
      advanced.push(<fieldset key={name}><legend>{label}</legend><div className="flex gap-2">
        {(["min", "max"] as const).map(side => <Input key={side} aria-label={side === "min" ? "Minimum" : "Maximum"}
          placeholder={side === "min" ? "Min" : "Max"} type="number" step="any" value={range[side] ?? ""}
          onChange={e => change(name, { ...range, [side]: e.target.value === "" ? undefined : e.target.valueAsNumber })} />)}
      </div></fieldset>);
    } else advanced.push(<label key={name}>{label}{kind === "contains" || moreOptions ? <>
      <Input list={moreOptions ? "listing-" + name : undefined} value={value} maxLength={moreOptions ? 256 : 128} onChange={e => change(name, e.target.value)} />
      {moreOptions && <datalist id={"listing-" + name}>{safe.map(key => <option key={key} value={key} />)}</datalist>}
    </> : <OptionSelect label={label} choices={[["", "All"], ...safe.map((v): [string, string] => [v, v])]} value={value} onChange={v => change(name, v)} />}</label>);
  }
  const selected = !model.hasStatistics && tab !== "emails" ? "listings" : tab;
  const selectedGroup = model.filters.find(f => f.chips && typeof state.filters?.[f.name] === "string" && state.filters[f.name]);
  const unique = state.dedup ?? model.dedup;
  const hasFilters = Boolean(chips.length || primary.length || model.dedupLabel || advanced.length);
  return <section aria-label={model.label}><Tabs value={selected} onValueChange={v => setTab(v as ListingTab)}>
    {(model.hasStatistics || emails) && <div className="border-b border-border px-4 py-2"><TabsList aria-label={model.label}>
      {model.hasStatistics && <TabsTrigger value="dashboard">Dashboard</TabsTrigger>}
      <TabsTrigger value="listings">Listings{emails && <small className="ml-1 text-muted-foreground">({model.total.toLocaleString()})</small>}</TabsTrigger>
      {emails && <TabsTrigger value="emails">Emails{emailCount !== undefined && <small className="ml-1 text-muted-foreground">({emailCount})</small>}</TabsTrigger>}
    </TabsList></div>}
    {selected !== "emails" && hasFilters && <div className="space-y-2 border-b px-4 py-2">{chips}
      <div className="flex flex-wrap items-center gap-2">{primary}
        {model.dedupLabel && <Button size="chip" aria-pressed={unique} variant={unique ? "default" : "outline"}
          onClick={() => update({ dedup: !unique })}>{model.dedupLabel}</Button>}
        {!!advanced.length && <Popover><PopoverTrigger asChild><Button variant="outline" size="chip"><SlidersHorizontal />Filters</Button></PopoverTrigger>
          <PopoverContent className="grid gap-2 text-sm">{advanced}</PopoverContent></Popover>}
      </div>
    </div>}
    <TabsContent value="dashboard" className="grid grid-cols-2 gap-2 px-4 pb-4">
      {selectedGroup && <Card className="col-span-2 flex items-center justify-between px-3 py-1 text-sm">
        {selectedGroup.chips[String(state.filters[selectedGroup.name])] ?? selectedGroup.label}
        <Button size="chip" variant="ghost" onClick={() => change(selectedGroup.name, "")}>Clear</Button>
      </Card>}
      {status ?? statistics?.map((block, i) => <ListingStatistics key={i} block={block} blocks={statistics}
        filters={state.filters} onSelect={change} onListings={() => setTab("listings")} />)}
    </TabsContent>
    <TabsContent value="emails">{emails}</TabsContent>
    <TabsContent value="listings" className="space-y-2 px-4 pb-4">
      <div className="flex flex-wrap items-end gap-2 text-sm">
        {model.search && <label>Search listings<Input type="search" maxLength={256} value={state.q ?? ""} onChange={e => update({ q: e.target.value })} /></label>}
        {!!model.sortFields.length && <label>Sort by<OptionSelect label="Sort by" value={state.sort ? state.sort.field + "/" + state.sort.direction : ""}
          choices={[["", "Newest first"], ...model.sortFields.flatMap(f => ["asc", "desc"].map((d): [string, string] => [f + "/" + d, f + (d === "asc" ? " ↑" : " ↓")]))]}
          onChange={v => { const [field, direction] = v.split("/"); update({ sort: field ? { field, direction: direction === "asc" ? "asc" : "desc" } : undefined }); }} /></label>}
      </div>
      <p role="status" className="text-sm text-muted-foreground">{listingCountLabel(model.total)}</p>
      <ul aria-busy={!!busy} aria-label="Listings" className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">{model.cards.map((card, i) =>
        <li key={i} className="min-w-0"><Card><CardContent className="space-y-1 break-words p-3">
          <div className="relative flex h-20 items-center justify-center rounded bg-muted text-muted-foreground"><House aria-hidden />
            {card.image && <img key={card.image} src={card.image} alt="" loading="lazy" referrerPolicy="no-referrer"
              onError={e => { e.currentTarget.hidden = true; }} className="absolute inset-0 size-full rounded object-cover" />}</div>
          <h3 className="font-medium">{card.link ? <a href={card.link} target="_blank" rel="noopener noreferrer"
            className="underline">{card.title || "Unknown address"}</a> : card.title || "Unknown address"}</h3>
          {card.subtitle && <p className="text-sm text-muted-foreground">{card.subtitle}</p>}
          {card.price && <p>{card.price}</p>}
          <div className="flex flex-wrap gap-1">{card.badges.map((b, j) => <Badge key={j} variant="secondary" className="break-all">{b}</Badge>)}</div>
        </CardContent></Card></li>)}</ul>
      {model.pages > 1 && <nav aria-label="Listing pages" className="flex items-center gap-2">
        <Button variant="outline" disabled={busy || model.page === 1} onClick={() => update({ page: model.page - 1 })}>Previous</Button>
        <span>{model.page} / {model.pages}</span>
        <Button variant="outline" disabled={busy || model.page === model.pages} onClick={() => update({ page: model.page + 1 })}>Next</Button>
      </nav>}
    </TabsContent>
  </Tabs></section>;
}
