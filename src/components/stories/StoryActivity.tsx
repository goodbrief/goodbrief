import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import type { StoryRun, StoryRunsPage } from "@/types/stories";
import { errorMessage } from "@/lib/errorMessage";
import { useCallback,useEffect,useRef,useState } from 'react';
import { http } from '@/lib/http';
import { Button } from '@/components/ui/button';

export default function StoryActivity({storyId,updatesOnly=false}:{storyId?:string;updatesOnly?:boolean}) {
  const { displayZone: timeZone } = useReaderTimeZone();
  const [rows,setRows]=useState<StoryRun[]>([]),[next,setNext]=useState<string|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(true);
  const generation=useRef(0),request=useRef(0),hasOlder=useRef(false),active=useRef(false);
  const load=useCallback(async(before?:string)=>{
    const scope=generation.current,seq=++request.current;
    try {
      const data=await http.get<StoryRunsPage>('/api/stories/runs',{query:{...(storyId?{story_id:storyId}:{}),...(before?{before}:{}),published_only:updatesOnly?'true':'false'}});
      if(scope!==generation.current||seq!==request.current)return;
      hasOlder.current=!!before||hasOlder.current;
      active.current=data.runs.some((r) =>['queued','running'].includes(r.status));
      setRows(old=>before?[...old,...data.runs]:data.runs);setNext(data.next_before);setError('');
    }catch(e: unknown){if(scope===generation.current&&seq===request.current)setError(errorMessage(e));}
    finally{if(scope===generation.current&&seq===request.current)setLoading(false);}
  },[storyId,updatesOnly]);
  useEffect(()=>{
    generation.current++;hasOlder.current=false;setRows([]);setLoading(true);void load();
    const timer=setInterval(()=>{if(!document.hidden&&!hasOlder.current)void load();},15000);
    return()=>{generation.current++;clearInterval(timer);};
  },[load]);
  const visible=rows;
  return <div>
    {error&&<p role="alert" className="text-destructive text-sm">{error} <button onClick={()=>load()} className="underline">Retry</button></p>}
    {!visible.length&&<p className="py-10 text-sm text-muted-foreground">{loading?'Loading…':updatesOnly?'No published updates yet. Quiet checks are recorded in Activity.':'No checks yet. Use Check now to establish the first baseline.'}</p>}
    <div className="divide-y divide-border">{visible.map(r=><article key={r.id} className="py-5">
      <div className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground"><span>{r.story_name} · {new Date(r.created_at).toLocaleString(undefined, { timeZone })}</span><span>{r.status==='quiet'?(r.result.coverage?.research_partial?'Partial check':'No material change'):r.status==='error'?'Check failed':r.status==='queued'?'Waiting to run':r.status==='running'?'Researching…':r.status}</span></div>
      {r.article_id?<a className="block text-lg font-semibold mt-2 hover:text-primary" href={`/?article=${r.article_id}`}>{r.result.title||'Story update'}</a>:<h3 className="font-medium mt-2">{r.result.reason|| (r.status==='error'?'Research did not complete. No report was published.':'Story check')}</h3>}
      {r.article_id&&<p className="text-sm text-muted-foreground mt-2">{r.result.reason}</p>}
      {r.status==='error'&&r.result.stage&&<p className="text-xs text-muted-foreground mt-2">Failed at {r.result.stage.replace(/_/g,' ')} · {r.error_code}</p>}
      {r.status==='error'&&r.result.diagnostics&&<p className="text-xs text-muted-foreground mt-2">
        {[r.result.diagnostics.provider,r.result.diagnostics.model,
          ({'own-gemini':'Main Gemini key','own-gemini-grounding':'Paid Gemini key','own-openrouter':'OpenRouter key'} as Record<string,string>)[r.result.diagnostics.keyId],
          r.result.diagnostics.httpStatus&&`HTTP ${r.result.diagnostics.httpStatus}`,
          r.result.diagnostics.transportCode].filter(Boolean).join(' · ')}
      </p>}
      {r.retry_at&&<p className="text-xs mt-2">Retry after {new Date(r.retry_at).toLocaleString(undefined, { timeZone })}</p>}
      {r.result.calls!=null&&<p className="text-xs text-muted-foreground mt-2">{r.result.calls} model calls · {r.result.searches} web searches · {r.result.coverage?.library_candidates||0} library candidates</p>}
      {r.result.coverage?.research_time_limited&&<p className="text-xs text-muted-foreground mt-2">Research reached its time budget. This report uses the evidence collected; it is not an exhaustive check of every possible source.</p>}
      {r.result.coverage?.research_partial&&<p className="text-xs text-muted-foreground mt-2">Some requested checks could not be verified.</p>}
      {r.result.coverage?.charts_incomplete&&<p className="text-xs text-destructive mt-2">Report completed with chart gaps. Missing chart evidence is not a verified no-change result.</p>}
      {r.result.trackers?.datasets?.length>0&&<details className="text-xs mt-2"><summary className="cursor-pointer">Chart outcomes</summary><ul className="mt-2 space-y-2">{r.result.trackers.datasets.map((chart) =><li key={chart.datasetKey}><span className="font-medium">{chart.name}</span>: {chart.status}. {chart.reason}</li>)}</ul></details>}
      <a className="text-xs text-primary inline-block mt-2" href={`/?story=${r.story_id}&storyTab=summary`}>Open story</a>
    </article>)}</div>
    {next&&<Button variant="outline" onClick={()=>load(next)}>Older checks</Button>}
  </div>;
}
