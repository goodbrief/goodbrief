import { citedImagesModule, dailySchedules } from "./defaults.js";
import { array, choice, integer, object, string } from "../lib/mcpControlSchema.js";
import { DEFAULT_PROMPTS, PODCAST_RULE, PREDICTION_RULE, YOUTUBE_RULE } from "../lib/prompts.js";
import { defaultTickers, recapRules, suppliedPhotosFor } from "../adapters/registry.js";
import { buildRecapPresentationPolicy } from "../lib/feedRecapPolicy.js";
import type { UserPreferences } from "../lib/userPreferences.js";
import type { StockTimeframe } from "../lib/weather-stocks.js";
import { finishPrompt, type PromptContext } from "./contracts.js";
import type { EditionDraft, LegacySeed, ModuleInput, RecapItem } from "./types.js";
import { check,validateEdition, validateModule } from "./validate.js";
import { invalid } from "./types.js";

export interface LegacyFeed {id:string;feed_type:string;include_in_recaps?:boolean;recap_placement?:string;extraction_config?:{recap_section?:string}}
const episodes=[
  {key:"youtube",type:"youtube",title:"YouTube Episodes",emoji:"🎬",rule:YOUTUBE_RULE},
  {key:"podcasts",type:"podcast",title:"Podcast Episodes",emoji:"🎙️",rule:PODCAST_RULE},
  {key:"predictions",type:"polymarket",title:"Prediction Markets",emoji:"📊",rule:PREDICTION_RULE},
] as const;
export function legacySystemPrompt(base:string,pool:RecapItem[],ctx:PromptContext) {
  const rules=recapRules.filter(rule=>pool.some(rule.matches)).map(rule=>`\n\n${rule.heading}:\n${rule.prompt}`).join("");
  return finishPrompt(base,pool,ctx,rules);
}
export function legacyPrompt(key:string,prefs:UserPreferences,pool:RecapItem[],ctx:PromptContext={},seed?:LegacySeed){
  const base=prefs.recaps?.[key]?.customPrompt?.trim()||seed?.editions?.[key]?.defaultPrompt||(Object.hasOwn(dailySchedules, key) ? DEFAULT_PROMPTS[key] : DEFAULT_PROMPTS.custom_recap_fallback);
  return legacySystemPrompt(base,pool,{language:prefs.recap_output_language,...ctx});
}
function select<T>(items:T[],selection:string[]|"all"|undefined,key:keyof T) {
  return selection === "all" ? items : items.filter(item => selection?.includes(String(item[key])));
}
function validateSeed(seed:LegacySeed){
  if(!seed||typeof seed!=="object"||Array.isArray(seed)||Object.keys(seed).some(k=>!["sectionSnippets","editions","tickers"].includes(k)))invalid("Invalid legacy seed");
  for(const [group,limit,schema] of [
    [seed.sectionSnippets,40,object({title:string(160),emoji:string(32),placement:choice("body","after_body","header","end"),snippet:string(20000),mode:choice("gallery","thumbnails")},["title","snippet"])],
    [seed.editions,30,object({label:string(160),emoji:string(32),defaultPrompt:string(20000),schedule:object({hour:integer(0,23),days:array(integer(0,6),7)},["hour","days"])})],
  ] as const){
    if(group===undefined)continue;
    if(!group||typeof group!=="object"||Array.isArray(group)||Object.keys(group).length>limit)invalid("Invalid legacy seed mapping");
    for(const [key,value] of Object.entries(group)){
      if(!key||key.length>160||["__proto__","constructor","prototype"].includes(key))invalid("Invalid seed key");
      check(value,schema);
    }
  }
  if(seed.tickers!==undefined)validateModule({key:"markets",title:"Markets",kind:"data_widget",renderer:"markets",widget_config:{tickers:seed.tickers}});
}
export function planLegacy(prefs:UserPreferences,feeds:LegacyFeed[],seed:LegacySeed={}):EditionDraft[]{
  validateSeed(seed);
  const groups=new Map<string,LegacyFeed[]>();
  const included=feeds.filter(f=>f.include_in_recaps!==false);
  for(const f of included){
    const section=f.extraction_config?.recap_section;
    if(typeof section==="string"&&section){if(!groups.has(section))groups.set(section,[]);groups.get(section).push(f);}
  }
  const customKeys = Object.entries(prefs.recaps ?? {}).filter(([key, cfg]) =>
    key !== "custom" && (cfg?.isCustom || cfg?.customPrompt?.trim() || cfg?.label)).map(([key]) => key);
  const keys = new Set([...Object.keys(dailySchedules), ...customKeys, ...Object.keys(seed.editions ?? {})]);
  const seeded = Object.keys(seed).length > 0;
  if ((!seeded && groups.size) || prefs.recaps?.custom?.customPrompt?.trim() || prefs.model_preferences?.custom) keys.add("custom");
  if(keys.size>30)invalid("Too many legacy editions");
  return [...keys].map(key=>{
    const cfg=prefs.recaps?.[key]??{},preset=seed.editions?.[key]??{};
    const daily=key==="morning"||key==="evening";
    const recurring = key !== "custom" && (daily || cfg.isCustom || !!seed.editions?.[key]);
    const schedule = key === "custom" ? null : cfg.schedule ?? preset.schedule ?? dailySchedules[key];
    const edition = validateEdition({
      key, label: cfg.label || preset.label || ({morning:"Morning briefing", evening:"Evening recap", custom:"Custom recap"}[key]) || key,
      enabled: Boolean(recurring && (cfg.enabled ?? true)),
      schedule: schedule ? {hour:schedule.hour, days:[...new Set(schedule.days ?? [])]} : null,
      period_mode: cfg.periodMode || "default", email_enabled: key !== "custom" && (cfg.emailEnabled ?? false),
      deduplicate: cfg.deduplicate ?? false, model: prefs.model_preferences?.[key] || null,
    });
    const base=preset.defaultPrompt || (daily ? DEFAULT_PROMPTS[key] : DEFAULT_PROMPTS.custom_recap_fallback);
    const modules:ModuleInput[]=[];
    // Bind exclusive galleries before the main body. Position controls claiming
    // independently of the visible placement of the corresponding section.
    const reserved=new Set(["main","research","weather","markets","cited_images",...episodes.map(e=>e.key)]);
    for(const [section,sources] of groups){
      const data=seed.sectionSnippets?.[section];
      const thumbnails=data?.mode?data.mode==="thumbnails":!!suppliedPhotosFor(section)||sources.every(f=>f.feed_type==="agent_news");
      const stem=section.toLowerCase().replace(/[^a-z0-9_-]/g,"_").replace(/^[^a-z]+/,"").slice(0,64)||"gallery";
      let slug=stem;
      for(let i=2;reserved.has(slug);i++)slug=stem+"_"+i;
      reserved.add(slug);
      const rule=recapRules.find(r=>r.matches({recap_section:section}));
      modules.push({key:slug,title:data?.title||section,emoji:data?.emoji??null,kind:"images",renderer:thumbnails?"image_thumbnails":"image_gallery",
        inputs:{sources:{feed_ids:sources.map(s=>s.id)},claim:"exclusive",
          ...(!seeded && !suppliedPhotosFor(section) ? {include_bound_feed_types:true, require_summary:false} : {})},placement:data?.placement??"after_body",
        prompt_snippet:data?.snippet ?? rule?.prompt ?? (seeded ? "Group the matched items under this heading. Cite each item and use its supplied images." : null),
        image_selector:{from:thumbnails?["supplied_photo_urls"]:["content_images","article_image"],max_per_item:thumbnails?1:12,max_total:48,dedupe:"url",mode:thumbnails?"thumbnails":"gallery"}});
    }
    modules.push({key:"main",title:"Main",kind:"prose",renderer:"prose_sections",always_include:seeded,inputs:{sources:{},record_types:["article"],claim:"shared",require_summary:false},
      prompt_snippet:cfg.customPrompt?.trim()||(!seeded ? base : episodes.reduce((prompt,e)=>prompt.replace("\n"+e.rule,""),base))});
    for(const e of episodes){
      if(!daily&&!base.includes(e.rule))continue;
      modules.push({key:e.key,title:e.title,emoji:e.emoji,kind:"prose",renderer:"prose_block",placement:"after_body",
        inputs:{sources:{feed_types:[e.type]},claim:"shared"},prompt_snippet:seeded ? e.rule : null});
    }
    if (!seeded) modules.push(citedImagesModule());
    if(included.some(f=>f.recap_placement==="research")){
      const rule=buildRecapPresentationPolicy([{feed_id:"reference",recap_placement:"research"}]).split("\n").find(line=>line.startsWith("Placement research:"));
      modules.push({key:"research",title:"Research & Tracking",kind:"prose",renderer:"prose_block",placement:"after_body",
        inputs:{sources:{placement:"research"},claim:"shared"},prompt_snippet:seeded ? rule : null});
    }
    const extras=prefs.recap_extras?.[key];
    if (extras?.weather?.enabled) {
      const locations = select(prefs.weather?.locations ?? [], extras.weather.locations, "id");
      modules.push({
        key: "weather", title: "Weather", kind: "data_widget", renderer: "weather", placement: "after_body",
        always_include: seeded, inputs: {sources: {}, claim: "shared", require_summary: false}, enabled: daily && locations.length > 0,
        widget_config: { selection: Array.isArray(extras.weather.locations) ? "explicit" : "shared",
          locations, forecastDays: extras.weather.forecastDays ?? 3, metrics: extras.weather.metrics ?? [] },
      });
    }
    if (extras?.stocks?.enabled) {
      const watchlist = prefs.market_watchlist?.tickers ?? [];
      const selected = select(watchlist, extras.stocks.tickers, "symbol");
      // Only the canonical watchlist fed legacy recaps. Other lists prefill a disabled module.
      const tickers = watchlist.length ? selected :
        [prefs.market_tickers, seed.tickers, defaultTickers].find(list => list?.length) ?? [];
      modules.push({
        key: "markets", title: "Markets", kind: "data_widget", renderer: "markets", placement: "after_body",
        always_include: seeded, inputs: {sources: {}, claim: "shared", require_summary: false}, enabled: daily && selected.length > 0,
        widget_config: {
          selection: Array.isArray(extras.stocks.tickers) ? "explicit" : "shared",
          tickers, timeframe: (extras.stocks.timeframe || "1d") as StockTimeframe,
          timeframe2: (extras.stocks.timeframe2 ?? null) as StockTimeframe | null,
        },
      });
    }
    if(modules.length>40)invalid("Too many legacy modules");
    return {edition,modules:modules.map((m,position)=>validateModule({...m,position}))};
  });
}
