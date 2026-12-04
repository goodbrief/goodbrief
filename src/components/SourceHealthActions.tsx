import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import type { HealthAction } from "@/lib/sourceHealthView";
import {useState} from 'react';
import {CheckCircle2,Clock3,AlertTriangle,Loader2} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {healthTypeLabels,healthReasons} from '@/lib/sourceHealthView';
const actions:Record<string,string>={retry:'Processing retry',check:'Availability check',stop:'Stop following',keep:'Keep for now'};
export default function SourceHealthActions({rows=[],truncated=false}:{rows?:HealthAction[];truncated?:boolean}) {
  const { displayZone: timeZone } = useReaderTimeZone();
  const time=(v: string)=>v?new Date(v).toLocaleString(undefined,{timeZone,day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}):'Not recorded';
 const [filter,setFilter]=useState('all');
 const shown=rows.filter(r=>filter==='all'||(filter==='pending'?r.outcome.pending:filter==='failed'?['failed','blocked'].includes(r.outcome.status):['completed','applied'].includes(r.outcome.status)));
 const groups=new Map<string,HealthAction[]>();
 for(const row of shown){const key=row.feed_id||row.target_id;groups.set(key,[...(groups.get(key)||[]),row]);}
 return <section id="health-action-results" aria-labelledby="health-results-heading" className="space-y-3 scroll-mt-4">
  <div className="flex flex-wrap items-center justify-between gap-3">
   <div><h3 id="health-results-heading" className="text-xl font-semibold">Action results</h3>
    <p className="text-sm text-muted-foreground mt-1">Your latest decision for each item in this period. Successful results stay here after leaving Needs attention.</p></div>
   <div role="group" aria-label="Action result filter" className="flex flex-wrap gap-2">
    {[['all','All'],['pending','In progress'],['finished','Finished'],['failed','Needs action']].map(([value,label])=><Button key={value} variant={filter===value?'default':'outline'} size="sm" aria-pressed={filter===value} onClick={()=>setFilter(value)}>{label}</Button>)}
   </div>
  </div>
  {!rows.length?<p className="text-sm text-muted-foreground">No confirmed cleanup decisions in this period. Selecting recommendations alone does not run them.</p>:
   <div className="max-h-[28rem] overflow-y-auto border-y border-border">
    {!shown.length&&<p className="text-sm text-muted-foreground py-4">No actions match this filter.</p>}
    {[...groups.entries()].map(([key,items])=><section key={key} aria-label={items[0].source_title} className="py-3">
     <h4 className="font-semibold text-sm">{healthTypeLabels[items[0].source_type]||items[0].source_type}: {items[0].source_title}</h4>
     <div className="divide-y divide-border">{items.map(row=><article key={row.id} className="py-3 flex items-start gap-3" aria-label={row.title}>
      {row.outcome.status==='processing'?<Loader2 className="w-4 h-4 mt-1 text-primary motion-safe:animate-spin shrink-0"/>:row.outcome.pending?<Clock3 className="w-4 h-4 mt-1 text-muted-foreground shrink-0"/>:['failed','blocked'].includes(row.outcome.status)?<AlertTriangle className="w-4 h-4 mt-1 text-amber-600 shrink-0"/>:<CheckCircle2 className="w-4 h-4 mt-1 text-emerald-600 shrink-0"/>}
      <div className="min-w-0 flex-1"><p className="text-sm font-medium break-words">{row.title}</p>
       {row.published_at&&<p className="text-xs text-muted-foreground">Published {new Date(row.published_at).toLocaleDateString(undefined, { timeZone })}</p>}
       <p className="text-sm mt-1">{row.outcome.label}</p>
       <p className="text-xs text-muted-foreground mt-1">{actions[row.event]||row.event} confirmed {time(row.created_at)}
        {row.outcome.started_at&&<> · Picked up {time(row.outcome.started_at)}</>}
        {row.outcome.finished_at&&<> · Finished {time(row.outcome.finished_at)}</>}
       </p>
       {row.outcome.status==='failed'&&<p className="text-xs text-muted-foreground mt-1">{healthReasons[row.reason]||'Review this item for details.'}</p>}
       {row.outcome.pending&&<p className="text-xs text-muted-foreground mt-1">{row.kind==='newsletter'?'The email worker runs every five minutes and processes its batch in sequence.':row.event==='check'?'Runs at daily maintenance; this is not an AI processing retry.':'Uses the source’s normal schedule and automation settings.'}</p>}
      </div>
      {row.result_article_id?<a className="text-sm text-primary underline shrink-0" href={`?article=${row.result_article_id}`}>Open result</a>:
       row.target_exists&&<a className="text-sm text-primary underline shrink-0" href={row.kind==='story'?`?story=${row.target_id}`:`?feed=${row.feed_id}`}>Open source</a>}
     </article>)}</div>
    </section>)}
   </div>}
  {truncated&&<p className="text-xs text-muted-foreground">Showing the latest 200 decisions. Choose a shorter period to narrow the results.</p>}
 </section>;
}
