import { useState } from "react";
import { Button } from "@/components/ui/button";
import { placements, type CustomCodeInfo, type ModuleInput } from "@/lib/recapModulesApi";
import type { Feed } from "@/types/rss";
import BindingFields from "./BindingFields";
import ImageFields from "./ImageFields";
import { MarketFields, WeatherFields } from "./WidgetFields";
import { Choice, TextArea, TextField, Toggle } from "./Fields";
import { moduleProblem } from "./moduleDraft";

export function CustomRules({ module, registry }: { module: ModuleInput; registry: CustomCodeInfo[] }) {
  const ref = module.custom_ref;
  if (module.kind !== "custom") return null;
  if (!ref || !("registry_id" in ref)) return <p className="text-sm font-medium">Custom</p>;
  const entry = registry.find(c => c.id === ref.registry_id && c.version === ref.version);
  return <div className="space-y-1 text-sm"><strong>Custom code</strong>
    <p>{ref.registry_id} · Version {ref.version}{entry && " · " + (entry.owner === "public" ? "Public" : "Operator overlay")}</p>
    {entry ? <><p>{entry.description}</p>
      <p>Data scopes: {entry.permissions.data.join(", ") || "None"}. Network and secret access are disabled.</p>
      <p>Limits: {entry.limits.items} items, {entry.limits.timeMs} ms, {entry.limits.outputBytes} bytes.</p>
    </> : <p>Registry details unavailable for this version.</p>}
    <p className="text-muted-foreground">If the code fails or exceeds its limits, the recap skips this section and records a status note.</p>
  </div>;
}

export default function ModuleEditor({ initial, feeds, registry, onSave, onPreview, onCancel, onEdit }: {
  initial: ModuleInput; feeds: Feed[]; registry: CustomCodeInfo[];
  onSave: (v: ModuleInput) => void; onPreview: (v: ModuleInput) => void; onCancel: () => void; onEdit: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [findingLocation, setFindingLocation] = useState(false);
  const [error, setError] = useState("");
  function change(patch: Partial<ModuleInput>) { setDraft(v => ({ ...v, ...patch })); setError(""); onEdit(); }
  function submit(action: (value: ModuleInput) => void) {
    if (findingLocation) return;
    const problem = moduleProblem(draft);
    setError(problem);
    if (!problem) action(draft);
  }
  const declarative = draft.custom_ref && "declarative" in draft.custom_ref ? draft.custom_ref.declarative : null;
  return <form className="grid min-w-0 gap-4 border-t pt-4" onSubmit={event => {
    event.preventDefault();
    submit(onSave);
  }}>
    <h3 className="font-semibold">{initial.key ? "Edit section" : "Add section"}</h3>
    <CustomRules module={draft} registry={registry} />
    <div className="grid gap-3 sm:grid-cols-2">
      <TextField label="Section title" required maxLength={160} value={draft.title} onChange={e => change({ title: e.target.value })} />
      <TextField label="Section key" required maxLength={80} value={draft.key} onChange={e => change({ key: e.target.value })} />
      <TextField label="Emoji" maxLength={32} value={draft.emoji ?? ""} onChange={e => change({ emoji: e.target.value || null })} />
      <Choice label="Section placement" value={draft.placement} options={placements} onChange={placement => change({ placement })} />
    </div>
    <BindingFields feeds={feeds} value={draft.inputs} onChange={inputs => change({ inputs })} />
    {draft.kind !== "data_widget" && <>
      <TextArea label="Prompt snippet" rows={5} maxLength={20000} placeholder="Use default prompt" value={draft.prompt_snippet ?? ""}
        onChange={e => change({ prompt_snippet: e.target.value || null })} />
      <Button type="button" size="sm" variant="outline" className="justify-self-start" onClick={() => change({ prompt_snippet: null })}>Reset to default</Button>
      <Toggle label="Include prompt even when no items match" checked={draft.always_include} onChange={always_include => change({ always_include })} />
    </>}
    {declarative && <TextArea label="Custom template" rows={3} maxLength={20000} value={declarative.template ?? ""} onChange={e => change({ custom_ref: { declarative: { ...declarative, template: e.target.value || undefined } } })} />}
    {draft.kind === "images" && draft.image_selector && <ImageFields value={draft.image_selector} onChange={image_selector => change({ image_selector,
      renderer: image_selector.mode === "gallery" ? "image_gallery" : "image_thumbnails" })} />}
    {draft.renderer === "weather" && <WeatherFields searching={findingLocation} onSearchingChange={setFindingLocation} value={draft.widget_config ?? {}} onChange={widget_config => change({ widget_config })} />}
    {draft.renderer === "markets" && <MarketFields value={draft.widget_config ?? {}} onChange={widget_config => change({ widget_config })} />}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <div className="flex flex-wrap gap-2"><Button type="submit" disabled={findingLocation}>Save section</Button><Button type="button" disabled={findingLocation} variant="outline"
        onClick={event => { if (event.currentTarget.form?.reportValidity()) submit(onPreview); }}>Preview draft</Button>
      <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button></div>
  </form>;
}
