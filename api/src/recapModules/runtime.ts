import { citedImagesModule } from "./defaults.js";
import { validateModule } from "./validate.js";
import { fetchStockData,fetchWeatherData,type WeatherData,type StockData } from "../lib/weather-stocks.js";
import { withRecapAttachments } from "../lib/recapAttachmentImages.js";
import { cachedVisuals } from "./imageSelector.js";
import { type RecapVisuals } from "../lib/recapImages.js";
import { listModules } from "./service.js";
import type { RecapEdition,RecapItem } from "./types.js";
import type { composeRecapPrompt } from "./compose.js";

/** One-off recaps use the same composer and image renderer without creating a recurring slot. */
export async function generationEdition(uid: string, key: string, editions: RecapEdition[]) {
  const edition = editions.find(e => e.key === key);
  if (edition) return {edition, modules: await listModules(uid, edition.id)};
  if (key !== "custom") return null;
  return {edition: {key, label: "Custom recap", enabled: true, email_enabled: false, model: null},
    modules: [validateModule({key: "main", title: "Main", kind: "prose", renderer: "prose_sections",
      inputs: {sources: {}, require_summary: false}, always_include: false}), validateModule(citedImagesModule())]};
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
