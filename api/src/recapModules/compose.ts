import { resolveWidgetSelection, type SharedWidgetPreferences } from "./widgetSelection.js";
import { validateModuleSelector } from "./validate.js";
import { DEFAULT_PROMPTS } from "../lib/prompts.js";
import { recapSourceType } from "../lib/customRecapOptions.js";
import { evaluatePredicate } from "./predicate.js";
import { finishPrompt, completeSummary, type PromptContext } from "./contracts.js";
import { renderTemplate } from "./template.js";
import { customModules, renderCustom } from "./custom/registry.js";
import type { EditionInput, ImageSelector, ModuleInput, RecapItem, RecapModule } from "./types.js";

export function matchesBinding(module:ModuleInput,item:RecapItem) {
  const binding=module.inputs,sources=binding?.sources??{},type=recapSourceType(item);
  const episode=type==="youtube"||type==="podcast";
  if(item.include_in_recaps===false||sources.feed_ids&&!sources.feed_ids.includes(item.feed_id)||
    sources.exclude_feed_ids?.includes(item.feed_id)||sources.feed_types&&!sources.feed_types.some(t=>t===type)||
    sources.placement&&sources.placement!==(item.recap_placement||"topics")||
    binding?.record_types&&!binding.record_types.includes(item.record_type??"article")||
    (binding?.require_summary??episode)&&!completeSummary(item))return false;
  const d=module.custom_ref && "declarative" in module.custom_ref?module.custom_ref.declarative:undefined;
  return (!binding?.filter||evaluatePredicate(binding.filter,item))&&(!d?.filter||evaluatePredicate(d.filter,item));
}
export function composeRecapPrompt(edition:EditionInput,modules:(ModuleInput&Partial<RecapModule>)[],pool:RecapItem[],ctx:PromptContext & {widgetPreferences?: SharedWidgetPreferences}={}) {
  const ordered=modules.filter(m=>m.enabled!==false).sort((a,b)=>(a.position??0)-(b.position??0));
  const claimed=new Set<number>(), claims:Record<string,number[]>=Object.create(null);
  const main=ordered.find(m=>m.renderer==="prose_sections"&&m.kind==="prose");
  const useMain=main && (main.always_include||pool.some(item=>matchesBinding(main,item)));
  let system=ctx.focusPrompt??(useMain?main.prompt_snippet:null)??DEFAULT_PROMPTS[edition.key]??DEFAULT_PROMPTS.custom_recap_fallback;
  const modulesUsed:{id:string;key:string;version:number}[]=[];
  const repeatedContracts=new Map<string,string>();
  const contracts=finishPrompt("",pool,ctx);
  const contractLines=new Set(contracts.split("\n"));
  const notes:string[]=[];
  const blocks:{key:string;text:string;placement:string}[]=[];
  const imageSections: { key: string; selector: ImageSelector; indexes: number[] }[] = [];
  const widgets:{key:string;renderer:string;placement:string;config:ModuleInput["widget_config"]}[]=[];
  for(const m of ordered){
    // Delivery widgets use their own inputs even when an editorial section has claimed the article.
    const indexes=pool.flatMap((item,i)=>(m.kind==="data_widget" || !claimed.has(i))&&matchesBinding(m,item)?[i]:[]);
    claims[m.key]=indexes;
    if(!indexes.length&&!m.always_include)continue;
    let selector: ImageSelector | undefined;
    try {
      selector = validateModuleSelector(m);
    } catch {
      console.warn("Recap module image selector invalid");
      notes.push("Skipped invalid image selector in module " + m.key.slice(0, 80));
      claims[m.key] = [];
      continue;
    }
    let snippet=m.prompt_snippet;
    if(m.kind==="custom"){
      try{
        const ref=m.custom_ref;
        const items=indexes.map(i=>pool[i]);
        let text:string|undefined;
        if(ref&&"declarative" in ref){
          snippet=ref.declarative.prompt_snippet??snippet;
          if(ref.declarative.template)text=renderTemplate(ref.declarative.template,items);
        }else if(ref&&"registry_id" in ref){
          const registered=customModules.find(entry=>entry.id===ref.registry_id&&entry.version===ref.version);
          if(!registered)throw new Error("Unavailable renderer");
          text=renderCustom(registered,items);
        }else throw new Error("Unavailable custom reference");
        if(text)blocks.push({key:m.key,text,placement:m.placement??"body"});
      }catch{
        console.warn("Custom recap module skipped");
        notes.push("Skipped custom module "+m.key);
        claims[m.key]=[];
        continue;
      }
    }
    if(m.kind==="data_widget"){
      try {
        const config = resolveWidgetSelection(m.renderer, m.widget_config, ctx.widgetPreferences);
        widgets.push({key:m.key,renderer:m.renderer,placement:m.placement,config});
      } catch {
        console.warn("Recap widget configuration invalid");
        notes.push("Skipped invalid widget in module " + m.key.slice(0, 80));
        continue;
      }
    }
    modulesUsed.push({id:m.id??m.key,key:m.key,version:m.version??1});
    if(m.kind==="data_widget")continue;
    if (selector && indexes.length) imageSections.push({ key: m.key, selector, indexes });
    if(m.inputs?.claim==="exclusive")indexes.forEach(i=>claimed.add(i));
    if(m!==main && snippet){
      const title=[m.emoji,m.title].filter(Boolean).join(" ");
      const header=`${m.title.toUpperCase()} (section "${title}", placement ${m.placement??"body"}):`;
      // The imported research instruction is already a complete line of the
      // immutable presentation policy. Frame it in place to preserve the
      // exact policy and its ordering without asking the model twice.
      if(contractLines.has(snippet))repeatedContracts.set(snippet,header);
      else system+=`\n\n${header}\n${snippet}`;
    }
  }
  // Routing metadata refers to the same one-based citation numbers as the
  // source packet. Keep it outside the editorial system instructions.
  const routes=Object.entries(claims).filter(([k,refs])=>refs.length&&ordered.find(m=>m.key===k)?.kind!=="data_widget");
  const routing=routes.length?"\n\nModule source references: "+JSON.stringify(Object.fromEntries(routes.map(([k,v])=>[k,{refs:v.map(i=>i+1),source_ids:[...new Set(v.map(i=>pool[i].feed_id).filter(Boolean))]}]))):"";
  const user=(ctx.user??pool.map((a,i)=>`[[${i+1}]] ${a.title??""}`).join("\n"))+routing+(ctx.deduplication?.context??"");
  let framedContracts=contracts;
  for(const [line,heading] of repeatedContracts)framedContracts=framedContracts.replace("\n"+line,"\n"+heading+"\n"+line);
  return {system:system+framedContracts,user,modulesUsed,claims,imageSections,widgets,blocks,notes};
}
