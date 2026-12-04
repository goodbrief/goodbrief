import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import type { MonitoringDraft } from "./StoryMonitoring";
import { errorMessage } from "@/lib/errorMessage";
import {useCallback,useEffect,useRef,useState} from 'react';
import {ArrowLeft,Loader2,Send,Sparkles} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Textarea} from '@/components/ui/textarea';
import {http} from '@/lib/http';
import {createStoryFromDraft} from '@/lib/storiesApi';
import {DEFAULT_RESEARCH_CONFIG,type Story} from '@/types/stories';
import StoryMonitoring from './StoryMonitoring';

type Message={role:'user'|'assistant';content:string};
interface StoryDraft extends MonitoringDraft {
  icon: string;
  story_type: Story["storyType"];
  metric_config: Story["metricConfig"];
}

const initialDraft = (draftZone?: string): StoryDraft =>({name:'',description:'',icon:'📖',story_type:'narrative',metric_config:null,
  auto_enrich_schedule:JSON.stringify({frequency:'weekly',mode:'auto',hour:5,timezone:draftZone}),
  research_config:{...DEFAULT_RESEARCH_CONFIG}});

/** A disposable draft of the same configuration edited by Monitoring/Edit chat.
 * AI calls propose only; creating the story is a separate explicit transaction. */
export default function StorySetupChat({onCreated,onCancel}:{onCreated:(story:Story)=>void;onCancel:()=>void}) {
  const { draftZone } = useReaderTimeZone();
  const [review,setReview]=useState(false),[draft,setDraft]=useState(() => initialDraft(draftZone));
  const current=useRef(draft),alive=useRef(true),requesting=useRef(false);
  const [revision,setRevision]=useState(0),[input,setInput]=useState(''),[messages,setMessages]=useState<Message[]>([]);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[suggestions,setSuggestions]=useState<string[]>([]);
  const [chartText,setChartText]=useState(''),[chartError,setChartError]=useState('');
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  const changed=useCallback((value: Partial<MonitoringDraft>)=>{current.current={...current.current,...value};},[]);
  const send=async(text=input)=>{
    if(!text.trim()||requesting.current)return;
    requesting.current=true;setBusy(true);setError('');
    const next:Message[]=[...messages,{role:'user',content:text}].slice(-12) as Message[];
    try{
      const proposal=await http.post<{ action: string; draft: StoryDraft; suggestions?: string[]; explanation: string }>('/api/stories/draft/propose',{
        draft:{...current.current,name:current.current.name||'Untitled story'},request:text,messages:messages.slice(-12)
      });
      if(!alive.current)return;
      setMessages([...next,{role:'assistant',content:proposal.explanation}].slice(-12) as Message[]);
      setSuggestions(proposal.suggestions||[]);setInput('');
      if(proposal.action==='edit'){
        current.current=proposal.draft;setDraft(proposal.draft);setRevision(v=>v+1);
        setChartText(proposal.draft.metric_config?JSON.stringify(proposal.draft.metric_config,null,2):'');setChartError('');
        setReview(true);
      }
    }catch(e: unknown){if(alive.current)setError(errorMessage(e)||'Could not prepare a draft. You can still write it yourself.');}
    finally{requesting.current=false;if(alive.current)setBusy(false);}
  };
  const save=async(value: Partial<MonitoringDraft>)=>{
    if(chartError)throw new Error(chartError);
    requesting.current=true;setBusy(true);
    try{
      const story=await createStoryFromDraft({...current.current,...value},messages);
      if(alive.current)onCreated(story);
    }finally{requesting.current=false;if(alive.current)setBusy(false);}
  };
  const story={id:'unsaved-story',name:draft.name,description:draft.description,icon:draft.icon,
    researchConfig:draft.research_config,autoEnrichSchedule:draft.auto_enrich_schedule,
    configVersion:revision,metricConfig:draft.metric_config,storyType:draft.story_type} as Story;
  return <div className="space-y-4">
    <ol aria-label="Story setup steps" className="flex gap-5 text-sm border-b border-border pb-3">
      <li aria-current={!review?'step':undefined} className={!review?'font-semibold':'text-muted-foreground'}>1. Describe</li>
      <li aria-current={review?'step':undefined} className={review?'font-semibold':'text-muted-foreground'}>2. Review & create</li>
    </ol>
    {review&&<p className="text-sm text-muted-foreground">Edit the actual prompt and settings below, or refine them in chat. Nothing is scheduled yet.</p>}
    {messages.length>0&&<div aria-label="Setup conversation" className="space-y-3 max-h-64 overflow-y-auto border-l-2 border-border pl-4">
      {messages.map((message,i)=><div key={i} className="text-sm whitespace-pre-wrap break-words"><span className="font-medium">{message.role==='user'?'You':'Setup assistant'}</span><p className="mt-1 text-muted-foreground">{message.content}</p></div>)}
    </div>}
    <label className="block text-sm font-medium">{review?'Refine with Edit chat':'What would you like to follow?'}
      <Textarea className="mt-2" rows={review?3:5} maxLength={10000} disabled={busy} value={input} onChange={e=>setInput(e.target.value)}
        placeholder={review?'Add a region, change the alert criteria, track a price, ask for a chart…':'Describe the topic and what you want to learn or be alerted about. Include any exact products, regions or baselines you already know.'}
        onKeyDown={e=>{if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)){e.preventDefault();void send();}}}/>
    </label>
    {suggestions.length>0&&<div className="flex flex-wrap gap-2" aria-label="Suggested replies">{suggestions.map(s=><Button key={s} type="button" size="sm" variant="outline" className="h-auto whitespace-normal text-left" disabled={busy} onClick={()=>void send(s)}>{s}</Button>)}</div>}
    {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
    <div className="flex flex-wrap gap-2 items-center">
      <Button disabled={busy||!input.trim()} onClick={()=>void send()}>{busy?<Loader2 className="w-4 h-4 mr-2 animate-spin"/>:review?<Send className="w-4 h-4 mr-2"/>:<Sparkles className="w-4 h-4 mr-2"/>}{review?'Propose changes':'Prepare draft'}</Button>
      {!review&&<Button variant="ghost" disabled={busy} onClick={()=>setReview(true)}>Write it myself</Button>}
      {review&&<Button variant="ghost" disabled={busy} onClick={()=>setReview(false)}><ArrowLeft className="w-4 h-4 mr-1"/>Back to conversation</Button>}
      <Button variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
    </div>
    <p className="text-xs text-muted-foreground">Uses your Article & story chat model and your own key. No web search during setup. The conversation continues in the story’s Edit chat after creation.</p>
    {review&&<>
      {draft.metric_config&&<details open className="border-t border-border pt-3"><summary className="text-sm font-medium cursor-pointer">Proposed chart definitions</summary><p className="text-xs text-muted-foreground my-2">Exact chart configuration. Edit here or ask the chat to refine it; no observations are generated during setup.</p><Textarea aria-label="Chart definitions" rows={8} disabled={busy} value={chartText} onChange={e=>{setChartText(e.target.value);try{const value=JSON.parse(e.target.value);if(!value||typeof value!=='object'||Array.isArray(value))throw Error();current.current={...current.current,metric_config:value};setChartError('');}catch{setChartError('Chart definitions must be a valid JSON object.');}}}/>{chartError&&<p role="alert" className="text-sm text-destructive">{chartError}</p>}</details>}
      <StoryMonitoring story={story} onChanged={()=>{}} onDraftChange={changed} onDraftSave={save} draftBusy={busy}/>
    </>}
  </div>;
}
