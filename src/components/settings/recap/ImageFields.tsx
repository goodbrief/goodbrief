import { imageSources, type ImageSelector } from "@/lib/recapModulesApi";
import { Choice, MultiChoice, TextField } from "./Fields";
import { PredicateField } from "./BindingFields";

export default function ImageFields({ value, onChange }: { value: ImageSelector; onChange: (v: ImageSelector) => void }) {
  const change = (patch: Partial<ImageSelector>) => onChange({ ...value, ...patch });
  return <fieldset className="grid min-w-0 gap-3"><legend className="mb-2 font-medium">Images</legend>
    <MultiChoice label="Image sources" options={imageSources} selected={value.from} onChange={from => change({ from })} />
    {value.from.includes("record_field") && <TextField label="Record field path" required value={value.record_field ?? ""} onChange={e => change({ record_field: e.target.value })} />}
    <div className="grid gap-3 sm:grid-cols-2">
      <TextField label="Maximum per item" type="number" required min={1} max={24} value={value.max_per_item || ""} onChange={e => change({ max_per_item: Number(e.target.value) })} />
      <TextField label="Maximum per section" type="number" required min={1} max={48} value={value.max_total || ""} onChange={e => change({ max_total: Number(e.target.value) })} />
      <Choice label="Duplicate images" value={value.dedupe} options={["url", "none"] as const} labels={{ url: "Remove duplicate URLs", none: "Keep all" }} onChange={dedupe => change({ dedupe })} />
      <Choice label="Image layout" value={value.mode} options={["gallery", "thumbnails"] as const} onChange={mode => change({ mode })} />
    </div>
    <TextField label="Allowed image hosts (comma-separated)" value={value.host_allow?.join(",") ?? ""} onChange={e => change({ host_allow: e.target.value ? e.target.value.split(",").map(v => v.trim()) : undefined })} />
    <TextField label="Caption template" value={value.caption_template ?? ""} onChange={e => change({ caption_template: e.target.value })} />
    <p className="text-xs text-muted-foreground">Available fields: {"{{caption}}, {{alt}}, {{title}}, {{source}}"}</p>
    <PredicateField image value={value.filter} onChange={filter => change({ filter })} />
  </fieldset>;
}
