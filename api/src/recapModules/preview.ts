import {buildRecapSourcePredicate} from "../lib/recapSourcePolicy.js";
import { widgetSelectionForEdit } from "./widgetSelection.js";
import { fetchRecapCandidates } from "../lib/recapCandidates.js";
import { compareRecapCandidates } from "../lib/feedRecapPolicy.js";
import { loadRecapDeduplication } from "../lib/recapDeduplication.js";
import type { UserPreferences } from "../lib/userPreferences.js";
import { composeRecapPrompt } from "./compose.js";
import { planLegacy, legacyPrompt, type LegacyFeed } from "./legacyImport.js";
import { promptDiff } from "./tools/promptDiff.js";
import { RecapStore, write, capacity, conflict } from "./store.js";
import { validateEdition, validateModule } from "./validate.js";
import { invalid, type EditionDraft, type LegacySeed, type PreviewOptions, type ModuleInput } from "./types.js";
import { extraCandidates } from "./pool.js";
import { insertEdition,insertModule } from "./service.js";

async function preferences(store:RecapStore, migration = false):Promise<UserPreferences> {
  const fields = ["weather", "market_watchlist", "recap_output_language", "recap_source_filters"];
  if (migration) fields.push("recaps", "recap_extras", "market_tickers", "model_preferences");
  const {rows}=await store.db.query(`SELECT ${fields.map(k=>`preferences->'${k}' AS ${k}`)} FROM profiles WHERE user_id=$1`,[store.uid]);
  return rows[0]??{};
}
async function previewPool(uid:string,prefs:UserPreferences,window?:PreviewOptions["window"],modules:ModuleInput[]=[]){
  const end=window?new Date(window.end):new Date();
  const start=window?new Date(window.start):new Date(end.getTime()-86400000);
  if(!Number.isFinite(end.getTime()-start.getTime())||end<=start||end.getTime()-start.getTime()>31*86400000)invalid("Invalid preview window");
  // Paid high-signal and topical prefilters cannot be run by preview. Preview
  // only ordinary candidates, and never admit unreviewed high-signal items.
  const candidates=await fetchRecapCandidates(uid,start,end,false,1000);
  const extras=await extraCandidates(uid,start,end,modules);
  return {pool:[...candidates,...extras.filter(a=>!a.recap_signal_only)].filter(buildRecapSourcePredicate(prefs.recap_source_filters??{}, undefined, modules)).sort(compareRecapCandidates),start,end};
}
export async function previewEdition(uid:string,editionIdOrDraft:string|EditionDraft,options:PreviewOptions={}){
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
  const {pool,end}=await previewPool(uid,prefs,options.window,[...modules,...savedModules]);
  const ctx={widgetPreferences:prefs,language:prefs.recap_output_language,deduplication:await loadRecapDeduplication(uid,edition.key,edition,end)};
  const result=composeRecapPrompt(edition,modules,pool,ctx);
  const baseline=saved?composeRecapPrompt(saved,savedModules,pool,{...ctx,deduplication:await loadRecapDeduplication(uid,saved.key,saved,end)}).system:composeRecapPrompt(edition,[],pool,ctx).system;
  return {system_prompt:result.system,user_message_preview:result.user.slice(0,20000),prompt_diff_vs_saved:promptDiff(baseline,result.system),
    modules:modules.map(m=>({key:m.key,matched_count:result.claims[m.key]?.length??0,sample_titles:(result.claims[m.key]??[]).slice(0,5).map(i=>pool[i].title)})),
    rendered_widgets:result.widgets,rendered_blocks:result.blocks,notes:result.notes};
}
export async function legacyPlan(store: RecapStore, seed?: LegacySeed) {
  const prefs = await preferences(store, true);
  const feeds = (await store.db.query<LegacyFeed>(
    "SELECT id,feed_type,recap_placement,jsonb_build_object('recap_section',extraction_config->>'recap_section') AS extraction_config FROM feeds WHERE user_id=$1 AND include_in_recaps IS DISTINCT FROM false ORDER BY id",
    [store.uid])).rows;
  return {prefs, plans: planLegacy(prefs, feeds, seed)};
}

export async function importDiff(uid: string, {prefs, plans}: Awaited<ReturnType<typeof legacyPlan>>, seed?: LegacySeed) {
  const {pool} = await previewPool(uid, prefs, undefined, plans[0]?.modules);
  return plans.map(p => ({key: p.edition.key, diff: promptDiff(legacyPrompt(p.edition.key, prefs, pool, {}, seed),
    composeRecapPrompt(p.edition, p.modules, pool, {language: prefs.recap_output_language, widgetPreferences: prefs}).system)}));
}

export async function saveLegacyPlans(store: RecapStore, plans: EditionDraft[]) {
  const existing = await store.editions();
  const editions = [], modules = [];
  for (const plan of plans) {
    let edition = existing.find(e => e.key === plan.edition.key);
    if (!edition) {
      edition = await insertEdition(store, plan.edition, "migration");
      for (const m of plan.modules) modules.push(await insertModule(store, edition.id, m, "migration"));
    } else modules.push(...await store.modules(edition.id));
    editions.push(edition);
  }
  return {editions, modules};
}

export async function ensureEditions(store: RecapStore) {
  const existing = await store.editions();
  if (existing.length) return existing;
  const {plans} = await legacyPlan(store);
  return (await saveLegacyPlans(store, plans)).editions;
}

export async function importLegacy(uid:string,options:{dryRun:boolean;seed?:LegacySeed}){
  if (options?.seed && uid !== (await import("../lib/llmCredentials.js")).OWNER_USER_ID)
    invalid("Only the configured owner can use an import seed.");
  if(typeof options?.dryRun!=="boolean")invalid("dryRun is required");
  const plan = await legacyPlan(new RecapStore(uid), options.seed);
  const diff = await importDiff(uid, plan, options.seed);
  if (!options.dryRun) return write(uid, "migration", async store => {
    const current = await legacyPlan(store, options.seed);
    if (JSON.stringify(current.plans) !== JSON.stringify(plan.plans)) conflict();
    return {...await saveLegacyPlans(store, current.plans), diff};
  });
  return {editions:plan.plans.map(p=>p.edition),modules:plan.plans.flatMap(p=>p.modules.map(m=>({...m,edition_key:p.edition.key}))),diff};
}
