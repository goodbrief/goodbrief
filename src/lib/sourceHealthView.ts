export interface ReviewRow {
  title: string;
  work_key?: string;
  version?: number;
  recommendation?: { action?: string; label?: string; explanation?: string };
}

interface HealthWork extends ReviewRow {
  kind: string;
  feed_id?: string;
  target_id?: string;
  published_at?: string;
  attempted_at?: string;
  last_attempt_at?: string;
  diagnostic?: string;
  reason?: string;
  retry_blocked_reason?: string;
  state?: string;
  recorded_failures?: number;
  failures?: number;
  can_retry?: boolean;
  historical?: boolean;
  needs_attention?: boolean;
  transcript_saved?: boolean;
}

interface HealthFeed extends ReviewRow {
  id: string;
  feed_type?: string;
  url?: string;
  last_arrival?: string;
  last_success_at?: string;
  reason?: string;
  review_mode?: string;
  state?: string;
  auto_apply_at?: string;
  keep_until?: string;
  probe_at?: string;
  probe_result?: string;
  next_retry_at?: string;
  processing_failures?: number;
  current_processing_failures?: number;
  errors?: number;
  attempts?: number;
  total_items?: number;
  summarized_items?: number;
  expected_days?: number;
  needs_attention?: boolean;
  quiet?: boolean;
  paused?: boolean;
  can_retry?: boolean;
  can_probe?: boolean;
  probe_requested?: boolean;
}

interface HealthStory { id: string; name: string; archived: boolean; auto_enrich_schedule?: string }

interface HealthGroup extends HealthFeed {
  key: string;
  type: string;
  attention: boolean;
  items: HealthWork[];
  story?: HealthStory;
  unassigned?: boolean;
}

export interface HealthAction {
  id: string;
  source_title: string;
  source_type: string;
  title: string;
  target_id?: string;
  feed_id: string;
  event: string;
  kind?: string;
  reason?: string;
  created_at: string;
  published_at?: string;
  result_article_id?: string;
  target_exists?: boolean;
  outcome: { pending: boolean; status: string; label: string; started_at?: string; finished_at?: string };
}

export interface HealthReview {
  work: HealthWork[];
  feeds: HealthFeed[];
  stories: HealthStory[];
  actions: HealthAction[];
  actions_truncated?: boolean;
  work_truncated?: boolean;
  settings: { cadence: string; auto_apply: boolean; next_report_at?: string };
  stats: { articles: number; marked_read: number; recaps: number; first_marked_read: number };
  coverage: { health_since?: string };
  usage: { feature: string; model: string; key_id: string; tokens: number; calls: number; audio_seconds: number; input_tokens: number; output_tokens: number }[];
  events: { id: string; title: string; event: string; actor: string; created_at: string; reason?: string }[];
  reports: { id: string; created_at: string; status: string }[];
}


export type HealthDecision = {key:string; version:number; action:string};
export const healthTypeLabels: Record<string,string> = {
 rss:'RSS feeds', youtube:'YouTube channels', podcast:'Podcasts', newsletter:'Newsletters',
 agent_news:'Agent News', publication:'Publications', crawler:'Crawlers', x:'X feeds',
 polymarket:'Prediction markets', story:'Followed stories', bookmarks:'Bookmarks',
 notes:'Notes', web:'Web discovery', market:'Market news',
};
export const healthReasons: Record<string,string> = {
 healthy:'Working normally', unknown:'No failure recorded', unavailable:'Source could not be found',
 credentials:'Key, permission or billing needs attention', access:'Publisher blocked access',
 quota:'Quota or budget reached', format:'Source format could not be processed',
 size:'Source exceeds the download size limit; not an unsupported format',
 temporary:'Processing or network failure',
};
export const healthDate = (value: string,timeZone?: string) => value && Number.isFinite(new Date(value).getTime())
 ? new Date(value).toLocaleDateString(undefined,{timeZone,day:'numeric',month:'short',year:'numeric'}) : 'Not recorded';
export function healthAge(value: string) {
 if(!value || !Number.isFinite(new Date(value).getTime())) return '';
 const days=Math.floor((Date.now()-new Date(value).getTime())/86400000);
 return days<0?'future date':days===0?'today':days===1?'1 day ago':days<60?`${days} days ago`:`${Math.floor(days/30)} months ago`;
}
export function healthGroups(data: Pick<HealthReview, "work" | "feeds" | "stories">) {
 const work: HealthWork[]=data.work||[];
 const groups: HealthGroup[]=(data.feeds||[]).map((f) =>{
  const items=work.filter(w=>w.feed_id===f.id&&w.kind!=='story');
  const type=f.review_mode==='market'?'market':/^bookmarks:\/\//.test(f.url||'')?'bookmarks':f.feed_type||'rss';
  return {...f,type,items,attention:f.needs_attention??(!f.paused&&(f.quiet||['suspended','retrying'].includes(f.state))),key:'feed:'+f.id};
 });
 for(const s of data.stories||[]) {
  const items=work.filter(w=>w.kind==='story'&&w.target_id===s.id);
  // A story's generated article feed is its delivery surface, not another source.
  const index=groups.findIndex(f=>f.feed_type==='story'&&f.url===`story://${s.id}`);
  if(index>=0)groups.splice(index,1);
  groups.push({id:s.id,key:'story:'+s.id,type:'story',title:s.name,story:s,items,
   paused:s.archived,attention:!s.archived&&items.some(w=>w.needs_attention),processing_failures:items.length});
 }
 for(const kind of [...new Set(work.filter(w=>w.kind!=='story'&&!groups.some(f=>f.id===w.feed_id)).map(w=>w.kind))]) {
  const items=work.filter(w=>w.kind===kind&&!groups.some(f=>f.id===w.feed_id));
  groups.push({id:'unassigned:'+kind,key:'unassigned:'+kind,type:kind,title:'Unassigned '+kind+' items',items,
   attention:items.some(w=>w.needs_attention),processing_failures:items.length,unassigned:true});
 }
 return groups.sort((a,b)=>a.title.localeCompare(b.title));
}
export function visibleHealthGroups(groups: HealthGroup[],filter:string,type:string,search:string) {
 const term=search.trim().toLocaleLowerCase();
 return groups.filter(g=>(type==='all'||g.type===type)
  &&(filter==='all'||(filter==='stopped'?g.paused:g.attention))
  &&(!term||[g.title,healthTypeLabels[g.type],...g.items.map((w) =>w.title)].join(' ').toLocaleLowerCase().includes(term)));
}
export function recommendedDecisions(groups: HealthGroup[]) {
 return groups.flatMap(g=>[g,...g.items]).filter(row=>row.work_key&&Number.isInteger(row.version)&&row.recommendation?.action)
  .map(row=>({key:row.work_key,version:row.version,action:row.recommendation.action} as HealthDecision));
}
