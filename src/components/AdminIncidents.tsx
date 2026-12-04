import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import { useEffect,useState } from 'react';
import { http } from '@/lib/http';
import { Button } from '@/components/ui/button';
type Incident={fingerprint:string;operation:string;category:string;model:string;status:string;action:string;attempts:number;last_seen:string;latest_log_id:string;email_status:string};
export default function AdminIncidents({onInspect}:{onInspect:(id:string)=>void}) {
  const { displayZone: timeZone } = useReaderTimeZone();
  const [items,setItems]=useState<Incident[]>([]),[error,setError]=useState(''),[busy,setBusy]=useState(true);
  const [blocked,setBlocked]=useState(0);
  async function load(){setBusy(true);setError('');try{const data=await http.get<{incidents:Incident[];notification_backlog?:{blocked:number}}>('/api/admin/incidents');if(!Array.isArray(data.incidents))throw new Error('Invalid status');setItems(data.incidents);setBlocked(Number(data.notification_backlog?.blocked||0));}catch{setError('Incident status could not be loaded. This is not confirmation that everything is healthy.');}finally{setBusy(false);}}
  useEffect(()=>{void load();},[]);
  const actionable=items.filter(i=>i.status==='action_required'),monitoring=items.filter(i=>i.status==='monitoring');
  const row=(i:Incident)=><li key={i.fingerprint} className="py-3 border-b last:border-0 space-y-1">
    <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-medium text-sm">{i.operation} · {i.category.replace(/_/g,' ')}</span><button className="text-sm text-primary underline" onClick={()=>onInspect(i.latest_log_id)}>Inspect log</button></div>
    <p className="text-sm text-muted-foreground">{i.action}</p>
    <p className="text-xs text-muted-foreground">{i.attempts} recorded executions · Last failure {new Date(i.last_seen).toLocaleString(undefined, { timeZone })} · {i.model}</p>
    <p className="text-xs">{i.email_status==='sent'?'Email accepted by mail provider':i.email_status==='uncertain'?'Email delivery unconfirmed — inspect mail configuration':i.email_status==='pending'?'Email queued':i.status==='action_required'?'Notification due at the next evaluation':'No email: recurrence threshold not reached'}</p>
  </li>;
  return <section aria-label="Current system incidents" className="space-y-3">
    <div className="flex items-center justify-between gap-3"><h3 className="font-semibold">System incidents</h3><Button size="sm" variant="outline" onClick={()=>void load()} disabled={busy}>{busy?'Checking…':'Refresh status'}</Button></div>
    {error?<p role="alert" className="text-sm text-destructive">{error}</p>:!busy&&<>
      <p className="text-sm">{actionable.length?`${actionable.length} need action`:'No current actionable system incidents'} · {monitoring.length} being monitored</p>
      {blocked>0&&<p role="alert" className="text-sm text-destructive">{blocked} notifications have an unresolved delivery problem. Check mail delivery and the notification queue. Google monitors this independently of application email.</p>}
      <ul>{actionable.map(row)}</ul>
      {!!monitoring.length&&<details><summary className="cursor-pointer text-sm">Being monitored — no email yet</summary><ul>{monitoring.map(row)}</ul></details>}
    </>}
    <p className="text-xs text-muted-foreground">Same incident policy as admin emails. Recent server evidence, with confirmed job recoveries excluded; absence of new failures is not proof of recovery. Source and personal-key issues stay with the affected user. Security monitoring runs independently in Google and sends its own actionable alerts.</p>
  </section>;
}
