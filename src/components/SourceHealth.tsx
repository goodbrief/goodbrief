import SettingsLink from "./settings/SettingsLink";
import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import { errorMessage } from "@/lib/errorMessage";
import SettingsSectionBody from "./settings/SettingsSectionBody";
import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, RefreshCw, ShieldCheck } from 'lucide-react';
import { SettingsDialog as Dialog, SettingsDialogContent as DialogContent } from './settings/SettingsSurface';
import SettingsSectionHeader from './settings/SettingsSectionHeader';
import { Button } from '@/components/ui/button';
import { http } from '@/lib/http';
import { useToast } from '@/hooks/use-toast';
import SourceHealthSources from './SourceHealthSources';
import SourceHealthActions from './SourceHealthActions';
import type { HealthDecision, HealthReview, ReviewRow } from '@/lib/sourceHealthView';

const reasons:Record<string,string>={healthy:'Working normally',unavailable:'Source could not be found',credentials:'Key, permission or billing needs attention',access:'Publisher blocked access',quota:'Quota or budget reached',size:'Source exceeds the download size limit',format:'Source format could not be processed',temporary:'Repeated processing or network failures'};
const count=(v: number) =>Number(v||0).toLocaleString();
export default function SourceHealth({onClose,onChanged,onBack,section}:{section?: "health" | "source-review";onClose:()=>void;onChanged:()=>void;onBack?:()=>void}) {
  const { displayZone: timeZone } = useReaderTimeZone();
  const date=(v: string) =>v?new Date(v).toLocaleDateString(undefined,{ timeZone,day:'numeric',month:'short',year:'numeric'}):'Not yet';
 const [data,setData]=useState<HealthReview | null>(null),[days,setDays]=useState(90);
 const [busy,setBusy]=useState(''),[error,setError]=useState(''),[loading,setLoading]=useState(true),[decisions,setDecisions]=useState<Record<string,HealthDecision>>({});
 const [cadence,setCadence]=useState('quarterly'),[auto,setAuto]=useState(true),[confirm,setConfirm]=useState(false),[paid,setPaid]=useState(false);
 const generation=useRef(0),inFlight=useRef(false),refreshUntil=useRef(0);const {toast}=useToast();
 const [updatedAt,setUpdatedAt]=useState<Date|null>(null),[autoRefreshExpired,setAutoRefreshExpired]=useState(false);
 const load=useCallback(async(background=false)=>{if(background&&inFlight.current)return;const id=++generation.current;inFlight.current=true;setLoading(true);setError('');
  if(!background){refreshUntil.current=Date.now()+10*60*1000;setAutoRefreshExpired(false);}
  try{const d=await http.get<HealthReview>('/api/source-health',{query:{days},timeoutMs:25000});if(id!==generation.current)return;setData(d);setUpdatedAt(new Date());if(!background){setCadence(d.settings.cadence);setAuto(d.settings.auto_apply);}}
  catch(e: unknown){if(id===generation.current)setError(errorMessage(e)||'Could not load your review.');}
  finally{if(id===generation.current){inFlight.current=false;setLoading(false);}}},[days]);
 useEffect(()=>{void load();return()=>{generation.current++;};},[load]);
 const pendingResults=(data?.actions||[]).some((a) =>a.outcome.pending);
 useEffect(()=>{
  if(!pendingResults)return;
  const refresh=()=>{if(document.visibilityState==='hidden'||busy)return;
   if(Date.now()>refreshUntil.current){setAutoRefreshExpired(true);return;}
   void load(true);
  };
  const timer=setInterval(refresh,30000);
  document.addEventListener('visibilitychange',refresh);
  return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',refresh);};
 },[pendingResults,busy,load]);
 const run=async(name:string,action:()=>Promise<unknown>)=>{setBusy(name);try{const result=await action();await load();onChanged();return result;}catch(e: unknown){toast({title:'Action could not finish',description:errorMessage(e),variant:'destructive'});await load();}finally{setBusy('');}};
 const choose=(row: ReviewRow,action:string)=>{setConfirm(false);setPaid(false);setDecisions(prev=>{const next={...prev};if(action)next[row.work_key]={key:row.work_key,version:row.version,action};else delete next[row.work_key];return next;});};
 const pending=Object.values(decisions);const retry=pending.some(d=>d.action==='retry');
 const recommend=(items:HealthDecision[])=>{setConfirm(false);setPaid(false);setDecisions(prev=>{
  const next={...prev};for(const item of items)if(!next[item.key])next[item.key]=item;return next;
 });};
 const decisionName=(key:string)=>[...(data?.feeds||[]),...(data?.work||[])].find(r=>r.work_key===key)?.title||key;
 const actionLabels:Record<string,string>={stop:'Stop following; keep history',keep:'Keep for now',check:'Queue availability check',retry:'Allow one processing retry'};
 const totalTokens=(data?.usage||[]).reduce((n:number,r)=>n+Number(r.tokens),0);
 const usageByFeature=Object.entries((data?.usage||[]).reduce<Record<string,number>>((a,r)=>{a[r.feature]=(a[r.feature]||0)+Number(r.tokens);return a;},{})).sort((a,b)=>b[1]-a[1]);
 async function saveReviewSettings() {
   // This route replaces the cadence/cleanup pair. Read its companion value at save time.
   const {settings} = await http.get<HealthReview>('/api/source-health',{query:{days},timeoutMs:25000});
   return http.patch('/api/source-health/settings',{
     cadence: section === "health" ? settings.cadence : cadence,
     auto_apply: section === "source-review" ? settings.auto_apply : auto,
   });
 }
 if (section === "source-review") return <SettingsSectionBody>
  {error && <p role="alert">{error}</p>}
  {data ? <section className="space-y-4">
     <div className="flex flex-wrap items-center gap-4"><label className="text-sm flex gap-2 items-center">Email me<select aria-label="Review email interval" value={cadence} onChange={e=>setCadence(e.target.value)} className="rounded-md bg-background border border-border p-2"><option value="weekly">Weekly</option><option value="monthly">Monthly</option><option value="quarterly">Quarterly</option></select></label><span className="text-xs text-muted-foreground">Next review: {date(data.settings.next_report_at)}</span></div>
    <Button disabled={!!busy || cadence === data.settings.cadence} onClick={()=>void run('settings',saveReviewSettings)}>Save preferences</Button>
  </section> : !error && <p role="status">Loading review settings…</p>}
 </SettingsSectionBody>;
 return <Dialog open onOpenChange={open=>{if(!open)onClose();}}><DialogContent className="max-w-[1200px] w-[calc(100%-1rem)] h-[94dvh] p-0 gap-0 flex flex-col overflow-hidden [&>button]:hidden">
  <SettingsSectionHeader dialogTitle title="Source Health" onBack={onBack} onClose={onClose} description="Source reliability and cleanup"/>
  <SettingsSectionBody className="space-y-7">
   <section className="flex flex-wrap items-center justify-between gap-4">
    <div className="flex items-center gap-2 text-sm"><ShieldCheck className="h-5 w-5 text-emerald-600"/><span>Bounded retries. No automatic deletion of history.</span></div>
    <div className="flex items-center gap-2"><label className="text-sm" htmlFor="health-period">Review period</label><select id="health-period" value={days} onChange={e=>setDays(Number(e.target.value))} className="bg-secondary rounded-md p-2 text-sm"><option value={7}>7 days</option><option value={30}>30 days</option><option value={90}>90 days</option></select><Button variant="outline" size="sm" disabled={loading||!!busy} onClick={()=>void load()}><RefreshCw className="h-4 w-4 mr-2"/>Refresh status</Button></div>
   </section>
   {error&&<div role="alert" className="p-4 border border-destructive text-destructive rounded-lg">{error}<Button variant="outline" onClick={()=>void load()} className="ml-3">Try again</Button></div>}
   {loading&&!data&&<div role="status" className="py-16 flex justify-center gap-2"><Loader2 className="animate-spin"/>Loading your review…</div>}
   {data&&<>
    <section className="border-y border-border py-5 grid grid-cols-2 sm:grid-cols-4 gap-5" aria-label="Usage overview">
     {[[count(data.stats.articles),'Articles received'],[count(data.stats.marked_read),'Of those marked read'],[count(data.stats.recaps),'Recaps generated'],[count(totalTokens),'Recorded AI tokens']].map(([v,l])=><div key={l}><div className="text-2xl sm:text-3xl font-semibold tabular-nums">{v}</div><p className="text-sm text-muted-foreground mt-1">{l}</p></div>)}
    </section>
    <section aria-labelledby="health-settings" className="bg-secondary/40 rounded-xl p-4 sm:p-5">
     <h3 id="health-settings" className="font-semibold mb-3">Your housekeeping preferences</h3>
     {section ? <SettingsLink panel="delivery" sub="source-review">Review email cadence</SettingsLink> : <>
     <div className="flex flex-wrap items-center gap-4"><label className="text-sm flex gap-2 items-center">Email me<select aria-label="Review email interval" value={cadence} onChange={e=>setCadence(e.target.value)} className="rounded-md bg-background border border-border p-2"><option value="weekly">Weekly</option><option value="monthly">Monthly</option><option value="quarterly">Quarterly</option></select></label><span className="text-xs text-muted-foreground">Next review: {date(data.settings.next_report_at)}</span></div>
     </>}
     <label className="flex items-start gap-3 mt-4 text-sm cursor-pointer"><input type="checkbox" className="mt-1 h-4 w-4 accent-primary" checked={auto} onChange={e=>setAuto(e.target.checked)}/><span><strong>Apply safe cleanup after 14 days without a decision</strong><span className="block text-muted-foreground mt-1">After an emailed notice, stop sources repeatedly confirmed missing. We recheck before acting and retain all history. Silence, broken keys and temporary errors never qualify for automatic stopping. You can cancel any pending action below.</span></span></label>
     <p className="text-xs text-muted-foreground mt-3">Failed automatic work is suspended after its recovery budget, regardless of email frequency. Keeping a source cancels cleanup for 90 days; it does not enable endless retries.</p>
     <Button className="mt-3" size="sm" disabled={!!busy||(cadence===data.settings.cadence&&auto===data.settings.auto_apply)} onClick={()=>void run('settings',saveReviewSettings)}>Save preferences</Button>
    </section>
    <div role="status" className="text-xs text-muted-foreground">
     {updatedAt&&<>Updated {updatedAt.toLocaleTimeString(undefined, { timeZone })}.</>} {loading?'Refreshing…':pendingResults?(autoRefreshExpired?'Automatic refresh paused after ten minutes. Refresh status to check again.':'Refreshing every 30 seconds while this page is visible; no processing is triggered.'):'No actions waiting for an outcome.'}
    </div>
    <SourceHealthActions rows={data.actions} truncated={data.actions_truncated}/>
    <SourceHealthSources data={data} busy={busy} decisions={decisions} choose={choose} recommend={recommend} run={run}/>
    <section className="grid md:grid-cols-2 gap-7"><div><h3 className="text-base font-semibold">AI usage</h3><p className="text-sm text-muted-foreground mb-3">{count((data.usage||[]).reduce((n:number,r)=>n+Number(r.calls),0))} calls · {count(Math.round((data.usage||[]).reduce((n:number,r)=>n+Number(r.audio_seconds||0),0)/60))} transcription audio minutes</p>{usageByFeature.map(([feature,value])=><div key={feature} className="my-3"><div className="flex justify-between text-sm"><span>{feature}</span><span>{count(value)}</span></div><div className="h-1.5 bg-secondary rounded-full mt-1"><div className="h-full bg-primary/65 rounded-full" style={{width:`${totalTokens?100*value/totalTokens:0}%`}}/></div></div>)}<details><summary className="text-sm cursor-pointer">By model and key</summary>{data.usage.map((r,i)=><p key={i} className="text-xs my-2 break-words">{r.model} · {r.key_id} · {r.feature}: {count(r.input_tokens)} input / {count(r.output_tokens)} output tokens</p>)}</details><p className="text-xs text-muted-foreground mt-3">Recorded provider usage, not an invoice. Historical pricing, free/paid tier and unreported usage are not inferred.</p></div>
     <div><h3 className="text-base font-semibold">What changed</h3><p className="text-sm text-muted-foreground mb-3">Stops, recoveries and automatic protection during this period.</p><div className="max-h-80 overflow-auto">{data.events.length?data.events.map((e) =><div key={e.id} className="py-2 border-b border-border text-sm"><p>{e.title}: <strong>{e.event}</strong></p><p className="text-xs text-muted-foreground">{date(e.created_at)} · {e.actor.replace(/_/g,' ')}{e.reason?` · ${reasons[e.reason]||e.reason}`:''}</p></div>):<p className="text-sm text-muted-foreground">No measured changes yet.</p>}</div><p className="text-xs text-muted-foreground mt-3">Health measurements began {date(data.coverage.health_since)}. {count(data.stats.first_marked_read)} first marked-read events recorded in this period; this is not a measure of reading time. Lifecycle details show the latest 200 events.</p></div>
    </section>
    <details className="text-sm"><summary className="cursor-pointer font-medium">Review email history</summary>{data.reports.map((r) =><p key={r.id} className="py-2">{date(r.created_at)} — {r.status==='sent'?'Accepted by email provider':r.status}{r.status==='uncertain'?' (delivery uncertain; no automatic cleanup armed)':''}</p>)}<p className="text-xs text-muted-foreground mt-2">Email acceptance does not prove inbox delivery. Technical details and private keys are never included.</p></details>
   </>}
  </SettingsSectionBody>
  <footer className="border-t border-border bg-background px-4 sm:px-6 py-3 flex-shrink-0">
   {confirm?<div className="space-y-2"><p className="text-sm">Apply {pending.length} decisions? Stops preserve all history. Availability checks do not run paid models; recovery attempts can use quota.</p>
    <ul aria-label="Decisions to apply" className="max-h-40 overflow-auto text-sm space-y-1">{pending.map(d=><li key={d.key}><strong>{decisionName(d.key)}</strong>: {actionLabels[d.action]}</li>)}</ul>{retry&&<label className="flex gap-2 text-sm"><input type="checkbox" checked={paid} onChange={e=>setPaid(e.target.checked)}/>I approve provider quota use for the selected recovery attempts.</label>}<div className="flex gap-2"><Button disabled={!!busy||(retry&&!paid)} onClick={()=>void run('apply',async()=>{let skipped=0;
      for(let i=0;i<pending.length;i+=100) {
       const r=await http.post<{ results: { status: string; key: string }[] }>('/api/source-health/decisions',{decisions:pending.slice(i,i+100),confirm_paid_retry:paid});
       const applied=new Set(r.results.filter((x) =>x.status==='applied').map((x) =>x.key));
       skipped+=r.results.filter((x) =>x.status!=='applied').length;
       setDecisions(prev=>Object.fromEntries(Object.entries(prev).filter(([key])=>!applied.has(key))));
      }
      toast({title:skipped?'Review changed items again':'Decisions applied',description:skipped?`${skipped} changed or ineligible items were left untouched. Refresh and choose again.`:'Your content history is unchanged.'});
      setConfirm(false);setPaid(false);})}>Confirm decisions</Button><Button variant="ghost" onClick={()=>setConfirm(false)}>Back</Button></div></div>:<div className="flex flex-wrap justify-between items-center gap-3"><p className="text-sm text-muted-foreground">{pending.length?`${pending.length} decisions ready to review`:'Choose actions above, then review them together.'}</p><Button disabled={!pending.length||!!busy} onClick={()=>setConfirm(true)}>Review {pending.length||''} decisions</Button></div>}
  </footer>
 </DialogContent></Dialog>;
}
