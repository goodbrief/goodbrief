import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import type { StorySchedule } from "@/lib/storySchedule";
import { errorMessage } from "@/lib/errorMessage";
import { useEffect, useRef, useState } from 'react';
import { Settings2, Play, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { fetchFeeds, fetchTags } from '@/lib/api';
import type { Feed, Tag } from '@/types/rss';
import { http } from '@/lib/http';
import { ModelSelect } from '@/components/ModelSelect';
import { DEFAULT_AI_MODEL, AVAILABLE_MODELS, fetchUserPreferences, fetchAISettingsDefaults } from '@/lib/preferencesApi';
import { formatStorySchedule } from '@/lib/storySchedule';
import { updateStory } from '@/lib/storiesApi';
import { DEFAULT_RESEARCH_CONFIG, type Story } from '@/types/stories';
import StoryScheduleEditor from './StoryScheduleEditor';

export interface MonitoringDraft {
  name: string;
  description: string;
  research_config: typeof DEFAULT_RESEARCH_CONFIG;
  auto_enrich_schedule: string | null;
}

/** Compact editorial controls; advanced details stay out of the reading surface. */
export default function StoryMonitoring({story,onChanged,onDraftChange,onDraftSave,draftBusy=false}:{story:Story;onChanged:()=>void;onDraftChange?:(value: Partial<MonitoringDraft>)=>void;onDraftSave?:(value: Partial<MonitoringDraft>)=>Promise<void>;draftBusy?:boolean}) {
  const { zone, draftZone } = useReaderTimeZone();
  const isDraft=!!onDraftSave;
  const [open,setOpen]=useState(isDraft),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [config,setConfig]=useState({...DEFAULT_RESEARCH_CONFIG,...story.researchConfig});
  const [name,setName]=useState(story.name),[brief,setBrief]=useState(story.description);
  const [schedule,setSchedule]=useState<StorySchedule>(()=>{try{return JSON.parse(story.autoEnrichSchedule||'null')||{frequency:'daily',hour:5,timezone:draftZone,days:[1],day:1};}catch{return {frequency:'daily',hour:5,timezone:draftZone,days:[1],day:1};}});
  const [globalModels,setGlobalModels]=useState<Record<string,string>|null>(null);
  useEffect(()=>{if(!open)return;let live=true;Promise.all([fetchUserPreferences(),fetchAISettingsDefaults()]).then(([prefs,defaults])=>{if(live)setGlobalModels({...defaults.models,...prefs.model_preferences});}).catch(()=>{if(live)setGlobalModels(null);});return()=>{live=false;};},[open]);
  const modelName=(id:string)=>AVAILABLE_MODELS.find(m=>m.value===id)?.label||id;
  const [feeds,setFeeds]=useState<Feed[]>([]),[tags,setTags]=useState<Tag[]>([]);
  useEffect(()=>{if(!open)return;let live=true;Promise.all([fetchFeeds(),fetchTags()]).then(([f,t])=>{if(live){setFeeds(f);setTags(t);}}).catch(()=>{if(live)setError('Could not load source filters. Retry opening monitoring.');});return()=>{live=false;};},[open]);
  const [enabled,setEnabled]=useState(!!story.autoEnrichSchedule);
  const [draftVersion,setDraftVersion]=useState(story.configVersion);
  const draftStoryId=useRef(story.id);
  useEffect(()=>{const changedStory=draftStoryId.current!==story.id;if(open&&!changedStory&&(!isDraft||draftVersion===story.configVersion))return;draftStoryId.current=story.id;if(changedStory){setOpen(isDraft);setError('');}setConfig({...DEFAULT_RESEARCH_CONFIG,...story.researchConfig});setName(story.name);setBrief(story.description);setEnabled(!!story.autoEnrichSchedule);setDraftVersion(story.configVersion);try{setSchedule(JSON.parse(story.autoEnrichSchedule||'null')||{frequency:'daily',hour:5,timezone:draftZone,days:[1],day:1});}catch{setSchedule({frequency:'daily',hour:5,timezone:draftZone,days:[1],day:1});}},[story.id,story.configVersion,open,isDraft,draftZone,draftVersion]);
  useEffect(()=>{onDraftChange?.({name,description:brief,research_config:config,auto_enrich_schedule:enabled?JSON.stringify(schedule):null});},[name,brief,config,schedule,enabled,onDraftChange]);
  const edit=<K extends keyof typeof config>(key: K, value: typeof config[K])=>setConfig(p=>({...p,[key]:value}));
  const save=async()=>{
    setBusy(true);setError('');try{
      if(onDraftSave){await onDraftSave({name,description:brief,research_config:config,auto_enrich_schedule:enabled?JSON.stringify(schedule):null});return;}
      await updateStory(story.id,{name,description:brief,research_config:config,expected_version:draftVersion,
        auto_enrich_schedule:enabled?JSON.stringify(schedule):null});setOpen(false);onChanged();
    }catch(e: unknown){setError(errorMessage(e));}finally{setBusy(false);}
  };
  const run=async()=>{setBusy(true);setError('');try{
    await http.post(`/api/stories/${story.id}/run`,{request_id:crypto.randomUUID()});onChanged();
  }catch(e: unknown){setError(errorMessage(e));}finally{setBusy(false);}};
  const select='w-full rounded-md border border-border bg-background px-3 py-2 text-sm';
  const label='block text-sm font-medium space-y-1.5';
  return <section className="border-b border-border pb-5 mb-5">
    {!isDraft&&<div className="flex items-start justify-between gap-3">
      <div><h1 className="text-2xl font-semibold">{story.icon} {story.name}</h1>
        <p className="text-sm text-muted-foreground mt-2">{story.researchConfig?.sources==='web'?'Web research':story.researchConfig?.sources==='both'?'GoodBrief + web':'GoodBrief only'} · {story.archived?'Paused':formatStorySchedule(story.autoEnrichSchedule, zone)} · {story.researchConfig?.publication==='always'?'Every report':'Material changes only'}</p>
      </div><div className="flex gap-1">
        <Button size="sm" variant="outline" onClick={run} disabled={busy}>{busy?<Loader2 className="w-4 h-4 animate-spin"/>:<Play className="w-4 h-4"/>}<span className="ml-1">Check now</span></Button>
        <Button size="sm" variant="ghost" onClick={()=>setOpen(!open)} aria-expanded={open}><Settings2 className="w-4 h-4 mr-1"/>Monitoring</Button>
      </div>
    </div>}
    {error&&<p role="alert" className="text-sm text-destructive mt-3">{error}</p>}
    {open&&<fieldset disabled={busy||draftBusy} className="mt-5 space-y-5 min-w-0">
      <label className={label}>Name<Input value={name} onChange={e=>setName(e.target.value)}/></label>
      <label className={label}>Monitoring prompt<Textarea rows={8} maxLength={10000} value={brief} onChange={e=>setBrief(e.target.value)}/></label>
      <p className="text-xs text-muted-foreground">This exact text is saved and used for checks. No hidden rewrite. Each check also receives the settings below, previous findings and standard verification safeguards.</p>
      <div className="grid sm:grid-cols-2 gap-4">
        <label className={label}>Sources<select className={select} value={config.sources} onChange={e=>edit('sources',e.target.value as typeof config.sources)}><option value="library">GoodBrief only</option><option value="web">Web only</option><option value="both">GoodBrief + web</option></select></label>
        <label className={label}>Publish<select className={select} value={config.publication} onChange={e=>edit('publication',e.target.value as typeof config.publication)}><option value="material">Only material changes</option><option value="always">Every scheduled report</option></select></label>
      </div>
      {config.sources!=='web'&&<details><summary className="text-sm cursor-pointer">Limit GoodBrief sources ({config.feed_ids.length} feeds, {config.tag_ids.length} tags)</summary><p className="text-xs text-muted-foreground my-2">No selection means all. Selected feeds and tags intersect; any selected tag can match.</p><div className="grid sm:grid-cols-2 gap-4"><fieldset className="max-h-48 overflow-auto"><legend className="text-sm font-medium">Feeds</legend>{feeds.filter(f=>f.feedType!=='story').map(f=><label key={f.id} className="flex items-center gap-2 text-sm py-1"><input type="checkbox" checked={config.feed_ids.includes(f.id)} onChange={e=>edit('feed_ids',e.target.checked?[...config.feed_ids,f.id]:config.feed_ids.filter(id=>id!==f.id))}/>{f.title}</label>)}</fieldset><fieldset className="max-h-48 overflow-auto"><legend className="text-sm font-medium">Tags</legend>{tags.map(t=><label key={t.id} className="flex items-center gap-2 text-sm py-1"><input type="checkbox" checked={config.tag_ids.includes(t.id)} onChange={e=>edit('tag_ids',e.target.checked?[...config.tag_ids,t.id]:config.tag_ids.filter(id=>id!==t.id))}/>{t.name}</label>)}</fieldset></div></details>}
      <label className={label}>What counts as a material change?<Textarea rows={2} placeholder="Exact prices, locations, evidence requirements, milestones…" value={config.criteria} onChange={e=>edit('criteria',e.target.value)}/></label>
      <label className={label}>Instructions for future checks<Textarea rows={4} placeholder="Fixed baselines, what to distinguish, report structure. Save decisions from your conversation here." value={config.instructions} onChange={e=>edit('instructions',e.target.value)}/></label>
      <label className={label}>Preferred sources<Input value={config.preferred_sources} onChange={e=>edit('preferred_sources',e.target.value)}/></label>
      <div className="space-y-2 text-sm">
        {([['publish_updates','Create dated update articles'],['show_in_all','Show updates in All Articles'],['include_in_recaps','Include updates in scheduled news recaps']] as const).map(([key,text])=><label key={key} className="flex items-center gap-2"><input type="checkbox" checked={config[key]} disabled={key!=='publish_updates'&&!config.publish_updates} onChange={e=>edit(key,e.target.checked)}/>{text}</label>)}
        <p className="text-xs text-muted-foreground">{config.publish_updates?'Only published updates enter recaps—not the entire story or quiet checks. All Articles visibility is independent. Recap source filters still apply.':'Enable dated update articles to send this story’s new reports to All Articles or scheduled news recaps. Quiet checks remain in Activity.'}</p>
      </div>
      <div className="border-t border-border pt-4 space-y-3">
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={enabled} onChange={e=>setEnabled(e.target.checked)}/>Run on a schedule</label>
        {enabled&&<StoryScheduleEditor value={schedule} onChange={setSchedule}/>}
        <p className="text-xs text-muted-foreground">Checks are dispatched hourly. One-off checks finish after their scheduled run. A manual check is always available between intervals.</p>
      </div>
      <section className="border-t border-border pt-4 space-y-3">
        <h2 className="text-sm font-semibold">AI models for this story</h2>
        <p className="text-xs text-muted-foreground">Inherit your saved <a className="text-primary underline" href="/?panel=models&sub=features">Models &amp; advanced → Feature models</a> choices, or override a role for this story. Changing a choice here never changes other stories.</p>
        {([{key:'model',feature:'story_summary',title:'Planning & reports',help:'Plans checks, evaluates evidence, and writes the dated report and living summary.'},{key:'search_model',feature:'dataset_enrichment',title:'Web research & chart lookups',help:config.sources==='library'?'Inactive for GoodBrief-only checks. No external search is performed.':'Finds grounded evidence and verifies chart observations. Uses your paid Gemini grounding key or OpenRouter web search.'}] as const).map(role=><div key={role.key} className="rounded-lg border border-border p-3 space-y-2">
          <h3 className="text-sm font-medium">{role.title}</h3>
          <p className="text-xs text-muted-foreground">{role.help}</p>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!config[role.key]} onChange={e=>edit(role.key,e.target.checked?(globalModels?.[role.feature]||DEFAULT_AI_MODEL):'')}/>Use a different model for this story</label>
          {config[role.key]?<ModelSelect value={config[role.key]} defaultModel={globalModels?.[role.feature]||DEFAULT_AI_MODEL} featureId={role.feature} onChange={value=>edit(role.key,value)}/>:<p className="text-sm">Inherited: {globalModels?modelName(globalModels[role.feature]||DEFAULT_AI_MODEL):'Saved feature model (not loaded)'}</p>}
        </div>)}
        <p className="text-xs text-muted-foreground">Discuss & Edit chat: {globalModels?modelName(globalModels.article_ai_chat||DEFAULT_AI_MODEL):'Saved Article & story chat model'}. Shared with article chat; change it in Models & advanced → Feature models. Discuss respects this story’s source policy. Edit proposes changes without web search and requires your confirmation.</p>
      </section>
      <details><summary className="text-sm cursor-pointer">Research limits, milestones and end date</summary><div className="grid sm:grid-cols-2 gap-3 mt-3">
        <label className={label}>Maximum report-research searches<Input type="number" min={1} max={4} value={config.max_searches} onChange={e=>edit('max_searches',Number(e.target.value))}/></label>
        <label className={label}>One-time milestone IDs (optional, comma-separated)<Input placeholder="first-catch, first-reflight" value={config.milestones.join(', ')} onChange={e=>edit('milestones',e.target.value.split(',').map(s=>s.trim()).filter(Boolean))}/><span className="text-xs text-muted-foreground">Only these events can alert, once per ID. Leave blank for ordinary recurring updates.</span></label>
        <label className={label}>Stop checking after (optional ISO timestamp)<Input placeholder="2027-02-01T00:00:00Z" value={config.expires_at||''} onChange={e=>edit('expires_at',e.target.value||null)}/></label>
      </div><p className="text-xs text-muted-foreground mt-2">Length follows your prompt and the selected model’s own limit. Normal reasoning, your usage caps and bounded retries still apply.</p></details>
      <Button disabled={busy||draftBusy||!name.trim()} onClick={save}>{busy?'Saving…':isDraft?'Create story':'Save monitoring'}</Button>
    </fieldset>}
  </section>;
}
