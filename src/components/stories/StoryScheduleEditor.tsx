import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import type { StorySchedule } from "@/lib/storySchedule";
import {Input} from '@/components/ui/input';

/** Shared by Monitoring, setup review and the compact Manage Stories editor. */
export default function StoryScheduleEditor({value:s,onChange:change}:{value: StorySchedule;onChange:(value: StorySchedule)=>void}) {
  const { zone } = useReaderTimeZone();
  const patch=(v: Partial<StorySchedule>)=>change({...s,...v});
  const auto=s.mode==='auto',canAuto=['weekly','monthly'].includes(s.frequency);
  const label='block text-sm font-medium space-y-1.5';
  const select='w-full rounded-md border border-border bg-background px-3 py-2 text-sm';
  return <div className="grid sm:grid-cols-2 gap-3">
    <label className={label}>Frequency<select className={select} value={s.frequency} onChange={e=>patch({frequency:e.target.value,...(!['weekly','monthly'].includes(e.target.value)?{mode:'fixed'}:{})})}>{['hourly','daily','weekly','monthly','once','every_x_days'].map(f=><option key={f} value={f}>{f==='once'?'One time':f==='every_x_days'?'Every N days':f[0].toUpperCase()+f.slice(1)}</option>)}</select></label>
    {canAuto&&<label className={label}>Timing<select className={select} value={auto?'auto':'fixed'} onChange={e=>patch({mode:e.target.value,...(e.target.value==='auto'?{days:[1],monthly_type:'day_of_month'}:{})})}><option value="auto">Auto spread</option><option value="fixed">Choose exact day</option></select></label>}
    {auto&&<p className="text-xs text-muted-foreground sm:col-span-2">Chooses a lightly loaded day around your other story schedules when saved. The assigned day stays stable. Choose exact day for release dates or deadlines.</p>}
    <label className={label}>Timezone<Input value={s.timezone||zone} onChange={e=>patch({timezone:e.target.value})}/></label>
    {s.frequency==='once'?<label className={label}>Run at (ISO timestamp with timezone)<Input placeholder="2027-01-04T05:00:00+01:00" value={s.at||''} onChange={e=>patch({at:e.target.value})}/></label>:s.frequency!=='hourly'&&<label className={label}>Hour<Input type="number" min={0} max={23} value={s.hour??5} onChange={e=>patch({hour:Number(e.target.value)})}/></label>}
    {s.frequency==='weekly'&&!auto&&<fieldset><legend className="text-sm mb-2">Days</legend><div className="flex flex-wrap gap-2">{['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map((day,i)=><label key={day} className="text-xs flex gap-1"><input type="checkbox" checked={(s.days||[s.day_of_week??1]).includes(i)} onChange={e=>patch({days:e.target.checked?[...(s.days||[s.day_of_week??1]),i]:(s.days||[s.day_of_week??1]).filter((d:number)=>d!==i)})}/>{day}</label>)}</div></fieldset>}
    {s.frequency==='every_x_days'&&<><label className={label}>Every N days<Input type="number" min={1} max={365} value={s.every_x_days??3} onChange={e=>patch({every_x_days:Number(e.target.value)})}/></label><label className={label}>Interval starts on<Input type="date" value={s.reference_date||'2026-01-01'} onChange={e=>patch({reference_date:e.target.value})}/></label></>}
    {s.frequency==='monthly'&&<>
      <label className={label}>Every N months (from January)<Input type="number" min={1} max={12} value={s.month_interval??1} onChange={e=>patch({month_interval:Number(e.target.value)})}/></label>
      {!auto&&<><label className={label}>Monthly rule<select className={select} value={s.monthly_type||'day_of_month'} onChange={e=>patch({monthly_type:e.target.value})}><option value="day_of_month">Date of month</option><option value="relative_weekday">Relative weekday</option></select></label>
      {s.monthly_type==='relative_weekday'?<>
        <label className={label}>Which occurrence?<select className={select} value={s.week_ordinal??1} onChange={e=>patch({week_ordinal:Number(e.target.value)})}>{[[1,'First'],[2,'Second'],[3,'Third'],[4,'Fourth'],[5,'Fifth'],[-1,'Last']].map(([n,title])=><option key={n} value={n}>{title}</option>)}</select></label>
        <label className={label}>Weekday<select className={select} value={s.monthly_day_of_week??6} onChange={e=>patch({monthly_day_of_week:Number(e.target.value)})}>{['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map((day,i)=><option key={day} value={i}>{day}</option>)}</select></label>
      </>:<label className={label}>Day of month<Input aria-label="Day of month" type="number" min={1} max={31} value={s.day??s.day_of_month??1} onChange={e=>patch({day:Number(e.target.value)})}/><span className="text-xs text-muted-foreground">Short months use their last day.</span></label>}</>}
    </>}
  </div>;
}
