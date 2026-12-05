import type { UserPreferences } from "../lib/userPreferences.js";
import { fetchStockData,fetchWeatherData,type WeatherData,type StockData } from "../lib/weather-stocks.js";
import { withRecapAttachments } from "../lib/recapAttachmentImages.js";
import { cachedVisuals } from "./imageSelector.js";
import { type RecapVisuals } from "../lib/recapImages.js";
import { queryOne } from "../lib/db.js";
import { listModules } from "./service.js";
import type { RecapEdition,RecapItem,RecapModule } from "./types.js";
import type { composeRecapPrompt } from "./compose.js";

export async function runtimeEditions(uid:string){
  if(process.env.RECAP_MODULES==="off")return [];
  const row=await queryOne<{editions:RecapEdition[]}>("SELECT jsonb_agg(to_jsonb(e)-'user_id' ORDER BY key) AS editions FROM recap_editions e WHERE user_id=$1",[uid]);
  return row?.editions??[];
}
export function editionPreferences(saved:UserPreferences,editions:RecapEdition[]):UserPreferences{
  if(!editions.length)return saved;
  return {...saved,recaps:Object.fromEntries(editions.map(e=>[e.key,{label:e.label,enabled:e.enabled,emailEnabled:e.email_enabled,
    deduplicate:e.deduplicate,periodMode:e.period_mode,schedule:e.schedule,isCustom:true}]))};
}
export async function generationEdition(uid:string,key:string,editions:RecapEdition[]){
  const edition=editions.find(e=>e.key===key);
  if(edition)return {edition,modules:await listModules(uid,edition.id)};
  if(editions.length&&key==="custom")return {edition:{key,label:"Custom",enabled:true,model:null},modules:[] as RecapModule[]};
  return null;
}
export async function moduleVisuals(uid: string, sections: ReturnType<typeof composeRecapPrompt>["imageSections"], pool: RecapItem[]) {
  const images = new Map<string, RecapVisuals>();
  const notes: string[] = [];
  for (const { key, selector, indexes } of sections) {
    let warning: string | undefined;
    try {
      let items = indexes.map(i => pool[i]);
      if (selector.from.includes("attachments")) {
        try {
          items = await withRecapAttachments(uid, items);
        } catch {
          warning = "Some images unavailable";
          items = items.map(item => ({ ...item, attachments: [] }));
        }
      }
      const selected = await cachedVisuals(selector, items);
      warning ??= selected.warning;
      for (const [id, visual] of selected.visuals) {
        if (!images.has(id)) images.set(id, visual);
      }
    } catch {
      warning = "Image selection failed";
    }
    if (warning) {
      console.warn(warning);
      notes.push(warning + " in module " + key.slice(0, 80));
    }
  }
  return { visuals: pool.map(item => images.get(item.id) ?? {}), notes };
}
export type RenderedWidget={key:string;placement:string;renderer:"weather";data:WeatherData[]}
  |{key:string;placement:string;renderer:"markets";data:StockData[]};
export async function renderWidgets(widgets:ReturnType<typeof composeRecapPrompt>["widgets"]){
  const output:RenderedWidget[]=[];
  for(const w of widgets){
    if(w.renderer==="weather" && "locations" in w.config){
      if(w.config.locations.length)output.push({key:w.key,renderer:"weather",placement:w.placement,data:await fetchWeatherData(w.config.locations,w.config.forecastDays??3,w.config.metrics??[])});
    }else if(w.renderer==="markets" && "tickers" in w.config){
      if(w.config.tickers.length)output.push({key:w.key,renderer:"markets",placement:w.placement,data:await fetchStockData(w.config.tickers,w.config.timeframe??"1d",w.config.timeframe2)});
    }
  }
  return output;
}
