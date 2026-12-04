import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import type { StorySchedule } from "@/lib/storySchedule";
import { errorMessage } from "@/lib/errorMessage";
import {useState} from 'react';
import {CalendarClock,Loader2} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {updateStory} from '@/lib/storiesApi';
import {formatStorySchedule} from '@/lib/storySchedule';
import type {Story} from '@/types/stories';
import StoryScheduleEditor from './StoryScheduleEditor';

const read=(raw:string|null): StorySchedule | null =>{try{return JSON.parse(raw||'null');}catch{return null;}};
export default function StoryScheduleControl({story,onChanged}:{story:Story;onChanged:()=>void}) {
  const { zone, draftZone } = useReaderTimeZone();
  const [editing,setEditing]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [draft,setDraft]=useState<StorySchedule | null>(null);
  const saved=read(story.autoEnrichSchedule);
  const selected=!story.autoEnrichSchedule?'off':saved?.frequency==='daily'?'daily':saved?.mode==='auto'&&saved.frequency==='weekly'?'weekly':saved?.mode==='auto'&&saved.frequency==='monthly'&&[1,3].includes(saved.month_interval??1)?(saved.month_interval===3?'quarterly':'monthly'):'custom';
  const save=async(schedule: StorySchedule | null)=>{
    setBusy(true);setError('');
    try {
      await updateStory(story.id,{auto_enrich_schedule:schedule?JSON.stringify(schedule):null,expected_version:story.configVersion});
      setEditing(false);onChanged();
    } catch(e: unknown) {setError(errorMessage(e)||'Could not save schedule. Retry after refreshing.');}
    finally {setBusy(false);}
  };
  const openEditor=()=>{setDraft(saved||{frequency:'weekly',mode:'auto',hour:5,timezone:draftZone});setError('');setEditing(!editing);};
  return <div className="mt-2 space-y-2">
    <p className="text-xs text-muted-foreground flex items-start gap-1.5" data-testid="story-schedule-status"><CalendarClock className="w-3.5 h-3.5 mt-0.5 shrink-0"/><span className="break-words">{story.archived?'Paused · ':''}{formatStorySchedule(story.autoEnrichSchedule, zone)}</span></p>
    <div className="flex flex-wrap gap-2 items-center">
      <select aria-label={`Interval for ${story.name}`} disabled={busy} value={selected} className="text-xs rounded-md border border-border bg-background px-2 py-1.5 max-w-full" onChange={e=>{
        const value=e.target.value;
        if(value==='custom'){openEditor();return;}
        if(value==='off'){void save(null);return;}
        void save({frequency:value==='quarterly'?'monthly':value,...(value!=='daily'?{mode:'auto'}:{}),
          hour:saved?.hour??5,timezone:saved?.timezone||draftZone,month_interval:value==='quarterly'?3:1});
      }}>
        <option value="off">Manual checks</option><option value="daily">Daily</option>
        <option value="weekly">Weekly · Auto spread</option><option value="monthly">Monthly · Auto spread</option>
        <option value="quarterly">Every 3 months · Auto spread</option><option value="custom">Custom schedule</option>
      </select>
      <Button type="button" size="sm" variant="ghost" disabled={busy} aria-label={`Edit schedule for ${story.name}`} aria-expanded={editing} className="text-xs h-7" onClick={openEditor}>Edit schedule</Button>
      {busy&&<Loader2 aria-label="Saving schedule" className="w-3.5 h-3.5 animate-spin"/>}
    </div>
    {error&&<p role="alert" className="text-xs text-destructive">{error}</p>}
    {editing&&<fieldset disabled={busy} className="border-l-2 border-border pl-3 py-2 space-y-3"><legend className="sr-only">Schedule for {story.name}</legend>
      <StoryScheduleEditor value={draft} onChange={setDraft}/>
      <div className="flex gap-2"><Button size="sm" onClick={()=>void save(draft)}>Save schedule</Button><Button size="sm" variant="ghost" onClick={()=>setEditing(false)}>Cancel</Button></div>
    </fieldset>}
  </div>;
}
