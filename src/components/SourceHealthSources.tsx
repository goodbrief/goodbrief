import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import type { HealthReview, ReviewRow } from "@/lib/sourceHealthView";
import { useState } from 'react';
import { AlertTriangle, CheckCircle2, PauseCircle, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { http } from '@/lib/http';
import { healthGroups, visibleHealthGroups, recommendedDecisions, healthTypeLabels, healthReasons, healthDate, healthAge, type HealthDecision } from '@/lib/sourceHealthView';

type Props={data: HealthReview; busy:string; decisions:Record<string,HealthDecision>;
 choose:(row: ReviewRow,action:string)=>void; recommend:(decisions:HealthDecision[])=>void;
 run:(name:string,action:()=>Promise<unknown>)=>Promise<unknown>};
const actionNames:Record<string,string>={stop:'Stop following; keep history',keep:'Keep for now (90 days)',check:'Queue availability check (no AI)',retry:'Allow one processing retry'};
const diagnosticNames:Record<string,string>={reachable:'Source reachable',unavailable:'Source missing (404/410)',access:'Access blocked',size:'Source exceeds the download size limit',format:'Unexpected source format',temporary:'Network or server error',not_checked:'No supported free diagnostic'};

export default function SourceHealthSources({data,busy,decisions,choose,recommend,run}:Props) {
  const { displayZone: timeZone } = useReaderTimeZone();
 const [filter,setFilter]=useState('attention'),[type,setType]=useState('all'),[search,setSearch]=useState(''),[edit,setEdit]=useState<{ id: string; url: string; days: string | number }>(null);
 const groups=healthGroups(data);
 const shown=visibleHealthGroups(groups,filter,type,search);
 const types=[...new Set(groups.map(g=>g.type))].sort((a,b)=>(healthTypeLabels[a]||a).localeCompare(healthTypeLabels[b]||b));
 const recommendations=recommendedDecisions(shown);
 const counts={attention:groups.filter(g=>g.attention).length,all:groups.length,stopped:groups.filter(g=>g.paused).length};
 const selection=(row: ReviewRow,actions:string[])=>row.work_key&&Number.isInteger(row.version)&&<select
  aria-label={`Decision for ${row.title}`} value={decisions[row.work_key]?.action||''} disabled={!!busy}
  onChange={e=>choose(row,e.target.value)} className="border border-border rounded-md bg-background p-2 text-sm w-full sm:w-56">
  <option value="">{row.recommendation&&!row.recommendation.action?row.recommendation.label:'Choose an action…'}</option>{actions.map(action=><option key={action} value={action}>{actionNames[action]}</option>)}
 </select>;
 return <section aria-labelledby="sources-heading" className="space-y-4">
  <div className="flex flex-wrap justify-between items-start gap-3">
   <div><h3 id="sources-heading" className="text-xl font-semibold">Sources & their content</h3><p className="text-sm text-muted-foreground mt-1">Grouped by source type, then channel or source. Episode failures do not mean the whole feed is broken.</p></div>
   <label className="flex items-center gap-2 rounded-lg bg-secondary px-3 py-2"><Search className="h-4 w-4"/><input aria-label="Find a source or episode" placeholder="Find a source or episode…" value={search} onChange={e=>setSearch(e.target.value)} className="bg-transparent outline-none text-sm min-w-0"/></label>
  </div>
  <div className="flex flex-wrap items-center justify-between gap-3">
   <div role="group" aria-label="Source filter" className="flex flex-wrap gap-2">
    {(['attention','all','stopped'] as const).map(v=><Button key={v} size="sm" variant={filter===v?'default':'outline'} aria-pressed={filter===v} onClick={()=>setFilter(v)}>
     {{attention:'Needs attention',all:'All sources',stopped:'Stopped'}[v]} ({counts[v]})
    </Button>)}
   </div>
   <select aria-label="Source type" value={type} onChange={e=>setType(e.target.value)} className="p-2 border border-border rounded-md bg-background text-sm">
    <option value="all">All source types</option>{types.map(t=><option key={t} value={t}>{healthTypeLabels[t]||t}</option>)}
   </select>
  </div>
  <p className="text-sm text-muted-foreground" role="status">{shown.length} sources shown.
   {filter==='attention'?' Current source failures, overdue arrivals and eligible failed processing. Historical failures stay under All sources.':filter==='stopped'?' Only subscriptions explicitly stopped or stories archived—not merely failed episodes.':' Includes healthy sources, manual collections and historical processing failures.'}
  </p>
  <div className="border border-border rounded-lg p-4 flex flex-wrap gap-3 items-center justify-between">
   <div className="text-sm"><p className="font-medium">Review recommendations together</p><p className="text-muted-foreground mt-1">Selects actions for sources shown below; preserves your existing choices. Nothing runs until you confirm.</p></div>
   <Button variant="outline" disabled={!!busy||!recommendations.length} onClick={()=>recommend(recommendations)}>Select recommended actions ({recommendations.length})</Button>
  </div>
  <details className="text-sm text-muted-foreground">
   <summary className="cursor-pointer font-medium text-foreground">Availability check vs. processing retry</summary>
   <dl className="mt-2 space-y-2 max-w-3xl">
    <div><dt className="font-medium text-foreground">Queue availability check (no AI)</dt><dd>Daily maintenance checks a supported RSS, podcast or publication URL. It does not download episodes, generate summaries, or call paid providers. If the source has recovered, one normal recovery attempt is allowed under its existing automation settings.</dd></div>
    <div><dt className="font-medium text-foreground">Allow one processing retry</dt><dd>Releases one attempt to the normal scheduled worker; it may use your API quota. It is not immediate. Older episodes, private videos and sources with automation off must be handled from the item or source settings instead.</dd></div>
    <div><dt className="font-medium text-foreground">Keep for now</dt><dd>Defers source cleanup and silence reminders for 90 days. It does not restart failed work or turn off failure protection.</dd></div>
   </dl>
  </details>
  {data.work_truncated&&<p role="note" className="text-sm text-muted-foreground">The latest 200 failed items are loaded; source totals include older failures. Open the source to review any additional history. Bulk recommendations only cover loaded items.</p>}
  {!shown.length&&<p className="py-6 text-muted-foreground">No sources match this view. Try All sources or clear the search and source-type filter.</p>}
  {types.map(t=>{
   const sources=shown.filter(g=>g.type===t);if(!sources.length)return null;
   return <section key={t} aria-label={healthTypeLabels[t]||t} className="space-y-0">
    <h4 className="text-base font-semibold border-b-2 border-border pb-2 flex justify-between"><span>{healthTypeLabels[t]||t}</span><span className="text-muted-foreground font-normal text-sm">{sources.length} {sources.length===1?'source':'sources'}</span></h4>
    {sources.map(f=><article key={f.key} aria-label={f.title} className="py-5 border-b border-border">
     <div className="flex flex-col sm:flex-row gap-4 justify-between">
      <div className="min-w-0 flex-1">
       <div className="flex gap-2 items-start">{f.paused?<PauseCircle className="h-5 w-5 shrink-0 text-muted-foreground"/>:f.attention?<AlertTriangle className="h-5 w-5 shrink-0 text-amber-600"/>:<CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600"/>}<h5 className="font-semibold break-words">{f.title}</h5></div>
       <p className="text-sm mt-2">{f.paused?'Following stopped; history retained.':f.story?f.story.auto_enrich_schedule?'Story monitoring enabled.':'Manual story; no scheduled monitoring.':f.review_mode==='collection'?'Manual collection; no new-article deadline or automatic feed polling.':f.state==='suspended'?`Feed sync suspended: ${healthReasons[f.reason]||'Repeated failures'}.`:f.state==='retrying'?`Feed recovery pending: ${healthReasons[f.reason]||'Retrying'}.`:f.feed_type==='newsletter'||f.feed_type==='agent_news'?'Receives incoming content; not polled.':'No current feed-sync failure.'}</p>
       {f.review_mode==='market'&&<p className="text-sm text-muted-foreground mt-1">Ticker news can be irregular or absent, especially for currency pairs. This measures the news feed, not price/quote updates.</p>}
       {f.review_mode==='tracker'&&<p className="text-sm text-muted-foreground mt-1">Articles appear only on material market changes. Quiet news does not mean quote/snapshot tracking failed.</p>}
       {f.quiet&&<p className="text-sm mt-1 text-amber-700 dark:text-amber-400">No new content received for over {f.expected_days} days. This is an overdue source, not proof it is dead.</p>}
       {['podcast','youtube','publication'].includes(f.type)&&<p className="text-sm mt-2"><strong>{f.total_items||0}</strong> stored {f.type==='publication'?'issues':'episodes'} · <strong>{f.summarized_items||0}</strong> with summaries · <strong>{f.processing_failures||0}</strong> with recorded unresolved failures{f.current_processing_failures? ` (${f.current_processing_failures} currently eligible for automatic processing)`:''}.<span className="block text-xs text-muted-foreground mt-1">Not every unsummarized item has failed; automatic episode processing is latest-only.</span></p>}
       {!f.story&&!f.unassigned&&<dl className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
        <div>Last content received: {healthDate(f.last_arrival,timeZone)} {healthAge(f.last_arrival)&&`(${healthAge(f.last_arrival)})`}</div>
        {f.review_mode!=='collection'&&!['newsletter','agent_news'].includes(f.feed_type)&&<div>Last successful sync: {healthDate(f.last_success_at,timeZone)}</div>}
        {Number(f.attempts)>0&&<div>{f.errors} failed syncs / {f.attempts} measured attempts ({Math.round(100*f.errors/f.attempts)}%)</div>}
       </dl>}
       {f.can_probe&&<p className="text-xs text-muted-foreground mt-1">Availability check: {f.probe_at?`${diagnosticNames[f.probe_result]||'Not checked'} · ${healthDate(f.probe_at,timeZone)}`:'Not checked'}{f.probe_requested?' · queued for daily maintenance':''}</p>}
       {f.next_retry_at&&f.can_retry&&<p className="text-xs mt-1">Next eligible sync attempt: {new Date(f.next_retry_at).toLocaleString(undefined, { timeZone })}</p>}
       {f.auto_apply_at&&<p className="text-sm mt-2">Will stop after {healthDate(f.auto_apply_at,timeZone)} only if still confirmed missing. Keep for now cancels this.</p>}
       {f.keep_until&&new Date(f.keep_until)>new Date()&&<p className="text-xs mt-1">Cleanup and silence reminders deferred until {healthDate(f.keep_until,timeZone)}; failure protection remains active.</p>}
       {f.recommendation&&<p className="text-sm mt-3"><span className="font-medium">Recommended: {f.recommendation.label}.</span><span className="block text-muted-foreground mt-1">{f.recommendation.explanation}</span></p>}
       {edit?.id===f.id&&<div className="mt-3 space-y-2 max-w-xl">
        {/^https?:\/\//i.test(f.url||'')&&<label className="block text-sm">Source URL<input aria-label="Source URL" value={edit.url} onChange={e=>setEdit({...edit,url:e.target.value})} className="block w-full bg-background border rounded-md p-2 mt-1"/></label>}
        <label className="block text-sm">Flag no arrivals after this many days<input aria-label="Expected arrival interval" type="number" min={1} max={730} value={edit.days} onChange={e=>setEdit({...edit,days:e.target.value})} className="ml-3 w-20 bg-background border rounded p-2"/></label>
        <Button size="sm" disabled={!!busy} onClick={()=>void run(f.id,async()=>{await http.patch(`/api/feeds/${f.id}`,{...(edit.url!==f.url?{url:edit.url}:{}),extraction_config_patch:{expected_interval_days:Math.max(1,Math.min(730,Number(edit.days)||45))}});setEdit(null);})}>Save source changes</Button>
        <Button size="sm" variant="ghost" onClick={()=>setEdit(null)}>Cancel</Button>
       </div>}
      </div>
      <div className="flex sm:flex-col flex-wrap items-start sm:items-stretch gap-2 sm:w-56 shrink-0">
       {!f.story&&f.review_mode!=='collection'&&selection(f,[...(!f.paused?['stop']:[]),'keep',...(f.can_probe?['check']:[]),...(!f.paused&&f.can_retry&&f.state==='suspended'?['retry']:[])])}
       {f.can_probe&&<Button variant="outline" size="sm" disabled={!!busy} onClick={()=>void run(f.id,()=>http.post(`/api/source-health/check/${f.id}`,{}))}>Check availability now (no AI)</Button>}
       {!f.story&&!f.unassigned&&f.review_mode!=='collection'&&<Button variant="outline" size="sm" disabled={!!busy} onClick={()=>setEdit({id:f.id,url:f.url,days:f.expected_days||45})}>Edit source / timing</Button>}
       {f.paused&&!f.story&&<Button size="sm" variant="outline" disabled={!!busy} onClick={()=>void run(f.id,()=>http.patch(`/api/feeds/${f.id}`,{extraction_config_patch:{paused:false}}))}>Resume following</Button>}
       {!f.unassigned&&<a className="text-sm text-primary underline p-2" href={f.story?`?story=${f.id}`:`?feed=${f.id}`}>{f.story?'Open story & settings':'Open source'}</a>}
       {['credentials','quota'].includes(f.reason)&&f.state!=='healthy'&&<a className="text-sm text-primary underline p-2" href={f.reason==="quota" ? "?panel=models&sub=budgets" : "?panel=connections&sub=provider-keys"}>{f.reason==="quota" ? "Review budget" : "Review provider keys"}</a>}
      </div>
     </div>
     {(f.items.length>0||f.processing_failures>0)&&<details className="mt-4 border-l-2 border-border pl-4" open={f.attention&&f.items.some((w) =>w.needs_attention)||!!search.trim()}>
      <summary className="cursor-pointer text-sm font-medium">{f.processing_failures||f.items.length} failed {['youtube','podcast'].includes(f.type)?'episodes':'items'}{f.items.filter((w) =>w.historical).length>0?` · ${f.items.filter((w) =>w.historical).length} historical / manual-only`:''}</summary>
      <div className="divide-y divide-border">{f.items.map((w) =><div key={w.work_key} className="py-4 space-y-2">
       <div className="flex flex-col sm:flex-row justify-between gap-3"><div className="min-w-0">
        <a className="font-medium underline decoration-border underline-offset-4 break-words" href={w.kind==='story'?`?story=${w.target_id}`:w.kind==='newsletter'?`?feed=${w.feed_id||''}`:`?article=${w.target_id}`}>{w.title}</a>
        <p className="text-xs text-muted-foreground mt-1">Published: {healthDate(w.published_at,timeZone)} {healthAge(w.published_at)&&`(${healthAge(w.published_at)})`} · Last attempted: {healthDate(w.attempted_at||w.last_attempt_at)} · {w.recorded_failures??w.failures} recorded failed attempts</p>
       </div>{selection(w,['keep',...(w.can_retry?['retry']:[])])}</div>
       <p className="text-sm">{w.diagnostic||healthReasons[w.reason]||'Exact failure cause not retained.'}</p>
       {w.kind==='podcast'&&<p className="text-xs text-muted-foreground">{w.transcript_saved?'Transcript saved; recap did not finish.':'No completed transcript saved.'}</p>}
       <p className="text-sm text-muted-foreground">{w.retry_blocked_reason||(w.state==='suspended'?'Automatic processing suspended; no further attempts until you allow recovery.':'Bounded recovery is pending.')}</p>
       {w.recommendation&&<p className="text-xs"><strong>Recommended: {w.recommendation.label}.</strong> {w.recommendation.explanation}</p>}
       {['credentials','quota'].includes(w.reason)&&<a className="text-sm text-primary underline" href={w.reason==="quota" ? "?panel=models&sub=budgets" : "?panel=connections&sub=provider-keys"}>{w.reason==="quota" ? "Review budget" : "Review provider keys"}</a>}
      </div>)}</div>
      {f.processing_failures>f.items.length&&<p className="text-sm text-muted-foreground mt-2">{f.processing_failures-f.items.length} additional failed items are outside this page’s loaded history. Open the source to review them.</p>}
     </details>}
    </article>)}
   </section>;
  })}
 </section>;
}
