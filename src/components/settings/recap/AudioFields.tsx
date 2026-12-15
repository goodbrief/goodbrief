import { useState } from "react";
import { Button } from "@/components/ui/button";
import { type AudioFormat, type Dictionary, type EditionAudio, type Pronunciation } from "@/lib/recapModulesApi";
import { TextArea, TextField, Toggle } from "./Fields";
import VersionHistory from "./VersionHistory";

function Pronunciations({label, entries, change}: {
  label:string; entries:Pronunciation[]; change:(entries:Pronunciation[])=>void;
}) {
  const [text,setText]=useState(()=>entries.map(e=>e.token+" = "+e.spoken).join("\n"));
  return <div>
    <TextArea label={label} rows={6} value={text} placeholder="GMV = G M V" onChange={e=>{
      setText(e.target.value);
      change(e.target.value.split("\n").filter(line=>line.trim()).map(line=>{
        const [token,...words]=line.split("=");
        return {token:token.trim(),spoken:words.join("=").trim()};
      }));
    }}/>
    <p className="text-xs text-muted-foreground">One entry per line, such as GMV = G M V. Use words on the right.</p>
  </div>;
}

export function AudioFields({value,onChange}:{value:EditionAudio;onChange:(audio:EditionAudio)=>void}) {
  return <details className="min-w-0">
    <summary>Podcast formats and pronunciation</summary>
    <div className="grid gap-3 py-3">
      {value.formats.map((format,i)=>{
        const discussion=format.kind==="discussion";
        const update=(patch:Partial<AudioFormat>)=>onChange({...value,formats:value.formats.map((f,j)=>j===i?{...f,...patch}:f)});
        return <fieldset key={format.kind} className="grid min-w-0 gap-3">
          <Toggle label={discussion?"Enable discussion":"Enable read-aloud"} checked={format.enabled} onChange={enabled=>update({enabled})}/>
          <TextArea label={discussion?"Discussion prompt":"Read-aloud delivery style (Gemini 3.8 only)"} rows={discussion?5:2}
            value={format.prompt} maxLength={discussion?8000:300} required={discussion} onChange={e=>update({prompt:e.target.value})}/>
          {format.hosts.map((host,index)=>{
            const patch=(fields:Partial<typeof host>)=>update({hosts:format.hosts.map((h,j)=>j===index?{...h,...fields}:h)});
            const label=discussion?"Host "+(index+1):"Narrator";
            return <div key={index} className="grid min-w-0 gap-2 sm:grid-cols-3">
              <TextField label={label+" name"} value={host.name} required maxLength={60} onChange={e=>patch({name:e.target.value})}/>
              <TextField label={label+" role"} value={host.role} required maxLength={240} onChange={e=>patch({role:e.target.value})}/>
              <TextField label={label+" voice"} value={host.voice} required={discussion} placeholder="Use saved voice" maxLength={160} onChange={e=>patch({voice:e.target.value})}/>
            </div>;
          })}
          {discussion && <TextField label="Coverage target (%)" type="number" min={1} max={100} required
            value={format.coverage_target || ""} onChange={e=>update({coverage_target:e.target.valueAsNumber})}/>}
          <TextArea label={(discussion?"Discussion":"Read-aloud")+" section order"} rows={3}
            placeholder="One heading per line" value={format.section_order.join("\n")}
            onChange={e=>update({section_order:e.target.value ? e.target.value.split("\n") : []})}/>
        </fieldset>;
      })}
      <p className="text-xs text-muted-foreground">Use voice IDs for your speech provider. Unlisted headings follow in recap order. Generating uses speech and transcription quota. Discussion also uses the edition’s AI model.</p>
      <Pronunciations label="Pronunciation overrides for this edition" entries={value.pronunciations}
        change={pronunciations=>onChange({...value,pronunciations})}/>
    </div>
  </details>;
}

export function DictionaryEditor({initial,save,restore}:{initial:Dictionary;save:(entries:Pronunciation[])=>void;restore:(id:string)=>void}) {
  const [entries,setEntries]=useState(initial.entries);
  return <div className="grid gap-3">
    <Pronunciations label="Pronunciations for all editions" entries={entries} change={setEntries}/>
    <Button className="justify-self-start" onClick={()=>save(entries)}>Save dictionary</Button>
    <VersionHistory modules={[]} onRestore={restore}/>
  </div>;
}
