import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { feedTypes, operators, recordTypes, type InputBinding, type Predicate, type PredicateScalar } from "@/lib/recapModulesApi";
import type { Feed } from "@/types/rss";
import { Choice, MultiChoice, TextField } from "./Fields";

const sourceFields = ["title", "feed_id", "feed_type", "feed_title", "url.host", "category", "published_at", "content_source"];
const imageFields = ["url", "alt", "caption", "width", "height", "portrait", "index"];

function conditionValue(raw: string, field: string, op: typeof operators[number]): PredicateScalar {
  if (field === "portrait" && (raw === "true" || raw === "false")) return raw === "true";
  const numeric = ["width", "height", "index"].includes(field) || ["gt", "gte", "lt", "lte"].includes(op);
  if (numeric && raw.trim() && Number.isFinite(Number(raw))) return Number(raw);
  return raw;
}

export function PredicateField({ value, onChange, image = false }: {
  value?: Predicate; onChange: (p: Predicate | undefined) => void; image?: boolean;
}) {
  const fields = image ? imageFields : sourceFields;
  const suggestions = useId();
  return <fieldset className="grid min-w-0 gap-2"><legend className="mb-1 text-sm font-medium">{image ? "Image condition" : "Input condition"}</legend>
    {!value ? <Button type="button" size="sm" variant="outline" className="justify-self-start"
      onClick={() => onChange({ field: fields[0], op: "contains", value: "" })}>Add condition</Button> : <>
      {"field" in value ? <div className="grid min-w-0 gap-2 sm:grid-cols-3">
        <TextField label="Field" list={suggestions} required value={value.field} onChange={e => onChange({ ...value, field: e.target.value })} />
        <datalist id={suggestions}>{fields.map(field => <option key={field} value={field} />)}</datalist>
        <Choice label="Operator" value={value.op} options={operators} onChange={op => onChange({ field: value.field, op, value: op === "in" ? [] : op === "exists" ? true : "" })} />
        {value.op === "exists" && <Choice label="Field presence" options={["present", "missing"] as const}
          value={value.value === false ? "missing" : "present"} onChange={presence => onChange({ ...value, value: presence === "present" })} />}
        {value.op !== "exists" && <TextField label={value.op === "in" ? "Values (comma-separated)" : "Value"} required
          value={Array.isArray(value.value) ? value.value.join(",") : String(value.value ?? "")}
          onChange={e => {
            const raw = e.target.value;
            const parsed = value.op === "in"
              ? raw.split(",").map(item => conditionValue(item.trim(), value.field, value.op))
              : conditionValue(raw, value.field, value.op);
            onChange({ ...value, value: parsed });
          }} />}
      </div> : <pre className="whitespace-pre-wrap break-all text-xs">{JSON.stringify(value, null, 2)}</pre>}
      <Button type="button" variant="ghost" size="sm" className="justify-self-start" onClick={() => onChange(undefined)}>Remove condition</Button>
    </>}
  </fieldset>;
}

export default function BindingFields({ value, onChange, feeds }: {
  value: InputBinding; onChange: (value: InputBinding) => void; feeds: Feed[];
}) {
  const [search, setSearch] = useState("");
  const { sources } = value;
  const setSources = (patch: Partial<InputBinding["sources"]>) => onChange({ ...value, sources: { ...sources, ...patch } });
  const filtered = feeds.filter(f => f.title.toLowerCase().includes(search.trim().toLowerCase()));
  function bind(id: string, mode: "include" | "exclude" | "any") {
    const included = (sources.feed_ids ?? []).filter(other => other !== id);
    const excluded = (sources.exclude_feed_ids ?? []).filter(other => other !== id);
    if (mode === "include") included.push(id);
    if (mode === "exclude") excluded.push(id);
    setSources({ feed_ids: included.length ? included : undefined, exclude_feed_ids: excluded.length ? excluded : undefined });
  }
  return <details className="border-y py-3"><summary className="cursor-pointer font-medium">Input binding</summary>
    <div className="mt-3 grid gap-4">
      <TextField label="Find a feed" type="search" value={search} onChange={e => setSearch(e.target.value)} />
      <p className="text-xs text-muted-foreground">Choose feeds to include or exclude. An empty inclusion list uses all eligible feeds.</p>
      <div className="max-h-52 overflow-y-auto">{filtered.map(f => <label key={f.id} className="flex min-h-10 items-center justify-between gap-3 border-b text-sm">
        <span className="min-w-0 break-words">{f.title}</span>
        <select aria-label={'Binding for ' + f.title} className="rounded border bg-background p-1"
          value={sources.feed_ids?.includes(f.id) ? "include" : sources.exclude_feed_ids?.includes(f.id) ? "exclude" : "any"}
          onChange={e => bind(f.id, e.target.value as "include" | "exclude" | "any")}>
          <option value="any">Default</option><option value="include">Include</option><option value="exclude">Exclude</option>
        </select></label>)}
        {!filtered.length && <p className="text-sm text-muted-foreground">No matching feeds.</p>}
      </div>
      {!!sources.feed_ids?.length && <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={!!value.include_bound_feed_types} onChange={e => onChange({...value, include_bound_feed_types: e.target.checked})} />
        Include the selected feeds even when their source type is off
      </label>}
      <MultiChoice label="Feed types" options={feedTypes} selected={sources.feed_types} onChange={feed_types => setSources({ feed_types: feed_types.length ? feed_types : undefined })} />
      <MultiChoice label="Record types" options={recordTypes} selected={value.record_types} onChange={record_types => onChange({ ...value, record_types: record_types.length ? record_types : undefined })} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Choice label="Source placement" options={["any", "topics", "research"] as const} value={sources.placement ?? "any"}
          onChange={placement => setSources({ placement: placement === "any" ? undefined : placement })} />
        <Choice label="Claim matched items" options={["shared", "exclusive"] as const} value={value.claim} onChange={claim => onChange({ ...value, claim })} />
        <Choice label="Completed summaries" options={["default", "required", "optional"] as const}
          value={value.require_summary === undefined ? "default" : value.require_summary ? "required" : "optional"}
          onChange={v => onChange({ ...value, require_summary: v === "default" ? undefined : v === "required" })} />
      </div>
      <PredicateField value={value.filter} onChange={filter => onChange({ ...value, filter })} />
    </div>
  </details>;
}
