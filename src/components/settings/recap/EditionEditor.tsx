import { useState } from "react";
import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import { Button } from "@/components/ui/button";
import type { EditionInput } from "@/lib/recapModulesApi";
import { AudioFields } from "./AudioFields";
import { Choice, TextField, Toggle } from "./Fields";

const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const newEdition: EditionInput = { key: "", label: "", enabled: false, schedule: { hour: 8, days: [] }, email_enabled: false, deduplicate: false, period_mode: "default" };
export default function EditionEditor({ initial = newEdition, onSave, onCancel, onPreview, onEdit }: {
  initial?: EditionInput; onSave: (edition: EditionInput) => void; onCancel: () => void;
  onPreview?: (edition: EditionInput) => void; onEdit?: () => void;
}) {
  const [value, setValue] = useState(initial);
  const { zone } = useReaderTimeZone();
  const change = (patch: Partial<EditionInput>) => { setValue(v => ({ ...v, ...patch })); onEdit?.(); };
  const schedule = value.schedule;
  const draft = (): EditionInput => ({
    ...value,
    label: value.label.trim(),
    ...(value.audio && {
      audio: {
        formats: value.audio.formats.map((format) => {
          const hosts = format.hosts
            .map((host) => ({
              name: host.name.trim(),
              role: host.role.trim(),
              voice: host.voice.trim(),
            }))
            .filter((host) => format.kind !== "discussion" || format.enabled || host.name || host.role || host.voice);
          return {
            ...format,
            hosts,
            coverage_target: Number.isNaN(format.coverage_target) ? 100 : format.coverage_target,
            section_order: format.section_order.map((name) => name.trim()).filter(Boolean),
          };
        }),
        pronunciations: value.audio.pronunciations.map((entry) => ({
          token: entry.token.trim(),
          spoken: entry.spoken.trim(),
          category: entry.category,
        })),
      },
    }),
  });
  return <form className="grid min-w-0 gap-3 border-y py-4" onSubmit={e => {
    e.preventDefault();
    onSave(draft());
  }}>
    <h3 className="font-semibold">{initial.key ? "Edit edition" : "New edition"}</h3>
    <div className="grid gap-3 sm:grid-cols-2">
      <TextField label="Edition label" value={value.label} maxLength={160} required pattern=".*\S.*" onChange={e => change({ label: e.target.value })} />
      <TextField label="Edition key" value={value.key} pattern="[a-z][a-z0-9_\-]{0,79}" maxLength={80} required onChange={e => change({ key: e.target.value })} />
    </div>
    <Toggle label="Enable edition" checked={value.enabled} onChange={enabled => change({ enabled })} />
    {schedule ? <>
      <TextField label="Scheduled hour (0–23)" type="number" min={0} max={23} required value={Number.isNaN(schedule.hour) ? "" : schedule.hour} onChange={e => change({ schedule: { ...schedule, hour: e.target.valueAsNumber } })} />
      <p className="text-xs text-muted-foreground">Scheduled times use {zone}.</p>
      <fieldset><legend className="text-sm font-medium">Schedule days</legend>
        <p className="text-xs text-muted-foreground">Leave all days clear to run every day.</p>
        <div className="flex flex-wrap gap-x-4">{days.map((day, i) => <Toggle key={day} label={day} checked={schedule.days.includes(i)} onChange={checked => change({
          schedule: { ...schedule, days: checked ? [...schedule.days, i].sort() : schedule.days.filter(d => d !== i) },
        })} />)}</div></fieldset>
    </> : <Button type="button" variant="outline" className="justify-self-start" onClick={() => change({ schedule: { hour: 8, days: [] } })}>Set schedule</Button>}
    <Toggle label="Send edition by email" checked={value.email_enabled} onChange={email_enabled => change({ email_enabled })} />
    <div id={"recap-deduplicate-" + initial.key}><Toggle label="Deduplicate against recent recaps" checked={value.deduplicate} onChange={deduplicate => change({ deduplicate })} /></div>
    <Choice label="Period mode" options={["default", "since_last_run"] as const} value={value.period_mode}
      labels={{ default: "Default window", since_last_run: "Since the last scheduled run" }} onChange={period_mode => change({ period_mode })} />
    {value.audio && <AudioFields value={value.audio} onChange={audio=>change({audio})}/>}
    <div className="flex flex-wrap gap-2"><Button type="submit">Save edition</Button>{onPreview && <Button type="button" variant="outline"
        onClick={event => { if (event.currentTarget.form?.reportValidity()) onPreview(draft()); }}>Preview draft</Button>}
      <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button></div>
  </form>;
}
