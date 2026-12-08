import {buildRecapSourcePredicate} from "../lib/recapSourcePolicy.js";
import { widgetSelectionForEdit } from "./widgetSelection.js";
import { fetchRecapCandidates } from "../lib/recapCandidates.js";
import { compareRecapCandidates } from "../lib/feedRecapPolicy.js";
import { loadRecapDeduplication } from "../lib/recapDeduplication.js";
import { mcpFeedDisplay } from "../lib/mcpFeedProjection.js";
import type { UserPreferences } from "../lib/userPreferences.js";
import { composeRecapPrompt } from "./compose.js";
import { promptDiff } from "./tools/promptDiff.js";
import { RecapStore, capacity } from "./store.js";
import { validateEdition, validateModule } from "./validate.js";
import { invalid, type EditionDraft, type PreviewAccess, type PreviewOptions, type ModuleInput } from "./types.js";
import { extraCandidates } from "./pool.js";

async function preferences(store:RecapStore):Promise<UserPreferences> {
  const fields = ["weather", "market_watchlist", "recap_output_language", "recap_source_filters"];
  const {rows}=await store.db.query(`SELECT ${fields.map(k=>`preferences->'${k}' AS ${k}`)} FROM profiles WHERE user_id=$1`,[store.uid]);
  return rows[0]??{};
}
async function previewPool(uid:string,prefs:UserPreferences,window?:PreviewOptions["window"],modules:ModuleInput[]=[],redactFeedDisplay=false){
  const end=window?new Date(window.end):new Date();
  const start=window?new Date(window.start):new Date(end.getTime()-86400000);
  if(!Number.isFinite(end.getTime()-start.getTime())||end<=start||end.getTime()-start.getTime()>31*86400000)invalid("Invalid preview window");
  // Paid high-signal and topical prefilters cannot be run by preview. Preview
  // only ordinary candidates, and never admit unreviewed high-signal items.
  const candidates=await fetchRecapCandidates(uid,start,end,false,1000);
  const extras=await extraCandidates(uid,start,end,modules);
  const raw=[...candidates,...extras.filter(a=>!a.recap_signal_only)];
  const items=redactFeedDisplay?raw.map(item=>{
    const display=mcpFeedDisplay({title:item.feed_title,url:item.feed_url});
    return {...item,feed_title:typeof display.title==="string"?display.title:undefined};
  }):raw;
  return {pool:items.filter(buildRecapSourcePredicate(prefs.recap_source_filters??{}, undefined, modules)).sort(compareRecapCandidates),start,end};
}
export async function previewEdition(uid:string,editionIdOrDraft:string|EditionDraft,options:PreviewOptions={},access:PreviewAccess={}){
  const s=new RecapStore(uid),prefs=await preferences(s);
  const draft=options.draft??(typeof editionIdOrDraft==="object"?editionIdOrDraft:undefined);
  const saved=typeof editionIdOrDraft==="string"&&editionIdOrDraft!=="draft"?await s.edition(editionIdOrDraft):undefined;
  if(!draft&&!saved)invalid("An edition or draft is required");
  const edition=draft?validateEdition(draft.edition):saved;
  if(draft&&(!Array.isArray(draft.modules)||draft.modules.length>40))capacity();
  const savedModules=saved?await s.modules(saved.id):[];
  const modules=draft?draft.modules.map(m=>validateModule(widgetSelectionForEdit(m,savedModules.find(saved=>saved.key===m?.key)))):savedModules;
  if(new Set(modules.map(m=>m.key)).size!==modules.length)invalid("Duplicate module key");
  for(const m of modules)await s.ownedInputs(m.inputs);
  const {pool,end}=await previewPool(uid,prefs,options.window,[...modules,...savedModules],access.redactFeedDisplay===true);
  const includeDeduplication=access.includeDeduplication!==false;
  const ctx={widgetPreferences:prefs,language:prefs.recap_output_language,deduplication:includeDeduplication?await loadRecapDeduplication(uid,edition.key,edition,end):null};
  const result=composeRecapPrompt(edition,modules,pool,ctx);
  const baseline=saved?composeRecapPrompt(saved,savedModules,pool,{...ctx,deduplication:includeDeduplication?await loadRecapDeduplication(uid,saved.key,saved,end):null}).system:composeRecapPrompt(edition,[],pool,ctx).system;
  const notes=[...result.notes,...(!includeDeduplication&&edition.deduplicate&&["morning","evening"].includes(edition.key)?["Prior recap deduplication omitted because recaps:read scope was not granted."]:[])];
  return {system_prompt:result.system,user_message_preview:result.user.slice(0,20000),prompt_diff_vs_saved:promptDiff(baseline,result.system),
    modules:modules.map(m=>({key:m.key,matched_count:result.claims[m.key]?.length??0,sample_titles:(result.claims[m.key]??[]).slice(0,5).map(i=>pool[i].title)})),
    rendered_widgets:result.widgets,rendered_blocks:result.blocks,notes};
}
